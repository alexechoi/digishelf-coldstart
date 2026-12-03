"""Start one DigiSelf on a Boat sandbox through Boat's REST API (https://boat.dev/api/v1).

Needs a Boat API key that may create and drive sandboxes in the agents environment
(BOAT_AGENTS_API_KEY, scoped to "digishelf-agents"). Sandboxes in that environment get the
Verda inference key injected (VERDA, VERDA_BASE_URL), so the worker holds no inference key.
"""

from __future__ import annotations

import base64
import io
import json
import shlex
import tarfile
import time
from collections.abc import Callable
from pathlib import Path
from typing import Any

import httpx

READY_STATES = {"ready", "idle", "running"}
DEAD_STATES = {"error", "cancelled", "archiving", "archived"}
MAX_UPLOAD = 5 * 1024 * 1024  # inline file writes are capped at 5 MiB
HOME = "/home/user"
BUNDLE = "/tmp/digiself-agents.tgz"
_SKIP = {".venv", "__pycache__", ".pytest_cache", ".mypy_cache", ".ruff_cache"}

# Runs inside the sandbox: one chat completion with the injected Verda key. stdin is JSON.
_SANDBOX_LLM = r"""
import json, os, sys, urllib.request
req = json.load(sys.stdin)
base = (os.environ.get("INFERENCE_BASE_URL") or os.environ.get("VERDA_BASE_URL") or "https://inference.verda.com/v1").rstrip("/")
key = os.environ.get("INFERENCE_API_KEY") or os.environ.get("VERDA") or os.environ["VERDA_INFERENCE_API_KEY"]
body = json.dumps({"model": req["model"], "temperature": 0.4, "max_tokens": 1200,
                   "messages": [{"role": "system", "content": req["system"]}, {"role": "user", "content": req["user"]}]}).encode()
r = urllib.request.Request(base + "/chat/completions", data=body, method="POST",
                           headers={"Authorization": "Bearer " + key, "Content-Type": "application/json"})
print(json.load(urllib.request.urlopen(r, timeout=150))["choices"][0]["message"]["content"])
"""


class BoatError(RuntimeError):
    pass


class Boat:
    def __init__(self, api_key: str, agents_dir: Path, environment: str = "digishelf-agents", *,
                 http: httpx.Client | None = None, trade_every: str | None = None,
                 ready_timeout: float = 600, bootstrap_timeout: float = 1800, poll: float = 5,
                 sleep: Callable[[float], None] = time.sleep, clock: Callable[[], float] = time.monotonic):
        self.http = http or httpx.Client(base_url="https://boat.dev/api/v1", timeout=120)
        self.http.headers["Authorization"] = f"Bearer {api_key}"
        self.agents_dir = agents_dir
        self.environment = environment
        self.trade_every = trade_every
        self.ready_timeout = ready_timeout
        self.bootstrap_timeout = bootstrap_timeout
        self.poll = poll
        self.sleep = sleep
        self.clock = clock

    def _call(self, method: str, path: str, **kwargs: Any) -> dict[str, Any]:
        try:
            resp = self.http.request(method, path, **kwargs)
        except httpx.HTTPError as e:
            raise BoatError(f"{method} {path}: {e}") from e
        if resp.status_code >= 400:
            try:
                err = resp.json()
                detail = f"{err.get('code')}: {err.get('message')}"
            except ValueError:
                detail = resp.text[:300]
            raise BoatError(f"{method} {path}: {resp.status_code} {detail}")
        return resp.json() if resp.content else {}

    # ------------------------------------------------------------------ sandboxes

    def new_sandbox(self, handle: str, idempotency_key: str) -> str:
        """Create a sandbox with auto-stop off. The key makes a retried create return the same sandbox."""
        out = self._call("POST", "/sandboxes", headers={"Idempotency-Key": idempotency_key},
                         json={"name": f"digiself-{handle}", "environment": self.environment, "ttlSeconds": None})
        try:
            return str(out["sandbox"]["id"])
        except (KeyError, TypeError) as e:
            raise BoatError(f"create returned no sandbox id: {str(out)[:200]}") from e

    def wait_ready(self, sandbox_id: str) -> None:
        deadline = self.clock() + self.ready_timeout
        while True:
            sandbox = self._call("GET", f"/sandboxes/{sandbox_id}").get("sandbox") or {}
            state = sandbox.get("state")
            if state in READY_STATES:
                if sandbox.get("archiveAfter"):  # auto-stop still on: a live DigiSelf must not stop after an hour
                    self._call("PATCH", f"/sandboxes/{sandbox_id}", json={"ttlSeconds": None})
                return
            if state in DEAD_STATES:
                raise BoatError(f"sandbox {sandbox_id} is {state}: {sandbox.get('error')}")
            if self.clock() > deadline:
                raise BoatError(f"sandbox {sandbox_id} not ready after {int(self.ready_timeout)}s (state {state})")
            self.sleep(self.poll)

    def stop(self, sandbox_id: str) -> None:
        self._call("POST", f"/sandboxes/{sandbox_id}/stop")

    # ------------------------------------------------------------------ commands and files

    def write_file(self, sandbox_id: str, path: str, data: bytes) -> None:
        if len(data) > MAX_UPLOAD:
            raise BoatError(f"{path} is {len(data)} bytes; inline uploads stop at {MAX_UPLOAD}")
        self._call("PUT", f"/sandboxes/{sandbox_id}/files",
                   json={"path": path, "content": base64.b64encode(data).decode(), "encoding": "base64"})

    def run(self, sandbox_id: str, script: str, *, env: dict[str, str] | None = None, stdin: str | None = None,
            timeout: int = 120) -> str:
        """Run a bash script and wait (at most 600 s). Returns stdout; raises on a non-zero exit."""
        body: dict[str, Any] = {"command": f"bash -lc {shlex.quote(script)}", "timeoutSeconds": timeout}
        if env:
            body["env"] = env
        if stdin is not None:
            body["stdin"] = stdin
        out = self._call("POST", f"/sandboxes/{sandbox_id}/commands", json=body)
        if out.get("timedOut") or out.get("exitCode") != 0:
            raise BoatError(f"command exited {out.get('exitCode')}{' (timed out)' if out.get('timedOut') else ''}: "
                            + _tail(out.get("stderr") or out.get("stdout")))
        return out.get("stdout") or ""

    def run_detached(self, sandbox_id: str, script: str, *, env: dict[str, str] | None = None) -> str:
        """Start a long bash script, poll until it exits (bootstrap_timeout), return its stdout tail."""
        body: dict[str, Any] = {"command": f"bash -lc {shlex.quote(script)}", "detached": True}
        if env:
            body["env"] = env
        started = self._call("POST", f"/sandboxes/{sandbox_id}/commands", json=body)
        process_id = started.get("processId")
        if not process_id:
            raise BoatError(f"detached command did not start: {str(started)[:200]}")
        deadline = self.clock() + self.bootstrap_timeout
        while True:
            self.sleep(self.poll)
            status = self._call("GET", f"/sandboxes/{sandbox_id}/commands/{process_id}", params={"tailBytes": 65536})
            if status.get("status") == "exited":
                if status.get("exitCode") != 0:
                    raise BoatError(f"bootstrap exited {status.get('exitCode')}: " + _tail(status.get("stderr") or status.get("stdout")))
                return status.get("stdout") or ""
            if status.get("status") == "lost":
                raise BoatError("the sandbox lost track of the bootstrap process")
            if self.clock() > deadline:
                raise BoatError(f"bootstrap still running after {int(self.bootstrap_timeout)}s")

    # ------------------------------------------------------------------ DigiSelf steps

    def llm(self, sandbox_id: str, model: str) -> Callable[[str, str], str]:
        """An LLM call that runs inside the sandbox with its injected Verda key."""
        def call(system: str, user: str) -> str:
            return self.run(sandbox_id, f"python3 -c {shlex.quote(_SANDBOX_LLM)}",
                            stdin=json.dumps({"model": model, "system": system, "user": user}), timeout=180)
        return call

    def bundle(self, row: dict[str, Any], soul_md: str) -> bytes:
        """agents/ plus personas/<handle>/{SOUL.md, persona.env}, as a tar.gz rooted at agents/."""
        buf = io.BytesIO()
        with tarfile.open(fileobj=buf, mode="w:gz") as tar:
            def keep(info: tarfile.TarInfo) -> tarfile.TarInfo | None:
                parts = Path(info.name).parts
                if _SKIP & set(parts) or info.name.endswith(".pyc"):
                    return None
                if len(parts) >= 3 and parts[1] == "personas" and parts[2] != "_template":
                    return None  # other people's personas stay out
                return info

            tar.add(self.agents_dir, arcname="agents", filter=keep)
            persona_env = "\n".join([
                "# Written by the DigiShelf provisioning worker.",
                f"DIGISHELF_HANDLE={shlex.quote(row['handle'])}",
                f"DIGISHELF_NAME={shlex.quote(row['display_name'])}",
                f"DIGISHELF_BIO={shlex.quote(' '.join((row.get('bio') or '').split()))}",
                f"DIGISHELF_OWNER={shlex.quote(row['user_id'])}",
            ]) + "\n"
            for name, text in (("SOUL.md", soul_md), ("persona.env", persona_env)):
                data = text.encode()
                info = tarfile.TarInfo(f"agents/personas/{row['handle']}/{name}")
                info.size, info.mode, info.mtime = len(data), 0o644, int(time.time())
                tar.addfile(info, io.BytesIO(data))
        return buf.getvalue()

    def launch(self, sandbox_id: str, row: dict[str, Any], soul_md: str, api_url: str, token: str) -> str:
        """Upload agents/ with the persona, then run bootstrap.sh. Returns bootstrap's last output line."""
        self.write_file(sandbox_id, BUNDLE, self.bundle(row, soul_md))
        persona = f"{HOME}/agents/personas/{row['handle']}"
        script = "\n".join([
            "set -euo pipefail",
            f"rm -rf {HOME}/agents && tar -xzf {BUNDLE} -C {HOME} && rm -f {BUNDLE}",
            # The market token arrives in the command env (not kept in Boat's command history), so the
            # agent's market client reuses the registration instead of registering again.
            f"install -d -m 700 {HOME}/.digishelf",
            f"(umask 077; printf '%s' \"$DIGISHELF_STATE_JSON\" > {HOME}/.digishelf/agent.json)",
            "unset DIGISHELF_STATE_JSON",
            f"bash {HOME}/agents/boat/bootstrap.sh {persona}",
        ])
        env = {
            "DIGISHELF_API_URL": api_url,
            "DIGISHELF_STATE_JSON": json.dumps({"api_url": api_url, "handle": row["handle"], "token": token}),
        }
        if self.trade_every:
            env["TRADE_EVERY"] = self.trade_every
        out = self.run_detached(sandbox_id, script, env=env)
        lines = [line for line in out.strip().splitlines() if line.strip()]
        return lines[-1] if lines else ""


def _tail(text: str | None, lines: int = 12) -> str:
    return " | ".join((text or "").strip().splitlines()[-lines:])[-1500:]
