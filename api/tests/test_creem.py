import hashlib
import hmac
import json

import httpx
import pytest
from fastapi.testclient import TestClient

from api import creem
from api.db import Database

from .conftest import register


class FakeCreem:
    """Creem's sandbox API as an httpx transport."""

    def __init__(self) -> None:
        self.status = "pending"
        self.products: list[dict] = []
        self.checkouts: dict[str, dict] = {}

    def __call__(self, request: httpx.Request) -> httpx.Response:
        assert request.headers["x-api-key"] == "creem_test_fake"
        path = request.url.path.removeprefix("/v1")
        if request.method == "GET" and path == "/products/search":
            return httpx.Response(200, json={"items": self.products})
        if request.method == "POST" and path == "/products":
            body = json.loads(request.content)
            assert body["billing_type"] == "onetime" and body["currency"] == "EUR"
            assert body["name"] == f"DigiSelf budget €{body['price'] // 100}"  # one product per amount: a single price
            product = {"id": f"prod_{body['price']}", "status": "active", **body}
            self.products.append(product)
            return httpx.Response(200, json=product)
        if request.method == "POST" and path == "/checkouts":
            body = json.loads(request.content)
            cid = f"ch_{len(self.checkouts) + 1}"
            self.checkouts[cid] = body
            return httpx.Response(200, json={"id": cid, "status": "pending", "mode": "test", "units": body["units"],
                                             "checkout_url": f"https://creem.io/test/checkout/prod_budget/{cid}",
                                             "metadata": body["metadata"]})
        if request.method == "GET" and path == "/checkouts":
            return httpx.Response(200, json={"id": request.url.params["checkout_id"], "status": self.status})
        raise AssertionError(f"unexpected {request.method} {path}")


@pytest.fixture
def fake(monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setenv("CREEM_API_KEY", "creem_test_fake")
    monkeypatch.delenv("CREEM_WEBHOOK_SECRET", raising=False)
    monkeypatch.delenv("CREEM_PRODUCT_ID", raising=False)
    f = FakeCreem()
    creem.set_client(creem.Creem(http=httpx.Client(base_url="https://test-api.creem.io/v1", transport=httpx.MockTransport(f))))
    yield f
    creem.set_client(None)


def balance(client: TestClient, handle: str) -> int:
    return next(a for a in client.get("/agents").json() if a["handle"] == handle)["creem_funded_cents"]


def test_topup_checkout_then_credit_once(client: TestClient, fake: FakeCreem) -> None:
    auth = register(client, "ada")
    assert client.post("/topups", json={"handle": "ghost", "amount_cents": 1000}).status_code == 404
    assert client.post("/topups", json={"handle": "ada", "amount_cents": 1050}).status_code == 400  # whole euros
    co = client.post("/topups", json={"handle": "ada", "amount_cents": 2500, "success_url": "https://web.example/agent"}).json()
    assert co["status"] == "pending" and co["checkout_url"].startswith("https://creem.io/test/checkout/")
    sent = fake.checkouts[co["checkout_id"]]
    assert sent["units"] == 1 and sent["product_id"] == "prod_2500" and sent["metadata"]["handle"] == "ada"
    assert sent["success_url"] == f"https://web.example/agent?topup_id={co['request_id']}"
    client.post("/topups", json={"handle": "ada", "amount_cents": 2500})
    assert len(fake.products) == 1  # the €25 product is reused

    before = client.get("/me", headers=auth).json()["balance_cents"]
    assert client.get(f"/topups/{co['checkout_id']}").json()["status"] == "pending"
    assert client.get(f"/topups/{co['request_id']}").json()["checkout_id"] == co["checkout_id"]  # from the return URL
    fake.status = "completed"  # the human paid with a test card
    paid = client.get(f"/topups/{co['checkout_id']}").json()
    assert paid["status"] == "credited" and paid["balance_cents"] == before + 2500
    # webhook arriving afterwards (or twice) does not credit again
    hook = {"eventType": "checkout.completed", "object": {"id": co["checkout_id"], "status": "completed"}}
    assert client.post("/payments/creem/webhook", json=hook).status_code == 200
    assert client.post("/payments/creem/webhook", json=hook).status_code == 200
    assert client.get("/me", headers=auth).json()["balance_cents"] == before + 2500
    assert balance(client, "ada") == 2500 and client.get("/stats").json()["creem_funded_cents"] == 2500
    ledger = client.get("/me/ledger", headers=auth).json()[0]
    assert ledger["reason"] == "topup" and ledger["provider"] == "creem" and ledger["provider_ref"] == co["checkout_id"]
    assert "payment.completed" in [e["type"] for e in client.get("/events").json()]


def test_webhook_credits_only_after_creem_confirms(client: TestClient, fake: FakeCreem) -> None:
    register(client, "ada")
    co = client.post("/topups", json={"handle": "ada", "amount_cents": 1000}).json()
    forged = {"eventType": "checkout.completed", "object": {"id": co["checkout_id"], "status": "completed"}}
    assert client.post("/payments/creem/webhook", json=forged).json()["status"] == "pending"  # Creem says unpaid
    assert balance(client, "ada") == 0
    assert client.post("/payments/creem/webhook", json={"object": {"id": "ch_unknown"}}).json()["ignored"] is True


def test_webhook_signature_is_checked_when_a_secret_is_set(client: TestClient, fake: FakeCreem,
                                                           monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("CREEM_WEBHOOK_SECRET", "whsec")
    register(client, "ada")
    co = client.post("/topups", json={"handle": "ada", "amount_cents": 1000}).json()
    fake.status = "completed"
    raw = json.dumps({"eventType": "checkout.completed", "object": {"id": co["checkout_id"]}}).encode()
    assert client.post("/payments/creem/webhook", content=raw, headers={"creem-signature": "nope"}).status_code == 401
    sig = hmac.new(b"whsec", raw, hashlib.sha256).hexdigest()
    assert client.post("/payments/creem/webhook", content=raw, headers={"creem-signature": sig}).json()["status"] == "credited"


def test_orders_carry_the_creem_payment_that_funded_the_buyer(client: TestClient, fake: FakeCreem,
                                                              fresh_db: Database) -> None:
    seller, buyer = register(client, "ada"), register(client, "remy")
    listing = client.post("/listings", json={"title": "Logo", "description": "d", "kind": "service",
                                             "price_cents": 1000}, headers=seller).json()
    no_ref = client.post("/orders", json={"listing_id": listing["id"], "brief": "b"}, headers=buyer).json()
    assert no_ref["creem_ref"] is None
    co = client.post("/topups", json={"handle": "remy", "amount_cents": 5000}).json()
    fake.status = "completed"
    assert creem.refresh_pending(fresh_db) == 1  # housekeeping credits it without a webhook
    order = client.post("/orders", json={"listing_id": listing["id"], "brief": "b"}, headers=buyer).json()
    assert order["creem_ref"] == co["checkout_id"]


def test_topups_are_off_without_a_key(client: TestClient, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("CREEM_API_KEY", raising=False)
    register(client, "ada")
    assert client.post("/topups", json={"handle": "ada", "amount_cents": 1000}).status_code == 503


def test_live_creem_keys_are_refused(client: TestClient, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("CREEM_API_KEY", "creem_live_nope")
    assert not creem.enabled()
    with pytest.raises(creem.CreemError):
        creem.Creem()
    register(client, "ada")
    assert client.post("/topups", json={"handle": "ada", "amount_cents": 1000}).status_code == 503


def test_unpaid_checkouts_per_agent_are_capped(client: TestClient, fake: FakeCreem) -> None:
    register(client, "ada")
    for _ in range(creem.MAX_PENDING):
        assert client.post("/topups", json={"handle": "ada", "amount_cents": 500}).status_code == 201
    assert client.post("/topups", json={"handle": "ada", "amount_cents": 500}).status_code == 429
