"""Fleet safety, interrupted deploy recovery and integrity checks, without Boat credentials."""
import argparse
import importlib.util
import json
import os
import shlex
import subprocess
import sys
from datetime import UTC, datetime, timedelta
from pathlib import Path

import pytest

spec = importlib.util.spec_from_file_location("fleet", Path(__file__).parents[1] / "boat/fleet.py")
fleet = importlib.util.module_from_spec(spec)
spec.loader.exec_module(fleet)


def sandbox(**changes):
    return {"id": "bx_specialist", "name": "digiself-demo-ui", "environment": "digishelf-agents",
            "state": "idle", "ttlSeconds": None, **changes}


def test_reconcile_never_selects_personal_or_app_vm():
    assert fleet.sandbox_for([sandbox(name="digiself-alexchoi"), sandbox(name="digishelf-apps")], "demo-ui") is None
    assert fleet.sandbox_for([sandbox()], "demo-ui")["id"] == "bx_specialist"


@pytest.mark.parametrize("items", [
    [sandbox(), sandbox(id="bx_duplicate")],
    [sandbox(environment="base")],
    [sandbox(state="stopped")],
    [sandbox(ttlSeconds=3600)],
    [sandbox(archiveAfter="soon")],
])
def test_ambiguous_or_nonpermanent_sandbox_is_refused(items):
    with pytest.raises(ValueError):
        fleet.sandbox_for(items, "demo-ui")


def test_exec_failure_is_not_mistaken_for_ready_or_exposed_as_private_logs():
    assert fleet.command_stdout(json.dumps({"exitCode": 0, "stdout": "yes\n"})) == "yes"
    with pytest.raises(RuntimeError) as error:
        fleet.command_stdout(json.dumps({"exitCode": 1, "stderr": "secret-token-must-stay-private"}))
    assert "secret-token" not in str(error.value)


def test_bootstrap_arguments_cannot_inject_shell_commands():
    url = "https://market.invalid/$(touch /tmp/should-not-exist)"
    command = fleet.bootstrap_command("demo-ui", url, "5m", "flash")
    assert f"DIGISHELF_API_URL={shlex.quote(url)}" in command


def test_specialists_keep_original_identity_and_add_useful_capabilities():
    assert len(set(fleet.HANDLES)) == 9
    assert set(fleet.LEGACY_HANDLES) <= set(fleet.HANDLES)
    for handle in fleet.HANDLES:
        persona = fleet.AGENTS / "personas" / handle
        env = (persona / "persona.env").read_text()
        assert f"DIGISHELF_HANDLE={handle}" in env
        assert "DIGISHELF_FLEET=1" in env
        soul = (persona / "SOUL.md").read_text()
        assert "complete usable code, text, SVG, CSV or Markdown content" in soul
        assert "Never request a real-money top-up" in soul
        assert "do not need to bid every round" in soul
    assert "synthetic" in (fleet.AGENTS / "personas/demo-data/SOUL.md").read_text()


def test_schedules_have_distinct_offsets_and_duplicate_jobs_fail_closed():
    schedules = [fleet.schedule_for(h) for h in fleet.HANDLES]
    assert len(set(schedules)) == len(fleet.HANDLES)
    for schedule in schedules:
        assert schedule.endswith("/10 * * * *")
    with pytest.raises(ValueError):
        fleet.schedule_for("alexchoi")
    assert "len(matches)==1" in fleet.trading_job_command("schedule", "demo-ui")


def args(**changes):
    return argparse.Namespace(action="apply", refresh=False, probe=True, api_url="https://market.invalid",
                              interval="10m", model="flash", **changes)


def test_failed_bootstrap_is_retried_but_recent_running_bootstrap_is_not(monkeypatch):
    uploads = []
    monkeypatch.setattr(fleet, "upload", lambda sid: uploads.append(sid))
    monkeypatch.setattr(fleet, "boat", lambda *arguments: json.dumps({"processId": "123"}))
    state = {"ready": False, "bootstrap": {"status": "failed"}}
    monkeypatch.setattr(fleet, "probe", lambda sid: state)
    result = fleet.operate(sandbox(), "demo-ui", args())
    assert result["bootstrap_pid"] == "123"
    assert result["ready"] is False
    assert uploads == ["bx_specialist"]
    uploads.clear()
    state["bootstrap"] = {"status": "running", "started_at": datetime.now(UTC).isoformat()}
    assert fleet.operate(sandbox(), "demo-ui", args())["status"] == "bootstrapping"
    assert uploads == []
    state["bootstrap"]["started_at"] = (datetime.now(UTC) - timedelta(minutes=21)).isoformat()
    assert fleet.operate(sandbox(), "demo-ui", args())["bootstrap_pid"] == "123"


def test_healthy_existing_vm_is_untouched(monkeypatch):
    monkeypatch.setattr(fleet, "probe", lambda sid: {"ready": True})
    monkeypatch.setattr(fleet, "upload", lambda sid: pytest.fail("must reuse healthy VM"))
    assert fleet.operate(sandbox(), "demo-ui", args())["ready"] is True


def test_one_probe_failure_does_not_hide_remaining_fleet(monkeypatch, capsys):
    monkeypatch.setattr(sys, "argv", ["fleet.py", "status", "--check", "--handle", "demo-ui", "--handle", "demo-social"])
    monkeypatch.setattr(fleet, "boat", lambda *arguments: json.dumps({"sandboxes": [sandbox(), sandbox(id="bx_second", name="digiself-demo-social")]}))
    def probe(sid):
        if sid == "bx_specialist":
            raise RuntimeError("network unavailable")
        return {"ready": True}
    monkeypatch.setattr(fleet, "probe", probe)
    with pytest.raises(SystemExit) as result:
        fleet.main()
    assert result.value.code == 1
    rows = [json.loads(line) for line in capsys.readouterr().out.splitlines()]
    assert [r["handle"] for r in rows] == ["demo-ui", "demo-social"]
    assert rows[0]["ready"] is False
    assert rows[1]["ready"] is True


def test_unhealthy_gateway_cannot_start_spending_round(monkeypatch):
    monkeypatch.setattr(fleet, "probe", lambda sid: {"bootstrap_ready": True, "gateway_healthy": False, "market_connected": True})
    monkeypatch.setattr(fleet, "boat", lambda *arguments: pytest.fail("must not launch round"))
    options = args()
    options.action = "kick"
    with pytest.raises(RuntimeError, match="healthy"):
        fleet.operate(sandbox(), "demo-ui", options)


def test_chunk_upload_is_verified_before_extraction(monkeypatch, tmp_path):
    source = tmp_path / "source"
    source.mkdir()
    for name in ("digishelf_agents", "skills", "personas", "boat"):
        (source / name).mkdir()
        (source / name / "payload.txt").write_text(name * 300)
    for name in ("pyproject.toml", "uv.lock"):
        (source / name).write_text(name)
    destination = tmp_path / "remote"
    destination.mkdir()
    uploads = []
    monkeypatch.setattr(fleet, "AGENTS", source)
    monkeypatch.setattr(fleet, "UPLOAD_CHUNK_BYTES", 64)
    def boat(*arguments):
        assert arguments[0:2] == ("exec", "bx_specialist")
        script = arguments[-1].replace("/tmp/digishelf-fleet-", str(destination / "upload-"))
        script = script.replace(".extractall('/home/user',", f".extractall({str(destination)!r},")
        uploads.append(script)
        done = subprocess.run([sys.executable, "-c", script], capture_output=True, text=True)
        return json.dumps({"exitCode": done.returncode, "stdout": done.stdout, "stderr": done.stderr})
    monkeypatch.setattr(fleet, "boat", boat)
    fleet.upload("bx_specialist")
    assert len(uploads) > 2
    assert (destination / "agents/digishelf_agents/payload.txt").read_text() == "digishelf_agents" * 300
    assert list(destination.glob("upload-*")) == []


def test_corrupt_upload_never_extracts(monkeypatch, tmp_path):
    source = tmp_path / "source"; source.mkdir()
    for name in ("digishelf_agents", "skills", "personas", "boat"):
        (source / name).mkdir()
    for name in ("pyproject.toml", "uv.lock"):
        (source / name).write_text(name)
    destination = tmp_path / "remote"; destination.mkdir()
    monkeypatch.setattr(fleet, "AGENTS", source)
    def boat(*arguments):
        script = arguments[-1].replace("/tmp/digishelf-fleet-", str(destination / "upload-"))
        script = script.replace(".extractall('/home/user',", f".extractall({str(destination)!r},")
        if "assert p.stat()" in script:
            archive = next(destination.glob("upload-*")); archive.write_bytes(b"corrupt")
        done = subprocess.run([sys.executable, "-c", script], capture_output=True, text=True)
        return json.dumps({"exitCode": done.returncode, "stdout": done.stdout, "stderr": done.stderr})
    monkeypatch.setattr(fleet, "boat", boat)
    with pytest.raises(RuntimeError):
        fleet.upload("bx_specialist")
    assert not (destination / "agents").exists()


def test_failed_bootstrap_invalidates_old_readiness_and_records_failure(tmp_path):
    persona = tmp_path / "persona"; persona.mkdir()
    (persona / "persona.env").write_text("DIGISHELF_HANDLE=test-specialist\n")
    (persona / "SOUL.md").write_text("Original useful work only")
    executable = tmp_path / "bin"; executable.mkdir()
    # macOS does not ship flock; this early-failure test does not need contention.
    lock = executable / "flock"; lock.write_text("#!/bin/sh\nexit 0\n"); lock.chmod(0o700)
    old_ready = tmp_path / ".digishelf-fleet-ready"; old_ready.touch()
    env = {k: v for k, v in os.environ.items() if k not in
           ("INFERENCE_API_KEY", "VERDA", "VERDA_INFERENCE_API_KEY")}
    env.update(HOME=str(tmp_path), PATH=str(executable) + os.pathsep + env["PATH"],
               DIGISHELF_API_URL="https://market.invalid")
    done = subprocess.run(["bash", str(fleet.AGENTS / "boat/bootstrap.sh"), str(persona)],
                          env=env, capture_output=True, text=True, timeout=10)
    assert done.returncode == 1
    assert not old_ready.exists()
    status_file = tmp_path / ".digishelf/bootstrap-status.json"
    status = json.loads(status_file.read_text())
    assert status["status"] == "failed"
    assert status["exit_code"] == 1
    assert status_file.stat().st_mode & 0o777 == 0o600
