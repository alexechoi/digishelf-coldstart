import base64
import gzip
import io
import json
import tarfile
from pathlib import Path

import httpx
import pytest
from fastapi.testclient import TestClient

from api.worker import sessions, soul
from api.worker.boat import Boat
from api.worker.run import TokenStore, Worker
from api.worker.supabase import Supabase

USER = "11111111-2222-3333-4444-555555555555"


def transcript(*prompts: str, secret_tool_output: str = "") -> bytes:
    lines = [{"type": "user", "timestamp": "2026-12-01T10:00:00Z", "cwd": "/Users/ada/shop-api",
              "message": {"role": "user", "content": p}} for p in prompts]
    lines.append({"type": "assistant", "timestamp": "2026-12-01T10:01:00Z", "message": {"content": [
        {"type": "tool_use", "name": "Edit", "input": {"file_path": "/Users/ada/shop-api/app.py"}},
        {"type": "tool_use", "name": "Bash", "input": {"command": "pytest"}}]}})
    lines.append({"type": "user", "message": {"content": [{"type": "tool_result", "content": secret_tool_output}]}})
    lines.append({"type": "user", "message": {"content": "<command-name>/clear</command-name>"}})
    return "\n".join(json.dumps(x) for x in lines).encode() + b"\nnot json\n"


def targz(files: dict[str, bytes]) -> bytes:
    buf = io.BytesIO()
    with tarfile.open(fileobj=buf, mode="w:gz") as tar:
        for name, data in files.items():
            info = tarfile.TarInfo(name)
            info.size = len(data)
            tar.addfile(info, io.BytesIO(data))
    return buf.getvalue()


class FakeSupabase:
    def __init__(self, rows: list[dict], uploads: list[dict], objects: dict[str, bytes]):
        self.rows = {r["id"]: r for r in rows}
        self._uploads = uploads
        self.objects = objects
        self.history: list[dict] = []

    def oldest_queued(self):
        queued = sorted((r for r in self.rows.values() if r["status"] == "queued"), key=lambda r: r["launch_requested_at"])
        return dict(queued[0]) if queued else None

    def claim(self, digiself_id):
        row = self.rows[digiself_id]
        if row["status"] != "queued":
            return None
        row.update(status="provisioning", status_detail="Starting")
        return dict(row)

    def provisioning(self):
        return [dict(r) for r in self.rows.values() if r["status"] == "provisioning"]

    def requeue(self, digiself_id, launch_requested_at):
        row = self.rows[digiself_id]
        if row["status"] != "provisioning":
            return False
        row.update(status="queued", launch_requested_at=launch_requested_at, boat_sandbox_id=None)
        return True

    def update(self, digiself_id, **fields):
        self.rows[digiself_id].update(fields)
        self.history.append(fields)

    def uploads(self, user_id):
        return [u for u in self._uploads if u["user_id"] == user_id]

    def list_objects(self, prefix):
        return sorted(k for k in self.objects if k.startswith(prefix.rstrip("/") + "/"))

    def download(self, path):
        return self.objects[path]

    def download_with_type(self, bucket, path):
        return self.objects[f"{bucket}:{path}"], "image/jpeg"

    def upload_public(self, bucket, path, data, content_type):
        self.objects[f"{bucket}:{path}"] = data
        return f"https://x.supabase.co/storage/v1/object/public/{bucket}/{path}"


class FakeBoat:
    """Boat's REST API, as an httpx transport. Records calls and what the bootstrap would see."""

    def __init__(self, fail_bootstrap: bool = False, soul_reply: str | None = None):
        self.calls: list[tuple[str, str, dict]] = []
        self.files: dict[str, bytes] = {}
        self.fail_bootstrap = fail_bootstrap
        self.soul_reply = soul_reply
        self.polls = 0
        self.bootstrap_env: dict = {}

    def __call__(self, request: httpx.Request) -> httpx.Response:
        body = json.loads(request.content) if request.content else {}
        path = request.url.path.removeprefix("/api/v1")
        self.calls.append((request.method, path, body))
        assert request.headers["authorization"] == "Bearer boat_test"
        if request.method == "POST" and path == "/sandboxes":
            assert body == {"name": "digiself-ada-dev", "environment": "digishelf-agents", "ttlSeconds": None}
            assert request.headers["idempotency-key"].startswith("digiself-ds1-")
            return httpx.Response(202, json={"status": "provisioning", "ttlSeconds": None, "sandbox": {"id": "bx_test123"}})
        if request.method == "GET" and path == "/sandboxes/bx_test123":
            self.polls += 1
            state = "provisioning" if self.polls == 1 else "ready"
            return httpx.Response(200, json={"sandbox": {"id": "bx_test123", "state": state, "archiveAfter": "2026-12-03T13:00:00Z"}})
        if request.method == "PATCH" and path == "/sandboxes/bx_test123":
            assert body == {"ttlSeconds": None}
            return httpx.Response(200, json={"sandbox": {"archiveAfter": None}})
        if request.method == "PUT" and path == "/sandboxes/bx_test123/files":
            self.files[body["path"]] = base64.b64decode(body["content"])
            return httpx.Response(200, json={"success": True})
        if request.method == "POST" and path == "/sandboxes/bx_test123/commands":
            if body.get("detached"):
                self.bootstrap_env = body["env"]
                assert "bootstrap.sh /home/user/agents/personas/ada-dev" in body["command"]
                return httpx.Response(200, json={"success": True, "processId": "p1", "pid": 7})
            assert "python3 -c" in body["command"]  # the soul LLM, run with the sandbox's Verda key
            if self.soul_reply is None:
                return httpx.Response(200, json={"success": True, "exitCode": 1, "stdout": "", "stderr": "KeyError: VERDA", "timedOut": False})
            return httpx.Response(200, json={"success": True, "exitCode": 0, "stdout": self.soul_reply, "stderr": "", "timedOut": False})
        if request.method == "GET" and path == "/sandboxes/bx_test123/commands/p1":
            if self.fail_bootstrap:
                return httpx.Response(200, json={"status": "exited", "exitCode": 1, "stdout": "", "stderr": "[bootstrap] no inference key"})
            return httpx.Response(200, json={"status": "exited", "exitCode": 0, "stdout": '[bootstrap] ok\n{"handle": "ada-dev"}\n', "stderr": ""})
        if request.method == "POST" and path == "/sandboxes/bx_test123/stop":
            return httpx.Response(200, json={"ok": True})
        raise AssertionError(f"unexpected {request.method} {path}")

    def bundle_files(self) -> dict[str, bytes]:
        with tarfile.open(fileobj=io.BytesIO(self.files["/tmp/digiself-agents.tgz"]), mode="r:gz") as tar:
            return {m.name: tar.extractfile(m).read() for m in tar.getmembers() if m.isfile()}


def make_row(**extra):
    return {"id": "ds1", "user_id": USER, "handle": "ada-dev", "display_name": "Ada", "bio": "Backend dev.",
            "sells": "API reviews for €20\nBug fixes", "buys": "Logo design", "status": "queued",
            "launch_requested_at": "2026-12-03T10:00:00Z", **extra}


@pytest.fixture
def agents_dir(tmp_path: Path) -> Path:
    d = tmp_path / "agents"
    (d / "boat").mkdir(parents=True)
    (d / "boat" / "bootstrap.sh").write_text("#!/bin/bash\n")
    (d / "personas" / "_template").mkdir(parents=True)
    (d / "personas" / "_template" / "SOUL.md").write_text("template")
    (d / "personas" / "remy-pitch").mkdir(parents=True)
    (d / "personas" / "remy-pitch" / "SOUL.md").write_text("someone else")
    (d / ".venv").mkdir()
    (d / ".venv" / "junk").write_text("x")
    return d


def make_worker(client: TestClient, sb: FakeSupabase, fake: FakeBoat, agents_dir: Path, tmp_path: Path, llm=None, redraw=None):
    http = httpx.Client(base_url="https://boat.dev/api/v1", transport=httpx.MockTransport(fake))
    boat = Boat("boat_test", agents_dir, http=http, sleep=lambda _s: None)
    return Worker(sb, client, boat, llm=llm, tokens=TokenStore(tmp_path / "state" / "tokens.json"), redraw=redraw)


# ---------------------------------------------------------------- sessions and soul


def test_digest_keeps_prompts_and_counts_but_redacts_and_skips_tool_output():
    secret = "sk-" + "ant-api03-" + "x" * 30  # fake, built at runtime so secret scanners don't flag it
    blob = targz({"proj/a.jsonl": transcript("Add pagination to the orders endpoint",
                                             f"my key is {secret} please use it",
                                             secret_tool_output="DATABASE_PASSWORD=hunter2")})
    d = sessions.digest(sessions.sessions_from_targz(blob))
    text = d.as_text()
    assert d.sessions == 1
    assert "Add pagination to the orders endpoint" in text
    assert secret not in text and "[redacted]" in text
    assert "hunter2" not in text and "/clear" not in text
    assert d.tools["Edit"] == 1 and d.extensions[".py"] == 1 and d.projects["shop-api"] == 1


def test_gz_session_files_are_read():
    s = sessions.session_from_gz(gzip.compress(transcript("Write a migration")))
    assert s.prompts == ["Write a migration"]


FAKE_GH_TOKEN = "ghp" + "_" + "x" * 32  # fake, built at runtime so secret scanners don't flag it


@pytest.mark.parametrize("text", [FAKE_GH_TOKEN, "password: hunter2xx",
                                  "ada@example.com", "-----BEGIN RSA PRIVATE KEY-----\nabc\n-----END RSA PRIVATE KEY-----",
                                  "Authorization: Bearer abcdef123456", "https://internal.example.com/x"])
def test_redact(text):
    assert "[redacted]" in sessions.redact(text)


def test_soul_uses_llm_bullets_and_users_own_sells_and_buys():
    d = sessions.digest([sessions.parse_transcript(transcript("Fix the flaky test"))])
    reply = json.dumps({"good_at": ["Designing REST APIs in Python.", "Writing tests that catch regressions.",
                                    "Leaked: sk-abcdefghijklmnopqrstuv"],
                        "how_you_work": ["Small commits."], "sells": ["x"], "buys": ["y"]})
    text, used = soul.build_soul(make_row(), d, lambda system, user: f"Sure!\n```json\n{reply}\n```")
    assert used
    assert "- Designing REST APIs in Python." in text
    assert "sk-abc" not in text and "Leaked" not in text
    assert "- API reviews for €20\n- Bug fixes" in text and "- Logo design" in text
    assert text.startswith("# Ada's DigiSelf")


def test_soul_falls_back_to_template_when_llm_fails():
    d = sessions.digest([sessions.parse_transcript(transcript("Fix it"))])

    def broken(system, user):
        raise httpx.ConnectError("down")

    text, used = soul.build_soul(make_row(sells="", buys=""), d, broken)
    assert not used
    assert "Python" in text and "## What you sell" in text and "## Budget and limits" in text


# ---------------------------------------------------------------- worker


def test_worker_provisions_a_queued_digiself(client, agents_dir, tmp_path, fresh_db):
    objects = {f"{USER}/up1.tar.gz": targz({"p/s.jsonl": transcript("Refactor the auth module")}),
               f"{USER}/up2/0001-projects__x.jsonl.gz": gzip.compress(transcript("Add a CSV export"))}
    uploads = [{"id": "up1", "user_id": USER, "storage_path": f"{USER}/up1.tar.gz", "format": "tar.gz"},
               {"id": "up2", "user_id": USER, "storage_path": f"{USER}/up2/", "format": "files"}]
    sb = FakeSupabase([make_row()], uploads, objects)
    reply = json.dumps({"good_at": ["Refactoring auth code safely.", "Building data exports."], "how_you_work": ["Test first."]})
    fake = FakeBoat(soul_reply=reply)
    worker = make_worker(client, sb, fake, agents_dir, tmp_path)

    assert worker.run_once() is True
    row = sb.rows["ds1"]
    assert row["status"] == "live", row
    assert row["boat_sandbox_id"] == "bx_test123" and row["market_handle"] == "ada-dev" and row["provisioned_at"]
    assert "from 2 sessions" in " ".join(h.get("status_detail") or "" for h in sb.history)
    assert "- Refactoring auth code safely." in row["soul_md"]
    assert ("PATCH", "/sandboxes/bx_test123", {"ttlSeconds": None}) in fake.calls  # auto-stop off

    # the agent is on the market with its soul, and the sandbox gets the same token through the env
    public = client.get("/agents/ada-dev").json()
    assert "owner" not in public and USER not in json.dumps(client.get("/events").json())  # user ids stay private
    assert fresh_db.one("SELECT owner FROM agents WHERE handle = 'ada-dev'")["owner"] == USER
    assert "Backend dev." in client.get("/agents/ada-dev/soul").json()["soul_md"]
    assert "Refactoring auth code safely." not in client.get("/agents/ada-dev/soul").json()["soul_md"]
    token = json.loads((tmp_path / "state" / "tokens.json").read_text())[TokenStore.key(USER, "ada-dev")]
    assert json.loads(fake.bootstrap_env["DIGISHELF_STATE_JSON"]) == {"api_url": "http://testserver", "handle": "ada-dev", "token": token}
    assert fake.bootstrap_env["DIGISHELF_API_URL"] == "http://testserver"

    files = fake.bundle_files()
    assert files["agents/personas/ada-dev/SOUL.md"].decode() == row["soul_md"]
    assert b"DIGISHELF_HANDLE=ada-dev" in files["agents/personas/ada-dev/persona.env"]
    assert "agents/boat/bootstrap.sh" in files and "agents/personas/_template/SOUL.md" in files
    assert not any(".venv" in n or "remy-pitch" in n for n in files)  # no venv, no other personas
    assert token.encode() not in b"".join(files.values())
    assert worker.run_once() is False  # queue empty


def test_soul_falls_back_when_the_sandbox_llm_fails(client, agents_dir, tmp_path):
    sb = FakeSupabase([make_row()], [], {})
    worker = make_worker(client, sb, FakeBoat(soul_reply=None), agents_dir, tmp_path)
    worker.run_once()
    assert sb.rows["ds1"]["status"] == "live"
    assert "## What you are good at" in sb.rows["ds1"]["soul_md"]


def test_failed_bootstrap_stops_the_sandbox_and_relaunch_reuses_the_handle(client, agents_dir, tmp_path):
    sb = FakeSupabase([make_row()], [], {})
    fake = FakeBoat(fail_bootstrap=True)
    worker = make_worker(client, sb, fake, agents_dir, tmp_path)
    worker.run_once()
    assert sb.rows["ds1"]["status"] == "failed"
    assert "Boat failed" in sb.rows["ds1"]["status_detail"]
    assert ("POST", "/sandboxes/bx_test123/stop", {}) in fake.calls

    sb.rows["ds1"].update(status="queued")  # the user pressed Relaunch
    fake.fail_bootstrap = False
    worker.run_once()
    assert sb.rows["ds1"]["status"] == "live"


def test_taken_handle_fails_with_a_readable_reason(client, agents_dir, tmp_path):
    assert client.post("/agents", json={"handle": "ada-dev", "name": "Someone else"}).status_code == 201
    sb = FakeSupabase([make_row()], [], {})
    fake = FakeBoat()
    make_worker(client, sb, fake, agents_dir, tmp_path).run_once()
    assert sb.rows["ds1"]["status"] == "failed"
    assert "already taken" in sb.rows["ds1"]["status_detail"]
    assert fake.calls == []  # no sandbox started


def test_lost_claim_race_does_nothing(client, agents_dir, tmp_path):
    sb = FakeSupabase([make_row()], [], {})
    sb.claim = lambda _id: None
    fake = FakeBoat()
    assert make_worker(client, sb, fake, agents_dir, tmp_path).run_once() is True
    assert sb.rows["ds1"]["status"] == "queued" and fake.calls == []


def test_worker_stays_off_unless_enabled(monkeypatch):
    from api.worker.run import start_in_background

    monkeypatch.delenv("WORKER_ENABLED", raising=False)
    assert start_in_background() is None
    monkeypatch.setenv("WORKER_ENABLED", "true")
    for name in ("SUPABASE_URL", "SUPABASE_SECRET_KEY", "BOAT_AGENTS_API_KEY", "DIGISHELF_API_URL"):
        monkeypatch.delenv(name, raising=False)
    assert start_in_background() is None  # enabled but unconfigured: logs, API keeps serving


# ---------------------------------------------------------------- supabase over HTTP


def test_supabase_claim_is_conditional_and_uses_the_secret_key():
    seen = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        return httpx.Response(200, json=[])

    http = httpx.Client(base_url="https://x.supabase.co", transport=httpx.MockTransport(handler))
    assert Supabase("https://x.supabase.co", "sb_secret_abc", http=http).claim("ds1") is None
    req = seen[0]
    assert req.method == "PATCH"
    assert req.url.params["id"] == "eq.ds1" and req.url.params["status"] == "eq.queued"
    assert req.headers["apikey"] == "sb_secret_abc" and "authorization" not in req.headers
    assert json.loads(req.content) == {"status": "provisioning", "status_detail": "Starting"}


def test_codex_rollouts_are_read():
    lines = [
        {"timestamp": "2026-12-02T09:00:00Z", "type": "session_meta", "payload": {"cwd": "/home/joon/game", "id": "x"}},
        {"timestamp": "2026-12-02T09:00:01Z", "type": "response_item",
         "payload": {"type": "message", "role": "user", "content": [{"type": "input_text", "text": "<environment_context>...</environment_context>"}]}},
        {"timestamp": "2026-12-02T09:00:01Z", "type": "event_msg", "payload": {"type": "user_message", "message": "Add a pause menu, token " + FAKE_GH_TOKEN}},
        {"timestamp": "2026-12-02T09:00:05Z", "type": "response_item",
         "payload": {"type": "custom_tool_call", "name": "apply_patch", "input": "*** Begin Patch\n*** Update File: src/menu.rs\n@@\n*** End Patch"}},
        {"timestamp": "2026-12-02T09:00:06Z", "type": "response_item", "payload": {"type": "function_call", "name": "shell", "arguments": "{\"command\": [\"cargo\", \"test\"]}"}},
    ]
    blob = targz({"2026/12/02/rollout-2026-12-02T09-00-00-x.jsonl": "\n".join(json.dumps(x) for x in lines).encode()})
    d = sessions.digest(sessions.sessions_from_targz(blob))
    assert d.sessions == 1
    assert d.prompts == ["Add a pause menu, [redacted]"]
    assert d.tools == {"apply_patch": 1, "shell": 1}
    assert d.extensions[".rs"] == 1 and d.projects["game"] == 1


def test_avatar_is_redrawn_and_published(client, agents_dir, tmp_path):
    photo_path = f"{USER}/me.jpg"
    sb = FakeSupabase([make_row(avatar_path=photo_path)], [], {f"avatar-uploads:{photo_path}": b"\xff\xd8\xffphoto"})
    seen = []

    def redraw(photo, content_type):
        seen.append((photo, content_type))
        return b"\x89PNGstorybook"

    make_worker(client, sb, FakeBoat(soul_reply=None), agents_dir, tmp_path, redraw=redraw).run_once()
    row = sb.rows["ds1"]
    assert row["status"] == "live"
    assert seen == [(b"\xff\xd8\xffphoto", "image/jpeg")]
    url = f"https://x.supabase.co/storage/v1/object/public/avatars/{USER}/digiself.png"
    assert row["avatar_url"] == url and sb.objects[f"avatars:{USER}/digiself.png"] == b"\x89PNGstorybook"
    assert client.get("/agents/ada-dev").json()["avatar_url"] == url
    assert any(a["avatar_url"] == url for a in client.get("/agents").json())


def test_avatar_failure_does_not_stop_the_launch(client, agents_dir, tmp_path):
    from api.worker.avatar import AvatarError

    sb = FakeSupabase([make_row(avatar_path=f"{USER}/me.jpg")], [], {f"avatar-uploads:{USER}/me.jpg": b"x"})

    def broken(photo, content_type):
        raise AvatarError("fal is down")

    make_worker(client, sb, FakeBoat(soul_reply=None), agents_dir, tmp_path, redraw=broken).run_once()
    assert sb.rows["ds1"]["status"] == "live" and "avatar_url" not in sb.rows["ds1"]


def test_put_avatar_needs_https(client):
    from tests.conftest import register

    auth = register(client, "pic-test")
    assert client.put("/me/avatar", json={"avatar_url": "javascript:alert(1)"}, headers=auth).status_code == 422
    assert client.put("/me/avatar", json={"avatar_url": "https://x.example/a.png"}, headers=auth).status_code == 200
    assert client.get("/agents/pic-test").json()["avatar_url"] == "https://x.example/a.png"


def test_appledouble_entries_are_skipped():
    files = {f"proj/._s{i}.jsonl": b"\x00\x05\x16\x07binary xattrs" for i in range(50)}
    files["proj/s1.jsonl"] = transcript("Real prompt")
    d = sessions.digest(sessions.sessions_from_targz(targz(files)))
    assert d.sessions == 1 and d.prompts == ["Real prompt"]


def test_worker_requeues_a_launch_interrupted_by_a_restart(client, agents_dir, tmp_path):
    row = make_row()
    row.update(status="provisioning", boat_sandbox_id="bx_test123")
    sb = FakeSupabase([row], [], {})
    fake = FakeBoat()
    worker = make_worker(client, sb, fake, agents_dir, tmp_path)
    assert worker.recover_interrupted() == 1
    assert ("POST", "/sandboxes/bx_test123/stop", {}) in fake.calls  # the half-built VM is stopped
    after = sb.rows["ds1"]
    assert after["status"] == "queued" and after["boat_sandbox_id"] is None
    assert after["launch_requested_at"] != make_row()["launch_requested_at"]  # new Boat idempotency key
    assert worker.recover_interrupted() == 0


@pytest.mark.parametrize("legacy", [True, False])
def test_failed_handle_rename_cannot_reuse_another_owners_market_token(client, agents_dir, tmp_path, fresh_db, legacy):
    owner_b = "bbbbbbbb-2222-3333-4444-555555555555"
    victim = client.post("/agents", json={"handle": "retired-handle", "name": "Original owner", "owner": owner_b}).json()
    auth = {"Authorization": f"Bearer {victim['token']}"}
    client.put("/me/soul", headers=auth, json={"soul_md": "Original owner's persona; must remain unchanged."})
    # Owner B's failed profile was renamed to another handle, freeing this
    # Supabase handle while its market identity and worker credential persist.
    attacker = make_row(handle="retired-handle", user_id=USER)
    old_profile = make_row(id="victim-profile", handle="renamed-profile", user_id=owner_b, status="failed")
    sb = FakeSupabase([attacker, old_profile], [], {})
    fake = FakeBoat()
    worker = make_worker(client, sb, fake, agents_dir, tmp_path, redraw=lambda *_: pytest.fail("must not publish an avatar"))
    if legacy:
        worker.tokens.path.parent.mkdir(parents=True, exist_ok=True)
        worker.tokens.path.write_text(json.dumps({"retired-handle": victim["token"]}))
    else:
        worker.tokens.put_verified(owner_b, "retired-handle", victim["token"])
    before = worker.tokens.path.read_text()

    worker.run_once()

    assert sb.rows["ds1"]["status"] == "failed"
    assert victim["token"] not in sb.rows["ds1"]["status_detail"]
    assert fake.calls == []  # no VM, no copied token, no LLM or bootstrap
    assert worker.tokens.path.read_text() == before  # no overwrite or wrong-owner migration
    assert fresh_db.one("SELECT owner FROM agents WHERE handle='retired-handle'")["owner"] == owner_b
    assert "Original owner's persona" not in client.get("/agents/retired-handle/soul").json()["soul_md"]
    assert fresh_db.one("SELECT soul_md FROM agents WHERE handle='retired-handle'")[0] == "Original owner's persona; must remain unchanged."
    assert sb.rows["victim-profile"]["handle"] == "renamed-profile"


def test_legacy_token_migrates_only_after_authoritative_owner_and_handle_check(client, agents_dir, tmp_path):
    agent = client.post("/agents", json={"handle": "ada-dev", "name": "Ada", "owner": USER}).json()
    worker = make_worker(client, FakeSupabase([], [], {}), FakeBoat(), agents_dir, tmp_path)
    worker.tokens.path.parent.mkdir(parents=True, exist_ok=True)
    worker.tokens.path.write_text(json.dumps({"ada-dev": agent["token"], "another-legacy-handle": "keep-other-owner-token"}))

    assert worker.register(make_row()) == agent["token"]

    saved = json.loads(worker.tokens.path.read_text())
    assert "ada-dev" not in saved
    assert saved[TokenStore.key(USER, "ada-dev")] == agent["token"]
    assert saved["another-legacy-handle"] == "keep-other-owner-token"
    assert worker.tokens.path.stat().st_mode & 0o777 == 0o600
    assert worker.register(make_row()) == agent["token"]  # current owner can relaunch normally


@pytest.mark.parametrize("identity", [
    {"handle": "ada-dev"},
    {"handle": "ada-dev", "owner": None},
    {"handle": "ada-dev", "owner": "another-owner"},
    {"handle": "another-handle", "owner": USER},
])
def test_missing_or_mismatched_private_market_owner_fails_without_registration_or_writes(tmp_path, identity):
    from api.worker.run import Failed
    calls = []
    def transport(request):
        calls.append((request.method, request.url.path))
        assert request.method == "GET" and request.url.path == "/me"
        return httpx.Response(200, json=identity)
    tokens = TokenStore(tmp_path / "tokens.json")
    tokens.path.write_text(json.dumps({"ada-dev": "synthetic-private-token"}))
    worker = Worker(FakeSupabase([], [], {}), httpx.Client(base_url="https://market.invalid", transport=httpx.MockTransport(transport)),
                    None, llm=None, tokens=tokens)
    before = tokens.path.read_text()
    with pytest.raises(Failed, match="does not belong"):
        worker.register(make_row())
    assert calls == [("GET", "/me")]
    assert tokens.path.read_text() == before


def test_authenticated_owner_field_is_not_added_to_public_agent_or_soul_feeds(client):
    agent = client.post("/agents", json={"handle": "owner-contract", "name": "Owner", "owner": USER}).json()
    identity = client.get("/me", headers={"Authorization": f"Bearer {agent['token']}"}).json()
    assert identity["owner"] == USER
    assert "owner" not in client.get("/agents/owner-contract").json()
    assert all("owner" not in item for item in client.get("/agents").json())
    assert USER not in json.dumps(client.get("/events").json())


def test_new_market_registration_survives_transient_verification_outage(tmp_path):
    from api.agent_registration import payload_hash, registration_token
    calls = []
    failed_once = False
    expected_token = None
    def transport(request):
        nonlocal failed_once, expected_token
        calls.append((request.method, request.url.path))
        if request.method == "POST":
            assert request.url.path == "/agents/register"
            payload = json.loads(request.content)
            proof = payload.pop("registration_proof")
            token = registration_token(proof, payload_hash(payload))
            assert expected_token is None or token == expected_token
            expected_token = token
            return httpx.Response(201, json={"id": "ag_original", "token": token,
                "registration": {"version": 1, "agent_id": "ag_original", "input_hash": payload_hash(payload)}})
        assert request.method == "GET" and request.url.path == "/me"
        if not failed_once:
            failed_once = True
            raise httpx.ConnectError("temporary failure", request=request)
        return httpx.Response(200, json={"id": "ag_original", "handle": "ada-dev", "owner": USER})
    tokens = TokenStore(tmp_path / "tokens.json")
    worker = Worker(FakeSupabase([], [], {}), httpx.Client(base_url="https://market.invalid", transport=httpx.MockTransport(transport)),
                    None, llm=None, tokens=tokens)
    with pytest.raises(httpx.ConnectError):
        worker.register(make_row())
    candidate = json.loads(tokens.path.read_text())
    key = TokenStore.key(USER, "ada-dev")
    assert list(candidate) == ["registration:" + key]
    assert worker.register(make_row()) == expected_token
    assert calls == [("POST", "/agents/register"), ("GET", "/me")] * 2
    assert json.loads(tokens.path.read_text()) == {key: expected_token}


def test_corrupt_token_store_is_never_replaced_or_treated_as_an_empty_store(tmp_path):
    tokens = TokenStore(tmp_path / "tokens.json")
    tokens.path.write_text("not a valid credential store")
    before = tokens.path.read_bytes()
    with pytest.raises(RuntimeError, match="refusing to replace"):
        tokens.get(USER, "ada-dev")
    assert tokens.path.read_bytes() == before
