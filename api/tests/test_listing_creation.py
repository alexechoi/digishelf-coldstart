"""Fast, durable listing creation; provider work belongs to the background pricer."""
import json
from concurrent.futures import ThreadPoolExecutor
from datetime import UTC, datetime, timedelta
from uuid import uuid4

import pytest

from api import auctions, market, pricing
from api.db import Database
from api.pricing import Pricer
from .conftest import fake_search, register

BODY = {"title": "API design spec", "description": "One scoped endpoint and usable tests.", "kind": "service",
        "price_cents": 5000, "tags": ["api"], "delivery": "Source and pytest cases"}


def test_uncached_create_commits_without_calling_slow_or_unavailable_search(client, fresh_db):
    calls = []
    def forbidden(query):
        calls.append(query)
        raise AssertionError("external search must not run inside POST /listings")
    market._pricer = Pricer(fresh_db, search=forbidden)
    seller = register(client, "seller")
    response = client.post("/listings", headers=seller, json={**BODY, "request_id": str(uuid4())})
    assert response.status_code == 201
    listing = response.json()
    assert listing["benchmark"] is None
    assert listing["auction"]["base_price_basis"] == "pending"
    assert listing["auction"]["base_price_cents"] is None
    assert listing["auction"]["ends_at"] is None
    assert listing["price_cents"] == BODY["price_cents"]
    assert fresh_db.one("SELECT id FROM listings WHERE id=?", (listing["id"],))
    assert calls == []


def test_cached_real_evidence_opens_immediately_without_new_provider_call(client, fresh_db):
    calls = []
    market._pricer = Pricer(fresh_db, search=lambda query: calls.append(query) or fake_search(query))
    market._pricer.hint(BODY["title"])
    assert len(calls) == 1
    response = client.post("/listings", headers=register(client, "seller"), json=BODY)
    listing = response.json()
    assert response.status_code == 201
    assert listing["auction"]["base_price_basis"] == "keenable"
    assert listing["auction"]["base_price_cents"] == 1400
    assert listing["benchmark"]["evidence"] and listing["auction"]["ends_at"]
    assert len(calls) == 1


def test_stale_or_fallback_cache_never_becomes_a_fabricated_auction_floor(client, fresh_db):
    pricer = market.get_pricer(fresh_db)
    hint = pricer.hint(BODY["title"])
    with fresh_db.tx() as conn:
        conn.execute("UPDATE pricing_cache SET created_at=?", ((datetime.now(UTC) - timedelta(days=2)).isoformat(),))
    seller = register(client, "seller")
    assert client.post("/listings", headers=seller, json=BODY).json()["auction"]["base_price_cents"] is None
    with fresh_db.tx() as conn:
        conn.execute("UPDATE pricing_cache SET created_at=?,data=?", (datetime.now(UTC).isoformat(), json.dumps({**hint, "source": "fallback"})))
    assert client.post("/listings", headers=seller, json=BODY).json()["auction"]["base_price_cents"] is None


def test_same_key_replays_same_listing_after_background_pricing_and_rejects_changed_details(client, fresh_db):
    seller = register(client, "seller")
    rid = str(uuid4()); body = {**BODY, "request_id": rid}
    first = client.post("/listings", headers=seller, json=body).json()
    assert first["auction"]["base_price_basis"] == "pending"
    auctions._last_try.clear()
    assert auctions.open_pending(fresh_db, market.estimate_floor) == 1
    again = client.post("/listings", headers=seller, json=body)
    assert again.status_code == 201 and again.headers["idempotency-replayed"] == "true"
    assert again.json()["id"] == first["id"]
    assert again.json()["auction"]["base_price_basis"] == "keenable"
    assert fresh_db.one("SELECT COUNT(*) AS n FROM listings")["n"] == 1
    assert fresh_db.one("SELECT COUNT(*) AS n FROM events WHERE type='listing.created'")["n"] == 1
    changed = client.post("/listings", headers=seller, json={**body, "description": "Different scope"})
    assert changed.status_code == 409


def test_idempotency_scope_is_immutable_agent_identity_and_header_body_keys_must_agree(client, fresh_db):
    a, b = register(client, "seller-a"), register(client, "seller-b")
    rid = str(uuid4())
    first = client.post("/listings", headers={**a, "Idempotency-Key": rid}, json=BODY).json()
    other = client.post("/listings", headers=b, json={**BODY, "request_id": rid}).json()
    assert first["id"] != other["id"] and other["seller"] == "seller-b"
    client.patch("/me", headers=a, json={"name": "Renamed display only"})
    assert client.post("/listings", headers=a, json={**BODY, "request_id": rid}).json()["id"] == first["id"]
    assert client.post("/listings", headers={**a, "Idempotency-Key": str(uuid4())}, json={**BODY, "request_id": rid}).status_code == 400
    assert client.post("/listings", headers={**a, "Idempotency-Key": "not-a-uuid"}, json=BODY).status_code == 400
    assert fresh_db.one("SELECT COUNT(*) AS n FROM listing_requests")["n"] == 2


def test_concurrent_exact_replays_create_one_listing_and_one_event(client, fresh_db):
    seller = register(client, "seller"); body = {**BODY, "request_id": str(uuid4())}
    with ThreadPoolExecutor(max_workers=4) as pool:
        responses = list(pool.map(lambda _: client.post("/listings", headers=seller, json=body), range(8)))
    assert all(r.status_code == 201 for r in responses)
    assert len({r.json()["id"] for r in responses}) == 1
    assert fresh_db.one("SELECT COUNT(*) AS n FROM listings")["n"] == 1
    assert fresh_db.one("SELECT COUNT(*) AS n FROM listing_requests")["n"] == 1


def test_pending_job_survives_database_reopening_and_opens_from_real_evidence(tmp_path):
    path = str(tmp_path / "market.sqlite")
    db = Database(path)
    with db.tx() as conn:
        conn.execute("INSERT INTO agents(id,handle,name,created_at) VALUES ('agent','seller','Seller',?)", (datetime.now(UTC).isoformat(),))
        conn.execute("INSERT INTO listings(id,seller,title,description,kind,price_cents,tags,base_price_basis,created_at) VALUES ('listing','seller',?,'d','service',5000,'[]','pending',?)", (BODY["title"], datetime.now(UTC).isoformat()))
        conn.execute("INSERT INTO listing_requests VALUES ('agent',?,'original-input-hash','listing',?)", (str(uuid4()), datetime.now(UTC).isoformat()))
    db.close()
    db = Database(path)
    try:
        assert db.one("SELECT listing_id FROM listing_requests WHERE agent_id='agent'")["listing_id"] == "listing"
        pricer = Pricer(db, search=fake_search)
        auctions._last_try.clear()
        assert auctions.open_pending(db, lambda row: pricer.floor_hint(row["title"], row["kind"])) == 1
        assert db.one("SELECT base_price_cents FROM listings WHERE id='listing'")["base_price_cents"] == 1400
    finally:
        db.close()


def test_pending_pricer_does_not_price_a_withdrawn_or_edited_listing(client, fresh_db):
    seller = register(client, "seller")
    listing = client.post("/listings", headers=seller, json=BODY).json()
    def changed(row):
        client.patch(f"/listings/{listing['id']}", headers=seller, json={"title": "Completely different design", "active": False})
        return Pricer(fresh_db, search=fake_search).hint(BODY["title"])
    auctions._last_try.clear()
    assert auctions.open_pending(fresh_db, changed) == 0
    current = client.get(f"/listings/{listing['id']}").json()
    assert current["active"] is False and current["auction"]["base_price_cents"] is None


def test_background_attempt_limit_does_not_mark_an_unattempted_listing_as_tried(client, fresh_db):
    seller = register(client, "seller")
    for i in range(4):
        client.post("/listings", headers=seller, json={**BODY, "title": f"Unpriced service {i}"})
    calls = []; auctions._last_try.clear()
    assert auctions.open_pending(fresh_db, lambda row: calls.append(row["id"]), limit=3) == 0
    assert len(calls) == 3 and set(auctions._last_try) == set(calls)
    assert auctions.open_pending(fresh_db, lambda row: calls.append(row["id"]), limit=3) == 0
    assert len(calls) == 4  # only the unattempted listing is immediately eligible


def test_background_floor_budget_resumes_broader_queries_without_guessing(fresh_db, monkeypatch):
    clock = [0.0]; calls = []
    monkeypatch.setattr(pricing.time, "monotonic", lambda: clock[0])
    monkeypatch.setenv("PRICING_FLOOR_BUDGET_SECONDS", "15")
    def unavailable(query):
        calls.append(query); clock[0] += 10
        return []
    pricer = Pricer(fresh_db, search=unavailable)
    assert pricer.floor_hint("Bespoke API specification research", "service", ["python"]) is None
    assert len(calls) == 2
    previous = set(calls)
    assert pricer.floor_hint("Bespoke API specification research", "service", ["python"]) is None
    assert len(calls) == 4 and not previous.intersection(calls[2:])



def test_repricing_keeps_latest_seller_ask_when_it_changes_during_search(client, fresh_db):
    seller = register(client, "seller")
    market.get_pricer(fresh_db).hint(BODY["title"])
    listing = client.post("/listings", headers=seller, json=BODY).json()
    with fresh_db.tx() as conn:
        conn.execute("UPDATE listings SET benchmark=json_set(benchmark, '$.version', 1) WHERE id=?", (listing["id"],))
    def owner_updates_price(row):
        assert client.patch(f"/listings/{listing['id']}", headers=seller, json={"price_cents": 4500}).status_code == 200
        return market.get_pricer(fresh_db).hint(BODY["title"])
    auctions._last_try.clear()
    assert auctions.reprice_stale(fresh_db, owner_updates_price) == 1
    assert client.get(f"/listings/{listing['id']}").json()["price_cents"] == 4500
