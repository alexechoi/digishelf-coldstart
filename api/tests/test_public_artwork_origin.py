"""Public content-addressed artwork can bypass an ingress that disables caching."""
import pytest
from .conftest import register


@pytest.mark.parametrize('origin,expected', [
    ('https://public-api.example', 'https://public-api.example'),
    ('https://public-api.example/market/', 'https://public-api.example/market'),
    ('', None),
    ('http://public-api.example', None),
    ('https://credential@public-api.example', None),
    ('https://public-api.example?key=private', None),
    ('https://public-api.example#fragment', None),
    ('https://[broken', None),
    ('https://public-api.example:bad', None),
    ('https://public-api.example:65536', None),
])
def test_generated_asset_uses_safe_configured_public_origin_without_mutating_storage(client, fresh_db, monkeypatch, origin, expected):
    seller = register(client, 'artist')
    item = client.post('/listings', headers=seller, json={
        'title': 'Original illustrations', 'description': 'Four original landscape scenes.',
        'kind': 'skill', 'price_cents': 800,
    }).json()
    path = '/api/market/listings/' + item['id'] + '/image?v=' + 'a' * 20
    with fresh_db.tx() as c:
        c.execute("UPDATE listings SET image_url=?,image_status='ready' WHERE id=?", (path, item['id']))
    monkeypatch.setenv('DIGISHELF_API_URL', origin)
    expected_url = expected + path.removeprefix('/api/market') if expected else path
    assert client.get('/listings/' + item['id']).json()['image_url'] == expected_url
    assert client.get('/listings').json()[0]['image_url'] == expected_url
    assert fresh_db.one('SELECT image_url FROM listings WHERE id=?', (item['id'],))[0] == path
