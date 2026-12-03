"""Upload a release through Boat's authenticated file API, without SSH."""

import base64
import json
import os
from pathlib import Path
import sys
import urllib.request


def main() -> None:
    archive, remote_path = sys.argv[1:]
    payload = json.dumps({
        "path": remote_path,
        "content": base64.b64encode(Path(archive).read_bytes()).decode("ascii"),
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
    print(f"Uploaded release archive ({Path(archive).stat().st_size} bytes)")


if __name__ == "__main__":
    main()
