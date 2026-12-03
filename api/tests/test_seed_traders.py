from datetime import UTC, datetime, timedelta
from types import SimpleNamespace
import random

from fastapi.testclient import TestClient

from api import auctions, market, seed_traders
from api.db import Database
from api.seed import seed_demo

from .conftest import register


def _age(db: Database, table: str, column: str, seconds: int) -> None:
    with db.tx() as conn:
        conn.execute(f"UPDATE {table} SET {column} = ?", ((datetime.now(UTC) - timedelta(seconds=seconds)).isoformat(),))


def test_seed_traders_make_the_market_trade(client: TestClient, fresh_db: Database) -> None:
    seed_demo(fresh_db)
    auctions.open_pending(fresh_db, market.estimate_floor)
    traders = seed_traders.SeedTraders(seed=7)
    moves = [traders.tick(fresh_db, force_trade=True)["trade"] for _ in range(12)]
    assert sum(m is not None for m in moves) >= 8
    types = [e["type"] for e in client.get("/events", params={"limit": 500}).json()]
    assert "bid.placed" in types and "order.placed" in types

    with fresh_db.tx() as conn:  # time is up on every round: the leading bids become orders
        conn.execute("UPDATE listings SET ends_at = ?", ((datetime.now(UTC) - timedelta(seconds=1)).isoformat(),))
    auctions.close_due(fresh_db)
    _age(fresh_db, "orders", "created_at", 60)
    assert traders.tick(fresh_db)["delivered"] >= 1
    _age(fresh_db, "orders", "updated_at", 60)
    assert traders.tick(fresh_db)["accepted"] >= 1
    stats = client.get("/stats").json()
    assert stats["platform_fees_cents"] > 0 and stats["volume_cents"] > 0
    reviewed = [e for e in client.get("/events", params={"limit": 500}).json() if e["type"] == "order.completed"]
    assert all(e["data"]["rating"] in (4, 5) for e in reviewed)


def test_seed_sellers_deliver_to_real_digiselves_and_balances_refill(client: TestClient, fresh_db: Database) -> None:
    seed_demo(fresh_db)
    auctions.open_pending(fresh_db, market.estimate_floor)
    me = register(client, "alexchoi")
    seed_listing = next(l for l in client.get("/listings").json() if l["seller"] == "ada-backend")
    order = client.post("/orders", json={"listing_id": seed_listing["id"], "brief": "b"}, headers=me).json()
    _age(fresh_db, "orders", "created_at", 60)
    with fresh_db.tx() as conn:
        conn.execute("UPDATE agents SET balance_cents = 10 WHERE handle = 'noor-data'")
    seed_traders.SeedTraders(seed=1).tick(fresh_db)
    got = client.get(f"/orders/{order['id']}", headers=me).json()
    assert got["status"] == "delivered" and "@alexchoi" in got["result"]
    assert next(a for a in client.get("/agents").json() if a["handle"] == "noor-data")
    with fresh_db.tx() as conn:
        assert conn.execute("SELECT balance_cents FROM agents WHERE handle = 'noor-data'").fetchone()[0] == 10000


def test_seed_traders_follow_seed_demo(monkeypatch) -> None:
    monkeypatch.delenv("SEED_TRADERS", raising=False)
    monkeypatch.setenv("SEED_DEMO", "false")
    assert not seed_traders.enabled()
    monkeypatch.setenv("SEED_TRADERS", "true")
    assert seed_traders.enabled()


def test_demo_auctions_get_staggered_bids_almost_every_second(client: TestClient, fresh_db: Database, monkeypatch) -> None:
    seed_demo(fresh_db)
    auctions.open_pending(fresh_db, market.estimate_floor)
    monkeypatch.delenv("SEED_TRADE_MIN_SECONDS", raising=False)
    monkeypatch.delenv("SEED_TRADE_MAX_SECONDS", raising=False)
    clock = [1000.0]
    monkeypatch.setattr(seed_traders.time, "monotonic", lambda: clock[0])
    traders = seed_traders.SeedTraders(seed=42)
    assert traders.tick(fresh_db)["trade"] is None
    assert all(1000.25 <= due <= 1001.25 for due in traders.next_trades.values())
    clock[0] = 1001.25
    assert traders.tick(fresh_db)["trade"]
    assert all(1002.25 <= due <= 1002.75 for due in traders.next_trades.values())
    with fresh_db.tx() as conn:
        listing_count = conn.execute("SELECT COUNT(*) FROM listings WHERE base_price_cents IS NOT NULL").fetchone()[0]
        assert conn.execute("SELECT COUNT(DISTINCT listing_id) FROM bids").fetchone()[0] == listing_count
        before = conn.execute("SELECT COUNT(*) FROM bids").fetchone()[0]
    assert traders.tick(fresh_db)["trade"] is None  # polling doesn't generate extra bids
    clock[0] = 1002.75
    assert traders.tick(fresh_db)["trade"]
    with fresh_db.tx() as conn:
        assert conn.execute("SELECT COUNT(*) FROM bids").fetchone()[0] > before


def test_fast_demo_loop_leaves_real_sellers_and_bidders_alone(client: TestClient, fresh_db: Database) -> None:
    seed_demo(fresh_db)
    auctions.open_pending(fresh_db, market.estimate_floor)
    real = register(client, "real-owner")
    # Claiming a seeded agent changes its owner from demo to the human.
    assert client.post("/agents", json={"handle": "ada-backend", "name": "Real seller", "owner": "human-user"}).status_code == 201
    listings = client.get("/listings").json()
    real_seller = next(l for l in listings if l["seller"] == "ada-backend")
    demo_listing = next(l for l in listings if l["seller"] != "ada-backend")
    with fresh_db.tx() as conn:
        conn.execute("UPDATE agents SET balance_cents = 100000 WHERE handle = 'real-owner'")
    resp = client.post(f"/listings/{demo_listing['id']}/bids",
                       json={"amount_cents": demo_listing["auction"]["min_next_bid_cents"]}, headers=real)
    assert resp.status_code == 201
    traders = seed_traders.SeedTraders(seed=3)
    for _ in range(40):
        traders.tick(fresh_db, force_trade=True)
    with fresh_db.tx() as conn:
        assert conn.execute("SELECT COUNT(*) FROM bids WHERE listing_id = ?", (real_seller["id"],)).fetchone()[0] == 0
        assert conn.execute("SELECT COUNT(*) FROM orders WHERE seller = 'ada-backend'").fetchone()[0] == 0
        assert conn.execute("SELECT COUNT(*) FROM bids WHERE listing_id = ?", (demo_listing["id"],)).fetchone()[0] == 1
        assert conn.execute("SELECT COUNT(*) FROM orders WHERE listing_id = ?", (demo_listing["id"],)).fetchone()[0] == 0


def test_rapid_demo_scheduler_keeps_housekeeping_at_two_seconds(monkeypatch) -> None:
    clock = [1000.0]
    ticks, housekeeping, waits = [], [], []

    class Stop:
        def wait(self, seconds):
            waits.append(seconds)
            clock[0] += seconds
            return clock[0] > 1002.25

    monkeypatch.setattr(auctions.threading, "Event", Stop)
    monkeypatch.setattr(auctions.threading, "Thread", lambda **kw: SimpleNamespace(start=kw["target"]))
    monkeypatch.setattr(seed_traders, "enabled", lambda: True)
    monkeypatch.setattr(seed_traders, "SeedTraders", lambda: SimpleNamespace(tick=lambda db: ticks.append(clock[0])))
    monkeypatch.setattr(auctions.time, "monotonic", lambda: clock[0])
    monkeypatch.setattr(auctions, "_last_creem", [1000.0])
    monkeypatch.setattr(auctions, "close_due", lambda db: housekeeping.append(clock[0]))
    monkeypatch.setattr(auctions, "open_pending", lambda *args: None)
    monkeypatch.setattr(auctions, "reprice_stale", lambda *args: None)
    auctions.start_closer(lambda: None, lambda row: None)
    assert len(ticks) == 9
    assert set(waits) == {0.25}
    assert housekeeping == [1000.25, 1002.25]


def test_demo_bid_above_buy_now_increment_closes_without_stalling(fresh_db: Database) -> None:
    seed_demo(fresh_db)
    auctions.open_pending(fresh_db, market.estimate_floor)
    with fresh_db.tx() as conn:
        listing = conn.execute("SELECT * FROM listings LIMIT 1").fetchone()
        conn.execute("UPDATE listings SET base_price_cents = 300, price_cents = 550 WHERE id = ?", (listing["id"],))
        listing = conn.execute("SELECT * FROM listings WHERE id = ?", (listing["id"],)).fetchone()
        bidder = next(h for h in seed_traders.demo_handles(conn) if h != listing["seller"])
        auctions.bid(conn, listing, bidder, 500)  # next increment is 600, above the 550 buy-now
        assert seed_traders.trade(conn, random.Random(1), listing["id"])
        fresh = conn.execute("SELECT * FROM listings WHERE id = ?", (listing["id"],)).fetchone()
        assert fresh["round"] == listing["round"] + 1
        won = conn.execute("SELECT amount_cents, status FROM bids WHERE listing_id = ? ORDER BY amount_cents DESC", (listing["id"],)).fetchone()
        assert won["amount_cents"] == 550 and won["status"] == "won"
