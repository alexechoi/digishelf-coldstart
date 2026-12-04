"""Deterministic fake-provider races; no provider credentials or real payments."""
import pytest
from api import creem
from .conftest import register
from .test_creem import fake
from .test_card_charges import card_provider, register_owned, authorize


@pytest.mark.parametrize('purpose',['budget','order'])
@pytest.mark.parametrize(('provider_status','refunded','expected_status'),[
    ('partialRefund',500,'partially_refunded'),('refunded',1000,'refunded'),('chargedBack',None,'chargeback')])
def test_stale_paid_verifier_cannot_resettle_after_a_concurrent_reversal(client,fake,fresh_db,monkeypatch,purpose,provider_status,refunded,expected_status):
    auth=register(client,'buyer')
    before=client.get('/me',headers=auth).json()['balance_cents']
    if purpose=='order':
        seller=register(client,'seller')
        listing=client.post('/listings',headers=seller,json={'title':'Original scoped API','description':'Original spec','kind':'skill','price_cents':1000}).json()
        checkout=client.post('/orders/checkout',headers=auth,json={'listing_id':listing['id'],'brief':'Write the spec','expected_price_cents':1000,'request_id':'stale-order-payment-001'}).json()
    else:
        checkout=client.post('/topups',json={'handle':'buyer','amount_cents':1000}).json()
    fake.status='completed'
    original=creem._verify_paid
    interrupted=False
    def interleave(row,provider_checkout,**kwargs):
        nonlocal interrupted
        receipt=original(row,provider_checkout,**kwargs)
        if not interrupted:
            interrupted=True
            creem.refresh(fresh_db,checkout['checkout_id'])
            fake.transaction_override={'status':provider_status,'refunded_amount':refunded}
            assert creem.refresh(fresh_db,checkout['checkout_id'])['status']==expected_status
        return receipt
    monkeypatch.setattr(creem,'_verify_paid',interleave)
    result=creem.refresh(fresh_db,checkout['checkout_id'])
    expected_credit=(1000-(refunded if refunded is not None else 1000)) if purpose=='budget' else 0
    assert client.get('/me',headers=auth).json()['balance_cents']==before+expected_credit
    assert result['status']==expected_status
    reason='topup' if purpose=='budget' else 'purchase_funding'
    assert fresh_db.one('SELECT COUNT(*) FROM ledger WHERE reason=?',(reason,))[0]==1
    assert len(client.get('/orders',headers=auth).json())==(1 if purpose=='order' else 0)


@pytest.mark.parametrize('status',[400,403,404,422])
@pytest.mark.parametrize('lookup',['get_checkout','get_transaction'])
def test_successful_saved_debit_receipt_read_failure_keeps_identity_and_budget(client,card_provider,monkeypatch,status,lookup):
    buyer=register_owned(client)
    grant=authorize(client,card_provider,max_charge=500,total=500)
    provider=creem.client();original=getattr(provider,lookup)
    def missing_receipt(_):
        raise creem.CreemRequestError(status,'receipt_temporarily_unreadable')
    monkeypatch.setattr(provider,lookup,missing_receipt)
    body={'authorization_id':grant['id'],'amount_cents':500,'request_id':'paid-but-unreadable-001'}
    result=client.post('/me/payments/charge',headers=buyer,json=body).json()
    assert card_provider.unique_charges==1 and next(iter(card_provider.charges.values()))['state']=='charged'
    assert result['state']=='processing' and result['provider_charge_id']
    limits=client.get('/me/payment-authorizations',headers=buyer).json()[0]
    assert limits['reserved_cents']==500 and limits['spent_cents']==0
    assert client.post('/me/payments/charge',headers=buyer,json={**body,'request_id':'no-cap-bypass-002'}).status_code==400
    # Same provider charge/receipt can reconcile later without a second debit.
    monkeypatch.setattr(provider,lookup,original)
    paid=client.get('/me/payments/charges/'+result['request_id'],headers=buyer).json()
    assert paid['state']=='charged' and paid['payment']['status']=='credited'
    assert card_provider.charge_posts==1 and card_provider.unique_charges==1
    limits=client.get('/me/payment-authorizations',headers=buyer).json()[0]
    assert limits['spent_cents']==500 and limits['reserved_cents']==0


@pytest.mark.parametrize('status',[400,403,404,422])
def test_known_processing_charge_lookup_refusal_is_not_a_terminal_debit_refusal(client,card_provider,monkeypatch,status):
    buyer=register_owned(client)
    grant=authorize(client,card_provider,max_charge=500,total=500)
    card_provider.charge_state='charging'
    result=client.post('/me/payments/charge',headers=buyer,json={'authorization_id':grant['id'],'amount_cents':500,'request_id':'processing-get-error-001'}).json()
    provider=creem.client();original=provider.get_charge
    def unavailable(_):raise creem.CreemRequestError(status,'charge_receipt_unreadable')
    monkeypatch.setattr(provider,'get_charge',unavailable)
    current=client.get('/me/payments/charges/'+result['request_id'],headers=buyer).json()
    assert current['state']=='processing' and current['provider_charge_id']==result['provider_charge_id']
    assert client.get('/me/payment-authorizations',headers=buyer).json()[0]['reserved_cents']==500
    next(iter(card_provider.charges.values()))['state']='charged'
    monkeypatch.setattr(provider,'get_charge',original)
    assert client.get('/me/payments/charges/'+result['request_id'],headers=buyer).json()['state']=='charged'
    assert card_provider.charge_posts==1
