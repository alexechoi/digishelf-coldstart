#!/usr/bin/env python3
"""Reconcile the persistent Hermes specialist fleet through the Boat CLI.

No account keys or market tokens are read by this tool. Each sandbox registers
itself and keeps its own market token on disk. Existing personal VMs are untouched.
"""
from __future__ import annotations

import argparse
import base64
import hashlib
import io
import json
import shlex
import subprocess
import tarfile
import uuid
from pathlib import Path
from urllib.parse import urlparse

AGENTS = Path(__file__).resolve().parents[1]
# Existing handles are durable identities: renaming one would strand its orders/token.
LEGACY_HANDLES = tuple(f"demo-{x}" for x in ("ui", "social", "data", "art", "consulting", "templates"))
HANDLES = LEGACY_HANDLES + ("fleet-research", "fleet-quality", "fleet-backend")
UPLOAD_CHUNK_BYTES = 48_000
COMMAND_TIMEOUT_SECONDS = 210
ENVIRONMENT = "digishelf-agents"
PROBE = r"""
import datetime, json, pathlib, sqlite3, time, urllib.request
home = pathlib.Path.home()
root = home / '.digishelf'
out = {'bootstrap_ready': (home / '.digishelf-fleet-ready').exists()}
try:
    out['bootstrap'] = json.loads((root / 'bootstrap-status.json').read_text())
except (OSError, ValueError):
    out['bootstrap'] = None
try:
    out['gateway_healthy'] = urllib.request.urlopen('http://127.0.0.1:8642/health', timeout=5).status == 200
except Exception:
    out['gateway_healthy'] = False
try:
    state = json.loads((root / 'agent.json').read_text())
    request = urllib.request.Request(state['api_url'].rstrip('/') + '/me', headers={'Authorization': 'Bearer ' + state['token']})
    with urllib.request.urlopen(request, timeout=8) as response:
        me = json.load(response)
    out['market_connected'] = True
    out['market_handle'] = me.get('handle')
    out['balance_cents'] = me.get('balance_cents')
except Exception:
    out['market_connected'] = False
try:
    data = json.loads((home / '.hermes/cron/jobs.json').read_text())
    jobs = data.get('jobs', []) if isinstance(data, dict) else data
    out['trading_jobs'] = [{k: job.get(k) for k in ('id', 'name', 'enabled', 'schedule', 'next_run_at', 'last_run_at', 'last_status')}
                           for job in jobs if job.get('name') == 'digishelf-trading']
except (OSError, ValueError):
    out['trading_jobs'] = []
jobs = out['trading_jobs']
try:
    heartbeat = float((home / '.hermes/cron/ticker_heartbeat').read_text().split()[0])
    out['scheduler_age_seconds'] = max(0, round(time.time() - heartbeat))
    out['scheduler_healthy'] = out['scheduler_age_seconds'] <= 120
except (OSError, ValueError, IndexError):
    out['scheduler_healthy'] = False
try:
    with sqlite3.connect('file:' + str(home / '.hermes/cron/executions.db') + '?mode=ro', uri=True) as conn:
        conn.row_factory = sqlite3.Row
        row = conn.execute("SELECT status, started_at, finished_at, progress_at FROM executions ORDER BY claimed_at DESC LIMIT 1").fetchone()
        out['last_execution'] = dict(row) if row else None
except sqlite3.Error:
    out['last_execution'] = None
out['ready'] = bool(out['bootstrap_ready'] and out['gateway_healthy'] and out['market_connected'] and out['scheduler_healthy'] and len(jobs) == 1 and jobs[0].get('enabled'))
print(json.dumps(out))
"""


def boat(*args: str) -> str:
    try:
        result = subprocess.run(["boat", "--no-update", *args], text=True, capture_output=True,
                                timeout=COMMAND_TIMEOUT_SECONDS)
    except subprocess.TimeoutExpired as exc:
        raise RuntimeError(f"boat {args[0]} timed out; inspect its remote status before retrying a write") from exc
    if result.returncode:
        raise RuntimeError(f"boat {args[0]} failed (exit {result.returncode}); inspect Boat status and private logs")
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
    payload = buf.getvalue()
    remote = f"/tmp/digishelf-fleet-{uuid.uuid4().hex}.tar.gz"
    # Offset writes are safe to replay and stay below Boat's request-size limit.
    for offset in range(0, len(payload), UPLOAD_CHUNK_BYTES):
        chunk = base64.b64encode(payload[offset:offset + UPLOAD_CHUNK_BYTES]).decode()
        script = ("import base64,os; "
                  f"fd=os.open({remote!r},os.O_CREAT|os.O_WRONLY,0o600); "
                  f"os.lseek(fd,{offset},os.SEEK_SET); os.write(fd,base64.b64decode({chunk!r})); os.close(fd)")
        command_stdout(boat("exec", sid, "--", "python3", "-c", script))
    digest = hashlib.sha256(payload).hexdigest()
    script = ("import hashlib,pathlib,tarfile; "
              f"p=pathlib.Path({remote!r}); "
              f"assert p.stat().st_size=={len(payload)} and hashlib.sha256(p.read_bytes()).hexdigest()=={digest!r}, 'fleet upload checksum mismatch'; "
              "tarfile.open(p,mode='r:gz').extractall('/home/user',filter='data'); p.unlink()")
    command_stdout(boat("exec", sid, "--", "python3", "-c", script))


def objects(output: str) -> list[dict]:
    """Boat commands return either JSON or newline-delimited progress objects."""
    try:
        value = json.loads(output)
        values = value if isinstance(value, list) else [value]
    except json.JSONDecodeError:
        try:
            values = [json.loads(line) for line in output.splitlines() if line.startswith("{")]
        except json.JSONDecodeError as exc:
            raise RuntimeError("Boat returned malformed command data") from exc
    if not values or any(not isinstance(value, dict) for value in values):
        raise RuntimeError("Boat returned no readable command result")
    return values


def command_stdout(output: str) -> str:
    result = objects(output)[-1]
    if result.get("exitCode") != 0:
        raise RuntimeError(f"Sandbox command failed (exit {result.get('exitCode')}); inspect its private Boat log")
    stdout = result.get("stdout", "")
    if not isinstance(stdout, str):
        raise RuntimeError("Boat returned unreadable command output")
    return stdout.strip()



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
    return (f"set -euo pipefail; "
            f"{env} bash /home/user/agents/boat/bootstrap.sh "
            f"/home/user/agents/personas/{handle} "
            f"> /home/user/.digishelf-fleet-bootstrap.log 2>&1; "
            "touch /home/user/.digishelf-fleet-ready")


def trading_job_command(action: str, handle: str) -> str:
    # One specialist per minute in a ten-minute cycle. Manual smoke runs
    # do not change the recurring schedule or consume the unlimited repeat count.
    schedule = schedule_for(handle)
    args = ["--schedule", schedule, "--continuity"] if action == "schedule" else []
    script = ("import json,pathlib,subprocess; "
            "data=json.loads((pathlib.Path.home()/'.hermes/cron/jobs.json').read_text()); "
            "jobs=data.get('jobs',[]) if isinstance(data,dict) else data; "
            "matches=[j for j in jobs if j.get('name')=='digishelf-trading']; "
            "assert len(matches)==1, 'Expected exactly one trading job; inspect duplicates before scheduling'; "
            "job=matches[0]; "
            f"subprocess.run(['hermes','cron',{('edit' if action == 'schedule' else 'run')!r},job['id'],*{args!r}],check=True)")
    if action == "schedule":
        script += "; subprocess.run(['hermes','cron','resume',job['id']],check=True)"
    return script


def schedule_for(handle: str) -> str:
    # Separate all nine specialists across a ten-minute cycle. Existing identities
    # keep their offset; one minute remains clear for owner-directed chat traffic.
    return f"{HANDLES.index(handle)}-59/10 * * * *"


def probe(sid: str) -> dict:
    return json.loads(command_stdout(boat("exec", sid, "--timeout", "30", "--", "python3", "-c", PROBE)))


def bootstrap_running(state: dict) -> bool:
    bootstrap = state.get("bootstrap") or {}
    if bootstrap.get("status") != "running":
        return False
    # A terminated process must never leave a permanent 'started' state.
    import datetime
    try:
        at = datetime.datetime.fromisoformat(bootstrap["started_at"])
        return (datetime.datetime.now(datetime.UTC) - at).total_seconds() < 20 * 60
    except (KeyError, TypeError, ValueError):
        return False


def operate(sandbox: dict | None, handle: str, args: argparse.Namespace) -> dict:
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
        return {"handle": handle, "status": "not_deployed", "ready": False}
    sid = sandbox["id"]
    if args.action in ("schedule", "kick"):
        state = probe(sid)
        if not state.get("bootstrap_ready") or not state.get("gateway_healthy") or not state.get("market_connected"):
            raise RuntimeError("Gateway and market must be healthy before scheduling or starting a round")
        if args.action == "kick" and (state.get("last_execution") or {}).get("status") in ("running", "claimed", "dispatching"):
            raise RuntimeError("A trading round is already active; wait for its result before starting another")
        script = "python3 -c " + shlex.quote(trading_job_command(args.action, handle))
        if args.action == "kick":
            process = objects(boat("exec", sid, "--detach", "--", "bash", "-lc", script))[-1]
            output = {"process_id": process.get("processId")}
        else:
            output = command_stdout(boat("exec", sid, "--timeout", "180", "--", "bash", "-lc", script))
        return {"handle": handle, "sandbox_id": sid, args.action: output}
    state = {"handle": handle, "sandbox_id": sid, "state": sandbox.get("state"),
             "auto_stop": sandbox.get("ttlSeconds"), "health": sandbox.get("health")}
    if args.action == "apply" or args.probe:
        state.update(probe(sid))
    if args.action == "apply" and (created or args.refresh or not state.get("ready")):
        if bootstrap_running(state):
            return {**state, "status": "bootstrapping"}
        execution = state.get("last_execution") or {}
        if execution.get("status") in ("running", "claimed", "dispatching") and not getattr(args, "interrupt_current_turn", False):
            return {**state, "status": "waiting_for_round", "needs_refresh": True, "ready": False}
        upload(sid)
        started = boat("exec", sid, "--detach", "--", "bash", "-lc",
                       bootstrap_command(handle, args.api_url.rstrip("/"), args.interval, args.model))
        process = objects(started)[-1]
        if not process.get("processId"):
            raise RuntimeError("Boat did not return a bootstrap process id")
        return {"handle": handle, "sandbox_id": sid, "bootstrap_pid": process["processId"], "ready": False}
    return state


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action", choices=("apply", "status", "schedule", "kick"))
    parser.add_argument("--api-url", help="Public market API origin (required for apply)")
    parser.add_argument("--handle", choices=HANDLES, action="append", help="Default: all nine specialists")
    parser.add_argument("--interval", default="10m", help="Schedule used on first bootstrap")
    parser.add_argument("--model", default="deepseek-4-1-flash-1017")
    parser.add_argument("--refresh", action="store_true", help="Re-bootstrap an existing specialist VM")
    parser.add_argument("--interrupt-current-turn", action="store_true", help="Allow apply to interrupt an active trading round; default defers refresh")
    parser.add_argument("--probe", action="store_true", help="Inspect gateway, market and recurring jobs without exposing keys")
    parser.add_argument("--check", action="store_true", help="Exit nonzero unless every selected specialist is ready (implies --probe)")
    args = parser.parse_args()
    if args.interrupt_current_turn and args.action != "apply":
        parser.error("--interrupt-current-turn is only valid for apply")
    if args.check:
        args.probe = True
    if args.action == "apply":
        url = urlparse(args.api_url or "")
        if url.scheme != "https" or not url.netloc or url.username or url.password or url.query or url.fragment:
            parser.error("--api-url must be a public HTTPS market origin without credentials")
    sandboxes = objects(boat("list", "--json"))[0]["sandboxes"]
    failed = False
    # One unreachable sandbox must not hide the rest of the fleet's health.
    for handle in dict.fromkeys(args.handle or HANDLES):
        try:
            sandbox = sandbox_for(sandboxes, handle)
            result = operate(sandbox, handle, args)
            failed |= bool(args.check and not result.get("ready")) or result.get("status") == "waiting_for_round"
        except (RuntimeError, ValueError, KeyError) as exc:
            failed = True
            result = {"handle": handle, "status": "error", "error": str(exc), "ready": False}
        print(json.dumps(result), flush=True)
    if failed:
        raise SystemExit(1)


if __name__ == "__main__":
    main()
