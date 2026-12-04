import json
import stat
import subprocess
import sys
from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, datetime, timedelta
from io import BytesIO
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo

import pytest
from fastapi import Header, HTTPException
from fastapi.testclient import TestClient

from api import templates
from api.db import Database, get_db
from api.main import app
from api.owner_auth import current_owner
from api.template_packages import MAX_UPLOAD, package
from api.template_renderer import editable


@pytest.fixture
def library(tmp_path):
    db = Database(str(tmp_path / "jobs.db"))

    def owner(authorization: str = Header(default="")):
        if authorization not in ("Alice", "Bob"):
            raise HTTPException(401)
        return authorization

    app.dependency_overrides[current_owner] = owner
    app.dependency_overrides[get_db] = lambda: db
    try:
        yield TestClient(app), db
    finally:
        del app.dependency_overrides[current_owner], app.dependency_overrides[get_db]
        db.close()


PATH = "/account/templates"
ALICE = {"Authorization": "Alice"}
BOB = {"Authorization": "Bob"}


def upload(client, filename, data, kind="website"):
    return client.post(PATH, params={"filename": filename, "kind": kind}, headers=ALICE, content=data)


def zip_files(files):
    stream = BytesIO()
    with ZipFile(stream, "w", ZIP_DEFLATED) as archive:
        for name, value in files:
            archive.writestr(name, value)
    return stream.getvalue()


def test_overnight_website_round_trip_and_privacy(library, tmp_path):
    client, db = library
    title = '<title>First &amp; second</title>'
    markup = (title + '<h1>   Hello! </h1><p>One <b>specific</b> example</p><script>window.x = 2;</script>').encode()
    original = zip_files([("site/index.html", markup), ("site/img/logo.png", b"\x00\x01")])
    result = upload(client, "site.zip", original)
    assert result.status_code == 202
    job = result.json()
    due = datetime.fromisoformat(job["due_at"])
    assert job["status"] == "queued" and job["id"] == upload(client, "site.zip", original).json()["id"]
    link = PATH + "/" + job["id"]
    assert client.get(PATH).status_code == 401
    assert client.get(PATH, headers=BOB).json() == []
    assert client.get(link + "/download", headers=BOB).status_code == 404
    assert client.delete(link, headers=BOB).status_code == 404
    assert client.get(link + "/download", headers=ALICE).status_code == 409
    assert not templates.run_one(db, due - timedelta(seconds=1))
    with ThreadPoolExecutor(max_workers=2) as pool:
        assert sorted(pool.map(lambda _: templates.run_one(db, due), range(2))) == [False, True]
    assert client.get(PATH, headers=ALICE).json()[0]["status"] == "ready"
    response = client.get(link + "/download", headers=ALICE)
    assert response.status_code == 200 and "attachment" in response.headers["content-disposition"]
    with ZipFile(BytesIO(response.content)) as archive:
        assert archive.read("source/site/index.html") == markup
        archive.extractall(tmp_path / "bundle")
    base = tmp_path / "bundle"
    settings_file = base / "settings.json"
    values = json.loads(settings_file.read_text())
    assert values == {"site/index.html": {"title_1": "First & second", "h1_1": "Hello!"}}
    values["site/index.html"]["h1_1"] = "DigiShelf <3"
    settings_file.write_text(json.dumps(values))
    subprocess.run([sys.executable, base / "create_project.py", tmp_path / "my-site"], check=True)
    assert (tmp_path / "my-site/site/index.html").read_bytes() == markup.replace(b"Hello!", b"DigiShelf &lt;3")
    assert (tmp_path / "my-site/site/img/logo.png").read_bytes() == b"\x00\x01"
    assert client.delete(link, headers=ALICE).status_code == 204
    assert client.get(link + "/download", headers=ALICE).status_code == 404


def test_pending_work_survives_restart_and_abandoned_claim(library):
    client, db = library
    response = upload(client, "package.json", b'{"name":"old","description":"An app"}', "software")
    job = response.json()
    due = datetime.fromisoformat(job["due_at"])
    with db.tx() as conn:
        conn.execute("UPDATE template_jobs SET status='processing', attempts=1, lease_until=?", (due.isoformat(),))
    reopened = Database(db.path)
    try:
        assert templates.run_one(reopened, due)
        row = reopened.one("SELECT * FROM template_jobs")
        assert row["attempts"] == 2 and row["source"] is None
        with ZipFile(BytesIO(row["artifact"])) as archive:
            assert json.loads(archive.read("settings.json"))["package.json"]["name"] == "old"
    finally:
        reopened.close()


def test_rejected_sources_and_isolation(library):
    client, db = library
    assert upload(client, "../x", b"text").status_code == 422
    assert upload(client, "a.txt", b"").status_code == 422
    assert upload(client, "a.txt", b"x" * (MAX_UPLOAD + 1)).status_code == 413
    broken = upload(client, "broken.zip", b"not a zip").json()
    good = upload(client, "index.html", b"<h1>OK</h1>").json()
    due = max(datetime.fromisoformat(job["due_at"]) for job in [broken, good])
    assert templates.run_one(db, due) and templates.run_one(db, due)
    statuses = {row["id"]: row["status"] for row in client.get(PATH, headers=ALICE).json()}
    assert statuses == {broken["id"]: "failed", good["id"]: "ready"}


def test_packaging_paths_limits_and_permissions():
    symlink = ZipInfo("alias")
    symlink.external_attr = (stat.S_IFLNK | 0o777) << 16
    for files in [
        [("../outside", b"x")], [(symlink, b"elsewhere")], [("dir", b"file"), ("dir/index.html", b"x")],
        [("a", b"x"), ("A", b"x")], [("big.txt", b"x" * (17 * 1024 * 1024))],
    ]:
        with pytest.raises(ValueError):
            package("project.zip", zip_files(files), "Project", "software")
    script = ZipInfo("run.sh")
    script.external_attr = (stat.S_IFREG | 0o755) << 16
    with ZipFile(BytesIO(package("project.zip", zip_files([(script, b"exit"), ("node_modules/x", b"skip")]), "X", "software"))) as output:
        assert output.getinfo("source/run.sh").external_attr >> 16 & 0o111
        assert "source/node_modules/x" not in output.namelist()


def test_schedule_crosses_midnight():
    inside = datetime(2026, 12, 31, 0, 15, tzinfo=UTC)
    assert templates.scheduled(inside) == inside
    assert templates.scheduled(inside.replace(hour=4)) == datetime(2027, 1, 1, tzinfo=UTC)


def test_brand_colors_and_component_copy():
    css = b'/* --skip: #fff; */ :root { --ink: #123; --paper: #fffeee; }'
    fields, render = editable("brand.css", css)
    assert list(fields.values()) == ["#123", "#fffeee"]
    ink = next(iter(fields))
    assert render({ink: "#abc"}) == css.replace(b"#123", b"#abc")
    with pytest.raises(ValueError):
        render({ink: "blue; color: black"})
    component = b'<script>const text = "<h1>Hidden</h1>";</script><h1>Shop</h1><p>{dynamic}</p>'
    fields, render = editable("Page.svelte", component)
    assert fields == {"h1_1": "Shop"}
    assert b"<h1>Welcome &#123;all&#125;</h1>" in render({"h1_1": "Welcome {all}"})
