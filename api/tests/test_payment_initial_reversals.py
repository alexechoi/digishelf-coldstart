"""Refunds/disputes that precede our first receipt read; fake provider only."""
from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, datetime, timedelta
from threading import Event
from uuid import uuid4

import pytest

from api import creem
from .conftest import register
from .test_creem import fake
from .test_card_charges import card_provider, register_owned, authorize

REVERSED = [
    ('partially_refunded', 400, 'partially_refunded'),
    ('partialRefund', 400, 'partially_refunded'),
    ('refunded', None, 'refunded'),
    ('chargeback', None, 'chargeback'),
    ('chargedBack', None, 'chargeback'),
]


def pending_purchase(client, buyer, amount=1000):
    seller = register(client, 'seller')
    listing = client.post('/listings', headers=seller, json={
        'title':'Original API design', 'description':'A scoped original specification',
        'kind':'skill', 'price_cents':amount}).json()
    checkout = client.post('/orders/checkout', headers=buyer, json={
        'listing_id':listing['id'], 'brief':'Write the original specification',
        'expected_price_cents':amount, 'request_id':'early-reversal-order'}).json()
    return listing, checkout


@pytest.mark.parametrize('purpose', ['budget','order'])
@pytest.mark.parametrize(('provider_status','refunded','expected'), REVERSED)
def test_hosted_reversal_before_first_receipt_is_verified_once_without_new_work(
        client, fake, fresh_db, purpose, provider_status, refunded, expected):
    buyer = register(client, 'buyer')
    before = client.get('/me', headers=buyer).json()['balance_cents']
    if purpose == 'order':
        listing, checkout = pending_purchase(client, buyer)
        original_round = client.get('/listings/'+listing['id']).json()['auction']['round']
    else:
        checkout = client.post('/topups', json={'handle':'buyer','amount_cents':1000}).json()
    fake.status = 'completed'
    fake.transaction_override = {'status':provider_status,'refunded_amount':refunded}
    def reconcile(_):
        response = client.get('/me/payments/'+checkout['checkout_id'], headers=buyer)
        assert response.status_code == 200, response.text
        return response.json()
    with ThreadPoolExecutor(max_workers=8) as pool:
        receipts = list(pool.map(reconcile, range(16)))
    refunded = 1000 if refunded is None else refunded
    expected_state = 'payment_review' if purpose == 'order' and refunded < 1000 else expected
    assert {receipt['status'] for receipt in receipts} == {expected_state}
    receipt = receipts[-1]
    assert receipt['verified_at'] and receipt['provider_order_id'] and receipt['transaction_id']
    assert receipt['provider_refunded_cents'] == receipt['reversed_credit_cents'] == refunded
    assert receipt['order_id'] is None
    assert receipt['unallocated_cents'] == (1000-refunded if purpose=='order' else 0)
    assert receipt['review_required'] == (expected_state=='payment_review')
    assert client.get('/me', headers=buyer).json()['balance_cents'] == before + (1000-refunded if purpose=='budget' else 0)
    assert client.get('/orders', headers=buyer).json() == []
    assert fresh_db.one("SELECT COUNT(*) FROM ledger WHERE reason='topup'")[0] == (1 if purpose=='budget' else 0)
    assert fresh_db.one("SELECT COUNT(*) FROM events WHERE type='payment.reversed'")[0] == 1
    assert fresh_db.one("SELECT COUNT(*) FROM ledger WHERE reason='purchase_funding'")[0] == 0
    if purpose == 'order':
        assert client.get('/listings/'+listing['id']).json()['auction']['round'] == original_round


@pytest.mark.parametrize('purpose', ['budget','order'])
def test_early_partial_then_full_refund_replays_never_remint_or_commission(client, fake, fresh_db, purpose):
    buyer = register(client,'buyer')
    before = client.get('/me',headers=buyer).json()['balance_cents']
    if purpose=='order':
        _,checkout=pending_purchase(client,buyer)
    else:
        checkout=client.post('/topups',json={'handle':'buyer','amount_cents':1000}).json()
    fake.status='completed';fake.transaction_override={'status':'partially_refunded','refunded_amount':400}
    assert client.get('/me/payments/'+checkout['checkout_id'],headers=buyer).status_code==200
    fake.transaction_override={'status':'refunded','refunded_amount':1000}
    assert client.get('/me/payments/'+checkout['checkout_id'],headers=buyer).json()['status']=='refunded'
    fake.transaction_override={}  # delayed paid snapshot cannot undo a verified reversal
    receipt=client.get('/me/payments/'+checkout['checkout_id'],headers=buyer).json()
    assert receipt['status']=='refunded' and receipt['provider_refunded_cents']==1000
    assert receipt['unallocated_cents']==0 and not receipt['review_required']
    assert client.get('/me',headers=buyer).json()['balance_cents']==before
    assert client.get('/orders',headers=buyer).json()==[]
    assert fresh_db.one("SELECT COUNT(*) FROM events WHERE type='payment.reversed'")[0]==2


INVALID = [
    {'currency':'USD'}, {'mode':'prod'}, {'amount':999}, {'amount_paid':999}, {'order':'ord_other'},
    {'status':'partially_refunded','refunded_amount':None},
    {'status':'partially_refunded','refunded_amount':-1},
    {'status':'partially_refunded','refunded_amount':1001},
    {'status':'partially_refunded','refunded_amount':True},
    {'status':'paid','refunded_amount':400},
    {'status':'uncollectible','refunded_amount':400},
]


@pytest.mark.parametrize('invalid', INVALID)
def test_early_refund_still_requires_exact_original_receipt_and_unambiguous_amount(client,fake,fresh_db,invalid):
    buyer=register(client,'buyer')
    before=client.get('/me',headers=buyer).json()['balance_cents']
    checkout=client.post('/topups',json={'handle':'buyer','amount_cents':1000}).json()
    fake.status='completed';fake.transaction_override={'status':'partially_refunded','refunded_amount':400,**invalid}
    assert client.get('/me/payments/'+checkout['checkout_id'],headers=buyer).status_code==502
    row=fresh_db.one('SELECT * FROM checkouts WHERE id=?',(checkout['checkout_id'],))
    assert not row['verified_at'] and not row['transaction_id'] and row['provider_refunded_cents']==0
    assert client.get('/me',headers=buyer).json()['balance_cents']==before
    assert fresh_db.one("SELECT COUNT(*) FROM ledger WHERE reason IN ('topup','external_refund','external_chargeback')")[0]==0


@pytest.mark.parametrize('purpose', ['budget','order'])
@pytest.mark.parametrize(('provider_status','gross_refunded','expected'), [
    ('partially_refunded',300,'partially_refunded'),('refunded',None,'refunded'),('chargeback',None,'chargeback')])
def test_saved_debit_reversed_before_receipt_consumes_authority_once_and_releases_reservation(
        client,card_provider,fresh_db,monkeypatch,purpose,provider_status,gross_refunded,expected):
    buyer=register_owned(client)
    grant=authorize(client,card_provider,max_charge=500,total=500)
    before=client.get('/me',headers=buyer).json()['balance_cents']
    body={'authorization_id':grant['id'],'amount_cents':500,'request_id':'early-reversed-debit'}
    if purpose=='order':
        listing,_=pending_purchase(client,buyer,amount=500)
        body.update(listing_id=listing['id'],brief='Write the original specification')
    provider=creem.client();original=provider.get_transaction
    def unavailable(_): raise creem.CreemUnavailable('receipt read temporarily unavailable')
    monkeypatch.setattr(provider,'get_transaction',unavailable)
    pending=client.post('/me/payments/charge',headers=buyer,json=body).json()
    assert pending['state']=='processing' and pending['provider_charge_id']
    assert client.get('/me/payment-authorizations',headers=buyer).json()[0]['reserved_cents']==500
    # Expiry/revocation must not abandon an already known, successful debit.
    client.delete('/account/payment-authorizations/'+grant['id'])
    with fresh_db.tx() as conn:
        conn.execute('UPDATE card_authorizations SET expires_at=? WHERE id=?',((datetime.now(UTC)-timedelta(seconds=1)).isoformat(),grant['id']))
    monkeypatch.setenv('CREEM_CARD_CHARGES_ENABLED','false')
    monkeypatch.setattr(provider,'get_transaction',original)
    card_provider.transaction_override={'status':provider_status,'refunded_amount':gross_refunded}
    def reconcile(_):
        response=client.get('/me/payments/charges/'+pending['request_id'],headers=buyer)
        assert response.status_code==200,response.text
        return response.json()
    with ThreadPoolExecutor(max_workers=8) as pool:
        receipts=list(pool.map(reconcile,range(16)))
    assert {row['state'] for row in receipts}=={'charged'}
    payment=receipts[-1]['payment']
    expected_credit=250 if gross_refunded==300 else 500
    state='payment_review' if purpose=='order' and expected_credit<500 else expected
    assert payment['status']==state and payment['verified_at'] and payment['transaction_id']
    assert payment['reversed_credit_cents']==expected_credit and payment['provider_refunded_cents']==(gross_refunded or 600)
    assert payment['unallocated_cents']==(500-expected_credit if purpose=='order' else 0)
    cap=client.get('/me/payment-authorizations',headers=buyer).json()[0]
    assert cap['reserved_cents']==0 and cap['spent_cents']==500
    assert card_provider.charge_posts==card_provider.unique_charges==1
    assert client.get('/me',headers=buyer).json()['balance_cents']==before+(500-expected_credit if purpose=='budget' else 0)
    assert client.get('/orders',headers=buyer).json()==[]


def test_early_refund_and_funding_are_atomic_against_a_concurrent_credit_purchase(client,fake,fresh_db,monkeypatch):
    monkeypatch.setenv('STARTING_GRANT_CENTS','0')
    buyer=register(client,'buyer');seller=register(client,'seller')
    listing=client.post('/listings',headers=seller,json={'title':'Original spec','description':'Original scoped work','kind':'skill','price_cents':1000}).json()
    checkout=client.post('/topups',json={'handle':'buyer','amount_cents':1000}).json()
    fake.status='completed';fake.transaction_override={'status':'refunded','refunded_amount':1000}
    funded,release=Event(),Event();original=creem._apply_reversal
    def pause(conn,row,reversal):
        if row['id']==checkout['checkout_id'] and not funded.is_set():
            funded.set();assert release.wait(5)
        return original(conn,row,reversal)
    monkeypatch.setattr(creem,'_apply_reversal',pause)
    with ThreadPoolExecutor(max_workers=2) as pool:
        settled=pool.submit(client.get,'/me/payments/'+checkout['checkout_id'],headers=buyer)
        assert funded.wait(5)
        attempt=pool.submit(client.post,'/orders/credit',headers=buyer,json={
            'listing_id':listing['id'],'brief':'Write the original specification','expected_price_cents':1000,
            'max_price_cents':1000,'request_id':str(uuid4())})
        try:
            assert not attempt.done()
        finally:
            release.set()
        assert settled.result().json()['status']=='refunded'
        assert attempt.result().status_code==402
    assert client.get('/me',headers=buyer).json()['balance_cents']==0
    assert fresh_db.one('SELECT COUNT(*) FROM orders')[0]==0


def test_early_reversal_failure_rolls_back_receipt_and_funding_before_retry(client,fake,fresh_db,monkeypatch):
    buyer=register(client,'buyer');before=client.get('/me',headers=buyer).json()['balance_cents']
    checkout=client.post('/topups',json={'handle':'buyer','amount_cents':1000}).json()
    fake.status='completed';fake.transaction_override={'status':'refunded','refunded_amount':1000}
    original=creem._apply_reversal
    def fail(conn,row,reversal):
        original(conn,row,reversal)
        raise RuntimeError('database transaction interrupted')
    monkeypatch.setattr(creem,'_apply_reversal',fail)
    with pytest.raises(RuntimeError):creem.refresh(fresh_db,checkout['checkout_id'])
    assert fresh_db.one('SELECT verified_at FROM checkouts WHERE id=?',(checkout['checkout_id'],))[0] is None
    assert client.get('/me',headers=buyer).json()['balance_cents']==before
    assert fresh_db.one("SELECT COUNT(*) FROM ledger WHERE reason IN ('topup','external_refund')")[0]==0
    monkeypatch.setattr(creem,'_apply_reversal',original)
    assert creem.refresh(fresh_db,checkout['checkout_id'])['status']=='refunded'
    assert client.get('/me',headers=buyer).json()['balance_cents']==before


@pytest.mark.parametrize('bad_receipt', [
    {'status':'partially_refunded','refunded_amount':0},
    {'status':'partially_refunded','refunded_amount':601},
    {'status':'partially_refunded','refunded_amount':True},
    {'status':'refunded','refunded_amount':600,'currency':'USD'},
    {'status':'refunded','refunded_amount':600,'order':'ord_other'},
])
def test_ambiguous_saved_reversal_retains_known_debit_and_reservation(client,card_provider,fresh_db,bad_receipt):
    buyer=register_owned(client);grant=authorize(client,card_provider,max_charge=500,total=500)
    before=client.get('/me',headers=buyer).json()['balance_cents']
    card_provider.transaction_override=bad_receipt
    body={'authorization_id':grant['id'],'amount_cents':500,'request_id':'ambiguous-early-refund'}
    result=client.post('/me/payments/charge',headers=buyer,json=body).json()
    assert result['state']=='processing' and result['provider_charge_id'] and not result['payment']
    cap=client.get('/me/payment-authorizations',headers=buyer).json()[0]
    assert cap['reserved_cents']==500 and cap['spent_cents']==0
    assert client.get('/me',headers=buyer).json()['balance_cents']==before
    assert fresh_db.one("SELECT COUNT(*) FROM checkouts WHERE id LIKE 'ch_card%'")[0]==0
    # A corrected authoritative receipt releases the existing reservation, never a new debit.
    card_provider.transaction_override={'status':'refunded','refunded_amount':600}
    resolved=client.get('/me/payments/charges/'+result['request_id'],headers=buyer).json()
    assert resolved['state']=='charged' and resolved['payment']['status']=='refunded'
    assert card_provider.charge_posts==card_provider.unique_charges==1
    assert client.get('/me/payment-authorizations',headers=buyer).json()[0]['reserved_cents']==0


def test_reversed_order_without_transaction_reversal_stays_unverified(client,fake,fresh_db):
    buyer=register(client,'buyer');checkout=client.post('/topups',json={'handle':'buyer','amount_cents':1000}).json()
    fake.status='completed'
    order=fake.checkout(checkout['checkout_id'])['order'];order['status']='refunded'
    fake.checkout_override={'order':order}
    assert client.get('/me/payments/'+checkout['checkout_id'],headers=buyer).status_code==502
    assert fresh_db.one('SELECT verified_at FROM checkouts WHERE id=?',(checkout['checkout_id'],))[0] is None
    assert fresh_db.one("SELECT COUNT(*) FROM ledger WHERE reason='topup'")[0]==0
