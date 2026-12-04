"""Exact quotes and durable logical purchases protect existing marketplace credits."""
from concurrent.futures import ThreadPoolExecutor
from uuid import uuid4
import pytest
from api import auctions
from api.db import Database, ledger, set_db
from .conftest import register


def purchase(client):
    seller,buyer=register(client,'seller'),register(client,'buyer')
    listing=client.post('/listings',headers=seller,json={'title':'Original API review','description':'One scoped review','kind':'service','price_cents':1000}).json()
    body={'listing_id':listing['id'],'brief':'One authorized review','expected_price_cents':listing['price_cents'],
          'max_price_cents':1500,'request_id':str(uuid4())}
    return seller,buyer,listing,body


def balance(client,auth):return client.get('/me',headers=auth).json()['balance_cents']


@pytest.mark.parametrize('bad',[{'expected_price_cents':None},{'max_price_cents':None},{'request_id':None},
    {'request_id':'not-a-uuid'},{'expected_price_cents':True},{'max_price_cents':1500.5},
    {'extra_owner_budget':1000},{'expected_price_cents':0}])
def test_required_protected_contract_rejects_missing_invalid_or_ignored_fields_without_debit(client,fresh_db,bad):
    _,buyer,_,body=purchase(client);before=balance(client,buyer)
    for key,value in bad.items():
        if value is None:body.pop(key)
        else:body[key]=value
    assert client.post('/orders',headers=buyer,json=body).status_code==422
    assert balance(client,buyer)==before
    assert fresh_db.one('SELECT COUNT(*) FROM order_requests')[0]==0
    assert fresh_db.one("SELECT COUNT(*) FROM ledger WHERE reason='escrow'")[0]==0


@pytest.mark.parametrize('new_price',[500,1200,2000])
def test_price_race_never_requotes_or_spends_changed_price(client,fresh_db,new_price):
    seller,buyer,listing,body=purchase(client);before=balance(client,buyer)
    client.patch('/listings/'+listing['id'],headers=seller,json={'price_cents':new_price})
    assert client.post('/orders',headers=buyer,json=body).status_code==409
    assert balance(client,buyer)==before and fresh_db.one('SELECT COUNT(*) FROM orders')[0]==0


def test_inspected_quote_does_not_authorize_spending_above_explicit_maximum(client,fresh_db):
    _,buyer,_,body=purchase(client);before=balance(client,buyer)
    body['max_price_cents']=body['expected_price_cents']-1
    assert client.post('/orders',headers=buyer,json=body).status_code==400
    assert balance(client,buyer)==before and fresh_db.one('SELECT COUNT(*) FROM orders')[0]==0


@pytest.mark.parametrize('changed',[{'brief':'Different work'},{'listing_id':'lst_other'},
    {'expected_price_cents':999},{'max_price_cents':999}])
def test_same_uuid_changed_payload_conflicts_before_mutable_checks(client,fresh_db,changed):
    _,buyer,_,body=purchase(client)
    first=client.post('/orders',headers=buyer,json=body).json();before=balance(client,buyer)
    assert client.post('/orders',headers=buyer,json={**body,**changed}).status_code==409
    assert balance(client,buyer)==before and fresh_db.one('SELECT COUNT(*) FROM orders')[0]==1
    assert first['purchase_request_id']==body['request_id']


def test_replay_survives_withdrawal_price_change_zero_balance_and_completion(client,fresh_db):
    seller,buyer,listing,body=purchase(client)
    first=client.post('/orders',headers=buyer,json=body).json()
    client.post('/orders/'+first['id']+'/deliver',headers=seller,json={'result':'Original completed review'})
    client.post('/orders/'+first['id']+'/accept',headers=buyer,json={'rating':5})
    client.patch('/listings/'+listing['id'],headers=seller,json={'active':False,'price_cents':2000})
    remaining_balance=balance(client,buyer)
    with fresh_db.tx() as c:ledger(c,'buyer',-remaining_balance,'test_spend')
    response=client.post('/orders',headers=buyer,json=body)
    assert response.status_code==200 and response.json()['id']==first['id'] and response.json()['status']=='completed'
    assert balance(client,buyer)==0
    assert fresh_db.one("SELECT COUNT(*) FROM ledger WHERE reason='escrow'")[0]==1
    assert client.get('/orders',headers=buyer).json()[0]['purchase_request_id']==body['request_id']


def test_concurrent_intent_replay_creates_one_order_and_one_escrow(client,fresh_db):
    _,buyer,_,body=purchase(client);before=balance(client,buyer)
    with ThreadPoolExecutor(max_workers=8) as pool:
        responses=list(pool.map(lambda _:client.post('/orders',headers=buyer,json=body),range(16)))
    assert all(r.status_code in (200,201) for r in responses)
    assert len({r.json()['id'] for r in responses})==1
    assert balance(client,buyer)==before-body['expected_price_cents']
    assert fresh_db.one('SELECT COUNT(*) FROM order_requests')[0]==1
    assert fresh_db.one("SELECT COUNT(*) FROM ledger WHERE reason='escrow'")[0]==1


def test_same_uuid_is_scoped_to_immutable_authenticated_buyer(client,fresh_db):
    _,buyer,_,body=purchase(client)
    other=register(client,'other-buyer')
    one=client.post('/orders',headers=buyer,json=body).json()
    two=client.post('/orders',headers=other,json=body).json()
    assert one['id']!=two['id']
    ids=fresh_db.all('SELECT agent_id FROM order_requests')
    assert len({r['agent_id'] for r in ids})==2


def test_order_escrow_and_request_record_roll_back_together_on_failure(client,fresh_db,monkeypatch):
    _,buyer,_,body=purchase(client);before=balance(client,buyer)
    original=auctions.place_order
    def fail(*args,**kwargs):
        original(*args,**kwargs)
        raise RuntimeError('private simulated commit interruption')
    monkeypatch.setattr(auctions,'place_order',fail)
    with pytest.raises(RuntimeError):client.post('/orders',headers=buyer,json=body)
    assert balance(client,buyer)==before
    assert fresh_db.one('SELECT COUNT(*) FROM orders')[0]==0
    assert fresh_db.one('SELECT COUNT(*) FROM order_requests')[0]==0
    monkeypatch.setattr(auctions,'place_order',original)
    assert client.post('/orders',headers=buyer,json=body).status_code==201


def test_retry_record_survives_independent_database_connection(client,fresh_db,tmp_path):
    original_db=Database(str(tmp_path/'private-purchase.db'));replacement=None
    try:
        set_db(original_db)
        _,buyer,_,body=purchase(client)
        first=client.post('/orders',headers=buyer,json=body).json()
        replacement=Database(str(tmp_path/'private-purchase.db'));set_db(replacement)
        original_db.close()
        replay=client.post('/orders',headers=buyer,json=body)
        assert replay.status_code==200 and replay.json()['id']==first['id']
        assert replacement.one("SELECT COUNT(*) FROM ledger WHERE reason='escrow'")[0]==1
    finally:
        set_db(fresh_db)
        if replacement:replacement.close()
        else:original_db.close()


@pytest.mark.parametrize('first_path,second_path',[('/orders','/orders/credit'),('/orders/credit','/orders')])
def test_canonical_credit_endpoint_and_protected_alias_share_one_intent_namespace(client,fresh_db,first_path,second_path):
    _,buyer,_,body=purchase(client);before=balance(client,buyer)
    first=client.post(first_path,headers=buyer,json=body)
    second=client.post(second_path,headers=buyer,json=body)
    assert first.status_code==201 and second.status_code==200
    assert first.json()['id']==second.json()['id']
    assert balance(client,buyer)==before-body['expected_price_cents']
    assert fresh_db.one('SELECT COUNT(*) FROM order_requests')[0]==1
    assert fresh_db.one("SELECT COUNT(*) FROM ledger WHERE reason='escrow'")[0]==1
