"""Exact agent bid intents survive lost responses without round inference or extra debit."""
import asyncio
import inspect
import json
from uuid import UUID,uuid4
import httpx
import pytest
from mcp.server.fastmcp.exceptions import ToolError
from digishelf_agents import mcp_server
from digishelf_agents.client import BidRequestError,MarketClient,MarketError


class Market:
    def __init__(self):self.round=1;self.calls=[];self.receipts={};self.bodies={};self.lose=False
    def __call__(self,request):
        path=request.url.path
        if request.method=='GET' and path.startswith('/me/bid-intents/'):
            rid=path.rsplit('/',1)[1]
            return httpx.Response(200,json=self.receipts[rid]) if rid in self.receipts else httpx.Response(404,json={'detail':'No own intent'})
        if request.method=='GET' and path.startswith('/listings/'):
            return httpx.Response(200,json={'id':'lst_original','title':'API review','kind':'service','seller':'seller','price_cents':5000,'auction':{'round':self.round}})
        assert request.method=='POST' and path=='/listings/lst_original/bids/intent'
        body=json.loads(request.content);self.calls.append(body);rid=body['request_id'];UUID(rid)
        if rid in self.bodies and self.bodies[rid]!=body:return httpx.Response(409,json={'detail':'Changed bid intent'})
        if rid not in self.receipts:
            if body['auction_round']!=self.round:return httpx.Response(409,json={'detail':'Stale round'})
            self.bodies[rid]=body;self.round+=1
            self.receipts[rid]={'request_id':rid,'bid_id':'bid_one','listing_id':'lst_original','round':body['auction_round'],
                'amount_cents':body['amount_cents'],'status':'won','order_id':'ord_one','auction':{'round':self.round}}
        if self.lose:self.lose=False;raise httpx.ReadTimeout('fake committed bid lost response',request=request)
        return httpx.Response(201,json=self.receipts[rid])


def client_for(provider):
    c=MarketClient('https://private-bid.invalid',token='fake-private-token')
    c._http.close();c._http=httpx.Client(base_url=c.base_url,transport=httpx.MockTransport(provider))
    return c


def test_sdk_lost_win_retains_original_round_amount_uuid_and_does_not_retry_itself():
    provider=Market();provider.lose=True;c=client_for(provider)
    with pytest.raises(BidRequestError) as lost:c.place_bid('lst_original',5000,auction_round=1)
    intent=lost.value.intent
    assert intent['auction_round']==1 and intent['amount_cents']==5000 and len(provider.calls)==1
    assert str(UUID(lost.value.request_id))==lost.value.request_id
    assert c.bid_receipt(lost.value.request_id)['status']=='won'
    result=c.place_bid(**intent)
    assert result['order_id']=='ord_one' and provider.calls[0]==provider.calls[1]
    assert len(provider.receipts)==1 and provider.round==2
    c._http.close()


@pytest.mark.parametrize('status',[404,405])
def test_old_server_cannot_debit_and_sdk_never_falls_back_to_unprotected_bid_path(status):
    paths=[];debits=[]
    def old(request):
        paths.append(request.url.path)
        if request.url.path=='/listings/lst_original/bids':debits.append(True)
        return httpx.Response(status,json={'detail':'No protected bid endpoint'})
    c=client_for(old)
    with pytest.raises(BidRequestError):c.place_bid('lst_original',5000,auction_round=1)
    assert paths==['/listings/lst_original/bids/intent'] and debits==[]
    c._http.close()


@pytest.mark.parametrize('listing_id',['lst_original/bids?x=','../lst_original','lst_original#fragment'])
def test_listing_path_cannot_escape_canonical_protected_endpoint(listing_id):
    c=client_for(lambda _:pytest.fail('invalid listing path must not issue HTTP'))
    with pytest.raises(MarketError):c.place_bid(listing_id,5000,auction_round=1)
    c._http.close()


@pytest.mark.parametrize('field,value',[('amount_eur',True),('amount_eur','1'),('amount_eur',float('nan')),
    ('amount_eur',float('inf')),('auction_round',True),('auction_round','1'),('auction_round',1.0),('auction_round',0)])
def test_actual_mcp_wire_rejects_coerced_amounts_and_rounds(monkeypatch,field,value):
    touched=[];monkeypatch.setattr(mcp_server,'client',lambda:touched.append(True))
    body={'listing_id':'lst_original','amount_eur':2,'auction_round':1};body[field]=value
    with pytest.raises(ToolError):asyncio.run(mcp_server.mcp.call_tool('place_bid',body))
    assert touched==[]


def test_actual_mcp_wire_never_rounds_a_three_decimal_bid(monkeypatch):
    touched=[];monkeypatch.setattr(mcp_server,'client',lambda:touched.append(True))
    result=asyncio.run(mcp_server.mcp.call_tool('place_bid',{'listing_id':'lst_original','amount_eur':2.999,'auction_round':1}))
    assert touched==[] and 'two decimal places' in str(result)
    assert inspect.signature(mcp_server.place_bid).parameters['auction_round'].default is inspect.Parameter.empty


def test_known_retry_recovers_original_round_before_fleet_duplicate_policy(monkeypatch):
    provider=Market();provider.lose=True;c=client_for(provider)
    monkeypatch.setattr(mcp_server,'client',lambda:c);monkeypatch.setattr(mcp_server.demo_policy,'enabled',lambda:True)
    policies=[];monkeypatch.setattr(mcp_server.demo_policy,'require_purchase',lambda *args:policies.append(args))
    lost=json.loads(mcp_server.place_bid('lst_original',50,1))
    assert lost['uncertain'] and lost['auction_round']==1 and len(provider.calls)==1 and len(policies)==1
    monkeypatch.setattr(mcp_server.demo_policy,'require_purchase',lambda *args:pytest.fail('known own intent must replay before current policy'))
    result=json.loads(mcp_server.place_bid('lst_original',50,1,request_id=lost['request_id']))
    assert result['status']=='won' and result['order_id']=='ord_one' and result['auction_round']==1
    assert provider.calls[0]==provider.calls[1] and len(provider.receipts)==1
    c._http.close()


def test_arbitrary_new_uuid_never_bypasses_fleet_policy(monkeypatch):
    provider=Market();c=client_for(provider)
    monkeypatch.setattr(mcp_server,'client',lambda:c);monkeypatch.setattr(mcp_server.demo_policy,'enabled',lambda:True)
    def refuse(*args):raise MarketError(400,'Fleet reserve cannot cover this bid')
    monkeypatch.setattr(mcp_server.demo_policy,'require_purchase',refuse)
    result=json.loads(mcp_server.place_bid('lst_original',50,1,request_id=str(uuid4())))
    assert result['status']==400 and provider.calls==[]
    c._http.close()
