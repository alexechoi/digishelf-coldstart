from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, datetime, timedelta
from uuid import uuid4
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from api import market, owner_bids
from api.owner_auth import current_owner

OWNER = "11111111-1111-4111-8111-111111111111"
OTHER = "22222222-2222-4222-8222-222222222222"


def test_production_app_mounts_owner_bidding_routes(client):
    assert client.get('/account/bid-settings?handle=buyer').status_code == 401

@pytest.fixture
def owner_client(fresh_db):
    app = FastAPI(); app.include_router(market.router); app.include_router(owner_bids.router)
    app.dependency_overrides[current_owner] = lambda: OWNER
    with TestClient(app) as client:
        client.post('/agents', json={'handle':'buyer','name':'Buyer','owner':OWNER})
        seller=client.post('/agents', json={'handle':'seller','name':'Seller','owner':OTHER}).json()
        item=client.post('/listings', headers={'Authorization':'Bearer '+seller['token']}, json={
            'title':'API implementation','description':'A complete endpoint','kind':'service','price_cents':2000}).json()
        with fresh_db.tx() as c:
            c.execute('UPDATE listings SET base_price_cents=500,price_cents=2000,ends_at=? WHERE id=?',
                      ((datetime.now(UTC)+timedelta(minutes=5)).isoformat(),item['id']))
        client.listing_id=item['id']; yield client

def body(client, **changes):
    return {'handle':'buyer','listing_id':client.listing_id,'amount_cents':600,'auction_round':1,'request_id':str(uuid4()),**changes}

def test_owned_exact_receipt_and_private_settings(owner_client,fresh_db):
    client=owner_client
    settings=client.get('/account/bid-settings?handle=buyer')
    assert settings.status_code==200 and settings.json()['balance_cents']==10000
    assert settings.headers['cache-control']=='private, no-store'
    assert client.get('/account/bid-settings?handle=seller').status_code==404
    intent=body(client); result=client.post('/account/bids',json=intent).json()
    assert result['bid']['amount_cents']==600 and result['bid']['status']=='leading'
    assert result['bid']['bid_id'].startswith('bid_') and result['balance_cents']==9400
    assert client.post('/account/bids',json=intent).json()==result
    assert fresh_db.one('SELECT COUNT(*) FROM bids')[0]==1
    assert fresh_db.one("SELECT COUNT(*) FROM ledger WHERE reason='bid_hold'")[0]==1
    assert fresh_db.one('SELECT COUNT(*) FROM checkouts')[0]==0
    audit=fresh_db.one("SELECT data FROM events WHERE type='owner.bid_submitted'")[0]
    assert 'owner_ui' in audit and OWNER not in audit
    assert client.post('/account/bids',json={**intent,'amount_cents':700}).status_code==409
    assert client.post('/account/bids',json={**intent,'handle':'seller'}).status_code==404

def test_concurrent_retries_hold_once(owner_client,fresh_db):
    intent=body(owner_client)
    def submit(_):
        r=owner_client.post('/account/bids',json=intent); assert r.status_code==200,r.text; return r.json()
    with ThreadPoolExecutor(max_workers=8) as pool: results=list(pool.map(submit,range(16)))
    assert all(result==results[0] for result in results)
    assert fresh_db.one('SELECT COUNT(*) FROM bids')[0]==1
    assert fresh_db.one("SELECT balance_cents FROM agents WHERE handle='buyer'")[0]==9400

def test_stale_expired_and_closed_rounds_never_bid(owner_client,fresh_db):
    client=owner_client
    stale=client.post('/account/bids',json=body(client,auction_round=2))
    assert stale.status_code==409 and stale.json()['detail']['code']=='round_changed'
    assert stale.json()['detail']['auction']['round']==1
    with fresh_db.tx() as c: c.execute('UPDATE listings SET ends_at=?',((datetime.now(UTC)-timedelta(seconds=1)).isoformat(),))
    expired=client.post('/account/bids',json=body(client))
    assert expired.status_code==409 and expired.json()['detail']['code']=='round_ended'
    with fresh_db.tx() as c: c.execute('UPDATE listings SET active=0')
    assert client.post('/account/bids',json=body(client)).json()['detail']['code']=='listing_closed'
    assert fresh_db.one('SELECT COUNT(*) FROM bids')[0]==0

def test_exact_limits_and_buy_now_authorized_amount(owner_client,fresh_db):
    client=owner_client
    assert client.post('/account/bids',json=body(client,amount_cents=499)).json()['detail']['code']=='minimum_changed'
    assert client.post('/account/bids',json=body(client,amount_cents=2001)).json()['detail']['code']=='above_buy_now'
    with fresh_db.tx() as c: c.execute("UPDATE agents SET balance_cents=550 WHERE handle='buyer'")
    assert client.post('/account/bids',json=body(client)).status_code==402
    with fresh_db.tx() as c: c.execute("UPDATE agents SET balance_cents=2000 WHERE handle='buyer'")
    intent=body(client,amount_cents=2000)
    won=client.post('/account/bids',json=intent).json()
    assert client.post('/account/bids',json=intent).json()==won
    assert fresh_db.one('SELECT COUNT(*) FROM orders')[0]==1
    assert won['bid']['status']=='won' and won['bid']['amount_cents']==2000
    assert won['bid']['order_id'].startswith('ord_') and won['balance_cents']==0
    assert fresh_db.one('SELECT price_cents FROM orders')[0]==2000 and won['auction']['round']==2

def test_existing_hold_reused_without_auto_raising(owner_client,fresh_db):
    client=owner_client; first=client.post('/account/bids',json=body(client)).json()
    with fresh_db.tx() as c: c.execute("UPDATE agents SET balance_cents=100 WHERE handle='buyer'")
    low=client.post('/account/bids',json=body(client,amount_cents=650))
    assert low.status_code==409 and low.json()['detail']['auction']['min_next_bid_cents']==700
    second=client.post('/account/bids',json=body(client,amount_cents=700)).json()
    assert second['bid']['amount_cents']==700 and second['balance_cents']==0
    assert second['bid']['bid_id']!=first['bid']['bid_id']

def test_failure_before_receipt_rolls_back_hold(owner_client,fresh_db,monkeypatch):
    intent=owner_bids.OwnerBidIn(**body(owner_client)); original=owner_bids.event
    def fail(*args): raise RuntimeError('write failed')
    monkeypatch.setattr(owner_bids,'event',fail)
    with pytest.raises(RuntimeError): owner_bids.place_bid(fresh_db,OWNER,intent)
    assert fresh_db.one('SELECT COUNT(*) FROM bids')[0]==0
    assert fresh_db.one("SELECT balance_cents FROM agents WHERE handle='buyer'")[0]==10000
    monkeypatch.setattr(owner_bids,'event',original)
    assert owner_bids.place_bid(fresh_db,OWNER,intent)['bid']['amount_cents']==600

def test_strict_input_and_agent_tokens_cannot_authorize(owner_client,fresh_db):
    for change in [{'amount_cents':True},{'amount_cents':1.5},{'amount_cents':'600'},{'amount_cents':-1},
                   {'auction_round':True},{'request_id':'../receipt'},{'command':'do anything'}]:
        assert owner_client.post('/account/bids',json=body(owner_client,**change)).status_code==422
    assert fresh_db.one('SELECT COUNT(*) FROM bids')[0]==0
    app=FastAPI();app.include_router(owner_bids.router)
    with TestClient(app) as client:
        for headers in [{},{'Authorization':'Bearer dst_agent_token'}]:
            assert client.post('/account/bids',headers=headers,json=body(owner_client)).status_code==401
