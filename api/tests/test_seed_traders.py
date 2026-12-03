from datetime import UTC, datetime, timedelta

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
