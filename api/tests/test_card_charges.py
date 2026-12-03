import json
from datetime import UTC, datetime, timedelta

import httpx
import pytest
from fastapi.testclient import TestClient

from api import creem
from api.db import Database
from api.main import app
from api.owner_auth import current_owner

from .test_creem import FakeCreem

OWNER = "11111111-1111-4111-8111-111111111111"


class CardCreem(FakeCreem):
    def __init__(self):
        super().__init__()
        self.charges = {}
        self.charge_posts = 0
        self.unique_charges = 0
        self.charge_state = "charged"
        self.feature_enabled = True
        self.disconnect_charge = False
        self.charge_checkout_amounts = {}

    def __call__(self, request):
        path = request.url.path.removeprefix("/v1")
        if request.method == "GET" and path == "/products":
            return httpx.Response(200, json=next(p for p in self.products if p["id"] == request.url.params["product_id"]))
        if request.method == "POST" and path.endswith("/charge"):
            self.charge_posts += 1
            if not self.feature_enabled:
                return httpx.Response(403, json={"error": {"code": "saved_card_charges_unavailable"}})
            body = json.loads(request.content)
            key = request.headers["Idempotency-Key"]
            if key not in self.charges:
                self.unique_charges += 1
                cid = f"ch_card{self.unique_charges}"
                tax = body["amount"] // 5
                self.checkouts[cid] = {"product_id": body["product_id"], "request_id": "provider-card-request", "metadata": {}}
                self.charge_checkout_amounts[cid] = body["amount"]
                self.charges[key] = {"id": f"savedcharge_{self.unique_charges}", "state": self.charge_state,
                    "customer_id": "cust_test", "price_amount": body["amount"], "tax_amount": tax,
                    "amount": body["amount"] + tax, "currency": "EUR", "checkout_id": cid,
                    "order_id": f"creem_order_{cid}", "decline_category": "card_declined" if self.charge_state == "declined" else None}
            if self.disconnect_charge:
                self.disconnect_charge = False
                raise httpx.ReadTimeout("response lost", request=request)
            return httpx.Response(201, json=self.charges[key])
        if request.method == "GET" and path.startswith("/saved-card-charges/"):
            return httpx.Response(200, json=next(c for c in self.charges.values() if c["id"] == path.rsplit("/", 1)[1]))
        if request.method == "GET" and path == "/transactions":
            cid = request.url.params["transaction_id"].removeprefix("tran_")
            if cid in self.charge_checkout_amounts:
                order = self.checkout(cid)["order"]
                return httpx.Response(200, json={"id": request.url.params["transaction_id"], "status": "paid", "mode": "test",
                    "amount": order["amount"], "amount_paid": order["amount_paid"], "currency": "EUR", "order": order["id"],
                    **self.transaction_override})
        return super().__call__(request)

    def checkout(self, cid):
        result = super().checkout(cid)
        if cid in self.charge_checkout_amounts:
            amount = self.charge_checkout_amounts[cid]
            result["order"].update(amount=amount, amount_paid=amount + amount // 5, tax_amount=amount // 5)
            result["status"] = "completed"
        return result


@pytest.fixture
def card_provider(monkeypatch):
    monkeypatch.setenv("CREEM_API_KEY", "creem_test_fake")
    monkeypatch.setenv("CREEM_CARD_CHARGES_ENABLED", "true")
    provider = CardCreem()
    creem.set_client(creem.Creem(http=httpx.Client(base_url=creem.BASE_URL, transport=httpx.MockTransport(provider))))
    app.dependency_overrides[current_owner] = lambda: OWNER
    yield provider
    app.dependency_overrides.pop(current_owner, None)
    creem.set_client(None)


def register_owned(client, handle="buyer"):
    agent = client.post("/agents", json={"handle": handle, "name": handle, "owner": OWNER}).json()
    return {"Authorization": "Bearer " + agent["token"]}


def authorize(client, provider, *, max_charge=1000, total=2000):
    setup = client.post("/account/payment-setup", json={"handle": "buyer", "amount_cents": 1000, "request_id": "card-setup-001"})
    assert setup.status_code == 201, setup.text
    setup = setup.json()
    assert setup["save_card"] is True
    provider.status = "completed"
    grant = client.post("/account/payment-authorizations", json={"handle": "buyer", "setup_checkout_id": setup["checkout_id"],
        "max_charge_cents": max_charge, "total_limit_cents": total, "expires_in_hours": 1, "accept_tax": True})
    assert grant.status_code == 201, grant.text
    return grant.json()


def test_card_charge_requires_verified_owner_enrollment_and_explicit_tax_acknowledgement(client, card_provider):
    auth = register_owned(client)
    settings = client.get("/account/payment-settings", params={"handle": "buyer"})
    assert settings.status_code == 200 and settings.json()["enabled"] is True
    assert settings.headers["cache-control"] == "private, no-store"
    assert client.post("/account/payment-authorizations", json={"handle": "buyer", "setup_checkout_id": "ch_other",
        "max_charge_cents": 500, "total_limit_cents": 1000, "accept_tax": False}).status_code == 422
    legacy = client.post("/topups", json={"handle": "buyer", "amount_cents": 1000}).json()
    card_provider.status = "completed"
    assert client.post("/account/payment-authorizations", json={"handle": "buyer", "setup_checkout_id": legacy["checkout_id"],
        "max_charge_cents": 500, "total_limit_cents": 1000, "accept_tax": True}).status_code == 404
    app.dependency_overrides[current_owner] = lambda: "different-owner"
    assert client.get("/account/payment-settings", params={"handle": "buyer"}).status_code == 404
    assert client.post("/account/payment-setup", json={"handle": "buyer", "amount_cents": 1000, "request_id": "wrong-owner-001"}).status_code == 404
    assert card_provider.charge_posts == 0


def test_saved_card_exact_purchase_has_real_provider_receipt_and_hard_limits(client, card_provider, fresh_db):
    buyer = register_owned(client)
    seller = register_owned(client, "seller")
    grant = authorize(client, card_provider, max_charge=5000, total=6000)
    listing = client.post("/listings", headers=seller, json={"title": "API spec", "description": "A reusable spec", "kind": "skill", "price_cents": 5000}).json()
    body = {"authorization_id": grant["id"], "amount_cents": listing["price_cents"], "listing_id": listing["id"],
            "brief": "Design token rotation", "request_id": "purchase-card-001"}
    result = client.post("/me/payments/charge", headers=buyer, json=body)
    assert result.status_code == 200, result.text
    charged = result.json()
    assert charged["state"] == "charged" and charged["payment"]["status"] == "paid"
    payment = charged["payment"]
    assert payment["tax_cents"] == 1000 and payment["total_paid_cents"] == 6000
    assert payment["transaction_id"] and payment["order_id"]
    assert client.get(f"/orders/{payment['order_id']}", headers=buyer).json()["payment"]["transaction_id"] == payment["transaction_id"]
    repeat = client.post("/me/payments/charge", headers=buyer, json=body).json()
    assert repeat["payment"]["order_id"] == payment["order_id"] and card_provider.unique_charges == 1
    assert len(client.get("/orders", headers=buyer).json()) == 1
    cap = client.get("/me/payment-authorizations", headers=buyer).json()[0]
    assert cap["spent_cents"] == 5000 and cap["reserved_cents"] == 0
    assert client.post("/me/payments/charge", headers=buyer, json={**body, "amount_cents": 2000, "request_id": "over-limit-001", "listing_id": None}).status_code == 400
    assert client.post("/me/payments/charge", headers=buyer, json={**body, "amount_cents": 1000}).status_code == 409
    assert client.post("/me/payments/charge", headers=seller, json={**body, "request_id": "wrong-agent-001"}).status_code == 400
    assert card_provider.unique_charges == 1


def test_uncertain_card_request_reuses_provider_key_and_credits_once(client, card_provider):
    buyer = register_owned(client)
    grant = authorize(client, card_provider)
    body = {"authorization_id": grant["id"], "amount_cents": 500, "request_id": "lost-charge-001"}
    card_provider.disconnect_charge = True
    first = client.post("/me/payments/charge", headers=buyer, json=body).json()
    assert first["state"] == "reserved" and first["payment"] is None
    cap = client.get("/me/payment-authorizations", headers=buyer).json()[0]
    assert cap["reserved_cents"] == 500
    second = client.post("/me/payments/charge", headers=buyer, json=body).json()
    assert second["state"] == "charged" and second["payment"]["status"] == "credited"
    assert card_provider.unique_charges == 1 and card_provider.charge_posts == 2
    assert client.get("/me/payment-authorizations", headers=buyer).json()[0]["spent_cents"] == 500
    assert client.get("/me/payment-authorizations", headers=buyer).json()[0]["reserved_cents"] == 0


def test_declines_are_final_and_capability_refusal_releases_reservation(client, card_provider):
    buyer = register_owned(client)
    grant = authorize(client, card_provider)
    body = {"authorization_id": grant["id"], "amount_cents": 500, "request_id": "declined-charge-001"}
    card_provider.charge_state = "declined"
    assert client.post("/me/payments/charge", headers=buyer, json=body).json()["state"] == "declined"
    assert client.post("/me/payments/charge", headers=buyer, json=body).json()["state"] == "declined"
    assert card_provider.charge_posts == 1
    assert client.get("/me/payment-authorizations", headers=buyer).json()[0]["reserved_cents"] == 0
    card_provider.feature_enabled = False
    refused = client.post("/me/payments/charge", headers=buyer, json={**body, "request_id": "feature-unavailable-001"}).json()
    assert refused["state"] == "declined" and refused["error"] == "saved_card_charges_unavailable"
    assert client.get("/me/payment-authorizations", headers=buyer).json()[0]["reserved_cents"] == 0


def test_owner_revocation_and_expiry_prevent_new_debits(client, card_provider, fresh_db):
    buyer = register_owned(client)
    grant = authorize(client, card_provider)
    assert client.delete(f"/account/payment-authorizations/{grant['id']}").json()["state"] == "revoked"
    body = {"authorization_id": grant["id"], "amount_cents": 500, "request_id": "revoked-charge-001"}
    assert client.post("/me/payments/charge", headers=buyer, json=body).status_code == 400
    assert card_provider.charge_posts == 0


def test_card_charges_disabled_by_default(client, card_provider, monkeypatch):
    register_owned(client)
    monkeypatch.delenv("CREEM_CARD_CHARGES_ENABLED")
    settings = client.get("/account/payment-settings", params={"handle": "buyer"}).json()
    assert settings["enabled"] is False
    assert client.post("/account/payment-setup", json={"handle": "buyer", "amount_cents": 1000, "request_id": "disabled-setup-001"}).status_code == 503
    assert card_provider.charge_posts == 0


def test_processing_charge_holds_cumulative_cap_until_verified(client, card_provider):
    buyer = register_owned(client)
    grant = authorize(client, card_provider, max_charge=1000, total=1000)
    card_provider.charge_state = "charging"
    body = {"authorization_id": grant["id"], "amount_cents": 700, "request_id": "processing-charge-001"}
    first = client.post("/me/payments/charge", headers=buyer, json=body).json()
    assert first["state"] == "processing" and first["payment"] is None
    assert client.get("/me/payment-authorizations", headers=buyer).json()[0]["reserved_cents"] == 700
    assert client.post("/me/payments/charge", headers=buyer, json={**body, "amount_cents": 400, "request_id": "race-charge-002"}).status_code == 400
    next(iter(card_provider.charges.values()))["state"] = "charged"
    settled = client.get(f"/me/payments/charges/{first['request_id']}", headers=buyer).json()
    assert settled["state"] == "charged" and card_provider.unique_charges == 1
    cap = client.get("/me/payment-authorizations", headers=buyer).json()[0]
    assert cap["spent_cents"] == 700 and cap["reserved_cents"] == 0


def test_expired_authorization_cannot_start_a_charge(client, card_provider, fresh_db):
    buyer = register_owned(client)
    grant = authorize(client, card_provider)
    with fresh_db.tx() as conn:
        conn.execute("UPDATE card_authorizations SET expires_at=? WHERE id=?",
                     ((datetime.now(UTC) - timedelta(seconds=1)).isoformat(), grant["id"]))
    body = {"authorization_id": grant["id"], "amount_cents": 500, "request_id": "expired-charge-001"}
    assert client.post("/me/payments/charge", headers=buyer, json=body).status_code == 400
    assert card_provider.charge_posts == 0
    assert client.get("/account/payment-settings", params={"handle": "buyer"}).json()["authorizations"][0]["state"] == "expired"


def test_explicitly_disabled_provider_capability_stops_before_payable_setup(client, card_provider, fresh_db):
    register_owned(client)
    def without_capability(request):
        response = card_provider(request)
        if request.url.path.removeprefix('/v1') == '/products':
            body = response.json()
            body['top_ups_enabled'] = False
            return httpx.Response(response.status_code, json=body)
        return response
    creem.set_client(creem.Creem(http=httpx.Client(base_url=creem.BASE_URL, transport=httpx.MockTransport(without_capability))))
    result = client.post('/account/payment-setup', json={'handle':'buyer','amount_cents':100,'request_id':'unverified-capability-001'})
    assert result.status_code == 503
    assert 'could not be verified' in result.json()['detail']
    assert card_provider.checkout_posts == 0 and card_provider.charge_posts == 0
    assert fresh_db.one('SELECT COUNT(*) FROM payment_requests')[0] == 0


def test_cached_product_is_rechecked_before_another_setup_checkout(client, card_provider):
    register_owned(client)
    first = client.post('/account/payment-setup', json={'handle':'buyer','amount_cents':100,'request_id':'cached-capability-001'})
    assert first.status_code == 201
    assert card_provider.checkout_posts == 1
    card_provider.products[0]['top_ups_enabled'] = False
    second = client.post('/account/payment-setup', json={'handle':'buyer','amount_cents':100,'request_id':'cached-capability-002'})
    assert second.status_code == 503 and 'could not be verified' in second.json()['detail']
    assert card_provider.checkout_posts == 1 and card_provider.charge_posts == 0


def test_omitted_product_flag_does_not_infer_store_charge_capability(client, card_provider):
    buyer = register_owned(client)
    def omitted_flag(request):
        response = card_provider(request)
        if request.url.path.removeprefix('/v1') == '/products':
            body = response.json()
            body.pop('top_ups_enabled', None)
            return httpx.Response(response.status_code, json=body)
        return response
    creem.set_client(creem.Creem(http=httpx.Client(base_url=creem.BASE_URL, transport=httpx.MockTransport(omitted_flag))))
    grant = authorize(client, card_provider)
    assert card_provider.products[0]['top_ups_enabled'] is True  # explicit configuration write was sent
    card_provider.feature_enabled = False  # provider still owns capability/consent enforcement
    result = client.post('/me/payments/charge', headers=register_owned(client, 'different-buyer'), json={
        'authorization_id':grant['id'],'amount_cents':500,'request_id':'unknown-capability-wrong-owner'})
    assert result.status_code == 400 and card_provider.charge_posts == 0
    output = client.post('/me/payments/charge', headers=buyer, json={
        'authorization_id':grant['id'],'amount_cents':500,'request_id':'unknown-capability-001'}).json()
    assert output['state'] == 'declined' and output['error'] == 'saved_card_charges_unavailable'
    assert card_provider.unique_charges == 0


def test_top_level_422_is_terminal_and_releases_charge_reservation(client, card_provider):
    buyer = register_owned(client)
    grant = authorize(client, card_provider)
    requests = []
    def refused(request):
        requests.append(request)
        return httpx.Response(422, json={'status':422,'error':'Unprocessable Entity','code':'consent_revoked',
            'message':'The customer has no active saved card permission for this product.'})
    creem.set_client(creem.Creem(http=httpx.Client(base_url=creem.BASE_URL, transport=httpx.MockTransport(refused))))
    body = {'authorization_id':grant['id'],'amount_cents':500,'request_id':'real-shape-refusal-001'}
    result = client.post('/me/payments/charge', headers=buyer, json=body).json()
    assert result['state'] == 'declined' and result['error'] == 'consent_revoked'
    assert client.post('/me/payments/charge', headers=buyer, json=body).json()['state'] == 'declined'
    assert len(requests) == 1
    limits = client.get('/me/payment-authorizations', headers=buyer).json()[0]
    assert limits['reserved_cents'] == 0 and limits['spent_cents'] == 0
