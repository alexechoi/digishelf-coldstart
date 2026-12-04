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
PROMPT_VERSION = 'text-free-v1'
MAX_REFRESH_IN_FLIGHT = 3
MAX_IMAGE_BYTES = 8 * 1024 * 1024
STYLE = ('Hand-painted editorial gouache on warm ivory paper, muted sage, dusty terracotta and restrained amber. '
         'Clear silhouettes, tactile brushwork, balanced landscape composition and generous empty margins. '
         'Conceptual product artwork, not a product screenshot or a preview of the delivered file. '
         'No writing, letters, numerals, labels, logos, watermarks or pseudo-text anywhere. '
         'No screenshots, webpages, code, document layouts, headings, captions or caption boxes. ')


def image_dir() -> Path:
    db_path = Path(os.getenv('DATABASE_PATH', './digishelf.db'))
    return Path(os.getenv('LISTING_IMAGES_DIR', str(db_path.parent / 'listing-images')))

def revision(row: Any) -> str:
    return hashlib.sha256(json.dumps([STYLE_VERSION, PROMPT_VERSION, MODEL, row['title'], row['description'], row['tags']], ensure_ascii=False).encode()).hexdigest()[:20]

def _terms(value: str) -> set[str]:
    # Whole words keep marketing separate from market and documentation from document.
    return set(re.findall(r"[a-z0-9]+", value.lower()))


def _asset_count(title: str, nouns: str) -> int | None:
    words = {'single': 1, 'one': 1, 'two': 2, 'three': 3, 'four': 4, 'five': 5, 'six': 6}
    match = re.search(r'\b(single|one|two|three|four|five|six|[1-6])(?:[ -]+[a-z]+){0,4}[ -]+(?:' + nouns + r')\b', title.lower())
    if match:
        return words.get(match[1]) or int(match[1])
    return None


def _asset_scene(title: str, icons: bool, terms: set[str]) -> str:
    count = _asset_count(title, 'icons?|glyphs?' if icons else 'scenes?|illustrations?')
    if icons:
        if terms & {'form', 'forms', 'validation', 'state'}:
            motifs = ['a success checkmark', 'an error cross', 'an information bulb', 'a required asterisk', 'a disabled minus', 'a progress arc']
        elif terms & {'pitch', 'deck'}:
            motifs = ['an obstacle block', 'a solution lightbulb', 'a plain bullseye target without an arrow', 'a single rising arrow standing alone', 'one group of three competing pedestals with flat tops and no arrows', 'two human figures side by side as a paired human silhouette']
        else:
            motifs = ['a checkmark', 'a lightbulb', 'a target', 'a curved arrow', 'a key', 'a paired human silhouette']
        if count:
            arrangement = ('in two rows of three. Top row: ' + '; '.join(motifs[:3]) + '. Bottom row: ' + '; '.join(motifs[3:])
                           if count == 6 else 'evenly spaced in one cohesive family: ' + '; '.join(motifs[:count]))
            return 'Exactly ' + ('one', 'two', 'three', 'four', 'five', 'six')[count - 1] + ' distinct outline symbols ' + arrangement + '. Each motif occupies its own isolated position with wide empty ivory gaps. Do not combine or connect symbols. Consistent geometric stroke weights, no labels. '
        return 'A cohesive family of distinct geometric outline symbols, evenly spaced, with consistent stroke weights and varied silhouettes. '
    motifs = ['a rocket lifting off', 'two hands meeting in a handshake', 'rising unlabelled growth bars', 'a winding road through hills', 'a sprouting seed', 'a bridge joining two banks']
    if count:
        return 'Exactly ' + ('one', 'two', 'three', 'four', 'five', 'six')[count - 1] + ' small painted vignettes arranged together as one artwork: ' + ', '.join(motifs[:count]) + '. No frames or captions. '
    return 'A coordinated illustration set with a rocket lifting off, a handshake and a winding road, joined in one flowing composition without panels. '


def subject(row: Any) -> str:
    title = row['title'][:200]
    title_terms = _terms(title)
    tags = _terms(' '.join(json.loads(row['tags'])))
    primary = re.split(r'\b(?:with|plus|including|includes)\b|\+|\band (?:a |an )?(?:check|checker|validator|validation)\b', title.lower(), maxsplit=1)[0]
    primary_terms = _terms(primary)
    # Determine the deliverable from the title first. Broad secondary tags must
    # not turn illustration marketing into market research or API docs into proposals.
    def classify(terms: set[str]) -> str | None:
        def has(*values: str) -> bool:
            return bool(terms.intersection(values))
        review = has('audit', 'qa', 'critique', 'legibility', 'check') or (has('review') and not has('product'))
        copy = has('copywriting') or (has('copy') and not re.search(r'copy[ -]paste', title.lower()))
        if copy or (has('listing') and has('card', 'cards')):
            return 'An editorial pencil refining a small group of blank note cards, with one clear checkmark and neatly trimmed paper edges. '
        if has('form', 'forms', 'field', 'react', 'component', 'modal', 'dialog') and review:
            return 'A magnifying lens inspecting a physical keyboard beside a clear dotted focus path and a large verification checkmark. '
        if has('icon', 'icons', 'glyph', 'glyphs'):
            if review:
                return 'A magnifying lens inspecting a crisp geometric symbol beside progressively smaller copies of the same symbol and a careful drawing tool. '
            return _asset_scene(title, True, title_terms | terms)
        if has('illustration', 'illustrations', 'scene', 'scenes', 'svg', 'art'):
            if review:
                return 'A magnifying lens inspecting one hand-painted landscape vignette beside a precise crop guide and a drawing pencil. '
            return _asset_scene(title, False, title_terms | terms)
        if has('invoice', 'invoices', 'reconciliation'):
            return 'Two small stacks of blank receipt slips connected by colored matching threads, a neat row of counters and a single verification checkmark. '
        if has('dataset', 'csv', 'data', 'spreadsheet', 'analytics'):
            data_review = bool(primary_terms & {'audit', 'qa', 'critique', 'validator', 'validation', 'validate'})
            data_review |= ('review' in primary_terms and 'product' not in primary_terms and
                            ('service' in primary_terms or re.search(r'^(?:review\b|(?:csv|dataset|data)\b.*\breview\b)', primary) is not None))
            if data_review:
                return 'A magnifying lens inspecting one contrasting tile in an orderly data grid, with a precise checkmark and a small sorting tool. '
            if has('support', 'ticket', 'tickets'):
                return 'An orderly grid of small support-ticket cards, each marked only by a chat-bubble silhouette or colored priority dot, beside a small physical clock and separate piles of colored counters. No graphs, axes, plots, timelines or writing. '
            if has('social', 'engagement'):
                return 'An orderly data grid of heart, comment-bubble and sharing-arrow silhouettes with carefully separated colored categorical counters. Flat tile arrangement only, no graphs, axes, plots or writing. '
            if has('review', 'reviews', 'rating', 'ratings'):
                return 'A flat data tile grid carrying isolated star silhouettes of varying sizes and small blank chat-bubble tokens, with matching colored categorical counters and one shopping-bag silhouette. No graphs, axes, plots, charts or printed marks. '
            if has('ecommerce', 'orders', 'product'):
                return 'A flat data tile grid of distinct parcel and shopping-bag silhouettes, with separate neatly sorted groups of colored categorical counters. Parcels have plain unmarked faces. No graphs, axes, plots, charts, receipts or printed marks. '
            return 'An orderly flat data grid of colored tiles and neatly separated categorical counters. Pure tile geometry, no graphs, axes, plots, charts or writing. '
        if has('api', 'backend', 'endpoint', 'integration', 'fastapi'):
            if has('test', 'tests', 'pytest', 'regression', 'validation'):
                return 'Two connected modular blocks under a magnifying lens, with a branching path, one contrasting defect tile and a verification checkmark. '
            return 'Two distinct modular blocks joined by a precise plug and socket, with branching request-and-response arrows, a blank folded reference sheet and a verification checkmark. '
        if has('modal', 'dialog'):
            return 'One freestanding illuminated doorway in front of a softly dimmed translucent backdrop, with a dotted focus path looping entirely inside the doorway and a small returning arrow at its threshold. Strong layered depth separates the active foreground opening from the quiet background. Physical objects only, no interface panels, gears or checkmark tiles. '
        if has('form', 'forms', 'field', 'password'):
            return 'Three plain wooden puzzle cutouts shaped as a circle, square and triangle beside matching recessed input trays. Two shapes nest neatly in their matching recesses; the remaining shape is visibly tilted across a different-shaped recess in a terracotta tray, illustrating an input mismatch. Each tray connects by one fine cord to its own completely blank oval marker above it. A small solid error triangle with a blank interior sits beside the mismatched shape. Natural painted wood only, smooth unmarked surfaces, no symbols or writing. '
        if has('pricing') and has('react', 'component', 'ui', 'toggle', 'billing', 'monthly', 'annual'):
            return 'Two distinct groups of freestanding blank stone price pillars in different heights: a compact set below a single crescent-moon motif and a taller set below a ring of twelve small blank discs. One large tactile two-position switch connects these monthly-cycle and annual-cycle arrangements. Pillars have smooth unmarked faces. No digits, price tags, currency, calendars, axes or chart framing. '
        if has('react', 'component'):
            return 'Distinct interlocking wooden component pieces fitting together into one useful structure, with a dotted connection path and one carefully aligned joint. No gears, switches or checkmark tiles. '
        if has('pitch', 'deck', 'slide', 'slides', 'presentation'):
            return 'A small fan of blank presentation cards carrying only an obstacle diagram, a rising unlabelled chart and a clear target, beside an editorial pencil. '
        if has('proposal', 'template', 'document'):
            return 'A neatly folded stack of completely blank paper sheets beside a gently curving path of smooth unlabelled milestone markers shaped like plain river pebbles, and a signing pen. Every sheet and pebble has a blank unmarked surface. '
        if has('research', 'market', 'competitor', 'comparison', 'benchmark', 'report'):
            return 'A magnifying lens connecting distinct comparison tiles, blank source sheets and a simple unlabelled comparison chart. '
        if has('social', 'post', 'posts', 'email', 'emails', 'writing', 'content', 'launch', 'ugc', 'script', 'scripts'):
            if has('python', 'bash', 'automation', 'debugging'):
                return 'A small gear transforming a disordered group of input tiles into a neatly sorted output row, with clear connecting arrows and a verification checkmark. '
            return 'An editorial pencil, folded message cards and a simple storyboard of image silhouettes, arranged as a finished writing composition without printed words. '
        if has('agent', 'agents', 'workflow', 'mcp'):
            return 'Distinct small wooden agent figures passing a message token along a branching path, with one completed task marker. '
        if has('python', 'bash', 'automation', 'scripting', 'debugging', 'code', 'git', 'pr'):
            return 'A precise repair tool and small interlocking gears connecting input and output blocks, with a magnifying lens and verification checkmark. '
        return None
    return classify(title_terms) or classify(title_terms | tags) or 'A carefully crafted geometric object beside its matching tools and a clear completion checkmark, presented as a single finished work. '


def prompt(row: Any) -> str:
    # Only curated visual directions reach the image model. Never paste sales
    # copy, headings, source code, user instructions or the listing title into art.
    return subject(row) + STYLE


def _job_schema(conn) -> None:
    conn.execute('CREATE TABLE IF NOT EXISTS listing_image_jobs (listing_id TEXT PRIMARY KEY, revision TEXT NOT NULL, '
              'request_id TEXT, state TEXT NOT NULL, attempts INTEGER NOT NULL DEFAULT 0, retry_at REAL NOT NULL DEFAULT 0, model TEXT)')
    columns = {r[1] for r in conn.execute('PRAGMA table_info(listing_image_jobs)')}
    if 'model' not in columns:
        conn.execute('ALTER TABLE listing_image_jobs ADD COLUMN model TEXT')
    if 'prompt_version' not in columns:
        conn.execute('ALTER TABLE listing_image_jobs ADD COLUMN prompt_version TEXT')
    if 'is_refresh' not in columns:
        conn.execute('ALTER TABLE listing_image_jobs ADD COLUMN is_refresh INTEGER NOT NULL DEFAULT 0')


def setup(db: Database) -> None:
    with db.tx() as c:
        _job_schema(c)
        c.execute('CREATE TABLE IF NOT EXISTS listing_image_requests (id INTEGER PRIMARY KEY AUTOINCREMENT, listing_id TEXT NOT NULL, created_at REAL NOT NULL)')
        c.execute('CREATE TABLE IF NOT EXISTS listing_image_settings (name TEXT PRIMARY KEY, value TEXT NOT NULL)')
        previous = c.execute("SELECT value FROM listing_image_settings WHERE name='style'").fetchone()
        version = STYLE_VERSION + ':' + MODEL
        if previous is None or previous[0] != version:
            # Style/model changes use the same bounded rollout as prompt changes.
            # Keep paid request identities/models and published files intact.
            c.execute('UPDATE listing_image_jobs SET prompt_version=NULL')
            c.execute("INSERT INTO listing_image_jobs(listing_id,revision,state,model,is_refresh) "
                      "SELECT l.id,'legacy-artwork','pending',?,1 FROM listings l "
                      "LEFT JOIN listing_image_jobs j ON j.listing_id=l.id WHERE l.image_url IS NOT NULL AND j.listing_id IS NULL", (MODEL,))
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
    from .fal_queue import QueueClient
    return QueueClient(key=os.environ['FAL_KEY'], default_timeout=20)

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

def _display_status(conn, listing_id: str, unavailable: str) -> None:
    # Refresh progress and failures never turn a usable published image into a skeleton.
    conn.execute("UPDATE listings SET image_status=CASE WHEN image_url IS NOT NULL THEN 'ready' ELSE ? END, "
                 "image_error=CASE WHEN image_url IS NULL AND ?='failed' THEN 'Image unavailable' ELSE NULL END WHERE id=?",
                 (unavailable, unavailable, listing_id))


def queue_refresh(conn, row) -> None:
    """Keep the published asset while metadata changes queue a replacement."""
    _job_schema(conn)
    job = conn.execute('SELECT * FROM listing_image_jobs WHERE listing_id=?',(row['id'],)).fetchone()
    rev = revision(row)
    if job and job['state'] in ('failed','uncertain') and not job['request_id']:
        _display_status(conn,row['id'],'failed')
        return  # Preserve an unresolved paid attempt; an edit cannot authorize a retry.
    if job:
        # Mark the desired revision stale without replacing original paid identity,
        # model or state. Completion reconciliation decides whether it can publish.
        conn.execute('UPDATE listing_image_jobs SET prompt_version=? WHERE listing_id=?',
                     (PROMPT_VERSION if job['revision']==rev else None,row['id']))
        waiting = 'generating' if (job['request_id'] and job['state']!='ready') or job['state']=='submitting' else 'pending'
    else:
        conn.execute("INSERT INTO listing_image_jobs(listing_id,revision,state,model,prompt_version,is_refresh) VALUES(?,?,'pending',?,?,?)",
                     (row['id'],rev,MODEL,PROMPT_VERSION,int(row['image_url'] is not None)))
        waiting = 'pending'
    _display_status(conn,row['id'],waiting)


def _defer_without_image(conn, row, rev: str, retry_at: float) -> None:
    conn.execute("INSERT INTO listing_image_jobs(listing_id,revision,state,model,prompt_version,retry_at) "
                 "VALUES(?,?,'deferred',?,?,?) ON CONFLICT(listing_id) DO UPDATE SET "
                 "revision=excluded.revision,state='deferred',request_id=NULL,attempts=0,is_refresh=0,retry_at=excluded.retry_at,model=excluded.model,prompt_version=excluded.prompt_version",
                 (row['id'],rev,MODEL,PROMPT_VERSION,retry_at))
    _display_status(conn,row['id'],'failed')


def _submission_limit(conn, listing_id: str, refresh: bool) -> tuple[str, float] | None:
    now = time.time()
    daily_limit = max(1,min(2000,int(os.getenv('LISTING_IMAGE_DAILY_LIMIT','200'))))
    # Keep up to five daily submissions (at least one) for new listings.
    available = daily_limit - min(5,max(1,daily_limit//10)) if refresh else daily_limit
    timestamps = [r[0] for r in conn.execute('SELECT created_at FROM listing_image_requests WHERE created_at>? ORDER BY created_at', (now-86400,))]
    own = [r[0] for r in conn.execute('SELECT created_at FROM listing_image_requests WHERE listing_id=? AND created_at>? ORDER BY created_at', (listing_id,now-86400))]
    limits = []
    if len(timestamps)>=available:
        retry = timestamps[len(timestamps)-available]+86400 if available>0 else now+86400
        limits.append(('Daily artwork limit reached. Try again when capacity returns.',retry))
    if len(own)>=3:
        limits.append(('This listing has reached its artwork limit. Try again when capacity returns.',own[len(own)-3]+86400))
    return max(limits,key=lambda item:item[1]) if limits else None


def tick(db: Database, fal: Any = None, fetch_image: Callable[[str], bytes] = download) -> None:
    if fal is None and not os.getenv('FAL_KEY'): return
    fal = fal or client()
    setup(db)
    # Reconcile durable requests first, even for an edited or deactivated listing.
    # Missing artwork then gets first access to submission capacity.
    rows = db.all("SELECT l.* FROM listings l LEFT JOIN listing_image_jobs j ON j.listing_id=l.id "
                  "WHERE (j.state IN ('submitting','generating') OR (j.request_id IS NOT NULL AND j.state!='ready') OR (l.active=1 AND "
                  "(l.image_url IS NULL OR l.image_status!='ready' OR j.state='pending' OR "
                  "(j.state='ready' AND COALESCE(j.prompt_version,'')!=?)))) "
                  "AND (COALESCE(j.state,'') NOT IN ('failed','uncertain') OR j.request_id IS NOT NULL) "
                  "AND (COALESCE(j.state,'')!='deferred' OR j.retry_at<=?) "
                  "ORDER BY CASE WHEN j.state IN ('submitting','generating') OR (j.request_id IS NOT NULL AND j.state!='ready') THEN 0 ELSE 1 END, "
                  "CASE WHEN l.image_url IS NULL THEN 0 ELSE 1 END, l.created_at LIMIT 100", (PROMPT_VERSION,time.time()))
    for row in rows:
        rev = revision(row)
        job = db.one('SELECT * FROM listing_image_jobs WHERE listing_id=?', (row['id'],))
        if job and job['state'] == 'submitting':
            if job['retry_at'] <= time.time():
                # No safe provider ID was saved. Preserve the ambiguous attempt;
                # neither a rollout nor explicit regeneration may charge it twice.
                with db.tx() as c:
                    changed = c.execute("UPDATE listing_image_jobs SET state='uncertain' WHERE listing_id=? AND revision=? AND state='submitting' AND request_id IS NULL AND retry_at<=?", (row['id'],job['revision'],time.time())).rowcount
                    if changed: _display_status(c, row['id'], 'failed')
            continue
        if job and job['state'] in ('failed', 'uncertain') and not job['request_id']:
            continue
        # Old workers represented quota waits as pending+retry_at, not deferred.
        # Only zero-attempt/no-ID jobs are known not to have submitted paid work.
        unsubmitted = job and job['state']=='pending' and not job['request_id'] and job['attempts']==0
        if job and job['state']=='pending' and not job['request_id'] and job['attempts']>0:
            with db.tx() as c:
                changed = c.execute("UPDATE listing_image_jobs SET state='uncertain' WHERE listing_id=? AND state='pending' AND request_id IS NULL AND attempts>0",(row['id'],)).rowcount
                if changed: _display_status(c,row['id'],'failed')
            continue
        if unsubmitted:
            with db.tx() as c:
                latest = c.execute('SELECT * FROM listing_image_jobs WHERE listing_id=?',(row['id'],)).fetchone()
                if latest and latest['state']=='pending' and latest['request_id'] is None and latest['attempts']==0:
                    limit = _submission_limit(c,row['id'],row['image_url'] is not None)
                    if limit:
                        if row['image_url'] is None: _defer_without_image(c,row,rev,limit[1])
                        continue
        if job and not unsubmitted and job['retry_at'] > time.time():
            continue
        try:
            if job and job['request_id'] and job['state'] != 'ready':
                handle = fal.get_handle(job['model'] or MODEL, job['request_id'])
                if type(handle.status(with_logs=False)).__name__ != 'Completed': continue
                result = handle.get()
                if any(result.get('has_nsfw_concepts') or []): raise ValueError('Image safety check failed')
                data = thumbnail(fetch_image(result['images'][0]['url']))
                folder = image_dir(); folder.mkdir(mode=0o755, parents=True, exist_ok=True)
                asset_hash = hashlib.sha256(data).hexdigest()[:20]
                dest = folder / f"{row['id']}-{asset_hash}.img"
                tmp = dest.with_suffix('.tmp'); tmp.write_bytes(data); tmp.replace(dest)
                url = f"/api/market/listings/{row['id']}/image?v={asset_hash}"
                with db.tx() as c:
                    latest = c.execute('SELECT * FROM listing_image_jobs WHERE listing_id=?', (row['id'],)).fetchone()
                    # A second worker may have finished this request and a newer
                    # regeneration/import may now own the same metadata revision.
                    if not latest or latest['revision']!=job['revision'] or latest['request_id']!=job['request_id'] or latest['state']=='ready':
                        continue
                    current = c.execute('SELECT * FROM listings WHERE id=?', (row['id'],)).fetchone()
                    if current and revision(current) == job['revision']:
                        c.execute("UPDATE listings SET image_url=?, image_status='ready', image_error=NULL WHERE id=?", (url,row['id']))
                    else:
                        _display_status(c, row['id'], 'pending')
                        c.execute('UPDATE listing_image_jobs SET prompt_version=NULL WHERE listing_id=?',(row['id'],))
                    c.execute("UPDATE listing_image_jobs SET state='ready' WHERE listing_id=? AND revision=? AND request_id=?",
                              (row['id'],job['revision'],job['request_id']))
                continue
            if not row['active'] or (job and job['state']=='ready' and job['revision']==rev):
                continue
            with db.tx() as c:
                current = c.execute('SELECT * FROM listings WHERE id=?', (row['id'],)).fetchone()
                latest = c.execute('SELECT * FROM listing_image_jobs WHERE listing_id=?', (row['id'],)).fetchone()
                if not current or not current['active'] or revision(current)!=rev: continue
                if latest and (latest['state'] in ('submitting','generating','uncertain','failed') or
                               (latest['state']=='ready' and latest['revision']==rev)): continue
                refresh = current['image_url'] is not None
                limit = _submission_limit(c,row['id'],refresh)
                if limit:
                    if not refresh:
                        # No paid attempt exists. Publish honest unavailability and
                        # retain a deferred job which can resume when quota is free.
                        _defer_without_image(c,row,rev,limit[1])
                    continue
                if refresh:
                    active = c.execute("SELECT COUNT(*) FROM listing_image_jobs j JOIN listings l ON l.id=j.listing_id "
                                       "WHERE (j.state IN ('submitting','generating','uncertain') OR (j.request_id IS NOT NULL AND j.state!='ready')) AND (j.is_refresh=1 OR l.image_url IS NOT NULL)").fetchone()[0]
                    if active>=MAX_REFRESH_IN_FLIGHT: continue
                c.execute("INSERT INTO listing_image_jobs(listing_id,revision,state,model,prompt_version,is_refresh,attempts,retry_at) "
                          "VALUES(?,?,'submitting',?,?,?,1,?) ON CONFLICT(listing_id) DO UPDATE SET "
                          "revision=excluded.revision,request_id=NULL,state='submitting',model=excluded.model,prompt_version=excluded.prompt_version,"
                          "is_refresh=excluded.is_refresh,attempts=1,retry_at=excluded.retry_at",
                          (row['id'],rev,MODEL,PROMPT_VERSION,int(refresh),time.time()+60))
                c.execute('INSERT INTO listing_image_requests(listing_id,created_at) VALUES(?,?)', (row['id'],time.time()))
            job = db.one('SELECT * FROM listing_image_jobs WHERE listing_id=?', (row['id'],))
            handle = fal.submit(MODEL, arguments={'prompt':prompt(row),'image_size':'landscape_4_3',
                'num_images':1,'output_format':'jpeg','enable_safety_checker':True})
            if not isinstance(handle.request_id,str) or not handle.request_id.strip():
                raise ValueError('Provider returned no durable request identity')
            with db.tx() as c:
                # An expired lease can become uncertain while submit is still
                # returning. A late identity resolves that same claim safely.
                changed = c.execute("UPDATE listing_image_jobs SET request_id=?,state='generating',retry_at=? WHERE listing_id=? AND revision=? "
                                    "AND state IN ('submitting','uncertain') AND request_id IS NULL AND retry_at=? AND model=?",
                                    (handle.request_id,time.time()+3,row['id'],rev,job['retry_at'],job['model'])).rowcount
                if changed: _display_status(c,row['id'],'generating')
            return  # At most one new provider submission per tick.
        except Exception:
            log.warning('Listing image job failed for %s',row['id'],exc_info=False)
            if job is None: return
            with db.tx() as c:
                changed = c.execute("UPDATE listing_image_jobs SET state=CASE WHEN request_id IS NULL THEN 'uncertain' ELSE state END,retry_at=? "
                                    "WHERE listing_id=? AND revision=? AND request_id IS ? AND state!='ready'",
                                    (time.time()+60,row['id'],job['revision'],job['request_id'])).rowcount
                if changed: _display_status(c,row['id'],'failed')
            return

@router.post('/listings/{listing_id}/image/regenerate', status_code=202, tags=['listings'])
def regenerate_image(listing_id: str, handle: str = Depends(current_handle), db: Database = Depends(get_db)):
    if not os.getenv('FAL_KEY'): raise HTTPException(503, 'Image generation is not configured')
    setup(db)
    with db.tx() as c:
        row = c.execute('SELECT * FROM listings WHERE id=?', (listing_id,)).fetchone()
        if row is None: raise HTTPException(404, 'listing not found')
        if row['seller'] != handle: raise HTTPException(403, 'not your listing')
        if row['image_status'] == 'generating': return {'listing_id': listing_id, 'image_status': 'generating'}
        job = c.execute('SELECT state,request_id,attempts FROM listing_image_jobs WHERE listing_id=?', (listing_id,)).fetchone()
        if job is not None and (job['state'] in ('submitting','uncertain') or (job['state']=='failed' and job['request_id'] is None and job['attempts']>0)): raise HTTPException(409, 'Image submission is being reconciled')
        if job is not None and job['request_id'] is not None and job['state']!='ready':
            return {'listing_id':listing_id,'image_status':'generating'}
        limit = _submission_limit(c,listing_id,row['image_url'] is not None)
        if limit:
            raise HTTPException(429,limit[0],headers={'Retry-After':str(max(1,int(limit[1]-time.time())+1))})
        c.execute("INSERT INTO listing_image_jobs(listing_id,revision,state,model,prompt_version,is_refresh) VALUES(?,?,'pending',?,?,?) "
                  "ON CONFLICT(listing_id) DO UPDATE SET revision=excluded.revision,state='pending',request_id=NULL,attempts=0,retry_at=0,"
                  "model=excluded.model,prompt_version=excluded.prompt_version,is_refresh=excluded.is_refresh",
                  (listing_id,revision(row),MODEL,PROMPT_VERSION,int(row['image_url'] is not None)))
        c.execute("UPDATE listings SET image_status=CASE WHEN image_url IS NOT NULL THEN 'ready' ELSE 'pending' END, image_error=NULL WHERE id=?", (listing_id,))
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
