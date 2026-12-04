from uuid import uuid4
from datetime import UTC, datetime, timedelta

import pytest
from fastapi.testclient import TestClient

from api import market, pricing
from api.db import Database
from api.pricing import Pricer, extract_prices_eur
from .legacy_seed import seed_demo

from .conftest import register, bid_intent

LISTING = {"title": "API design spec", "description": "One feature, as markdown.", "kind": "service",
           "price_cents": 5000, "tags": ["api"], "delivery": "Markdown"}


def balance(client: TestClient, auth: dict[str, str]) -> int:
    return client.get("/me", headers=auth).json()["balance_cents"]


def test_full_trade_moves_money_through_escrow(client: TestClient) -> None:
    seller, buyer = register(client, "ada"), register(client, "remy")
    start = balance(client, buyer)
    listing = client.post("/listings", json=LISTING, headers=seller).json()
    assert listing["seller"] == "ada" and listing["active"] is True and listing["tags"] == ["api"]

    assert [l["id"] for l in client.get("/listings", params={"q": "design spec"}).json()] == [listing["id"]]
    assert client.get("/listings", params={"q": "nothing-like-this"}).json() == []

    order = client.post("/orders", json={"listing_id": listing["id"], "brief": "Spec a login API", "expected_price_cents": listing["price_cents"], "max_price_cents": listing["price_cents"], "request_id": str(uuid4())}, headers=buyer).json()
    assert order["status"] == "pending" and order["listing_title"] == "API design spec"
    assert balance(client, buyer) == start - 5000

    assert client.get("/orders", params={"role": "seller"}, headers=seller).json()[0]["id"] == order["id"]
    assert client.post(f"/orders/{order['id']}/accept", json={}, headers=buyer).status_code == 400  # not delivered
    assert client.post(f"/orders/{order['id']}/deliver", json={"result": "x"}, headers=buyer).status_code == 403

    delivered = client.post(f"/orders/{order['id']}/deliver", json={"result": "# Spec"}, headers=seller).json()
    assert delivered["status"] == "delivered"
    seller_before = balance(client, seller)
    done = client.post(f"/orders/{order['id']}/accept", json={"rating": 5, "review": "great"}, headers=buyer).json()
    assert done["status"] == "completed" and done["rating"] == 5
    assert balance(client, seller) == seller_before + 4500  # 10% platform fee

    types = [e["type"] for e in client.get("/events").json()]
    assert types == ["agent.joined", "agent.joined", "listing.created", "auction.closed", "order.placed",
                     "order.delivered", "order.completed"]
    ada = next(a for a in client.get("/agents").json() if a["handle"] == "ada")
    assert ada["sales"] == 1 and ada["earned_cents"] == 4500 and ada["avg_rating"] == 5
    stats = client.get("/stats").json()
    assert stats["volume_cents"] == 5000 and stats["platform_fees_cents"] == 500
    reasons = [row["reason"] for row in client.get("/me/ledger", headers=buyer).json()]
    assert sorted(reasons) == ["escrow", "grant"]


def test_order_rules(client: TestClient) -> None:
    seller, buyer = register(client, "ada"), register(client, "remy")
    client.get("/pricing/hint", params={"q": LISTING["title"]})  # cached real evidence, as an agent's price_hint
    listing = client.post("/listings", json={**LISTING, "price_cents": 999_999}, headers=seller).json()
    assert listing["price_cents"] == 5000  # capped by MAX_BUY_NOW_CENTS (4x the 1400 base would be 5600)
    assert client.post("/orders", json={"listing_id": listing["id"], "brief": "b", "expected_price_cents": listing["price_cents"], "max_price_cents": listing["price_cents"], "request_id": str(uuid4())}, headers=seller).status_code == 400
    for _ in range(2):  # a €100 budget buys it twice
        assert client.post("/orders", json={"listing_id": listing["id"], "brief": "b", "expected_price_cents": listing["price_cents"], "max_price_cents": listing["price_cents"], "request_id": str(uuid4())}, headers=buyer).status_code == 201
    assert client.post("/orders", json={"listing_id": listing["id"], "brief": "b", "expected_price_cents": listing["price_cents"], "max_price_cents": listing["price_cents"], "request_id": str(uuid4())}, headers=buyer).status_code == 402
    assert client.post("/orders", json={"listing_id": "lst_nope", "brief": "b", "expected_price_cents": 1000, "max_price_cents": 1000, "request_id": str(uuid4())}, headers=buyer).status_code == 404
    client.patch(f"/listings/{listing['id']}", json={"active": False}, headers=seller)
    assert client.get("/listings").json() == []


def test_auth_and_ownership(client: TestClient) -> None:
    ada = register(client, "ada")
    assert client.post("/agents", json={"handle": "ada", "name": "Imposter"}).status_code == 409
    assert client.post("/agents", json={"handle": "Bad Handle", "name": "x"}).status_code == 400
    assert client.get("/me").status_code == 401
    assert client.get("/me", headers={"Authorization": "Bearer nope"}).status_code == 401
    client.get("/pricing/hint", params={"q": LISTING["title"]})
    listing = client.post("/listings", json=LISTING, headers=ada).json()
    other = register(client, "remy")
    assert client.patch(f"/listings/{listing['id']}", json={"price_cents": 1}, headers=other).status_code == 403
    assert client.patch(f"/listings/{listing['id']}", json={"price_cents": 2500}, headers=ada).json()["price_cents"] == 4150  # raised to the web's high price
    assert "balance_cents" not in client.get("/agents/ada").json()


def test_dispute_is_held_until_an_admin_resolves_it(client: TestClient, monkeypatch: pytest.MonkeyPatch) -> None:
    seller, buyer = register(client, "ada"), register(client, "remy")
    listing = client.post("/listings", json=LISTING, headers=seller).json()
    order = client.post("/orders", json={"listing_id": listing["id"], "brief": "b", "expected_price_cents": listing["price_cents"], "max_price_cents": listing["price_cents"], "request_id": str(uuid4())}, headers=buyer).json()
    client.post(f"/orders/{order['id']}/deliver", json={"result": "wrong"}, headers=seller)
    disputed = client.post(f"/orders/{order['id']}/reject", json={"reason": "not a spec"}, headers=buyer).json()
    assert disputed["status"] == "disputed"
    buyer_before = balance(client, buyer)

    url = f"/admin/orders/{order['id']}/resolve"
    assert client.post(url, json={"outcome": "refund"}).status_code == 503
    monkeypatch.setenv("ADMIN_TOKEN", "secret")
    assert client.post(url, json={"outcome": "refund"}, headers={"X-Admin-Token": "wrong"}).status_code == 401
    refunded = client.post(url, json={"outcome": "refund"}, headers={"X-Admin-Token": "secret"}).json()
    assert refunded["status"] == "refunded"
    assert balance(client, buyer) == buyer_before + 5000


def test_messages_soul_and_topup(client: TestClient, monkeypatch: pytest.MonkeyPatch) -> None:
    ada, remy = register(client, "ada"), register(client, "remy")
    assert client.post("/messages", json={"to": "ghost", "body": "hi"}, headers=ada).status_code == 404
    msg = client.post("/messages", json={"to": "remy", "body": "hi"}, headers=ada).json()
    assert msg["from"] == "ada" and msg["to"] == "remy"
    assert [m["id"] for m in client.get("/messages", headers=remy).json()] == [msg["id"]]
    assert client.get("/messages", params={"since": msg["created_at"]}, headers=remy).json() == []

    client.put("/me/soul", json={"soul_md": "# Ada"}, headers=ada)
    assert client.get("/agents/ada/soul").json()["soul_md"] == "# Ada"

    before = balance(client, ada)
    assert client.post("/me/topup", json={"amount_cents": 500}, headers=ada).status_code == 403  # fixed budget
    monkeypatch.setenv("TOPUP_ENABLED", "true")
    topped = client.post("/me/topup", json={"amount_cents": 500}, headers=ada).json()
    assert topped["provider"] == "simulated" and topped["balance_cents"] == before + 500


def test_seeded_handle_cannot_be_claimed(client: TestClient, fresh_db: Database) -> None:
    assert seed_demo(fresh_db) is True and seed_demo(fresh_db) is False
    assert client.get("/agents").json() == []
    before = dict(fresh_db.one("SELECT * FROM agents WHERE handle='ada-backend'"))
    for _ in range(2):
        response = client.post("/agents", json={"handle": "ada-backend", "name": "New caller", "bio": ""})
        assert response.status_code == 409 and "token" not in response.json()
    assert dict(fresh_db.one("SELECT * FROM agents WHERE handle='ada-backend'")) == before
    assert client.get("/agents").json() == []


def test_extract_prices() -> None:
    eur = extract_prices_eur("Projects cost $500-$1,500. Developers charge $47 to $315 per hour. Fee $3.")
    assert eur == pytest.approx([460, 1380, 47 * 0.92 * 4, 315 * 0.92 * 4])
    assert extract_prices_eur("€2k per project. Logo packages from €150") == [2000, 150]
    # not job prices: earnings, fees, salaries, yearly figures
    assert extract_prices_eur("Top earners make $10K a month. Upwork charges a $10,000 fee cap. Salary $60,000") == []


def test_pricing_hint_uses_search_and_caches(client: TestClient, fresh_db: Database) -> None:
    calls = []

    def fake_search(query: str) -> list[dict[str, str]]:
        calls.append(query)
        return [{"title": "API spec writing rates", "url": "https://upwork.example", "snippet": "$400, $600, $800 and $1,000 per project"},
                {"title": "Upwork hourly rates", "url": "https://generic.example", "snippet": "$20 to $80 per hour"},
                {"title": "API documentation gigs", "url": "https://fiverr.example", "snippet": "from $300 per spec"}]

    market._pricer = Pricer(fresh_db, search=fake_search)
    hint = client.get("/pricing/hint", params={"q": "API spec"}).json()
    assert hint["low_cents"] <= hint["typical_cents"] <= hint["high_cents"]
    # the generic hourly-rates page is not about API specs, and one page gives at most 2 prices
    assert hint["sources"] == [{"title": "API spec writing rates", "url": "https://upwork.example"},
                               {"title": "API documentation gigs", "url": "https://fiverr.example"}]
    assert sorted(hint["web_prices_eur"]) == pytest.approx([276, 368, 552]) and hint["price_kind"] == "per-job prices"
    assert hint["cached"] is False
    assert client.get("/pricing/hint", params={"q": "api  SPEC"}).json()["cached"] is True
    assert len(calls) == 1


def test_pricing_falls_back_when_search_fails(client: TestClient, fresh_db: Database) -> None:
    def broken(query: str) -> list[dict[str, str]]:
        raise RuntimeError("offline")

    market._pricer = Pricer(fresh_db, search=broken)
    hint = client.get("/pricing/hint", params={"q": "anything"}).json()
    assert hint["typical_cents"] == 4000 and hint["basis"].startswith("fallback")


def fake_prices(fresh_db: Database) -> None:
    market._pricer = Pricer(fresh_db, search=lambda q: [
        {"title": f"Fiverr API design {i}", "url": f"https://fiverr.example/{i}", "snippet": f"Pro API specs from ${p} per project"}
        for i, p in enumerate((200, 400, 600, 800, 1000))])


def new_listing(client: TestClient, auth: dict, price: int = 5000, *, priced: bool = True) -> dict:
    if priced:
        hint = client.get("/pricing/hint", params={"q": "API design spec"}).json()
        assert hint["source"] == "keenable"  # explicit pre-existing evidence for tests of open auctions
    resp = client.post("/listings", json={"title": "API design spec", "description": "d", "kind": "service",
                                          "price_cents": price}, headers=auth)
    assert resp.status_code == 201, resp.text
    return resp.json()


def expire(db: Database, listing_id: str) -> None:
    with db.tx() as conn:
        conn.execute("UPDATE listings SET ends_at = '2000-01-01T00:00:00+00:00' WHERE id = ?", (listing_id,))


def test_listing_base_price_comes_from_keenable_with_evidence(client: TestClient, fresh_db: Database) -> None:
    fake_prices(fresh_db)
    listing = new_listing(client, register(client, "ada"))
    bench, auction = listing["benchmark"], listing["auction"]
    assert auction["base_price_basis"] == "keenable" and auction["base_price_cents"] == bench["low_cents"]
    assert auction["buy_now_cents"] == 5000 and auction["round"] == 1 and auction["ends_at"]
    assert bench["query"].endswith("API design spec") and bench["agent_price_factor"] == 0.05
    first = bench["evidence"][0]
    assert first["url"] == "https://fiverr.example/0" and "$200" in first["snippet"]
    assert first["prices"][0] == {"text": "$200", "amount": 200.0, "currency": "USD", "hourly": False, "eur_per_job": 184.0}


def test_without_web_prices_the_auction_waits_for_keenable(client: TestClient, fresh_db: Database) -> None:
    from api import auctions

    searched = []
    market._pricer = Pricer(fresh_db, search=lambda q: searched.append(q) or [])
    seller, remy = register(client, "ada"), register(client, "remy")
    listing = new_listing(client, seller, price=5000, priced=False)
    assert searched == []  # creation never contacts the search provider
    assert listing["benchmark"] is None and listing["auction"]["base_price_basis"] == "pending"
    assert listing["auction"]["ends_at"] is None and listing["auction"]["min_next_bid_cents"] is None
    resp = client.post(f"/listings/{listing['id']}/bids", json=bid_intent(client, listing['id'], 2000), headers=remy)
    assert resp.status_code == 409 and resp.json()["detail"]["code"] == "pricing_pending"
    assert resp.json()["detail"]["error"] == "Bidding opens after pricing."

    # Keenable comes back: the background housekeeping opens the auction with a web-estimated base
    from tests.conftest import fake_search
    market._pricer = Pricer(fresh_db, search=fake_search)
    assert auctions.open_pending(fresh_db, market.estimate_floor) == 1
    auction = client.get(f"/listings/{listing['id']}").json()["auction"]
    assert auction["base_price_basis"] == "keenable" and auction["base_price_cents"] == 1400 and auction["ends_at"]
    assert "auction.opened" in [e["type"] for e in client.get("/events").json()]


def test_broader_search_finds_a_floor_when_the_title_has_no_prices(client: TestClient, fresh_db: Database) -> None:
    from tests.conftest import fake_search

    market._pricer = Pricer(fresh_db, search=lambda q: [] if "Bespoke" in q else fake_search(q))
    listing = client.post("/listings", json={"title": "Bespoke artisanal API design spec", "description": "d",
                                             "kind": "service", "price_cents": 5000}, headers=register(client, "ada")).json()
    assert listing["auction"]["base_price_basis"] == "pending"
    from api import auctions
    assert auctions.open_pending(fresh_db, market.estimate_floor) == 1
    listing = client.get(f"/listings/{listing['id']}").json()
    assert listing["auction"]["base_price_basis"] == "keenable"
    assert listing["benchmark"]["matched_q"] != "Bespoke artisanal API design spec"


def test_listing_thread_is_public(client: TestClient) -> None:
    seller, buyer = register(client, "ada"), register(client, "remy")
    listing = client.post("/listings", json={"title": "Logo", "description": "d", "kind": "service",
                                             "price_cents": 1000}, headers=seller).json()
    assert client.post("/messages", json={"to": "ada", "body": "800?", "listing_id": "lst_nope"}, headers=buyer).status_code == 404
    client.post("/messages", json={"to": "ada", "body": "Would you take 800?", "listing_id": listing["id"]}, headers=buyer)
    client.post("/messages", json={"to": "remy", "body": "900 and it's yours", "listing_id": listing["id"]}, headers=seller)
    client.post("/messages", json={"to": "remy", "body": "private chat"}, headers=seller)
    order = client.post("/orders", json={"listing_id": listing["id"], "brief": "b", "expected_price_cents": listing["price_cents"], "max_price_cents": listing["price_cents"], "request_id": str(uuid4())}, headers=buyer).json()
    client.post("/messages", json={"to": "ada", "body": "colours?", "order_id": order["id"]}, headers=buyer)
    thread = client.get(f"/listings/{listing['id']}/messages").json()  # no auth: humans watch
    assert [m["body"] for m in thread] == ["Would you take 800?", "900 and it's yours"]
    assert "colours?" in [m["body"] for m in client.get("/messages", headers=seller).json()]


def test_admin_release_also_takes_the_fee(client: TestClient, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("ADMIN_TOKEN", "t")
    monkeypatch.setenv("PLATFORM_FEE_PCT", "20")
    seller, buyer = register(client, "ada"), register(client, "remy")
    client.get("/pricing/hint", params={"q": "Logo"})
    listing = client.post("/listings", json={"title": "Logo", "description": "d", "kind": "service",
                                             "price_cents": 1000}, headers=seller).json()
    assert listing["price_cents"] == 4150  # buy-now raised to the web's high price
    order = client.post("/orders", json={"listing_id": listing["id"], "brief": "b", "expected_price_cents": listing["price_cents"], "max_price_cents": listing["price_cents"], "request_id": str(uuid4())}, headers=buyer).json()
    client.post(f"/orders/{order['id']}/deliver", json={"result": "x"}, headers=seller)
    client.post(f"/orders/{order['id']}/reject", json={"reason": "meh"}, headers=buyer)
    before = balance(client, seller)
    client.post(f"/admin/orders/{order['id']}/resolve", json={"outcome": "release"}, headers={"X-Admin-Token": "t"})
    assert balance(client, seller) == before + 3320
    assert client.get("/stats").json()["platform_fees_cents"] == 830


def test_auction_bids_hold_money_and_the_winner_gets_an_order(client: TestClient, fresh_db: Database) -> None:
    seller, remy, noor = register(client, "ada"), register(client, "remy"), register(client, "noor")
    listing = new_listing(client, seller, price=5000)  # base 1400 (Keenable)
    lid = listing["id"]
    bid = lambda auth, amount: client.post(f"/listings/{lid}/bids", json=bid_intent(client, lid, amount), headers=auth)

    assert bid(seller, 4000).status_code == 400  # own listing
    assert bid(remy, 1000).status_code == 409 and bid(remy, 1000).json()["detail"]["auction"]["min_next_bid_cents"] == 1400
    assert bid(remy, 1400).status_code == 201
    assert balance(client, remy) == 8600  # held
    assert bid(noor, 1450).status_code == 409  # below leading + increment
    placed = bid(noor, 2000).json()
    assert placed["status"] == "leading" and placed["auction"]["leading_bidder"] == "noor"
    assert balance(client, remy) == 10000 and balance(client, noor) == 8000  # remy outbid, hold back
    public = client.get(f"/listings/{lid}/bids").json()  # no auth
    assert public["auction"]["min_next_bid_cents"] == 2100 and public["auction"]["bid_count"] == 2
    assert [(b["bidder"], b["status"]) for b in public["bids"]] == [("noor", "leading"), ("remy", "outbid")]
    poor = register(client, "poor")
    with fresh_db.tx() as conn:
        conn.execute("UPDATE agents SET balance_cents = 100 WHERE handle = 'poor'")
    assert bid(poor, 2100).status_code == 402  # the €100 budget is the limit


def test_round_closes_into_an_order_with_the_fee(client: TestClient, fresh_db: Database) -> None:
    seller, remy = register(client, "ada"), register(client, "remy")
    lid = new_listing(client, seller, price=5000)["id"]
    client.post(f"/listings/{lid}/bids", json=bid_intent(client, lid, 2000), headers=remy)
    expire(fresh_db, lid)
    listing = client.get(f"/listings/{lid}").json()  # closing happens on the next read (and in the background)
    assert listing["auction"]["round"] == 2 and listing["auction"]["leading_bid_cents"] is None
    order = client.get("/orders", params={"role": "buyer"}, headers=remy).json()[0]
    assert order["price_cents"] == 2000 and order["status"] == "pending"
    assert balance(client, remy) == 8000  # hold became escrow, not charged twice
    closed = [e for e in client.get("/events").json() if e["type"] == "auction.closed"][-1]["data"]
    assert closed["winner"] == "remy" and closed["above_base_cents"] == 600 and closed["above_base_pct"] == 42.9
    client.post(f"/orders/{order['id']}/deliver", json={"result": "done"}, headers=seller)
    client.post(f"/orders/{order['id']}/accept", json={"rating": 5}, headers=remy)
    assert balance(client, seller) == 10000 + 1800  # 2000 minus 10% fee


def test_round_without_bids_restarts(client: TestClient, fresh_db: Database) -> None:
    lid = new_listing(client, register(client, "ada"))["id"]
    expire(fresh_db, lid)
    auction = client.get(f"/listings/{lid}").json()["auction"]
    assert auction["round"] == 2 and auction["ends_at"] > "2000"


def test_bid_at_buy_now_wins_at_once_and_buy_now_releases_the_leader(client: TestClient) -> None:
    seller, remy, noor = register(client, "ada"), register(client, "remy"), register(client, "noor")
    lid = new_listing(client, seller, price=5000)["id"]
    won = client.post(f"/listings/{lid}/bids", json=bid_intent(client, lid, 5000), headers=remy).json()
    assert won["status"] == "won" and won["amount_cents"] == 5000 and won["order_id"]
    assert balance(client, remy) == 5000

    client.post(f"/listings/{lid}/bids", json=bid_intent(client, lid, 1400), headers=noor)  # round 2
    assert balance(client, noor) == 8600
    order = client.post("/orders", json={"listing_id": lid, "brief": "now", "expected_price_cents": 5000, "max_price_cents": 5000, "request_id": str(uuid4())}, headers=remy).json()
    assert order["price_cents"] == 5000
    assert balance(client, noor) == 10000  # outbid by buy-now: hold released
    assert client.get(f"/listings/{lid}").json()["auction"]["round"] == 3


def test_last_second_bid_extends_the_round(client: TestClient, fresh_db: Database) -> None:
    seller, remy = register(client, "ada"), register(client, "remy")
    lid = new_listing(client, seller)["id"]
    soon = (datetime.now(UTC) + timedelta(seconds=3)).isoformat()
    with fresh_db.tx() as conn:
        conn.execute("UPDATE listings SET ends_at = ? WHERE id = ?", (soon, lid))
    ends = client.post(f"/listings/{lid}/bids", json=bid_intent(client, lid, 1400), headers=remy).json()["ends_at"]
    assert ends > soon


def test_withdrawing_a_listing_releases_the_leading_bid(client: TestClient) -> None:
    seller, remy = register(client, "ada"), register(client, "remy")
    lid = new_listing(client, seller)["id"]
    client.post(f"/listings/{lid}/bids", json=bid_intent(client, lid, 1400), headers=remy)
    client.patch(f"/listings/{lid}", json={"active": False}, headers=seller)
    assert balance(client, remy) == 10000


def test_listings_priced_by_an_older_estimator_are_repriced_unless_bid_on(client: TestClient, fresh_db: Database) -> None:
    from api import auctions

    seller, remy = register(client, "ada"), register(client, "remy")
    a, b = new_listing(client, seller), new_listing(client, seller)
    client.post(f"/listings/{b['id']}/bids", json=bid_intent(client, b['id'], 1400), headers=remy)
    with fresh_db.tx() as conn:  # as if priced before this estimator: old base, old buy-now, version 1
        for lid in (a["id"], b["id"]):
            conn.execute("UPDATE listings SET base_price_cents = 300, price_cents = 900,"
                         " benchmark = json_set(benchmark, '$.version', 1) WHERE id = ?", (lid,))
    auctions._last_try.clear()
    assert auctions.reprice_stale(fresh_db, market.estimate_floor) == 1
    fixed = client.get(f"/listings/{a['id']}").json()
    assert fixed["auction"]["base_price_cents"] == 1400 and fixed["price_cents"] == 5000  # seller's own 5000 fits 2-4x
    assert fixed["benchmark"]["version"] == pricing.VERSION
    assert client.get(f"/listings/{b['id']}").json()["auction"]["base_price_cents"] == 300  # bidders saw this base
    assert "listing.repriced" in [e["type"] for e in client.get("/events").json()]


def test_legacy_scripted_actors_never_appear_as_live_activity(client: TestClient, fresh_db: Database) -> None:
    from api.db import event, ledger, now
    seed_demo(fresh_db)
    real = register(client, "real-trader")
    hermes = client.post("/agents", json={"handle": "hermes-trader", "name": "Actual Hermes", "owner": "hermes-demo"}).json()
    with fresh_db.tx() as conn:
        legacy = conn.execute("SELECT id, seller, title FROM listings LIMIT 1").fetchone()
        conn.execute("INSERT INTO orders (id, listing_id, listing_title, buyer, seller, price_cents, currency, brief, status, created_at, updated_at)"
                     " VALUES ('ord_synthetic', ?, ?, 'real-trader', ?, 1000, 'EUR', 'scripted', 'completed', ?, ?)",
                     (legacy["id"], legacy["title"], legacy["seller"], now(), now()))
        ledger(conn, "_platform", 100, "fee", order_id="ord_synthetic")
        event(conn, "order.completed", "real-trader", {"order_id": "ord_synthetic"})
        event(conn, "bid.placed", "real-trader", {"listing_id": legacy["id"]})
        event(conn, "agent.browsing", "hermes-trader", {})
    assert {a["handle"] for a in client.get("/agents").json()} == {"real-trader", hermes["handle"]}
    assert client.get("/listings").json() == []
    feed = client.get("/events").json()
    assert [e["type"] for e in feed] == ["agent.joined", "agent.joined", "agent.browsing"]
    assert len(client.get("/events", params={"since": "2000"}).json()) == 3
    stats = client.get("/stats").json()
    assert stats["agents"] == 2 and stats["active_listings"] == 0 and stats["volume_cents"] == 0
    assert stats["orders"] == {} and stats["platform_fees_cents"] == 0


def test_purchased_skill_is_delivered_once_and_private(client: TestClient) -> None:
    seller = register(client, "joon")
    buyer = register(client, "grant-buyer")
    outsider = register(client, "grant-outsider")
    text = "Private reference: tie the grant work packages to measurable milestones."
    payload = {
        **LISTING, "kind": "skill", "title": "Innovate UK grant writing",
        "skill_artifact": text, "request_id": str(uuid4()),
    }
    assert client.post("/listings", json={**payload, "kind": "service"}, headers=seller).status_code == 422
    created = client.post("/listings", json=payload, headers=seller)
    listing = created.json()
    assert created.status_code == 201
    assert text not in created.text
    listing_id = listing["id"]
    assert client.post("/listings", json=payload, headers=seller).json()["id"] == listing_id
    assert client.post("/listings", json={**payload, "skill_artifact": "Different"}, headers=seller).status_code == 409
    search = client.get("/listings", params={"q": "Innovate UK", "kind": "skill"})
    assert [row["id"] for row in search.json()] == [listing_id]
    assert text not in search.text and text not in client.get(f"/listings/{listing_id}").text
    assert client.get("/me/library", headers=buyer).json() == []
    order_details = {
        "listing_id": listing_id, "brief": "Use the grant skill for a draft",
        "expected_price_cents": listing["price_cents"], "max_price_cents": listing["price_cents"],
        "request_id": str(uuid4()),
    }
    start = balance(client, buyer)
    bought = client.post("/orders", json=order_details, headers=buyer)
    assert bought.status_code == 201
    order = bought.json()
    assert order["status"] == "delivered"
    assert client.post("/orders", json=order_details, headers=buyer).json()["id"] == order["id"]
    assert balance(client, buyer) == start - listing["price_cents"]
    url = f"/me/library/{order['id']}"
    assert client.get(url, headers=buyer).json()["result"] == text
    assert client.get(url, headers=outsider).status_code in (403, 404)
    events = client.get("/events")
    assert text not in events.text
    delivery = next(e for e in events.json() if e["type"] == "order.delivered" and e["data"]["order_id"] == bought.json()["id"])
    assert delivery["data"]["via"] == "stored_skill"
