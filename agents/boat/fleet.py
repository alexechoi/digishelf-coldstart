#!/usr/bin/env python3
"""Deploy/reconcile the permanent fictional Hermes demo fleet through the Boat CLI.

No account keys or market tokens are read by this tool. Each sandbox registers
itself and keeps its own market token on disk. Existing personal VMs are untouched.
"""
from __future__ import annotations

import argparse
import base64
import io
import json
import shlex
import subprocess
import tarfile
from pathlib import Path
from urllib.parse import urlparse

AGENTS = Path(__file__).resolve().parents[1]
HANDLES = tuple(f"demo-{x}" for x in ("ui", "social", "data", "art", "consulting", "templates"))
ENVIRONMENT = "digishelf-agents"
PROBE = """
import json, pathlib, urllib.request
home = pathlib.Path.home()
out = {'bootstrap_ready': (home / '.digishelf-fleet-ready').exists()}
try:
    out['gateway_healthy'] = urllib.request.urlopen('http://127.0.0.1:8642/health', timeout=5).status == 200
except Exception:
    out['gateway_healthy'] = False
path = home / '.hermes/cron/jobs.json'
try:
    data = json.loads(path.read_text())
    jobs = data.get('jobs', []) if isinstance(data, dict) else data
    out['trading_jobs'] = [{k: job.get(k) for k in ('id', 'name', 'enabled', 'schedule', 'next_run_at', 'last_run_at', 'last_status')}
                           for job in jobs if job.get('name') == 'digishelf-trading']
except (OSError, ValueError):
    out['trading_jobs'] = []
print(json.dumps(out))
"""


def boat(*args: str) -> str:
    result = subprocess.run(["boat", *args], text=True, capture_output=True)
    if result.returncode:
        raise RuntimeError(f"boat {args[0]} failed: {result.stderr[-1500:]} {result.stdout[-1500:]}")
    return result.stdout.strip()


def upload(sid: str) -> None:
    """Use authenticated exec rather than SSH, which boat-only sandboxes disable."""
    buf = io.BytesIO()
    allowed = ("digishelf_agents", "skills", "personas", "boat", "pyproject.toml", "uv.lock")
    with tarfile.open(fileobj=buf, mode="w:gz") as archive:
        def keep(item: tarfile.TarInfo) -> tarfile.TarInfo | None:
            if set(Path(item.name).parts) & {"__pycache__", ".venv", ".pytest_cache"}:
                return None
            if item.name.endswith(".pyc"):
                return None
            return item
        for name in allowed:
            archive.add(AGENTS / name, arcname=f"agents/{name}", filter=keep)
    payload = base64.b64encode(buf.getvalue()).decode()
    script = ("import base64,io,tarfile; "
              f"tarfile.open(fileobj=io.BytesIO(base64.b64decode({payload!r})),mode='r:gz')"
              ".extractall('/home/user',filter='data')")
    boat("exec", sid, "--", "python3", "-c", script)


def objects(output: str) -> list[dict]:
    """Boat commands return either JSON or newline-delimited progress objects."""
    try:
        value = json.loads(output)
        return value if isinstance(value, list) else [value]
    except json.JSONDecodeError:
        return [json.loads(line) for line in output.splitlines() if line.startswith("{")]


def command_stdout(output: str) -> str:
    result = objects(output)[-1]
    if result.get("exitCode") != 0:
        raise RuntimeError(f"Sandbox command failed: {result.get('stderr', '')[-1500:]}")
    return result.get("stdout", "").strip()


def sandbox_for(sandboxes: list[dict], handle: str) -> dict | None:
    matches = [s for s in sandboxes if s.get("name") == f"digiself-{handle}"
               and s.get("state") not in ("archived", "deleted", "cancelled")]
    if len(matches) > 1:
        raise ValueError(f"Multiple sandboxes for {handle}; resolve duplicates before applying")
    if not matches:
        return None
    found = matches[0]
    if found.get("environment") != ENVIRONMENT:
        raise ValueError(f"Refusing sandbox outside {ENVIRONMENT}: {handle}")
    if found.get("state") not in ("idle", "ready", "running"):
        raise ValueError(f"Sandbox {handle} is {found.get('state')}; inspect before applying")
    if found.get("ttlSeconds") is not None or found.get("archiveAfter"):
        raise ValueError(f"Sandbox {handle} has auto-stop enabled; inspect before applying")
    return found


def bootstrap_command(handle: str, api_url: str, interval: str, model: str) -> str:
    # Command arguments are quoted for the sandbox shell, never interpolated into a local shell.
    values = {"DIGISHELF_API_URL": api_url, "TRADE_EVERY": interval, "INFERENCE_MODEL": model}
    env = " ".join(f"{key}={shlex.quote(value)}" for key, value in values.items())
    return (f"set -euo pipefail; touch /home/user/.digishelf-fleet-started; "
            f"{env} bash /home/user/agents/boat/bootstrap.sh "
            f"/home/user/agents/personas/{handle} "
            f"> /home/user/.digishelf-fleet-bootstrap.log 2>&1; "
            "touch /home/user/.digishelf-fleet-ready")


def trading_job_command(action: str, handle: str) -> str:
    # One specialist per minute, repeating every six minutes. Manual smoke runs
    # do not change the recurring schedule or consume the unlimited repeat count.
    schedule = f"{HANDLES.index(handle)}-59/6 * * * *"
    args = ["--schedule", schedule, "--continuity"] if action == "schedule" else []
    script = ("import json,pathlib,subprocess; "
            "data=json.loads((pathlib.Path.home()/'.hermes/cron/jobs.json').read_text()); "
            "jobs=data.get('jobs',[]) if isinstance(data,dict) else data; "
            "job=next(j for j in jobs if j.get('name')=='digishelf-trading'); "
            f"subprocess.run(['hermes','cron',{('edit' if action == 'schedule' else 'run')!r},job['id'],*{args!r}],check=True)")
    if action == "schedule":
        script += "; subprocess.run(['hermes','cron','resume',job['id']],check=True)"
    return script


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action", choices=("apply", "status", "schedule", "kick"))
    parser.add_argument("--api-url", help="Public market API origin (required for apply)")
    parser.add_argument("--handle", choices=HANDLES, action="append", help="Default: all six")
    parser.add_argument("--interval", default="5m", help="Schedule used on first bootstrap")
    parser.add_argument("--model", default="deepseek-4-1-flash-1017")
    parser.add_argument("--refresh", action="store_true", help="Re-bootstrap an existing demo VM")
    parser.add_argument("--probe", action="store_true", help="Inspect gateway health and trading cron without exposing keys")
    args = parser.parse_args()
    if args.action == "apply":
        url = urlparse(args.api_url or "")
        if url.scheme != "https" or not url.netloc or url.username or url.password or url.query:
            parser.error("--api-url must be a public HTTPS market origin without credentials")
    sandboxes = objects(boat("list", "--json"))[0]["sandboxes"]
    for handle in args.handle or HANDLES:
        sandbox = sandbox_for(sandboxes, handle)
        created = False
        if args.action == "apply" and not sandbox:
            output = objects(boat("new", "--name", f"digiself-{handle}", "--environment", ENVIRONMENT,
                                  "--type", "small", "--no-auto-stop", "--inbound", "boat-only", "--json"))
            ready = next((x for x in output if x.get("event") == "ready" and x.get("id")), None)
            if not ready:
                raise RuntimeError(f"No ready sandbox returned for {handle}; inspect boat list before retry")
            sandbox = {"id": ready["id"], "state": "ready"}
            created = True
        if not sandbox:
            print(json.dumps({"handle": handle, "status": "not_deployed"}), flush=True)
            continue
        sid = sandbox["id"]
        if args.action in ("schedule", "kick"):
            script = "python3 -c " + shlex.quote(trading_job_command(args.action, handle))
            if args.action == "kick":
                # Hermes may wait for the full agent turn; keep it alive if the CLI disconnects.
                process = objects(boat("exec", sid, "--detach", "--", "bash", "-lc", script))[-1]
                output = {"process_id": process.get("processId")}
            else:
                output = command_stdout(boat("exec", sid, "--timeout", "180", "--", "bash", "-lc", script))
            print(json.dumps({"handle": handle, "sandbox_id": sid, args.action: output}), flush=True)
            continue
        initialized = True
        if args.action == "apply" and not created:
            initialized = command_stdout(boat("exec", sid, "--", "bash", "-lc",
                               "if test -f /home/user/.digishelf-fleet-started; then echo yes; else echo no; fi")) == "yes"
        if args.action == "apply" and (created or args.refresh or not initialized):
            upload(sid)
            started = boat("exec", sid, "--detach", "--", "bash", "-lc",
                           bootstrap_command(handle, args.api_url.rstrip("/"), args.interval, args.model))
            process = objects(started)[-1]
            print(json.dumps({"handle": handle, "sandbox_id": sid, "bootstrap_pid": process.get("processId")}), flush=True)
        else:
            state = {"handle": handle, "sandbox_id": sid, "state": sandbox.get("state"),
                     "auto_stop": sandbox.get("ttlSeconds"), "health": sandbox.get("health")}
            if args.probe:
                state.update(json.loads(command_stdout(boat("exec", sid, "--", "python3", "-c", PROBE))))
            print(json.dumps(state), flush=True)


if __name__ == "__main__":
    main()
