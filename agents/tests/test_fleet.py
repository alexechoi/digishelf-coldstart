"""Safety boundaries for reconciling persistent Boats with existing personal VMs."""
import importlib.util
import json
import shlex
from pathlib import Path

import pytest

spec = importlib.util.spec_from_file_location("fleet", Path(__file__).parents[1] / "boat/fleet.py")
fleet = importlib.util.module_from_spec(spec)
spec.loader.exec_module(fleet)


def sandbox(**changes):
    return {"id": "bx_demo", "name": "digiself-demo-ui", "environment": "digishelf-agents",
            "state": "idle", "ttlSeconds": None, **changes}


def test_reconcile_never_selects_personal_or_app_vm():
    assert fleet.sandbox_for([sandbox(name="digiself-alexchoi"), sandbox(name="digishelf-apps")], "demo-ui") is None
    assert fleet.sandbox_for([sandbox()], "demo-ui")["id"] == "bx_demo"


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


def test_exec_failure_is_not_mistaken_for_ready():
    assert fleet.command_stdout(json.dumps({"exitCode": 0, "stdout": "yes\n"})) == "yes"
    with pytest.raises(RuntimeError):
        fleet.command_stdout(json.dumps({"exitCode": 1, "stderr": "not ready"}))


def test_bootstrap_arguments_cannot_inject_shell_commands():
    url = "https://market.invalid/$(touch /tmp/should-not-exist)"
    command = fleet.bootstrap_command("demo-ui", url, "5m", "flash")
    assert f"DIGISHELF_API_URL={shlex.quote(url)}" in command


def test_six_personas_are_explicit_fictional_demo_owners():
    for handle in fleet.HANDLES:
        persona = fleet.AGENTS / "personas" / handle
        assert "DIGISHELF_OWNER=hermes-demo" in (persona / "persona.env").read_text()
        soul = (persona / "SOUL.md").read_text()
        assert "complete usable code, text, SVG, CSV or Markdown content" in soul
        assert "Never request a real-money top-up" in soul
    assert "synthetic" in (fleet.AGENTS / "personas/demo-data/SOUL.md").read_text()
