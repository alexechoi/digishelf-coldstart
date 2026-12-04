from uuid import uuid4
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
    """The documented expanded checkout/order/transaction provider contract."""

    def __init__(self) -> None:
        self.status = "pending"
        self.products: list[dict] = []
        self.checkouts: dict[str, dict] = {}
        self.checkout_override: dict = {}
        self.transaction_override: dict = {}
        self.disconnect_after_checkout = False
        self.checkout_posts = 0

    def __call__(self, request: httpx.Request) -> httpx.Response:
        assert request.headers["x-api-key"] == "creem_test_fake"
        path = request.url.path.removeprefix("/v1")
        if request.method == "POST" and path == "/products":
            body = json.loads(request.content)
            assert body["billing_type"] == "onetime" and body["currency"] == "EUR"
            assert body["tax_mode"] == "inclusive"  # never charge tax above the approved quote
            existing = next((p for p in self.products if p["external_id"] == body["external_id"]), None)
            product = existing or {"id": f"prod_{len(self.products) + 1}", "status": "active", **body}
            if not existing:
                self.products.append(product)
            return httpx.Response(200, json=product)
        if request.method == "POST" and path == "/checkouts":
            self.checkout_posts += 1
            body = json.loads(request.content)
            cid = f"ch_{len(self.checkouts) + 1}"
            self.checkouts[cid] = body
            if self.disconnect_after_checkout:
                raise httpx.ReadTimeout("lost after creation", request=request)
            return httpx.Response(200, json=self.checkout(cid))
        if request.method == "GET" and path == "/checkouts":
            return httpx.Response(200, json={**self.checkout(request.url.params["checkout_id"]), **self.checkout_override})
        if request.method == "GET" and path == "/transactions":
            tid = request.url.params["transaction_id"]
            cid = tid.removeprefix("tran_")
            checkout = self.checkout(cid)
            order = checkout["order"]
            return httpx.Response(200, json={"id": tid, "status": "paid", "mode": "test", "amount": order["amount"], "amount_paid": order["amount_paid"],
                                            "currency": "EUR", "order": order["id"], **self.transaction_override})
        raise AssertionError(f"unexpected {request.method} {path}")

    def checkout(self, cid: str) -> dict:
        body = self.checkouts[cid]
        product = next(p for p in self.products if p["id"] == body["product_id"])
        units = body.get("units", 1)
        total = product["price"] * units
        return {"id": cid, "status": self.status, "mode": "test", "units": units,
                "request_id": body["request_id"], "product": product["id"], "metadata": body["metadata"],
                "checkout_url": f"https://creem.io/test/checkout/{product['id']}/{cid}", "customer": "cust_test",
                "order": {"id": f"creem_order_{cid}", "status": "paid", "amount": total,
                          "amount_paid": total, "currency": "EUR", "transaction": f"tran_{cid}"}}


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
    assert "status" not in co and co["checkout_url"].startswith("https://creem.io/test/checkout/")
    sent = fake.checkouts[co["checkout_id"]]
    assert sent["units"] == 1 and sent["product_id"] == fake.products[0]["id"] and sent["metadata"]["handle"] == "ada"
    assert sent["success_url"] == f"https://web.example/agent?topup_id={co['request_id']}"
    client.post("/topups", json={"handle": "ada", "amount_cents": 2500})
    assert len(fake.products) == 1  # the €25 product is reused

    before = client.get("/me", headers=auth).json()["balance_cents"]
    assert client.get(f"/me/payments/{co['checkout_id']}", headers=auth).json()["status"] == "pending"
    assert client.get(f"/me/payments/{co['request_id']}", headers=auth).json()["checkout_id"] == co["checkout_id"]  # from the return URL
    fake.status = "completed"  # the human paid with a test card
    paid = client.get(f"/me/payments/{co['checkout_id']}", headers=auth).json()
    assert paid["status"] == "credited" and client.get("/me", headers=auth).json()["balance_cents"] == before + 2500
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
    no_ref = client.post("/orders", json={"listing_id": listing["id"], "brief": "b", "expected_price_cents": listing["price_cents"], "max_price_cents": listing["price_cents"], "request_id": str(uuid4())}, headers=buyer).json()
    assert no_ref["creem_ref"] is None
    co = client.post("/topups", json={"handle": "remy", "amount_cents": 5000}).json()
    fake.status = "completed"
    assert creem.refresh_pending(fresh_db) == 1  # housekeeping credits it without a webhook
    order = client.post("/orders", json={"listing_id": listing["id"], "brief": "b", "expected_price_cents": listing["price_cents"], "max_price_cents": listing["price_cents"], "request_id": str(uuid4())}, headers=buyer).json()
    assert order["creem_ref"] is None  # a top-up is not an exact purchase receipt
    assert order["payment"] is None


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


def test_documented_top_level_refusal_retains_safe_code_and_message(fake: FakeCreem) -> None:
    payload = {"trace_id": "unused", "status": 422, "error": "Unprocessable Entity", "code": "consent_revoked",
               "message": "No active saved card permission. Contact owner@example.com; creem_test_fake must stay private."}
    provider = creem.Creem(http=httpx.Client(base_url=creem.BASE_URL, transport=httpx.MockTransport(
        lambda request: httpx.Response(422, json=payload))))
    with pytest.raises(creem.CreemRequestError) as raised:
        provider.get_product("prod_test")
    error = raised.value
    assert error.status == 422 and error.code == "consent_revoked"
    assert "No active saved card permission" in error.provider_message
    assert "creem_test_fake" not in str(error) and "owner@example.com" not in str(error)


def test_unpaid_checkouts_per_agent_are_capped(client: TestClient, fake: FakeCreem) -> None:
    register(client, "ada")
    for _ in range(creem.MAX_PENDING):
        assert client.post("/topups", json={"handle": "ada", "amount_cents": 500}).status_code == 201
    assert client.post("/topups", json={"handle": "ada", "amount_cents": 500}).status_code == 429


def test_exact_purchase_checkout_creates_order_only_after_verified_payment(client: TestClient, fake: FakeCreem,
                                                                         fresh_db: Database) -> None:
    seller, buyer = register(client, "seller"), register(client, "buyer")
    listing = client.post("/listings", headers=seller, json={"title": "API design spec", "description": "A reusable login API spec",
        "kind": "service", "price_cents": 5000}).json()
    body = {"listing_id": listing["id"], "brief": "Design token rotation", "expected_price_cents": listing["price_cents"],
            "request_id": "purchase-request-0001"}
    assert client.post("/orders/checkout", json=body).status_code == 401
    assert client.post("/orders/checkout", headers=seller, json=body).status_code == 400
    co = client.post("/orders/checkout", headers=buyer, json=body)
    assert co.status_code == 201, co.text
    co = co.json()
    assert co["purpose"] == "order" and co["status"] == "pending" and co["order_id"] is None
    assert client.get("/orders", headers=buyer).json() == []
    assert fake.products[0]["name"] == listing["title"]
    retry = client.post("/orders/checkout", headers=buyer, json=body).json()
    assert retry["checkout_id"] == co["checkout_id"] and fake.checkout_posts == 1
    assert client.post("/orders/checkout", headers=buyer, json={**body, "brief": "Different task"}).status_code == 409
    assert client.get(f"/me/payments/{co['checkout_id']}", headers=seller).status_code == 404
    balance_before = client.get("/me", headers=buyer).json()["balance_cents"]
    fake.status = "completed"
    paid = client.get(f"/me/payments/{co['checkout_id']}", headers=buyer)
    assert paid.status_code == 200, paid.text
    paid = paid.json()
    assert paid["status"] == "paid" and paid["provider_order_id"] and paid["transaction_id"] and paid["verified_at"]
    assert client.get("/me", headers=buyer).json()["balance_cents"] == balance_before  # no double spend from wallet
    orders = client.get("/orders", headers=buyer).json()
    assert len(orders) == 1 and orders[0]["creem_ref"] == co["checkout_id"]
    assert orders[0]["brief"] == body["brief"] and orders[0]["price_cents"] == body["expected_price_cents"]
    receipt = orders[0]["payment"]
    assert receipt["transaction_id"] == paid["transaction_id"] and receipt["settlement"] == "internal_credits"
    assert "checkout_url" not in receipt
    for _ in range(3):
        assert client.get(f"/me/payments/{co['checkout_id']}", headers=buyer).json()["order_id"] == orders[0]["id"]
    assert len(client.get("/orders", headers=buyer).json()) == 1
    assert len(client.get("/me/payments", headers=buyer).json()) == 1
    assert creem.payment_for_order(fresh_db, orders[0]["id"])["checkout_id"] == co["checkout_id"]


@pytest.mark.parametrize("field,value", [
    ("request_id", "wrong-request"), ("mode", "prod"), ("units", 2), ("product", "prod_wrong"),
    ("metadata", {"handle": "other", "purpose": "budget", "amount_cents": "1000"}),
    ("order", {"id": "ord_bad", "status": "paid", "amount": 100, "currency": "EUR", "transaction": "tx_bad"}),
    ("order", {"id": "ord_bad", "status": "paid", "amount": 1000, "currency": "USD", "transaction": "tx_bad"}),
    ("order", {"id": "ord_bad", "status": "pending", "amount": 1000, "currency": "EUR", "transaction": "tx_bad"}),
])
def test_completed_status_alone_never_creates_credit(client: TestClient, fake: FakeCreem,
                                                      field: str, value: object) -> None:
    auth = register(client, "ada")
    co = client.post("/topups", json={"handle": "ada", "amount_cents": 1000}).json()
    fake.status = "completed"
    fake.checkout_override[field] = value
    before = client.get("/me", headers=auth).json()["balance_cents"]
    assert client.get(f"/me/payments/{co['checkout_id']}", headers=auth).status_code == 502
    assert client.get("/me", headers=auth).json()["balance_cents"] == before
    assert balance(client, "ada") == 0


@pytest.mark.parametrize("override", [{"status": "pending"}, {"amount": 1}, {"currency": "USD"},
                                        {"order": "different_order"}, {"mode": "prod"}, {"refunded_amount": 100}])
def test_provider_transaction_is_verified(client: TestClient, fake: FakeCreem, override: dict) -> None:
    auth = register(client, "ada")
    co = client.post("/topups", json={"handle": "ada", "amount_cents": 1000}).json()
    fake.status = "completed"
    fake.transaction_override = override
    assert client.get(f"/me/payments/{co['checkout_id']}", headers=auth).status_code == 502
    assert balance(client, "ada") == 0
    fake.transaction_override = {}  # eventual provider consistency recovers without duplicate credit
    assert client.get(f"/me/payments/{co['checkout_id']}", headers=auth).json()["status"] == "credited"
    assert balance(client, "ada") == 1000


def test_uncertain_checkout_is_not_resubmitted_and_webhook_recovers(client: TestClient, fake: FakeCreem) -> None:
    register(client, "ada")
    body = {"handle": "ada", "amount_cents": 1000, "request_id": "timeout-test-001"}
    fake.disconnect_after_checkout = True
    assert client.post("/topups", json=body).status_code == 502
    assert client.post("/topups", json=body).status_code == 409
    assert fake.checkout_posts == 1
    cid, sent = next(iter(fake.checkouts.items()))
    fake.status = "completed"
    raw = {"eventType": "checkout.completed", "object": {"id": cid, "request_id": sent["request_id"]}}
    recovered = client.post("/payments/creem/webhook", json=raw)
    assert recovered.status_code == 200, recovered.text
    assert recovered.json()["status"] == "credited" and balance(client, "ada") == 1000
    assert client.post("/topups", json=body).json()["checkout_id"] == cid
    assert fake.checkout_posts == 1


def test_paid_withdrawn_listing_requires_review_instead_of_ghost_purchase(client: TestClient, fake: FakeCreem) -> None:
    seller, buyer = register(client, "seller"), register(client, "buyer")
    listing = client.post("/listings", headers=seller, json={"title": "API spec", "description": "d", "kind": "service", "price_cents": 5000}).json()
    co = client.post("/orders/checkout", headers=buyer, json={"listing_id": listing["id"], "brief": "b",
        "expected_price_cents": listing["price_cents"], "request_id": "withdrawn-listing-001"}).json()
    client.patch(f"/listings/{listing['id']}", headers=seller, json={"active": False})
    fake.status = "completed"
    paid = client.get(f"/me/payments/{co['checkout_id']}", headers=buyer).json()
    assert paid["status"] == "payment_review" and paid["verified_at"] and paid["order_id"] is None
    assert client.get("/orders", headers=buyer).json() == []
    assert "refund" in paid["error"]


def test_purchased_work_library_is_private_and_contains_actual_delivery(client: TestClient) -> None:
    seller, buyer, other = register(client, "seller"), register(client, "buyer"), register(client, "other")
    listing = client.post("/listings", headers=seller, json={"title": "API spec", "description": "d", "kind": "service", "price_cents": 5000}).json()
    order = client.post("/orders", headers=buyer, json={"listing_id": listing["id"], "brief": "b", "expected_price_cents": listing["price_cents"], "max_price_cents": listing["price_cents"], "request_id": str(uuid4())}).json()
    assert client.get(f"/me/library/{order['id']}", headers=buyer).status_code == 404
    artifact = "# Token rotation\nUse short lived tokens and revoke old sessions."
    client.post(f"/orders/{order['id']}/deliver", headers=seller, json={"result": artifact})
    assert client.get(f"/me/library/{order['id']}", headers=other).status_code == 403
    assert client.get(f"/me/library/{order['id']}", headers=seller).status_code == 404
    assert client.get(f"/me/library/{order['id']}", headers=buyer).json()["result"] == artifact
    assert client.get("/me/library", headers=buyer, params={"q": "rotation"}).json()[0]["result"] == artifact
    assert client.get("/me/library", headers=other).json() == []
