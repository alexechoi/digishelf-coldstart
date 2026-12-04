"""Immutable, public bundled village pixels. Never proxy or inspect arbitrary files."""
from hashlib import sha256
from pathlib import Path

from fastapi import APIRouter, Request
from fastapi.responses import Response

NAMES = (
    'christmas-market.webp', 'you-sprite.webp', 'you-walk.webp', 'you-thinking.webp',
    'scout-walk.webp', 'scribe-walk.webp', 'wayfinder-walk.webp', 'editor-walk.webp',
    'scout-thinking.webp', 'scribe-thinking.webp', 'wayfinder-thinking.webp', 'editor-thinking.webp',
    '01-navy-blazer-walk.webp', '02-black-blazer-walk.webp', '03-navy-hoodie-walk.webp',
    '04-white-tee-walk.webp', '05-striped-sweater-walk.webp', '06-black-jacket-walk.webp',
    '07-round-glasses-walk.webp', '08-david-walk.webp',
)
_PACKAGED = Path(__file__).parent / 'village_art'
_REPOSITORY = Path(__file__).resolve().parents[3] / 'web/public/willowbay/assets'
# Read the fixed public pack once. A missing pack leaves ordinary local artwork usable.
_FOLDER = _PACKAGED if _PACKAGED.is_dir() else _REPOSITORY
ASSETS = {}
for _name in NAMES:
    try:
        _pixels = (_FOLDER / _name).read_bytes()
    except OSError:
        continue
    ASSETS[_name] = (sha256(_pixels).hexdigest(), _pixels)

router = APIRouter()


@router.api_route('/village-art/{digest}/{name}', methods=['GET', 'HEAD'], include_in_schema=False)
def image(digest: str, name: str, request: Request):
    asset = ASSETS.get(name)
    if not asset or digest != asset[0]:
        return Response(status_code=404, headers={'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff'})
    headers = {'Cache-Control': 'public, max-age=31536000, immutable',
               'ETag': '"' + digest + '"', 'X-Content-Type-Options': 'nosniff'}
    if request.headers.get('if-none-match') in (headers['ETag'], 'W/' + headers['ETag'], '*'):
        return Response(status_code=304, headers=headers)
    return Response(asset[1], media_type='image/webp', headers=headers)


@router.get('/village-art/{invalid:path}', include_in_schema=False)
def missing(invalid: str):
    return Response(status_code=404, headers={'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff'})
