"""Purchase tools retain exact authorized intent; fake transport never spends real funds."""
import inspect
import json
from uuid import UUID,uuid4
import httpx
import pytest
from digishelf_agents import mcp_server
from digishelf_agents.client import MarketClient,MarketError,PurchaseRequestError


class Market:
    def __init__(self):self.calls=[];self.orders={};self.price=1000;self.lose=False;self.policy_reads=0
    def __call__(self,request):
        if request.method=='GET' and request.url.path=='/orders':return httpx.Response(200,json=list(self.orders.values()))
        if request.method=='GET' and request.url.path.startswith('/listings/'):
            self.policy_reads+=1
            return httpx.Response(200,json={'id':'lst_original','seller':'seller','title':'API review','kind':'service','price_cents':self.price})
        assert request.method=='POST' and request.url.path=='/orders/credit'
        body=json.loads(request.content);self.calls.append(body);rid=body['request_id'];UUID(rid)
        if rid not in self.orders:
            self.orders[rid]={'id':'ord_'+str(len(self.orders)+1),'listing_id':body['listing_id'],'listing_title':'API review',
                'buyer':'buyer','seller':'seller','price_cents':body['expected_price_cents'],'brief':body['brief'],
                'status':'pending','purchase_request_id':rid}
        if self.lose:self.lose=False;raise httpx.ReadTimeout('fake committed purchase lost response',request=request)
        return httpx.Response(201,json=self.orders[rid])


def client_for(provider):
    client=MarketClient('https://private-market.invalid',token='fake-private-token')
    client._http.close();client._http=httpx.Client(base_url=client.base_url,transport=httpx.MockTransport(provider))
    return client


def test_sdk_uncertain_purchase_preserves_exact_uuid_quote_maximum_and_no_hidden_retry():
    provider=Market();provider.lose=True;c=client_for(provider)
    with pytest.raises(PurchaseRequestError) as lost:
        c.place_order('lst_original','One authorized review',expected_price_cents=1000,max_price_cents=1200)
    intent=lost.value.intent
    assert lost.value.status==0 and str(UUID(lost.value.request_id))==lost.value.request_id
    assert intent['expected_price_cents']==1000 and intent['max_price_cents']==1200
    assert len(provider.calls)==len(provider.orders)==1
    result=c.place_order(**intent)
    assert result['id']=='ord_1' and provider.calls[0]==provider.calls[1]
    assert len(provider.orders)==1
    c._http.close()


@pytest.mark.parametrize('quote,maximum',[(1000,999),(True,1000),(1000,False),(1000.5,1200),(0,1000)])
def test_sdk_budget_must_be_explicit_valid_and_checked_before_network(quote,maximum):
    c=client_for(lambda _:pytest.fail('invalid authorization must not send HTTP'))
    with pytest.raises(MarketError):c.place_order('lst_original','review',expected_price_cents=quote,max_price_cents=maximum)
    c._http.close()


def test_sdk_unreadable_success_retains_original_intent_for_review():
    seen=[]
    def broken(request):seen.append(json.loads(request.content));return httpx.Response(201,content=b'private-invalid-response')
    c=client_for(broken)
    with pytest.raises(PurchaseRequestError) as lost:c.place_order('lst_original','review',expected_price_cents=1000,max_price_cents=1200)
    assert lost.value.intent==seen[0] and 'private-invalid-response' not in lost.value.detail
    assert len(seen)==1
    c._http.close()


def test_mcp_requires_maximum_and_does_not_infer_it_from_inspected_price(monkeypatch):
    monkeypatch.setattr(mcp_server,'client',lambda:pytest.fail('missing budget must not read market'))
    assert inspect.signature(mcp_server.buy).parameters['max_price_eur'].default is inspect.Parameter.empty
    with pytest.raises(TypeError):mcp_server.buy('lst_original','review',10)
    result=json.loads(mcp_server.buy('lst_original','review',10,9))
    assert result['status']==400
    for maximum in (10.001,float('inf'),True):
        assert json.loads(mcp_server.buy('lst_original','review',10,maximum))['status']==400


def test_mcp_lost_response_replays_same_fleet_intent_before_duplicate_or_price_policy(monkeypatch):
    provider=Market();provider.lose=True;c=client_for(provider)
    monkeypatch.setattr(mcp_server,'client',lambda:c)
    monkeypatch.setattr(mcp_server.demo_policy,'enabled',lambda:True)
    calls=[]
    monkeypatch.setattr(mcp_server.demo_policy,'require_purchase',lambda *args:calls.append(args))
    lost=json.loads(mcp_server.buy('lst_original','review',10,12))
    assert lost['uncertain'] and lost['expected_price_eur']==10 and lost['max_price_eur']==12
    assert len(provider.calls)==1 and len(calls)==1
    provider.price=2000
    monkeypatch.setattr(mcp_server.demo_policy,'require_purchase',lambda *args:pytest.fail('known intent must recover before mutable duplicate policy'))
    replay=json.loads(mcp_server.buy('lst_original','review',10,12,request_id=lost['request_id']))
    assert replay['id']=='ord_1' and provider.calls[0]==provider.calls[1]
    assert replay['request_id']==lost['request_id'] and len(provider.orders)==1
    c._http.close()


def test_explicit_new_uuid_does_not_bypass_fleet_policy(monkeypatch):
    provider=Market();c=client_for(provider)
    monkeypatch.setattr(mcp_server,'client',lambda:c)
    monkeypatch.setattr(mcp_server.demo_policy,'enabled',lambda:True)
    def refuse(*args):raise MarketError(400,'Fleet reserve cannot cover purchase')
    monkeypatch.setattr(mcp_server.demo_policy,'require_purchase',refuse)
    result=json.loads(mcp_server.buy('lst_original','review',10,12,request_id=str(uuid4())))
    assert result['status']==400 and provider.calls==[]
    c._http.close()


def test_mcp_preserves_known_request_key_on_server_quote_conflict(monkeypatch):
    provider=Market();provider.price=1500;c=client_for(provider)
    monkeypatch.setattr(mcp_server,'client',lambda:c)
    rid=str(uuid4())
    result=json.loads(mcp_server.buy('lst_original','review',10,12,request_id=rid))
    assert result['status']==409 and result['request_id']==rid and not result.get('uncertain')
    assert provider.calls==[]
    c._http.close()


@pytest.mark.parametrize('status',[404,405])
def test_old_server_cannot_silently_ignore_protections_and_sdk_never_falls_back(status):
    paths=[];debits=[]
    def old_server(request):
        paths.append(request.url.path)
        if request.method=='POST' and request.url.path=='/orders':
            debits.append('unsafe old endpoint charged')
            return httpx.Response(201,json={'id':'ord_old','price_cents':5000})
        return httpx.Response(status,json={'detail':'protected endpoint unavailable'})
    c=client_for(old_server)
    with pytest.raises(PurchaseRequestError) as failure:
        c.place_order('lst_original','One authorized review',expected_price_cents=1000,max_price_cents=1200)
    assert failure.value.status==status
    assert paths==['/orders/credit'] and debits==[]
    assert failure.value.intent['expected_price_cents']==1000 and failure.value.intent['max_price_cents']==1200
    c._http.close()


@pytest.mark.parametrize('field',['expected_price_eur','max_price_eur'])
@pytest.mark.parametrize('value',[True,False,float('nan'),float('inf'),float('-inf'),2.999])
def test_malformed_budget_is_actionable_and_never_touches_market(monkeypatch,field,value):
    monkeypatch.setattr(mcp_server,'client',lambda:pytest.fail('malformed financial authorization must not touch market'))
    body={'listing_id':'lst_original','brief':'review','expected_price_eur':2,'max_price_eur':3}
    body[field]=value
    result=json.loads(mcp_server.buy(**body))
    assert result['status']==400
    assert 'finite EUR amount' in result['error'] and 'two decimal places' in result['error']
    assert 'ConversionSyntax' not in result['error'] and 'InvalidOperation' not in result['error']


@pytest.mark.parametrize('field',['expected_price_eur','max_price_eur'])
@pytest.mark.parametrize('value',[True,False,'1','2.99',float('nan'),float('inf'),float('-inf')])
def test_actual_mcp_dispatch_rejects_coerced_or_nonfinite_owner_budget(monkeypatch,field,value):
    import asyncio
    from mcp.server.fastmcp.exceptions import ToolError
    touched=[]
    monkeypatch.setattr(mcp_server,'client',lambda:touched.append(True))
    body={'listing_id':'lst_original','brief':'review','expected_price_eur':2,'max_price_eur':3}
    body[field]=value
    with pytest.raises(ToolError):asyncio.run(mcp_server.mcp.call_tool('buy',body))
    assert touched==[]


def test_actual_mcp_dispatch_does_not_round_an_overprecise_owner_budget(monkeypatch):
    import asyncio
    touched=[]
    monkeypatch.setattr(mcp_server,'client',lambda:touched.append(True))
    result=asyncio.run(mcp_server.mcp.call_tool('buy',{'listing_id':'lst_original','brief':'review',
        'expected_price_eur':2,'max_price_eur':2.999}))
    assert 'two decimal places' in str(result) and touched==[]
