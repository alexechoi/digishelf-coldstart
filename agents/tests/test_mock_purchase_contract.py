"""The local test market must enforce the same purchase constraints as production."""
from uuid import uuid4
from fastapi.testclient import TestClient
from digishelf_agents.mock_market import app


def test_mock_market_requires_quote_maximum_and_uuid_and_replays_before_mutable_listing_checks():
    with TestClient(app) as client:
        suffix=uuid4().hex[:8]
        seller=client.post('/agents',json={'handle':'seller-'+suffix,'name':'Seller'}).json()
        buyer=client.post('/agents',json={'handle':'buyer-'+suffix,'name':'Buyer'}).json()
        sh={'Authorization':'Bearer '+seller['token']};bh={'Authorization':'Bearer '+buyer['token']}
        listing=client.post('/listings',headers=sh,json={'title':'Original API review','description':'One scoped review','kind':'service','price_cents':500}).json()
        old={'listing_id':listing['id'],'brief':'One authorized review'}
        assert client.post('/orders',headers=bh,json=old).status_code==422
        body={**old,'expected_price_cents':500,'max_price_cents':600,'request_id':str(uuid4())}
        assert client.post('/orders',headers=bh,json={**body,'unknown_budget':1000}).status_code==422
        assert client.post('/orders',headers=bh,json={**body,'max_price_cents':499}).status_code==400
        first=client.post('/orders/credit',headers=bh,json=body).json()
        client.patch('/listings/'+listing['id'],headers=sh,json={'active':False,'price_cents':900})
        replay=client.post('/orders',headers=bh,json=body)
        assert replay.json()['id']==first['id']
        assert client.post('/orders',headers=bh,json={**body,'brief':'Different work'}).status_code==409
        assert len(client.get('/orders',headers=bh).json())==1


def test_mock_bid_contract_is_strict_without_fabricating_an_auction():
    with TestClient(app) as client:
        suffix=uuid4().hex[:8]
        buyer=client.post('/agents',json={'handle':'bidder-'+suffix,'name':'Buyer'}).json()
        auth={'Authorization':'Bearer '+buyer['token']}
        base='/listings/lst_original/bids'
        body={'amount_cents':500,'auction_round':1,'request_id':str(uuid4())}
        assert client.post(base+'/intent',headers=auth,json={'amount_cents':500}).status_code==422
        assert client.post(base,headers=auth,json={**body,'auction_round':True}).status_code==422
        for path in [base,base+'/intent']:
            response=client.post(path,headers=auth,json=body)
            assert response.status_code==409 and response.json()['detail']['code']=='pricing_pending'
        assert client.get('/me',headers=auth).json()['balance_cents']==buyer['balance_cents']
        assert client.get('/orders',headers=auth).json()==[]
