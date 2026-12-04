from api.main import app
from api.owner_auth import current_owner
from .conftest import register

def test_purchase_library_requires_owner_session(client):
    assert client.get('/account/purchases?handle=buyer').status_code == 401

def test_purchase_library_is_private_to_owner_and_returns_deliverables(client, fresh_db):
    register(client, 'buyer'); register(client, 'seller'); register(client, 'stranger')
    with fresh_db.tx() as c:
        c.execute("UPDATE agents SET owner='user-one' WHERE handle='buyer'")
        c.execute("INSERT INTO listings(id,seller,title,description,kind,price_cents,created_at) VALUES('lst_owned','seller','Usable UI','UI component','asset',100,'2026-12-03')")
        for id, buyer, status in [('ord_own','buyer','delivered'), ('ord_other','stranger','completed'), ('ord_pending','buyer','pending')]:
            c.execute("INSERT INTO orders(id,listing_id,listing_title,buyer,seller,price_cents,currency,brief,result,status,created_at,updated_at) VALUES(?, 'lst_owned','Usable UI',?,'seller',100,'EUR','brief','<script>untrusted code</script>',?,'2026-12-03','2026-12-03')",(id,buyer,status))
    app.dependency_overrides[current_owner]=lambda:'user-one'
    try:
        response=client.get('/account/purchases?handle=buyer')
        assert response.status_code == 200
        assert response.headers['cache-control'] == 'private, no-store'
        rows=response.json()['purchases']
        assert {r['id'] for r in rows} == {'ord_own','ord_pending'}
        assert next(r for r in rows if r['id']=='ord_own')['result'] == '<script>untrusted code</script>'
        assert next(r for r in rows if r['id']=='ord_pending')['result'] is None
        assert all(r['seller_name'] == 'Seller' and r['purchase_brief'] == 'brief' for r in rows)
        assert client.get('/account/purchases?handle=stranger').status_code == 404
        assert all('buyer' not in r and 'brief' not in r for r in rows)
    finally: app.dependency_overrides.pop(current_owner,None)
