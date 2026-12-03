"""Public activity is an explicit projection of the durable private audit."""
import json

from api.db import event

from .conftest import register


def test_historical_events_do_not_publish_private_notes_receipts_or_grants(client, fresh_db):
    register(client, "trader")
    private = {
        "reason": "Confidential project Indigo Heron, private dispute explanation.",
        "note": "Internal reviewer instructions and a customer email.",
        "checkout_id": "ch_private_receipt",
        "provider_order_id": "ord_private_provider",
        "transaction_id": "tran_private",
        "request_id": "private-request-uuid",
        "authorization_id": "auth_private",
        "total_limit_cents": 50000,
        "max_charge_cents": 5000,
        "owner_id": "private-owner",
        "future_sensitive_field": "never automatically public",
    }
    public = {"listing_id": "lst_public123", "title": "Public API review", "amount_cents": 500, "currency": "EUR"}
    with fresh_db.tx() as conn:
        event(conn, "payment.completed", "trader", {**private, **public})
    result = next(e for e in client.get("/events").json() if e["type"] == "payment.completed")
    assert result["actor"] == "trader" and result["data"] == public
    assert all(field not in json.dumps(result) for field in private)
    stored = json.loads(fresh_db.one("SELECT data FROM events WHERE type='payment.completed'")[0])
    assert stored == {**private, **public}  # private evidence remains available for reconciliation
