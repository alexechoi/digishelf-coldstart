"""Upload a release through Boat's authenticated file API, without SSH."""

import base64
import hashlib
import json
import os
from pathlib import Path
import shlex
import subprocess
import sys
import urllib.request
import uuid

# Boat's inline file API accepts at most 5 MiB after decoding. Keep each
# request small, including base64 overhead; signed large-file URLs cannot be
# used by our production sandbox because its inbound policy is boat-only.
CHUNK_SIZE = 1024 * 1024


def write_file(remote_path: str, content: bytes) -> None:
    payload = json.dumps({
        "path": remote_path,
        "content": base64.b64encode(content).decode("ascii"),
        "encoding": "base64",
    }).encode()
    request = urllib.request.Request(
        f"https://boat.dev/api/v1/sandboxes/{os.environ['BOAT_SANDBOX_ID']}/files",
        data=payload,
        headers={
            "Authorization": f"Bearer {os.environ['BOAT_API_KEY']}",
            "Content-Type": "application/json",
        },
        method="PUT",
    )
    with urllib.request.urlopen(request, timeout=120) as response:
        result = json.load(response)
    if not result.get("success"):
        raise RuntimeError("Boat did not confirm the release upload")


def remote_exec(command: str) -> None:
    subprocess.run(
        ["boat", "exec", os.environ["BOAT_SANDBOX_ID"], command],
        check=True,
    )


def upload(archive: Path, remote_path: str) -> None:
    # Use a private, unique directory: archives contain runtime credentials.
    staging = f"/tmp/digishelf-upload-{uuid.uuid4().hex}"
    quoted_staging = shlex.quote(staging)
    remote_exec(f"umask 077; mkdir -- {quoted_staging}")
    digest = hashlib.sha256()
    count = 0
    size = 0
    try:
        with archive.open("rb") as source:
            while chunk := source.read(CHUNK_SIZE):
                write_file(f"{staging}/part-{count:08d}", chunk)
                digest.update(chunk)
                count += 1
                size += len(chunk)
        if count == 0:
            raise ValueError("Release archive is empty")
        # Only expose the final path once all parts are present and verified.
        # Quote paths as shell arguments, including caller-supplied paths.
        remote_exec(
            f"set -eu; umask 077; cd -- {quoted_staging}; "
            "cat part-* > archive; "
            f"printf '%s  archive\\n' {shlex.quote(digest.hexdigest())} | sha256sum -c - >/dev/null; "
            f"mv -- archive {shlex.quote(remote_path)}"
        )
    finally:
        # A failed cleanup must fail deployment too, rather than silently
        # leaving runtime credentials on the sandbox.
        remote_exec(f"rm -rf -- {quoted_staging}")
    print(f"Uploaded release archive ({size} bytes in {count} parts, SHA-256 verified)")


def main() -> None:
    archive, remote_path = sys.argv[1:]
    upload(Path(archive), remote_path)


if __name__ == "__main__":
    main()
