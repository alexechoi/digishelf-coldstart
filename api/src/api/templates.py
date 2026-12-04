"""Private source submissions and a durable overnight packaging queue."""
import hashlib
import json
import logging
import re
from datetime import UTC, datetime, timedelta
from pathlib import PurePosixPath
from io import BytesIO
from zipfile import ZipFile
from threading import Event, Thread
from typing import Annotated, Literal

from fastapi import APIRouter, Depends, HTTPException, Query, Request, Response

from . import auctions
from .db import Database, get_db, new_id
from .owner_auth import current_owner
from .template_packages import MAX_UPLOAD, MIB, build_package, check_name, read_files
from .product_sources import selected_session, source_draft

router = APIRouter(prefix="/account/templates", tags=["templates"])
Owner = Annotated[str, Depends(current_owner)]
Db = Annotated[Database, Depends(get_db)]
PUBLIC_FIELDS = "id, title, kind, filename, status, created_at, due_at, error"
PRIVATE = {"Cache-Control": "private, no-store"}
log = logging.getLogger(__name__)


def scheduled(now):
    midnight = now.astimezone(UTC).replace(hour=0, minute=0, second=0, microsecond=0)
    return now if now < midnight + timedelta(hours=4) else midnight + timedelta(days=1)


@router.post("", status_code=202)
async def submit(request: Request, response: Response, owner: Owner, db: Db,
                 kind: Literal["website", "software", "workflow", "session"], filename: Annotated[str, Query(min_length=1, max_length=160)],
                 title: Annotated[str, Query(max_length=100)] = ""):
    try:
        if len(check_name(filename)) != 1:
            raise ValueError("Provide a filename without a directory.")
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from exc
    title = title.strip() or PurePosixPath(filename).stem[:100] or filename[:100]
    raw = bytearray()
    async for chunk in request.stream():
        if len(raw) + len(chunk) > MAX_UPLOAD:
            raise HTTPException(413, "Uploads can be up to 5 MiB.")
        raw.extend(chunk)
    if not raw:
        raise HTTPException(422, "Add a source file, ZIP, or pasted code.")
    if kind == "session" and not re.fullmatch(rb"[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}", raw):
        raise HTTPException(422, "Select a saved session upload.")
    digest = hashlib.sha256(json.dumps([kind, filename, title]).encode())
    digest.update(raw)
    fingerprint = digest.hexdigest()
    now = datetime.now(UTC)
    with db.tx() as conn:
        row = conn.execute(f"SELECT {PUBLIC_FIELDS} FROM template_jobs WHERE owner=? AND fingerprint=?",
                           (owner, fingerprint)).fetchone()
        if not row:
            usage = conn.execute("SELECT COUNT(*), COALESCE(SUM(COALESCE(length(source), length(artifact), 0)), 0) "
                                 "FROM template_jobs WHERE owner=?", (owner,)).fetchone()
            if usage[0] >= 50 or usage[1] + len(raw) > 64 * MIB:
                raise HTTPException(429, "Remove an older package to make space.")
            row = conn.execute(f"""INSERT INTO template_jobs
                (id, owner, fingerprint, title, kind, filename, created_at, due_at, source)
                VALUES (?,?,?,?,?,?,?,?,?) RETURNING {PUBLIC_FIELDS}""",
                (new_id("tpl"), owner, fingerprint, title, kind, filename, now.isoformat(),
                 scheduled(now).isoformat(), raw)).fetchone()
    response.headers.update(PRIVATE)
    return dict(row)


@router.get("")
def library(owner: Owner, db: Db, response: Response):
    response.headers.update(PRIVATE)
    rows = db.all("""SELECT j.id, j.title, j.kind, j.filename, j.status, j.created_at, j.due_at, j.error,
        d.rules_json, d.files_examined, r.listing_id FROM template_jobs j
        LEFT JOIN product_drafts d ON d.job_id=j.id LEFT JOIN product_releases r ON r.job_id=j.id
        WHERE j.owner=? ORDER BY j.created_at DESC""", (owner,))
    result = []
    for row in rows:
        item = dict(row)
        item["rules"] = json.loads(item.pop("rules_json") or "[]")
        result.append(item)
    return result


@router.get("/{job_id}/download")
def download(job_id: str, owner: Owner, db: Db):
    job = db.one("SELECT title, status, artifact FROM template_jobs WHERE id=? AND owner=?", (job_id, owner))
    if not job:
        raise HTTPException(404, "Package not found.")
    if job["status"] != "ready":
        raise HTTPException(409, "The package is not ready yet.")
    if job["artifact"] is None:
        raise HTTPException(404, "This skill contains procedures only.")
    filename = re.sub(r"[^a-z0-9]+", "-", job["title"].lower()).strip("-") or job_id
    return Response(job["artifact"], media_type="application/zip", headers={
        **PRIVATE, "Content-Disposition": f'attachment; filename="{filename}.zip"', "X-Content-Type-Options": "nosniff"})


@router.delete("/{job_id}", status_code=204)
def remove(job_id: str, owner: Owner, db: Db):
    with db.tx() as conn:
        if not conn.execute("DELETE FROM template_jobs WHERE id=? AND owner=?", (job_id, owner)).rowcount:
            raise HTTPException(404, "Package not found.")
        listing = conn.execute("""SELECT l.*, r.capsule_id FROM listings l JOIN product_releases r
            ON r.listing_id=l.id WHERE r.job_id=?""", (job_id,)).fetchone()
        if listing:
            conn.execute("UPDATE listings SET active=0 WHERE id=?", (listing["id"],))
            auctions.release_withdrawn_bid(conn, listing)
            if not conn.execute("SELECT 1 FROM specialist_entitlements WHERE capsule_id=? LIMIT 1", (listing["capsule_id"],)).fetchone():
                conn.execute("UPDATE product_releases SET package=NULL WHERE job_id=?", (job_id,))
                conn.execute("DELETE FROM listing_skill_artifacts WHERE listing_id=?", (listing["id"],))
                conn.execute("""UPDATE specialist_capsules SET status='retired', rules_json='[]', rubric_json='[]',
                    skill_md='' WHERE id=?""", (listing["capsule_id"],))
    return Response(status_code=204, headers=PRIVATE)


def run_one(db, now):
    stamp = now.isoformat()
    with db.tx() as conn:
        row = conn.execute("""SELECT id, owner, filename, source, kind, title, attempts FROM template_jobs
            WHERE (status='queued' AND due_at<=?) OR (status='processing' AND lease_until<=?)
            ORDER BY due_at, created_at LIMIT 1""", (stamp, stamp)).fetchone()
        if not row:
            return False
        if row["attempts"] >= 3:
            conn.execute("UPDATE template_jobs SET status='failed', source=NULL, lease_until=NULL, error=? WHERE id=?",
                         ("Packaging was interrupted. Remove this entry and resubmit the project.", row["id"]))
            return True
        attempt = row["attempts"] + 1
        conn.execute("UPDATE template_jobs SET status='processing', lease_until=?, attempts=? WHERE id=?",
                     ((now + timedelta(minutes=5)).isoformat(), attempt, row["id"]))
    artifact, error, status = None, None, "ready"
    rules, count = [], 0
    try:
        files = (selected_session(row["owner"], row["source"].decode("ascii")) if row["kind"] == "session"
                 else read_files(row["filename"], row["source"]))
        rules, count = source_draft(files)
        if row["kind"] in ("software", "website"):
            artifact = build_package(files, row["title"], row["kind"])
    except ValueError as exc:
        status, error = "failed", str(exc)
    except Exception:
        log.exception("Packaging failed for %s", row["id"])
        status = "queued" if attempt < 3 else "failed"
        error = None if status == "queued" else "Packaging failed. Remove the entry and submit the source again."
    with db.tx() as conn:
        updated = conn.execute("""UPDATE template_jobs SET status=?, error=?, artifact=?, lease_until=NULL,
            source=CASE WHEN ?='queued' THEN source ELSE NULL END,
            due_at=CASE WHEN ?='queued' THEN ? ELSE due_at END
            WHERE id=? AND status='processing' AND attempts=?""",
            (status, error, artifact, status, status, (now + timedelta(minutes=2)).isoformat(), row["id"], attempt))
        if updated.rowcount and status == "ready":
            conn.execute("INSERT INTO product_drafts VALUES (?,?,?)", (row["id"], json.dumps(rules), count))
    return True


def prepare_older_package(db):
    row = db.one("""SELECT j.id, j.artifact FROM template_jobs j LEFT JOIN product_drafts d ON d.job_id=j.id
        WHERE j.status='ready' AND j.artifact IS NOT NULL AND d.job_id IS NULL ORDER BY j.created_at LIMIT 1""")
    if not row:
        return False
    with ZipFile(BytesIO(row["artifact"])) as archive:
        files = {path[7:]: (archive.read(path), False) for path in archive.namelist() if path.startswith("source/")}
    rules, count = source_draft(files)
    with db.tx() as conn:
        conn.execute("INSERT OR IGNORE INTO product_drafts SELECT id, ?, ? FROM template_jobs WHERE id=?",
                     (json.dumps(rules), count, row["id"]))
    return True


def start(db):
    stop = Event()

    def loop():
        while not stop.is_set():
            try:
                instant = datetime.now(UTC)
                if run_one(db, instant) or (instant.hour < 4 and prepare_older_package(db)):
                    continue
            except Exception:
                log.exception("Template queue unavailable")
            stop.wait(30)

    thread = Thread(target=loop, name="template-packager", daemon=True)
    thread.start()
    return stop
