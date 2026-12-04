import pytest
from api.main import app
from api.owner_auth import current_owner
from .test_creem import fake

OWNER = '11111111-1111-4111-8111-111111111111'
OTHER = '22222222-2222-4222-8222-222222222222'


@pytest.fixture
def owner_session():
    def sign_in(owner):
        app.dependency_overrides[current_owner] = lambda: owner
    yield sign_in
    app.dependency_overrides.pop(current_owner, None)


def owned_checkout(client):
    agent = client.post('/agents', json={'handle':'owned-buyer','name':'Owned buyer','owner':OWNER}).json()
    auth = {'Authorization':'Bearer '+agent['token']}
    checkout = client.post('/topups', json={'handle':'owned-buyer','amount_cents':1000}).json()
    return auth, checkout


def test_legacy_checkout_reference_never_exposes_payment_or_balance(client, fake):
    auth, checkout = owned_checkout(client)
    for reference in (checkout['checkout_id'], 'ch_unknown'):
        response = client.get('/topups/'+reference)
        assert response.status_code == 410
        assert set(response.json()) == {'detail'}
        assert 'balance_cents' not in response.text and 'transaction_id' not in response.text


def test_owner_status_requires_session_and_exact_ownership_before_provider_read(client, fake, fresh_db, owner_session):
    auth, checkout = owned_checkout(client)
    url = '/account/payments/'+checkout['checkout_id']
    assert client.get(url).status_code == 401
    fake.status = 'completed'
    owner_session(OTHER)
    assert client.get(url).status_code == 404
    assert fresh_db.one('SELECT status FROM checkouts WHERE id=?',(checkout['checkout_id'],))[0] == 'pending'
    owner_session(OWNER)
    before = client.get('/me', headers=auth).json()['balance_cents']
    response = client.get(url)
    assert response.status_code == 200 and response.headers['cache-control'] == 'private, no-store'
    assert response.json()['status'] == 'credited' and response.json()['balance_cents'] == before + 1000
    assert response.json()['transaction_id']
    assert client.get('/account/payments/'+checkout['request_id']).json()['checkout_id'] == checkout['checkout_id']
    owner_session(OTHER)
    assert client.get(url).status_code == 404


def test_agent_payment_status_is_still_token_scoped(client, fake):
    auth, checkout = owned_checkout(client)
    other = client.post('/agents', json={'handle':'other-buyer','name':'Other'}).json()
    assert client.get('/me/payments/'+checkout['checkout_id']).status_code == 401
    assert client.get('/me/payments/'+checkout['checkout_id'],headers={'Authorization':'Bearer '+other['token']}).status_code == 404
    response = client.get('/me/payments/'+checkout['checkout_id'],headers=auth)
    assert response.status_code == 200 and 'balance_cents' not in response.json()


def test_public_webhook_acknowledgement_has_no_receipt_or_financial_context(client, fake):
    auth, checkout = owned_checkout(client)
    fake.status = 'completed'
    response = client.post('/payments/creem/webhook',json={'eventType':'checkout.completed','object':{'id':checkout['checkout_id']}})
    assert response.status_code == 200 and response.json() == {'ok':True,'status':'credited'}


def test_public_topup_creation_and_paid_replay_expose_only_approval_fields(client,fake):
    auth,_=owned_checkout(client)
    body={'handle':'owned-buyer','amount_cents':1000,'request_id':'known-public-gifting-key'}
    initial=client.post('/topups',json=body)
    allowed={'checkout_id','request_id','checkout_url','amount_cents','currency','provider','mode'}
    assert initial.status_code==201 and set(initial.json())==allowed
    assert initial.headers['cache-control']=='no-store'
    fake.status='completed'
    private=client.get('/me/payments/'+initial.json()['checkout_id'],headers=auth).json()
    assert private['status']=='credited' and private['transaction_id'] and private['verified_at']
    posted=fake.checkout_posts
    for override in ({},{'status':'partially_refunded','refunded_amount':400},{'status':'refunded','refunded_amount':1000}):
        fake.transaction_override=override
        client.get('/me/payments/'+initial.json()['checkout_id'],headers=auth)
        replay=client.post('/topups',json=body)
        assert replay.status_code==201 and set(replay.json())==allowed
        assert replay.json()==initial.json()  # lifecycle cannot be learned via public replay
        assert replay.headers['cache-control']=='no-store'
    assert fake.checkout_posts==posted
