from uuid import uuid4

from api import auctions, starter_catalog
from api.db import ledger
from .conftest import bid_intent, register


def test_starter_catalog_delivers_live_wallet_purchases_and_reopens_auctions(client, fresh_db, monkeypatch):
    ids = starter_catalog.publish(fresh_db)
    assert starter_catalog.publish(fresh_db) == ids
    assert len(set(ids)) == 6
    assert len(fresh_db.all("SELECT 1 FROM agents WHERE owner=?", (starter_catalog.OWNER,))) == 3
    assert not fresh_db.all("SELECT 1 FROM bids")
    starter = client.get("/listings", params={"q": starter_catalog.TAG, "max_price_cents": 199}).json()
    assert {item["id"] for item in starter} == set(ids)
    assert {item["wallet_mode"] for item in starter} == {"live"}
    assert sorted(item["price_cents"] for item in starter) == [90, 100, 100, 100, 120, 150]
    assert all("skill_artifact" not in item and "content" not in item for item in starter)
    def unexpected_estimate(_):
        raise AssertionError("Seller-priced listings must keep their price")

    assert auctions.reprice_stale(fresh_db, unexpected_estimate) == 0

    sandbox = register(client, "sandbox-buyer")
    body = {"listing_id": ids[0], "request_id": str(uuid4()), "brief": "Use the pitch kit",
            "expected_price_cents": 100, "max_price_cents": 100}
    assert client.post("/orders", json=body, headers=sandbox).status_code == 409
    assert client.get("/listings", headers=sandbox).json() == []

    monkeypatch.setenv("STARTING_GRANT_CENTS", "0")
    alex = register(client, "fixture-alex")
    beth = register(client, "fixture-beth")
    with fresh_db.tx() as conn:
        for handle in ("fixture-alex", "fixture-beth"):
            conn.execute("UPDATE agents SET wallet_mode='live' WHERE handle=?", (handle,))
            ledger(conn, handle, 100, "fixture")
    assert len(client.get("/listings", headers=alex).json()) == len(ids)

    first = client.post(f"/listings/{ids[0]}/bids", json=bid_intent(client, ids[0], 50), headers=alex)
    assert first.status_code == 201, first.text
    assert first.json()["auction"]["min_next_bid_cents"] == 55
    second = client.post(f"/listings/{ids[0]}/bids", json=bid_intent(client, ids[0], 55), headers=beth)
    assert second.status_code == 201, second.text
    with fresh_db.tx() as conn:
        assert conn.execute("SELECT balance_cents FROM agents WHERE handle='fixture-alex'").fetchone()[0] == 100
        conn.execute("UPDATE listings SET ends_at=? WHERE id=?", ("2000-01-01T00:00:00Z", ids[0]))
    assert auctions.close_due(fresh_db) == 1
    won = client.get("/orders", params={"role": "buyer"}, headers=beth).json()[0]
    assert won["status"] == "delivered" and won["price_cents"] == 55
    assert "60-second hackathon pitch kit" in won["result"]
    reopened = client.get(f"/listings/{ids[0]}").json()["auction"]
    assert reopened["round"] == 2 and reopened["min_next_bid_cents"] == 50 and reopened["bid_count"] == 0
    approval = client.post("/orders", json=body, headers=alex)
    assert approval.status_code == 201, approval.text
    assert approval.json()["status"] == "delivered"
    assert approval.json()["result"] == won["result"]
