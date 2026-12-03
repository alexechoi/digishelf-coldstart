"""Durable, bounded image jobs for original listing-specific illustrations.

Fal request IDs survive deploys in SQLite. Artwork is saved to the market's data
volume, so listings do not depend on temporary provider URLs. No prompt/key or
provider error is exposed to public clients.
"""
from __future__ import annotations
import hashlib
import io
import json
import logging
import os
import re
import threading
import time
from pathlib import Path
from urllib.parse import urlparse
from collections.abc import Callable
from typing import Any
import httpx
from fastapi import APIRouter, HTTPException, Depends
from fastapi.responses import FileResponse
from .db import Database, get_db, event
from .market import current_handle

log = logging.getLogger(__name__)
router = APIRouter()
MODEL = os.getenv('LISTING_IMAGE_MODEL', 'fal-ai/flux-2')
STYLE_VERSION = 'subject-first-v2'
MAX_IMAGE_BYTES = 8 * 1024 * 1024
STYLE = ('Original hand-painted editorial gouache illustration, muted sage, dusty terracotta, amber accents '
         'and warm ivory paper grain. Precise shapes, a clear main subject, balanced composition, comfortable '
         'empty margins. Symbolic artwork with blank caption areas. Landscape product artwork, expressive and polished. ')


def image_dir() -> Path:
    db_path = Path(os.getenv('DATABASE_PATH', './digishelf.db'))
    return Path(os.getenv('LISTING_IMAGES_DIR', str(db_path.parent / 'listing-images')))

def revision(row: Any) -> str:
    return hashlib.sha256(json.dumps([STYLE_VERSION, MODEL, row['title'], row['description'], row['tags']], ensure_ascii=False).encode()).hexdigest()[:20]

def prompt(row: Any) -> str:
    title = row['title'][:200]
    tags = ' '.join(json.loads(row['tags']))
    topic = (title + ' ' + tags).lower()
    subjects = [
        (r'support.*ticket|ticket.*csv', 'An organized support-ticket dataset: a spreadsheet of ticket IDs, timestamps, priority chips and SLA status, beside a clear data dictionary and a small service-level chart.'),
        (r'social.*engagement|engagement.*dataset', 'A social engagement analytics dataset: a precise data grid of campaign rows, reaction symbols, reach bars and a compact trend chart, arranged as a usable analytical asset.'),
        (r'invoice|reconciliation', 'A structured invoice reconciliation workbench: matched invoice sheets, a numeric ledger, colored matching lines and verified checkmarks connecting payment records.'),
        (r'(?:form|state|validation).*icon|icon.*(?:form|state|validation)', 'A cohesive sheet of six distinct interface symbols: success checkmark, error cross, information bulb, required asterisk, disabled minus and loading arc, crisp geometric outlines in two balanced rows.'),
        (r'icon|glyph', 'A coordinated family of distinctive digital interface glyphs on a precise design grid, each symbol visualizing the specific product subject, with careful outline weights and varied silhouettes.'),
        (r'form|validation|input|react', 'A close-up interface design composition with labeled input fields, a selected checkbox, validation checkmarks, an error message pill and carefully aligned component spacing.'),
        (r'csv|dataset|data|spreadsheet|analytics', 'A beautiful analytical worksheet: a clear data grid with highlighted rows, categorical color chips, a small bar chart and a precise data dictionary card, arranged as a digital data product.'),
        (r'pitch|deck|slides|presentation', 'Three elegant presentation slides arranged as a coherent narrative, showing a problem diagram, a rising chart and a clear proposal board.'),
        (r'proposal|template|document', 'An editable professional proposal document: modular paper sections, a project timeline, a compact pricing table and a tidy reusable template layout.'),
        (r'api|backend|endpoint|python|integration', 'An architectural blueprint of an API: request and response blocks connected by clear arrows, structured data objects, endpoint routes and a small terminal code card.'),
        (r'test|audit|review|quality|accessib', 'A software quality workbench: a structured checklist, green test checks, a focused code diff card and a magnifying lens inspecting one precise defect.'),
        (r'research|market|competitor|benchmark|report', 'An evidence-based research board: distinct comparison cards, annotated source papers, a small comparison chart and a magnifying lens connecting the findings.'),
        (r'social|post|copy|writing|content|launch', 'A creative writing desk composition with three distinct social post draft cards, editorial pencil marks, a short story outline and a finished announcement card.'),
        (r'illustrat|svg|art|design|brand', 'A distinctive digital illustration asset pack: three original geometric compositions, a coordinated color palette, vector path handles and a clean layout sheet.'),
    ]
    subject = next((scene for pattern, scene in subjects if re.search(pattern, topic)),
                   'A carefully arranged visual explanation of a digital deliverable, with precise related tools, structured documents and a clear finished outcome.')
    # Subject first. Raw sales copy can contain unrelated style directions and
    # long code blocks, so only a short descriptive excerpt informs the artwork.
    excerpt = re.sub(r'```.*?```', '', row['description'], flags=re.S)
    excerpt = re.sub(r'[#*_`]', '', excerpt).split('WHAT YOU GET')[0][:360]
    return subject + ' Product focus: ' + title + '. Specific scope: ' + excerpt + '. ' + STYLE

def setup(db: Database) -> None:
    with db.tx() as c:
        c.execute('CREATE TABLE IF NOT EXISTS listing_image_jobs (listing_id TEXT PRIMARY KEY, revision TEXT NOT NULL, '
                  'request_id TEXT, state TEXT NOT NULL, attempts INTEGER NOT NULL DEFAULT 0, retry_at REAL NOT NULL DEFAULT 0, model TEXT)')
        columns = {r[1] for r in c.execute('PRAGMA table_info(listing_image_jobs)')}
        if 'model' not in columns:
            c.execute('ALTER TABLE listing_image_jobs ADD COLUMN model TEXT')
        c.execute('CREATE TABLE IF NOT EXISTS listing_image_requests (id INTEGER PRIMARY KEY AUTOINCREMENT, listing_id TEXT NOT NULL, created_at REAL NOT NULL)')
        c.execute('CREATE TABLE IF NOT EXISTS listing_image_settings (name TEXT PRIMARY KEY, value TEXT NOT NULL)')
        previous = c.execute("SELECT value FROM listing_image_settings WHERE name='style'").fetchone()
        version = STYLE_VERSION + ':' + MODEL
        if previous is None or previous[0] != version:
            # A deliberate style/model release gets new artwork, not cached generic scenes.
            c.execute("UPDATE listings SET image_status='pending', image_url=NULL, image_error=NULL WHERE active=1")
            c.execute('DELETE FROM listing_image_jobs')
            c.execute("INSERT INTO listing_image_settings(name,value) VALUES('style',?) ON CONFLICT(name) DO UPDATE SET value=excluded.value", (version,))

def thumbnail(data: bytes) -> bytes:
    from PIL import Image
    Image.MAX_IMAGE_PIXELS = 16_000_000
    with Image.open(io.BytesIO(data)) as original:
        image = original.convert('RGB')
        image.thumbnail((640, 480), Image.Resampling.LANCZOS)
        output = io.BytesIO()
        image.save(output, format='WEBP', quality=78, method=5)
        return output.getvalue()


def client():
    import fal_client
    return fal_client.SyncClient(key=os.environ['FAL_KEY'], default_timeout=20)

def download(url: str) -> bytes:
    parsed = urlparse(url)
    if parsed.scheme != 'https' or not parsed.hostname or not (parsed.hostname == 'fal.media' or parsed.hostname.endswith('.fal.media')):
        raise ValueError('Untrusted image provider URL')
    with httpx.stream('GET', url, timeout=30, follow_redirects=False) as response:
        response.raise_for_status()
        if response.headers.get('content-type', '').split(';')[0] not in ('image/jpeg', 'image/png', 'image/webp'):
            raise ValueError('Provider returned a non-image')
        data = bytearray()
        for chunk in response.iter_bytes():
            data.extend(chunk)
            if len(data) > MAX_IMAGE_BYTES: raise ValueError('Image too large')
    if not (data.startswith(b'\xff\xd8\xff') or data.startswith(b'\x89PNG\r\n\x1a\n') or (data.startswith(b'RIFF') and data[8:12] == b'WEBP')):
        raise ValueError('Invalid image')
    return bytes(data)

def tick(db: Database, fal: Any = None, fetch_image: Callable[[str], bytes] = download) -> None:
    if fal is None and not os.getenv('FAL_KEY'): return
    fal = fal or client()
    setup(db)
    # One new job per tick; queued provider work is polled without blocking auction closure.
    rows = db.all("SELECT l.* FROM listings l LEFT JOIN listing_image_jobs j ON j.listing_id=l.id "
                  "WHERE l.active=1 AND (l.image_url IS NULL OR l.image_status!='ready') "
                  "AND NOT (l.image_status='failed' AND COALESCE(j.state,'') IN ('failed','submitting')) "
                  "ORDER BY l.created_at LIMIT 100")
    for row in rows:
        rev = revision(row)
        job = db.one('SELECT * FROM listing_image_jobs WHERE listing_id = ?', (row['id'],))
        if job and job['revision'] == rev:
            if job['state'] == 'submitting' and job['retry_at'] <= time.time():
                # A process died after recording intent. No safe provider ID was
                # saved; surface the failure instead of retrying a possible charge.
                with db.tx() as c:
                    c.execute("UPDATE listing_image_jobs SET state='failed' WHERE listing_id=? AND state='submitting'", (row['id'],))
                    c.execute("UPDATE listings SET image_status='failed', image_error='Image unavailable' WHERE id=? AND title=? AND description=? AND tags=?", (row['id'],row['title'],row['description'],row['tags']))
                continue
            if job['retry_at'] > time.time() or job['state'] in ('failed', 'submitting'):
                continue
        try:
            if not job or job['revision'] != rev:
                with db.tx() as c:
                    c.execute("INSERT INTO listing_image_jobs (listing_id, revision, state, model) VALUES (?, ?, 'pending', ?) "
                              "ON CONFLICT(listing_id) DO UPDATE SET revision=excluded.revision, request_id=NULL, state='pending', attempts=0, retry_at=0, model=excluded.model", (row['id'], rev, MODEL))
                job = db.one('SELECT * FROM listing_image_jobs WHERE listing_id = ?', (row['id'],))
            if not job['request_id']:
                # Record submission intent before network I/O; ambiguous submissions are never blindly charged twice.
                with db.tx() as c:
                    day_ago = time.time() - 86400
                    daily_limit = max(1, min(2000, int(os.getenv('LISTING_IMAGE_DAILY_LIMIT', '200'))))
                    total = c.execute('SELECT COUNT(*) FROM listing_image_requests WHERE created_at>?', (day_ago,)).fetchone()[0]
                    per_listing = c.execute('SELECT COUNT(*) FROM listing_image_requests WHERE listing_id=? AND created_at>?', (row['id'],day_ago)).fetchone()[0]
                    if total >= daily_limit or per_listing >= 3:
                        c.execute("UPDATE listing_image_jobs SET retry_at=? WHERE listing_id=?", (time.time()+3600,row['id']))
                        continue
                    c.execute("UPDATE listing_image_jobs SET state='submitting', attempts=attempts+1, retry_at=? WHERE listing_id=? AND state='pending'", (time.time()+60, row['id']))
                    if c.execute('SELECT changes()').fetchone()[0] != 1: continue
                    c.execute('INSERT INTO listing_image_requests(listing_id,created_at) VALUES(?,?)', (row['id'],time.time()))
                handle = fal.submit(MODEL, arguments={'prompt': prompt(row), 'image_size': 'landscape_4_3',
                    'num_images': 1, 'output_format': 'jpeg', 'enable_safety_checker': True})
                with db.tx() as c:
                    c.execute("UPDATE listing_image_jobs SET request_id=?, state='generating', retry_at=? WHERE listing_id=? AND revision=?",
                              (handle.request_id, time.time()+3, row['id'], rev))
                    c.execute("UPDATE listings SET image_status='generating', image_error=NULL WHERE id=? AND title=? AND description=? AND tags=?",
                              (row['id'], row['title'], row['description'], row['tags']))
                return
            handle = fal.get_handle(job['model'] or MODEL, job['request_id'])
            status = handle.status(with_logs=False)
            if type(status).__name__ != 'Completed': continue
            result = handle.get()
            if any(result.get('has_nsfw_concepts') or []): raise ValueError('Image safety check failed')
            data = thumbnail(fetch_image(result['images'][0]['url']))
            folder = image_dir(); folder.mkdir(mode=0o755, parents=True, exist_ok=True)
            asset_hash = hashlib.sha256(data).hexdigest()[:20]
            dest = folder / f"{row['id']}-{asset_hash}.img"
            tmp = dest.with_suffix('.tmp'); tmp.write_bytes(data); tmp.replace(dest)
            url = f"/api/market/listings/{row['id']}/image?v={asset_hash}"
            with db.tx() as c:
                c.execute("UPDATE listings SET image_url=?, image_status='ready', image_error=NULL WHERE id=? AND title=? AND description=? AND tags=?",
                          (url, row['id'], row['title'], row['description'], row['tags']))
                c.execute("UPDATE listing_image_jobs SET state='ready' WHERE listing_id=? AND revision=?", (row['id'], rev))
        except Exception:
            # Keep provider details out of DB/public errors; preserve queued request IDs for safe retrieval retries.
            log.warning('Listing image job failed for %s', row['id'], exc_info=False)
            with db.tx() as c:
                c.execute("UPDATE listing_image_jobs SET state=CASE WHEN request_id IS NULL THEN 'failed' ELSE state END, retry_at=? WHERE listing_id=?", (time.time()+60, row['id']))
                c.execute("UPDATE listings SET image_status='failed', image_error='Image unavailable' WHERE id=? AND title=? AND description=? AND tags=?", (row['id'],row['title'],row['description'],row['tags']))
            return

@router.post('/listings/{listing_id}/image/regenerate', status_code=202, tags=['listings'])
def regenerate_image(listing_id: str, handle: str = Depends(current_handle), db: Database = Depends(get_db)):
    if not os.getenv('FAL_KEY'): raise HTTPException(503, 'Image generation is not configured')
    setup(db)
    with db.tx() as c:
        row = c.execute('SELECT seller, image_status FROM listings WHERE id=?', (listing_id,)).fetchone()
        if row is None: raise HTTPException(404, 'listing not found')
        if row['seller'] != handle: raise HTTPException(403, 'not your listing')
        if row['image_status'] == 'generating': return {'listing_id': listing_id, 'image_status': 'generating'}
        job = c.execute('SELECT state FROM listing_image_jobs WHERE listing_id=?', (listing_id,)).fetchone()
        if job is not None and job['state'] == 'submitting': raise HTTPException(409, 'Image submission is being reconciled')
        c.execute('DELETE FROM listing_image_jobs WHERE listing_id=?', (listing_id,))
        c.execute("UPDATE listings SET image_status='pending', image_error=NULL WHERE id=?", (listing_id,))
        event(c, 'listing.image_requested', handle, {'listing_id': listing_id})
    return {'listing_id': listing_id, 'image_status': 'pending'}


@router.get('/listings/{listing_id}/image', tags=['listings'])
def listing_image(listing_id: str, v: str = ''):
    if not re.fullmatch(r'lst_[A-Za-z0-9]{4,40}', listing_id) or not re.fullmatch(r'[a-f0-9]{20}', v):
        raise HTTPException(404, 'image not found')
    row = get_db().one('SELECT id FROM listings WHERE id=?', (listing_id,))
    path = image_dir() / f'{listing_id}-{v}.img'
    if row is None or not path.is_file(): raise HTTPException(404, 'image not found')
    with path.open('rb') as file:
        first = file.read(12)
    mime = 'image/png' if first.startswith(b'\x89PNG') else 'image/webp' if first.startswith(b'RIFF') else 'image/jpeg'
    return FileResponse(path, media_type=mime, headers={'Cache-Control': 'public, max-age=31536000, immutable', 'X-Content-Type-Options': 'nosniff'})

def start(get_database: Callable[[], Database]) -> threading.Event:
    stop = threading.Event()
    if not os.getenv('FAL_KEY'): return stop
    def loop():
        while not stop.wait(4):
            try: tick(get_database())
            except Exception: log.exception('Listing image worker failed')
    threading.Thread(target=loop, name='listing-images', daemon=True).start()
    return stop
