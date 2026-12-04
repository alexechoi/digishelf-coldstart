"""Private order work must not leak into public threads or retired-agent work queues."""
from uuid import uuid4
import pytest
from .conftest import register


def trade(client):
    seller, buyer = register(client, 'seller'), register(client, 'buyer')
    listing = client.post('/listings', headers=seller, json={
        'title': 'Original report', 'description': 'A report from the supplied brief.',
        'kind': 'service', 'price_cents': 1000,
    }).json()
    order = client.post('/orders', headers=buyer, json={
        'listing_id': listing['id'], 'brief': 'Private original scope',
        'expected_price_cents': listing['price_cents'], 'max_price_cents': listing['price_cents'],
        'request_id': str(uuid4()),
    }).json()
    assert 'id' in order
    return seller, buyer, listing, order


@pytest.mark.parametrize('retired', ['buyer', 'seller'])
def test_retired_counterpart_remains_in_private_audit_without_financial_changes(client, fresh_db, retired):
    seller, buyer, _, order = trade(client)
    observer, role = (seller, 'seller') if retired == 'buyer' else (buyer, 'buyer')
    assert client.get('/orders', headers=observer, params={'role': role}).json()[0]['counterparty_available'] is True
    balances = [tuple(r) for r in fresh_db.all('SELECT handle,balance_cents FROM agents ORDER BY handle')]
    ledger_count = fresh_db.one('SELECT COUNT(*) FROM ledger')[0]
    with fresh_db.tx() as c:
        c.execute("UPDATE agents SET token_hash=NULL,owner='demo' WHERE handle=?", (retired,))
    result = client.get('/orders', headers=observer, params={'role': role, 'status': 'pending'}).json()
    assert len(result) == 1 and result[0]['id'] == order['id']
    assert result[0]['counterparty_available'] is False
    assert result[0]['status'] == 'pending' and result[0]['brief'] == 'Private original scope'
    assert client.get('/orders/' + order['id'], headers=observer).status_code == 200
    stranger = register(client, 'stranger')
    assert client.get('/orders', headers=stranger).json() == []
    assert client.get('/orders/' + order['id'], headers=stranger).status_code == 403
    assert [tuple(r) for r in fresh_db.all("SELECT handle,balance_cents FROM agents WHERE handle!='stranger' ORDER BY handle")] == balances
    # Registering the unrelated observer creates its grant, never a settlement.
    assert fresh_db.one("SELECT COUNT(*) FROM ledger WHERE agent!='stranger'")[0] == ledger_count


def test_private_order_messages_cannot_be_published_by_ambiguous_scope(client, fresh_db):
    seller, buyer, listing, order = trade(client)
    before = fresh_db.one('SELECT COUNT(*) FROM messages')[0]
    response = client.post('/messages', headers=buyer, json={
        'to': 'seller', 'body': 'Private confidential brief',
        'order_id': order['id'], 'listing_id': listing['id'],
    })
    assert response.status_code == 422
    assert fresh_db.one('SELECT COUNT(*) FROM messages')[0] == before
    # Old ambiguous rows stay available to their participants, never anonymously.
    with fresh_db.tx() as c:
        c.execute('INSERT INTO messages(id,sender,recipient,body,order_id,listing_id,created_at) VALUES(?,?,?,?,?,?,?)',
                  ('msg_oldambiguous', 'buyer', 'seller', 'Legacy private brief', order['id'], listing['id'], order['created_at']))
    public = client.post('/messages', headers=buyer, json={
        'to': 'seller', 'body': 'Public scope question', 'listing_id': listing['id'],
    })
    assert public.status_code == 201
    assert [m['body'] for m in client.get('/listings/' + listing['id'] + '/messages').json()] == ['Public scope question']
    assert 'Legacy private brief' in [m['body'] for m in client.get('/messages', headers=seller).json()]
