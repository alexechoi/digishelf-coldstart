import hashlib
import hmac
import json

import httpx
import pytest

from api import browser_access, creem
from api.main import app
from api.owner_auth import current_account


@pytest.fixture
def live_payment(monkeypatch):
    for key, value in {
        "CREEM_LIVE_FROM": "2026-12-04T10:00:00+00:00",
        "CREEM_LIVE_API_KEY": "creem_" + "fixture",
        "CREEM_LIVE_WEBHOOK_SECRET": "browser-access-fixture",
        "CREEM_LIVE_PRODUCT_ID": "prod_browser",
        "PUBLIC_SITE_URL": "https://digishelf.example",
    }.items():
        monkeypatch.setenv(key, value)
    account = {"id": "owner-one", "created_at": "2026-12-04T10:05:00+00:00"}
    app.dependency_overrides[current_account] = lambda: account
    calls = []
    checkout = {}
    transaction = {
        "id": "tran_test", "order": "ord_test", "amount": 500, "amount_paid": 500,
        "mode": "prod", "currency": "EUR", "status": "paid",
    }

    def mock(request):
        assert request.url.host == "api.creem.io"
        calls.append((request.method, request.url.path))
        if request.url.path == "/v1/products":
            return httpx.Response(200, json={"id": "prod_browser", "mode": "prod", "status": "active",
                                            "price": 500, "currency": "EUR", "tax_mode": "inclusive", "billing_type": "onetime"})
        if request.method == "POST":
            body = json.loads(request.content)
            assert body["success_url"] == "https://digishelf.example/agent?browser_access=return#browser"
            checkout.update(body, id="ch_browser", product="prod_browser", mode="prod", status="pending",
                            checkout_url="https://checkout.creem.io/pay/browser")
        return httpx.Response(200, json=transaction if request.url.path == "/v1/transactions" else checkout)

    def fake_provider():
        return creem.Creem(http=httpx.Client(base_url=creem.LIVE_BASE_URL, transport=httpx.MockTransport(mock)), live=True)

    monkeypatch.setattr(browser_access, "provider", fake_provider)
    try:
        yield account, calls, checkout, transaction
    finally:
        app.dependency_overrides.pop(current_account, None)


def test_live_checkout_verifies_funds_and_isolates_accounts_and_ledger(client, fresh_db, live_payment):
    account, calls, checkout, transaction = live_payment
    route = "/account/browser-access"
    assert client.get(route).json()["status"] == "unpaid"
    start = client.post(route)
    assert start.status_code == 200 and start.json()["status"] == "pending"
    assert client.post(route).json() == start.json()
    assert calls.count(("POST", "/v1/checkouts")) == 1
    assert client.get(route + "?refresh=true").json()["status"] == "pending"
    checkout.update(status="completed", order={"id": "ord_test", "product": "prod_browser", "status": "paid",
                    "transaction": "tran_test", "amount": 500, "amount_paid": 500, "currency": "EUR"})
    transaction["mode"] = "sandbox"
    assert client.get(route + "?refresh=true").status_code == 502
    assert client.get(route).json()["status"] == "pending"
    transaction["mode"] = "prod"
    assert client.get(route + "?refresh=true").json()["status"] == "paid"
    assert fresh_db.one("SELECT COUNT(*) FROM ledger")[0] == 0
    account["id"] = "owner-two"
    assert client.get(route).json()["status"] == "unpaid"
    account["id"] = "owner-one"
    transaction.update(status="refunded", refunded_amount=500)
    webhook = "/payments/creem/live-webhook"
    raw = json.dumps({"eventType": "refund.created", "object": {"transaction": transaction}}).encode()
    assert client.post(webhook, content=raw).status_code == 401
    signature = hmac.new(b"browser-access-fixture", raw, hashlib.sha256).hexdigest()
    for _ in range(2):
        assert client.post(webhook, content=raw, headers={"creem-signature": signature}).status_code == 200
    assert client.get(route).json()["status"] == "refunded"
    assert fresh_db.one("SELECT COUNT(*) FROM checkouts")[0] == 0


def test_existing_accounts_remain_legacy_and_test_key_cannot_charge_live(client, monkeypatch, live_payment):
    account, calls, _, _ = live_payment
    account["created_at"] = "2026-12-04T09:59:59+00:00"
    assert client.get("/account/browser-access").json()["status"] == "legacy"
    assert client.post("/account/browser-access").status_code == 403
    account["created_at"] = "2026-12-04T10:00:00+00:00"
    monkeypatch.setenv("CREEM_LIVE_API_KEY", "creem_test_fixture")
    assert client.post("/account/browser-access").status_code == 503
    assert calls == []
