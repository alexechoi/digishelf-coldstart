"""Private source submissions and a durable overnight packaging queue."""
import hashlib
import json
import logging
import re
from datetime import UTC, datetime, timedelta
from pathlib import PurePosixPath
from threading import Event, Thread
from typing import Annotated, Literal

from fastapi import APIRouter, Depends, HTTPException, Query, Request, Response

from .db import Database, get_db, new_id
from .owner_auth import current_owner
from .template_packages import MAX_UPLOAD, MIB, check_name, package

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
                 kind: Literal["website", "software"], filename: Annotated[str, Query(min_length=1, max_length=160)],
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
    return [dict(row) for row in db.all(f"SELECT {PUBLIC_FIELDS} FROM template_jobs WHERE owner=? ORDER BY created_at DESC", (owner,))]


@router.get("/{job_id}/download")
def download(job_id: str, owner: Owner, db: Db):
    job = db.one("SELECT title, status, artifact FROM template_jobs WHERE id=? AND owner=?", (job_id, owner))
    if not job:
        raise HTTPException(404, "Package not found.")
    if job["status"] != "ready":
        raise HTTPException(409, "The package is not ready yet.")
    filename = re.sub(r"[^a-z0-9]+", "-", job["title"].lower()).strip("-") or job_id
    return Response(job["artifact"], media_type="application/zip", headers={
        **PRIVATE, "Content-Disposition": f'attachment; filename="{filename}.zip"', "X-Content-Type-Options": "nosniff"})


@router.delete("/{job_id}", status_code=204)
def remove(job_id: str, owner: Owner, db: Db):
    with db.tx() as conn:
        if not conn.execute("DELETE FROM template_jobs WHERE id=? AND owner=?", (job_id, owner)).rowcount:
            raise HTTPException(404, "Package not found.")
    return Response(status_code=204, headers=PRIVATE)


def run_one(db, now):
    stamp = now.isoformat()
    with db.tx() as conn:
        row = conn.execute("""SELECT id, filename, source, kind, title, attempts FROM template_jobs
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
    try:
        artifact = package(row["filename"], row["source"], row["title"], row["kind"])
    except ValueError as exc:
        status, error = "failed", str(exc)
    except Exception:
        log.exception("Packaging failed for %s", row["id"])
        status = "queued" if attempt < 3 else "failed"
        error = None if status == "queued" else "Packaging failed. Remove the entry and submit the source again."
    with db.tx() as conn:
        conn.execute("""UPDATE template_jobs SET status=?, error=?, artifact=?, lease_until=NULL,
            source=CASE WHEN ?='queued' THEN source ELSE NULL END,
            due_at=CASE WHEN ?='queued' THEN ? ELSE due_at END
            WHERE id=? AND status='processing' AND attempts=?""",
            (status, error, artifact, status, status, (now + timedelta(minutes=2)).isoformat(), row["id"], attempt))
    return True


def start(db):
    stop = Event()

    def loop():
        while not stop.is_set():
            try:
                if run_one(db, datetime.now(UTC)):
                    continue
            except Exception:
                log.exception("Template queue unavailable")
            stop.wait(30)

    thread = Thread(target=loop, name="template-packager", daemon=True)
    thread.start()
    return stop
