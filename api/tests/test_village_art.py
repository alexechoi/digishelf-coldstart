from hashlib import sha256
from pathlib import Path

import pytest
from api import village_art


def test_exact_public_pack_is_identical_and_immutable(client):
    assert len(village_art.NAMES) == len(village_art.ASSETS) == 20
    source = Path(__file__).resolve().parents[2] / 'web/public/willowbay/assets'
    for name in village_art.NAMES:
        pixels = (source / name).read_bytes()
        digest = sha256(pixels).hexdigest()
        route = f'/village-art/{digest}/{name}'
        response = client.get(route)
        assert response.status_code == 200 and response.content == pixels
        assert response.headers['content-type'] == 'image/webp'
        assert response.headers['cache-control'] == 'public, max-age=31536000, immutable'
        assert response.headers['x-content-type-options'] == 'nosniff'
        assert response.headers['etag'] == f'"{digest}"'
        cached = client.get(route, headers={'If-None-Match':response.headers['etag']})
        assert cached.status_code == 304 and not cached.content
        assert cached.headers['cache-control'] == response.headers['cache-control']
        assert client.head(route).status_code == 200


@pytest.mark.parametrize('path', [
    '/village-art/' + '0'*64 + '/christmas-market.webp',
    '/village-art/unknown/private.env', '/village-art/.env', '/village-art/deploy/runtime.env',
    '/village-art/hash/%2E%2E%2F.env', '/village-art/hash/https:%2F%2Fexample.com/private',
    '/village-art/hash/scout-thinking.webp%00', '/village-art/hash/no-such.webp',
])
def test_private_unknown_old_hash_and_encoded_paths_are_never_served_or_cached(client,path):
    response=client.get(path)
    assert response.status_code==404
    assert response.headers['cache-control']=='no-store'
    assert not response.content
