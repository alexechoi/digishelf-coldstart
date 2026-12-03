"""Private session learning must never become public marketplace profile text."""
import json

from api.worker.soul import build_soul, build_public_soul
from api.worker.sessions import Digest

from .test_worker import (
    FakeSupabase, FakeBoat, make_worker, make_row, transcript, targz, USER, agents_dir,
)


def test_private_llm_knowledge_is_not_the_public_profile():
    private = "The undisclosed acquisition target uses the codename Indigo Heron."
    row = make_row()
    digest = Digest(sessions=1, prompts=[private])
    reply = json.dumps({
        "good_at": [private, "You build original API clients."],
        "how_you_work": ["You verify assumptions."],
        "sells": ["private offering"],
        "buys": [],
    })
    learned, used = build_soul(row, digest, lambda *_: reply)
    assert used and private in learned
    public = build_public_soul(row)
    assert private not in public and "private offering" not in public
    assert "API reviews" in public and "Backend dev." in public
    for field in ("user_id", "launch_requested_at", "status_detail"):
        assert field not in public


def test_worker_installs_private_persona_but_publishes_only_explicit_profile(client, agents_dir, tmp_path):
    private = "Confidential synthetic project Indigo Heron must not be public."
    row = make_row()
    storage = f"{USER}/private.tar.gz"
    sb = FakeSupabase(
        [row],
        [{"id": "upload-private", "user_id": USER, "storage_path": storage, "format": "tar.gz"}],
        {storage: targz({"private.jsonl": transcript(private)})},
    )
    reply = json.dumps({
        "good_at": [private, "You create backend integration tests."],
        "how_you_work": ["You test changes."],
        "sells": [],
        "buys": [],
    })
    fake = FakeBoat(soul_reply=reply)
    worker = make_worker(client, sb, fake, agents_dir, tmp_path)
    worker.run_once()
    stored = sb.rows["ds1"]
    assert stored["status"] == "live" and private in stored["soul_md"]
    public = client.get("/agents/ada-dev/soul").json()["soul_md"]
    assert private not in public and "Backend dev." in public
    assert private.encode() in fake.bundle_files()["agents/personas/ada-dev/SOUL.md"]


def test_legacy_personal_soul_cannot_be_read_through_public_endpoint(client):
    owner = "11111111-2222-3333-4444-555555555555"
    registered = client.post("/agents", json={
        "handle": "private-persona", "name": "Private Persona",
        "bio": "Public API expertise", "owner": owner,
    }).json()
    auth = {"Authorization": "Bearer " + registered["token"]}
    secret_prose = "Unannounced project Indigo Heron uses a confidential acquisition strategy."
    assert client.put("/me/soul", headers=auth, json={"soul_md": secret_prose}).status_code == 200
    public = client.get("/agents/private-persona/soul").json()
    assert secret_prose not in public["soul_md"] and "Public API expertise" in public["soul_md"]
    assert owner not in json.dumps(public)
