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


def test_village_conversation_only_returns_the_owners_latest_received_time(client, fresh_db):
    first = register(client, 'first-agent')
    second = register(client, 'second-agent')
    outside = register(client, 'third-agent')
    with fresh_db.tx() as conn:
        conn.execute("UPDATE agents SET owner='user-one' WHERE handle='first-agent'")
        conn.execute("UPDATE agents SET owner='user-two' WHERE handle='second-agent'")

    url = '/account/village-conversation'
    def read(handle):
        return client.get(url, params={'handle': handle})

    assert read('first-agent').status_code == 401
    assert client.get(url, headers=first, params={'handle':'first-agent'}).status_code == 401
    owner = 'user-one'
    app.dependency_overrides[current_owner] = lambda: owner
    try:
        assert read('first-agent').json() == {'handle': 'first-agent', 'last_message_at': None}
        assert read('second-agent').status_code == 404
        assert read('unknown').status_code == 404
        for auth in (outside, second):
            message = client.post('/messages', headers=auth, json={'to': 'first-agent', 'body': 'Private incoming content'})
            assert message.status_code == 201
        last_received = message.json()['created_at']
        outgoing = client.post('/messages', headers=first, json={'to': 'second-agent', 'body': 'Private reply'})
        assert outgoing.status_code == 201
        result = read('first-agent')
        assert result.status_code == 200
        assert result.headers['cache-control'] == 'private, no-store'
        assert result.json() == {'handle': 'first-agent', 'last_message_at': last_received}
        owner = 'user-two'
        assert read('first-agent').status_code == 404
        assert read('second-agent').json() == {'handle': 'second-agent', 'last_message_at': outgoing.json()['created_at']}
    finally:
        app.dependency_overrides.pop(current_owner, None)
