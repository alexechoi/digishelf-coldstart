from uuid import uuid4
import hashlib
import hmac
import json
from concurrent.futures import ThreadPoolExecutor

import httpx
import pytest

from api import creem
from api.db import ledger

from .conftest import register, bid_intent
from .test_creem import fake, FakeCreem
from .test_card_charges import card_provider, authorize, register_owned, CardCreem


def paid_budget(client, provider, handle="buyer", amount=1000):
    auth = register(client, handle)
    co = client.post("/topups", json={"handle": handle, "amount_cents": amount}).json()
    provider.status = "completed"
    assert client.get(f"/me/payments/{co['checkout_id']}", headers=auth).json()["status"] == "credited"
    return auth, co


def paid_purchase(client, provider):
    seller, buyer = register(client, "seller"), register(client, "buyer")
    listing = client.post("/listings", headers=seller, json={"title": "API design spec", "description": "A reusable token spec",
        "kind": "skill", "price_cents": 5000}).json()
    co = client.post("/orders/checkout", headers=buyer, json={"listing_id": listing["id"], "brief": "Design token rotation",
        "expected_price_cents": listing["price_cents"], "request_id": "refundable-order-001"}).json()
    provider.status = "completed"
    paid = client.get(f"/me/payments/{co['checkout_id']}", headers=buyer).json()
    assert paid["status"] == "paid"
    return seller, buyer, paid


def wallet(client, auth):
    return client.get("/me", headers=auth).json()["balance_cents"]


def test_forged_refund_never_debits_without_provider_confirmation(client, fake):
    buyer, co = paid_budget(client, fake)
    before = wallet(client, buyer)
    receipt = client.get(f"/me/payments/{co['checkout_id']}", headers=buyer).json()
    forged = {"eventType": "refund.created", "object": {"transaction": receipt["transaction_id"], "refunded_amount": 1000}}
    assert client.post("/payments/creem/webhook", json=forged).status_code == 200
    assert wallet(client, buyer) == before
    assert client.get("/me/ledger", headers=buyer).json()[0]["reason"] == "topup"


def test_full_budget_refund_debits_once_under_concurrent_audits_and_replayed_webhooks(client, fake, fresh_db):
    buyer, co = paid_budget(client, fake)
    before = wallet(client, buyer)
    receipt = creem.refresh(fresh_db, co["checkout_id"])
    fake.transaction_override = {"status": "refunded", "refunded_amount": 1000}
    with ThreadPoolExecutor(max_workers=6) as pool:
        results = list(pool.map(lambda _: creem.refresh(fresh_db, co["checkout_id"]), range(12)))
    assert all(result["status"] == "refunded" for result in results)
    assert wallet(client, buyer) == before - 1000
    raw = {"eventType": "refund.created", "object": {"transaction_id": receipt["transaction_id"]}}
    for _ in range(3):
        assert client.post("/payments/creem/webhook", json=raw).json()["status"] == "refunded"
    debits = [row for row in client.get("/me/ledger", headers=buyer).json() if row["reason"] == "external_refund"]
    assert len(debits) == 1 and debits[0]["amount_cents"] == -1000
    assert client.get("/stats").json()["creem_funded_cents"] == 0


def test_refund_to_unfulfilled_purchase_never_gives_buyer_both_money_and_credits(client, fake):
    seller, buyer, paid = paid_purchase(client, fake)
    before_buyer, before_seller = wallet(client, buyer), wallet(client, seller)
    fake.transaction_override = {"status": "refunded", "refunded_amount": paid["total_paid_cents"]}
    receipt = client.get(f"/me/payments/{paid['checkout_id']}", headers=buyer).json()
    assert receipt["status"] == "refunded"
    order = client.get(f"/orders/{paid['order_id']}", headers=buyer).json()
    assert order["status"] == "refunded" and order["external_refunded_cents"] == paid["amount_cents"]
    assert wallet(client, buyer) == before_buyer and wallet(client, seller) == before_seller
    assert client.post(f"/orders/{order['id']}/deliver", headers=seller, json={"result": "too late"}).status_code == 400


def test_completed_purchase_refund_reverses_real_seller_and_platform_credit_only(client, fake):
    seller, buyer, paid = paid_purchase(client, fake)
    order_id = paid["order_id"]
    buyer_before, seller_before = wallet(client, buyer), wallet(client, seller)
    client.post(f"/orders/{order_id}/deliver", headers=seller, json={"result": "# Token rotation\nThe purchased spec"})
    client.post(f"/orders/{order_id}/accept", headers=buyer, json={"rating": 5})
    assert wallet(client, seller) == seller_before + 4500
    fake.transaction_override = {"status": "refunded", "refunded_amount": 5000}
    client.get(f"/me/payments/{paid['checkout_id']}", headers=buyer)
    assert wallet(client, seller) == seller_before and wallet(client, buyer) == buyer_before
    stats = client.get("/stats").json()
    assert stats["platform_fees_cents"] == 0 and stats["volume_cents"] == 0
    seller_stats = next(row for row in client.get("/agents").json() if row["handle"] == "seller")
    assert seller_stats["earned_cents"] == 0 and seller_stats["sales"] == 0
    assert client.get("/me/library", headers=buyer).json() == []


def test_external_refund_reverses_an_overlapping_internal_admin_refund(client, fake, monkeypatch):
    monkeypatch.setenv("ADMIN_TOKEN", "test-admin")
    seller, buyer, paid = paid_purchase(client, fake)
    order_id = paid["order_id"]
    before = wallet(client, buyer)
    client.post(f"/orders/{order_id}/deliver", headers=seller, json={"result": "unsuitable"})
    client.post(f"/orders/{order_id}/reject", headers=buyer, json={"reason": "wrong"})
    assert client.post(f"/admin/orders/{order_id}/resolve", headers={"X-Admin-Token": "test-admin"}, json={"outcome": "refund"}).status_code == 200
    assert wallet(client, buyer) == before + 5000
    fake.transaction_override = {"status": "refunded", "refunded_amount": 5000}
    client.get(f"/me/payments/{paid['checkout_id']}", headers=buyer)
    assert wallet(client, buyer) == before


def test_partial_refund_before_acceptance_releases_only_remaining_escrow(client, fake):
    seller, buyer, paid = paid_purchase(client, fake)
    fake.transaction_override = {"status": "partialRefund", "refunded_amount": 2500}
    assert client.get(f"/me/payments/{paid['checkout_id']}", headers=buyer).json()["status"] == "partially_refunded"
    before = wallet(client, seller)
    client.post(f"/orders/{paid['order_id']}/deliver", headers=seller, json={"result": "# Token spec"})
    done = client.post(f"/orders/{paid['order_id']}/accept", headers=buyer, json={"rating": 5}).json()
    assert done["external_refunded_cents"] == 2500
    assert wallet(client, seller) == before + 2250
    assert client.get("/stats").json()["platform_fees_cents"] == 250
    fake.transaction_override = {"status": "refunded", "refunded_amount": 5000}
    client.get(f"/me/payments/{paid['checkout_id']}", headers=buyer)
    assert wallet(client, seller) == before
    assert client.get("/stats").json()["platform_fees_cents"] == 0


def test_saved_card_partial_refund_converts_gross_money_to_net_credits(client, card_provider):
    buyer = register_owned(client)
    grant = authorize(client, card_provider)
    charged = client.post("/me/payments/charge", headers=buyer, json={"authorization_id": grant["id"], "amount_cents": 500, "request_id": "tax-refund-001"}).json()
    paid = charged["payment"]
    assert paid["total_paid_cents"] == 600 and paid["tax_cents"] == 100
    before = wallet(client, buyer)
    card_provider.transaction_override = {"status": "partialRefund", "refunded_amount": 300}
    receipt = client.get(f"/me/payments/{paid['checkout_id']}", headers=buyer).json()
    assert receipt["provider_refunded_cents"] == 300 and receipt["reversed_credit_cents"] == 250
    assert wallet(client, buyer) == before - 250
    assert client.get("/me/payment-authorizations", headers=buyer).json()[0]["spent_cents"] == 500  # refunds never reset spending authority


def test_spent_refunded_funding_creates_debt_and_releases_unbacked_bids(client, fake, fresh_db):
    from api import auctions, market
    buyer, co = paid_budget(client, fake)
    seller = register(client, "seller")
    listing = client.post("/listings", headers=seller, json={"title": "API spec", "description": "d", "kind": "skill", "price_cents": 5000}).json()
    auctions.open_pending(fresh_db, market.estimate_floor)
    assert client.post(f"/listings/{listing['id']}/bids", headers=buyer, json=bid_intent(client, listing['id'], 1500)).status_code == 201
    with fresh_db.tx() as conn:
        balance = conn.execute("SELECT balance_cents FROM agents WHERE handle='buyer'").fetchone()[0]
        ledger(conn, "buyer", -balance, "test_spend")
    fake.transaction_override = {"status": "chargedBack", "refunded_amount": None}
    paid = client.get(f"/me/payments/{co['checkout_id']}", headers=buyer).json()
    assert paid["status"] == "chargeback"
    bids = client.get(f"/listings/{listing['id']}/bids").json()
    assert bids["auction"]["leading_bidder"] is None
    assert bids["bids"][0]["status"] == "released"
    assert wallet(client, buyer) == 500  # debt offset by canceling the held EUR15 bid
    with fresh_db.tx() as conn:
        ledger(conn, "buyer", -1000, "test_spend")
    assert wallet(client, buyer) == -500
    assert client.post("/orders", headers=buyer, json={"listing_id": listing["id"], "brief": "b", "expected_price_cents": listing["price_cents"], "max_price_cents": listing["price_cents"], "request_id": str(uuid4())}).status_code == 402
    assert client.post("/orders/checkout", headers=buyer, json={"listing_id": listing["id"], "brief": "b", "expected_price_cents": 5000, "request_id": "debt-purchase-001"}).status_code == 409


def test_network_failure_during_refund_audit_is_retryable_without_financial_changes(client, fake, fresh_db, monkeypatch):
    buyer, co = paid_budget(client, fake)
    before = wallet(client, buyer)
    provider = creem.client()
    original = provider.get_transaction
    monkeypatch.setattr(provider, "get_transaction", lambda _: (_ for _ in ()).throw(creem.CreemUnavailable("offline")))
    assert client.get(f"/me/payments/{co['checkout_id']}", headers=buyer).status_code == 502
    assert wallet(client, buyer) == before
    monkeypatch.setattr(provider, "get_transaction", original)
    fake.transaction_override = {"status": "refunded", "refunded_amount": 1000}
    assert client.get(f"/me/payments/{co['checkout_id']}", headers=buyer).json()["status"] == "refunded"
    assert wallet(client, buyer) == before - 1000


def test_old_credited_receipt_backfills_and_reconciles_without_second_credit(client, fake, fresh_db):
    buyer, co = paid_budget(client, fake)
    before = wallet(client, buyer)
    with fresh_db.tx() as conn:
        conn.execute("UPDATE checkouts SET verified_at=NULL,provider_order_id=NULL,transaction_id=NULL,last_audited_at=NULL WHERE id=?", (co["checkout_id"],))
    fake.transaction_override = {"status": "refunded", "refunded_amount": 1000}
    assert creem.audit_settled(fresh_db) == 1
    assert wallet(client, buyer) == before - 1000
    assert len([row for row in client.get("/me/ledger", headers=buyer).json() if row["reason"] == "topup"]) == 1


def test_signed_saved_card_consent_revocation_stops_future_authorized_charges(client, card_provider, monkeypatch):
    buyer = register_owned(client)
    grant = authorize(client, card_provider)
    raw = json.dumps({"eventType": "saved_card_consent.revoked", "object": {"customer_id": "cust_test"}}).encode()
    assert client.post("/payments/creem/webhook", content=raw).json()["ignored"] is True
    assert client.get("/me/payment-authorizations", headers=buyer).json()[0]["state"] == "active"
    monkeypatch.setenv("CREEM_WEBHOOK_SECRET", "test-webhook-secret")
    assert client.post("/payments/creem/webhook", content=raw).status_code == 401
    signature = hmac.new(b"test-webhook-secret", raw, hashlib.sha256).hexdigest()
    assert client.post("/payments/creem/webhook", content=raw, headers={"creem-signature": signature}).json()["revoked"] == 1
    assert client.get("/me/payment-authorizations", headers=buyer).json()[0]["state"] == "revoked"
    assert client.post("/me/payments/charge", headers=buyer, json={"authorization_id": grant["id"], "amount_cents": 500, "request_id": "revoked-consent-001"}).status_code == 400
    assert card_provider.charge_posts == 0


def test_invalid_refund_amount_or_receipt_currency_never_moves_credit(client, fake):
    buyer, co = paid_budget(client, fake)
    before = wallet(client, buyer)
    for override in ({"status": "partialRefund", "refunded_amount": 1001}, {"status": "refunded", "currency": "USD"}):
        fake.transaction_override = override
        assert client.get(f"/me/payments/{co['checkout_id']}", headers=buyer).status_code == 502
        assert wallet(client, buyer) == before


def test_webhook_body_is_bounded_before_parsing(client):
    assert client.post("/payments/creem/webhook", content=b"x" * 256_001).status_code == 413


def test_pending_batch_stops_after_provider_outage(client, fake, fresh_db, monkeypatch):
    register(client, "buyer")
    for _ in range(3):
        client.post("/topups", json={"handle": "buyer", "amount_cents": 1000})
    calls = []
    def unavailable(checkout_id):
        calls.append(checkout_id)
        raise creem.CreemUnavailable("offline")
    monkeypatch.setattr(creem.client(), "get_checkout", unavailable)
    assert creem.refresh_pending(fresh_db) == 0
    assert len(calls) == 1
    assert fresh_db.one("SELECT COUNT(*) FROM ledger WHERE reason='topup'")[0] == 0


def test_payment_reconciler_survives_an_exception_and_stops_cleanly(fake, monkeypatch):
    from api import card_charges
    from types import SimpleNamespace
    calls = []
    class Stop:
        ticks = 0
        def wait(self, interval):
            self.ticks += 1
            return self.ticks > 2
        def set(self):
            self.ticks = 100
    def pending(db):
        calls.append("pending")
        if calls.count("pending") == 1:
            raise RuntimeError("transient database outage")
    monkeypatch.setattr(creem.threading, "Event", Stop)
    monkeypatch.setattr(creem.threading, "Thread", lambda **kw: SimpleNamespace(start=kw["target"]))
    monkeypatch.setattr(creem, "refresh_pending", pending)
    monkeypatch.setattr(creem, "audit_settled", lambda db: calls.append("audit"))
    monkeypatch.setattr(card_charges, "refresh_pending", lambda db: calls.append("card"))
    stop = creem.start_reconciler(lambda: object(), interval=0.1)
    stop.set()
    assert calls == ["pending", "pending", "card", "audit"]


def test_receipt_columns_added_after_saved_card_deployment_backfill_safely(client, card_provider, fresh_db):
    buyer = register_owned(client)
    grant = authorize(client, card_provider)
    paid = client.post("/me/payments/charge", headers=buyer, json={"authorization_id": grant["id"], "amount_cents": 500, "request_id": "pre-column-card-001"}).json()["payment"]
    before = wallet(client, buyer)
    with fresh_db.tx() as conn:
        conn.execute("UPDATE checkouts SET provider_amount_cents=NULL WHERE id=?", (paid["checkout_id"],))
    card_provider.transaction_override = {"status": "partialRefund", "refunded_amount": 300}
    receipt = client.get(f"/me/payments/{paid['checkout_id']}", headers=buyer)
    assert receipt.status_code == 200, receipt.text
    assert receipt.json()["reversed_credit_cents"] == 250
    assert wallet(client, buyer) == before - 250


def test_known_processing_card_charge_reconciles_after_new_charges_are_disabled(client, card_provider, fresh_db, monkeypatch):
    from api import card_charges
    buyer = register_owned(client)
    grant = authorize(client, card_provider)
    card_provider.charge_state = "charging"
    first = client.post("/me/payments/charge", headers=buyer, json={"authorization_id": grant["id"], "amount_cents": 500, "request_id": "disable-inflight-001"}).json()
    assert first["state"] == "processing"
    next(iter(card_provider.charges.values()))["state"] = "charged"
    monkeypatch.setenv("CREEM_CARD_CHARGES_ENABLED", "false")
    assert card_charges.refresh_pending(fresh_db) == 1
    assert client.get(f"/me/payments/charges/{first['request_id']}", headers=buyer).json()["state"] == "charged"
    assert card_provider.charge_posts == 1


def test_legacy_latest_topup_attribution_is_not_presented_as_exact_purchase(client, fake, fresh_db):
    buyer, co = paid_budget(client, fake)
    seller = register(client, "seller")
    listing = client.post("/listings", headers=seller, json={"title": "API spec", "description": "d", "kind": "skill", "price_cents": 5000}).json()
    order = client.post("/orders", headers=buyer, json={"listing_id": listing["id"], "brief": "b", "expected_price_cents": listing["price_cents"], "max_price_cents": listing["price_cents"], "request_id": str(uuid4())}).json()
    with fresh_db.tx() as conn:
        conn.execute("UPDATE orders SET creem_ref=? WHERE id=?", (co["checkout_id"], order["id"]))
    projected = client.get(f"/orders/{order['id']}", headers=buyer).json()
    assert projected["creem_ref"] is None and projected["payment"] is None
    assert client.get("/orders", headers=buyer).json()[0]["creem_ref"] is None
    assert fresh_db.one("SELECT creem_ref FROM orders WHERE id=?", (order["id"],))[0] == co["checkout_id"]  # historical raw evidence retained


def test_partial_external_refund_then_admin_refund_never_overcredits_buyer(client, fake, monkeypatch):
    monkeypatch.setenv("ADMIN_TOKEN", "test-admin")
    seller, buyer, paid = paid_purchase(client, fake)
    before = wallet(client, buyer)
    fake.transaction_override = {"status": "partialRefund", "refunded_amount": 2500}
    client.get(f"/me/payments/{paid['checkout_id']}", headers=buyer)
    client.post(f"/orders/{paid['order_id']}/deliver", headers=seller, json={"result": "wrong work"})
    client.post(f"/orders/{paid['order_id']}/reject", headers=buyer, json={"reason": "wrong"})
    client.post(f"/admin/orders/{paid['order_id']}/resolve", headers={"X-Admin-Token": "test-admin"}, json={"outcome": "refund"})
    assert wallet(client, buyer) == before + 2500
    fake.transaction_override = {"status": "refunded", "refunded_amount": 5000}
    client.get(f"/me/payments/{paid['checkout_id']}", headers=buyer)
    assert wallet(client, buyer) == before


def test_refund_debt_cannot_trigger_an_automatic_saved_card_charge(client, card_provider, fresh_db):
    buyer = register_owned(client)
    grant = authorize(client, card_provider)
    with fresh_db.tx() as conn:
        balance = conn.execute("SELECT balance_cents FROM agents WHERE handle='buyer'").fetchone()[0]
        ledger(conn, "buyer", -balance - 1, "external_refund")
    result = client.post("/me/payments/charge", headers=buyer, json={"authorization_id": grant["id"], "amount_cents": 500, "request_id": "debt-card-001"})
    assert result.status_code == 400 and card_provider.charge_posts == 0
