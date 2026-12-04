"""Authenticated exact agent bids share auction effects, never owner identity."""
from concurrent.futures import ThreadPoolExecutor
from datetime import UTC,datetime,timedelta
from uuid import uuid4
import pytest
from api import auctions
from .conftest import register
from .test_market import new_listing


def setup(client):
    seller,buyer=register(client,'seller'),register(client,'buyer')
    row=new_listing(client,seller,price=5000)
    observed=client.get('/listings/'+row['id']).json()
    body={'amount_cents':5000,'auction_round':observed['auction']['round'],'request_id':str(uuid4())}
    return seller,buyer,row,body


def path(row):return '/listings/'+row['id']+'/bids/intent'


def test_concurrent_buy_now_replay_has_one_bid_order_and_debit(client,fresh_db):
    _,buyer,row,body=setup(client)
    with ThreadPoolExecutor(max_workers=8) as pool:
        responses=list(pool.map(lambda _:client.post(path(row),headers=buyer,json=body),range(16)))
    assert all(r.status_code in (200,201) for r in responses)
    assert len({r.json()['bid_id'] for r in responses})==1
    assert len({r.json()['order_id'] for r in responses})==1
    assert client.get('/me',headers=buyer).json()['balance_cents']==5000
    assert fresh_db.one('SELECT COUNT(*) FROM orders')[0]==1
    assert fresh_db.one('SELECT COUNT(*) FROM agent_bid_requests')[0]==1
    assert fresh_db.one("SELECT COUNT(*) FROM ledger WHERE reason='escrow'")[0]==1
    assert responses[0].json()['round']==body['auction_round']
    assert client.get('/listings/'+row['id']).json()['auction']['round']==body['auction_round']+1


@pytest.mark.parametrize('first,second',[('/bids','/bids/intent'),('/bids/intent','/bids')])
def test_aliases_share_receipt_and_replay_before_mutable_auction_checks(client,first,second):
    seller,buyer,row,body=setup(client)
    base='/listings/'+row['id']
    initial=client.post(base+first,headers=buyer,json=body)
    client.patch(base,headers=seller,json={'active':False,'price_cents':1000})
    replay=client.post(base+second,headers=buyer,json=body)
    assert replay.status_code==200 and replay.json()==initial.json()


@pytest.mark.parametrize('changed',[{'amount_cents':4900},{'auction_round':2}])
def test_changed_intent_payload_conflicts(client,changed):
    _,buyer,row,body=setup(client)
    first=client.post(path(row),headers=buyer,json=body).json()
    response=client.post(path(row),headers=buyer,json={**body,**changed})
    assert response.status_code==409 and response.json()['detail']['code']=='request_conflict'
    assert client.get('/me',headers=buyer).json()['balance_cents']==5000
    assert first['status']=='won'


@pytest.mark.parametrize('change',[{'auction_round':2},{'amount_cents':5001},{'amount_cents':1000}])
def test_stale_round_and_changed_bounds_do_not_place_a_bid(client,fresh_db,change):
    _,buyer,row,body=setup(client)
    response=client.post(path(row),headers=buyer,json={**body,**change})
    assert response.status_code==409
    assert fresh_db.one('SELECT COUNT(*) FROM bids')[0]==0
    assert client.get('/me',headers=buyer).json()['balance_cents']==10000


def test_expired_round_is_refused_without_inference_or_automatic_requote(client,fresh_db):
    _,buyer,row,body=setup(client)
    with fresh_db.tx() as c:c.execute('UPDATE listings SET ends_at=? WHERE id=?',((datetime.now(UTC)-timedelta(seconds=1)).isoformat(),row['id']))
    response=client.post(path(row),headers=buyer,json=body)
    assert response.status_code==409 and response.json()['detail']['code']=='round_ended'
    assert fresh_db.one('SELECT COUNT(*) FROM agent_bid_requests')[0]==0


@pytest.mark.parametrize('bad',[{'auction_round':True},{'auction_round':'1'},{'amount_cents':True},
    {'amount_cents':1400.5},{'request_id':'not-uuid'},{'handle':'seller'}])
def test_agent_financial_body_is_strict_without_actor_selection(client,fresh_db,bad):
    _,buyer,row,body=setup(client)
    assert client.post(path(row),headers=buyer,json={**body,**bad}).status_code==422
    assert fresh_db.one('SELECT COUNT(*) FROM bids')[0]==0


def test_agent_receipts_are_authenticated_private_and_immutable_actor_scoped(client):
    _,buyer,row,body=setup(client)
    stranger=register(client,'stranger')
    result=client.post(path(row),headers=buyer,json=body).json()
    receipt='/me/bid-intents/'+body['request_id']
    assert client.get(receipt).status_code==401
    assert client.get(receipt,headers=stranger).status_code==404
    own=client.get(receipt,headers=buyer)
    assert own.status_code==200 and own.headers['cache-control']=='private, no-store' and own.json()==result
    # Same UUID on another agent is a new intent, never another owner's receipt.
    other=client.post(path(row),headers=stranger,json={**body,'auction_round':2}).json()
    assert other['bid_id']!=result['bid_id']
    public=client.get('/listings/'+row['id']+'/bids').json()
    assert 'request_id' not in str(public) and body['request_id'] not in str(public)
    assert body['request_id'] not in str(client.get('/events').json())


def test_failed_effects_roll_back_bid_hold_order_and_receipt(client,fresh_db,monkeypatch):
    _,buyer,row,body=setup(client)
    original=auctions.bid
    def fail(*args,**kwargs):
        original(*args,**kwargs)
        raise RuntimeError('private simulated interrupted commit')
    monkeypatch.setattr(auctions,'bid',fail)
    with pytest.raises(RuntimeError):client.post(path(row),headers=buyer,json=body)
    assert fresh_db.one('SELECT COUNT(*) FROM bids')[0]==0
    assert fresh_db.one('SELECT COUNT(*) FROM orders')[0]==0
    assert fresh_db.one('SELECT COUNT(*) FROM agent_bid_requests')[0]==0
    assert client.get('/me',headers=buyer).json()['balance_cents']==10000
    monkeypatch.setattr(auctions,'bid',original)
    assert client.post(path(row),headers=buyer,json=body).status_code==201


def test_unprotected_legacy_bid_body_cannot_hold_credit(client,fresh_db):
    _,buyer,row,body=setup(client)
    for suffix in ['/bids','/bids/intent']:
        result=client.post('/listings/'+row['id']+suffix,headers=buyer,json={'amount_cents':1400})
        assert result.status_code==422
    assert fresh_db.one('SELECT COUNT(*) FROM bids')[0]==0
    assert client.get('/me',headers=buyer).json()['balance_cents']==10000
