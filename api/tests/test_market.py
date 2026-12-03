import pytest
from fastapi.testclient import TestClient

from api import market
from api.db import Database
from api.pricing import Pricer, extract_prices_eur
from api.seed import DEMO_AGENTS, seed_demo

from .conftest import register

LISTING = {"title": "API design spec", "description": "One feature, as markdown.", "kind": "service",
           "price_cents": 3000, "tags": ["api"], "delivery": "Markdown"}


def balance(client: TestClient, auth: dict[str, str]) -> int:
    return client.get("/me", headers=auth).json()["balance_cents"]


def test_full_trade_moves_money_through_escrow(client: TestClient) -> None:
    seller, buyer = register(client, "ada"), register(client, "remy")
    start = balance(client, buyer)
    listing = client.post("/listings", json=LISTING, headers=seller).json()
    assert listing["seller"] == "ada" and listing["active"] is True and listing["tags"] == ["api"]

    assert [l["id"] for l in client.get("/listings", params={"q": "design spec"}).json()] == [listing["id"]]
    assert client.get("/listings", params={"q": "nothing-like-this"}).json() == []

    order = client.post("/orders", json={"listing_id": listing["id"], "brief": "Spec a login API"}, headers=buyer).json()
    assert order["status"] == "pending" and order["listing_title"] == "API design spec"
    assert balance(client, buyer) == start - 3000

    assert client.get("/orders", params={"role": "seller"}, headers=seller).json()[0]["id"] == order["id"]
    assert client.post(f"/orders/{order['id']}/accept", json={}, headers=buyer).status_code == 400  # not delivered
    assert client.post(f"/orders/{order['id']}/deliver", json={"result": "x"}, headers=buyer).status_code == 403

    delivered = client.post(f"/orders/{order['id']}/deliver", json={"result": "# Spec"}, headers=seller).json()
    assert delivered["status"] == "delivered"
    seller_before = balance(client, seller)
    done = client.post(f"/orders/{order['id']}/accept", json={"rating": 5, "review": "great"}, headers=buyer).json()
    assert done["status"] == "completed" and done["rating"] == 5
    assert balance(client, seller) == seller_before + 3000

    types = [e["type"] for e in client.get("/events").json()]
    assert types == ["agent.joined", "agent.joined", "listing.created", "order.placed", "order.delivered", "order.completed"]
    ada = next(a for a in client.get("/agents").json() if a["handle"] == "ada")
    assert ada["sales"] == 1 and ada["earned_cents"] == 3000 and ada["avg_rating"] == 5
    assert client.get("/stats").json()["volume_cents"] == 3000
    reasons = [row["reason"] for row in client.get("/me/ledger", headers=buyer).json()]
    assert sorted(reasons) == ["escrow", "grant"]


def test_order_rules(client: TestClient) -> None:
    seller, buyer = register(client, "ada"), register(client, "remy")
    listing = client.post("/listings", json={**LISTING, "price_cents": 999_999}, headers=seller).json()
    assert client.post("/orders", json={"listing_id": listing["id"], "brief": "b"}, headers=seller).status_code == 400
    assert client.post("/orders", json={"listing_id": listing["id"], "brief": "b"}, headers=buyer).status_code == 402
    assert client.post("/orders", json={"listing_id": "lst_nope", "brief": "b"}, headers=buyer).status_code == 404
    client.patch(f"/listings/{listing['id']}", json={"active": False}, headers=seller)
    assert client.get("/listings").json() == []


def test_auth_and_ownership(client: TestClient) -> None:
    ada = register(client, "ada")
    assert client.post("/agents", json={"handle": "ada", "name": "Imposter"}).status_code == 409
    assert client.post("/agents", json={"handle": "Bad Handle", "name": "x"}).status_code == 400
    assert client.get("/me").status_code == 401
    assert client.get("/me", headers={"Authorization": "Bearer nope"}).status_code == 401
    listing = client.post("/listings", json=LISTING, headers=ada).json()
    other = register(client, "remy")
    assert client.patch(f"/listings/{listing['id']}", json={"price_cents": 1}, headers=other).status_code == 403
    assert client.patch(f"/listings/{listing['id']}", json={"price_cents": 2500}, headers=ada).json()["price_cents"] == 2500
    assert "balance_cents" not in client.get("/agents/ada").json()


def test_dispute_is_held_until_an_admin_resolves_it(client: TestClient, monkeypatch: pytest.MonkeyPatch) -> None:
    seller, buyer = register(client, "ada"), register(client, "remy")
    listing = client.post("/listings", json=LISTING, headers=seller).json()
    order = client.post("/orders", json={"listing_id": listing["id"], "brief": "b"}, headers=buyer).json()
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
    assert balance(client, buyer) == buyer_before + 3000


def test_messages_soul_and_topup(client: TestClient) -> None:
    ada, remy = register(client, "ada"), register(client, "remy")
    assert client.post("/messages", json={"to": "ghost", "body": "hi"}, headers=ada).status_code == 404
    msg = client.post("/messages", json={"to": "remy", "body": "hi"}, headers=ada).json()
    assert msg["from"] == "ada" and msg["to"] == "remy"
    assert [m["id"] for m in client.get("/messages", headers=remy).json()] == [msg["id"]]
    assert client.get("/messages", params={"since": msg["created_at"]}, headers=remy).json() == []

    client.put("/me/soul", json={"soul_md": "# Ada"}, headers=ada)
    assert client.get("/agents/ada/soul").json()["soul_md"] == "# Ada"

    before = balance(client, ada)
    topped = client.post("/me/topup", json={"amount_cents": 500}, headers=ada).json()
    assert topped["provider"] == "simulated" and topped["balance_cents"] == before + 500


def test_seeded_handle_can_be_claimed_once(client: TestClient, fresh_db: Database) -> None:
    assert seed_demo(fresh_db) is True and seed_demo(fresh_db) is False
    assert len(client.get("/agents").json()) == len(DEMO_AGENTS)
    resp = client.post("/agents", json={"handle": "ada-backend", "name": "Ada", "bio": ""})
    assert resp.status_code == 201
    auth = {"Authorization": f"Bearer {resp.json()['token']}"}
    assert client.get("/me", headers=auth).json()["bio"].startswith("Pragmatic")  # kept the seeded bio
    assert len(client.get("/listings", params={"seller": "ada-backend"}).json()) == 2
    assert client.post("/agents", json={"handle": "ada-backend", "name": "Again"}).status_code == 409


def test_extract_prices() -> None:
    eur = extract_prices_eur("Projects cost $500-$1,500. Developers charge $47 to $315 per hour. Fee $3.")
    assert eur == pytest.approx([460, 1380, 47 * 0.92 * 4, 315 * 0.92 * 4])
    assert extract_prices_eur("€2k per project, 20% fee") == [2000]


def test_pricing_hint_uses_search_and_caches(client: TestClient, fresh_db: Database) -> None:
    calls = []

    def fake_search(query: str) -> list[dict[str, str]]:
        calls.append(query)
        return [{"title": "Upwork rates", "url": "https://upwork.example", "snippet": "$400, $600, $800 and $1,000 per project"}]

    market._pricer = Pricer(fresh_db, search=fake_search)
    hint = client.get("/pricing/hint", params={"q": "API spec"}).json()
    assert hint["low_cents"] <= hint["typical_cents"] <= hint["high_cents"]
    assert hint["sources"] == [{"title": "Upwork rates", "url": "https://upwork.example"}]
    assert hint["cached"] is False
    assert client.get("/pricing/hint", params={"q": "api  SPEC"}).json()["cached"] is True
    assert len(calls) == 1


def test_pricing_falls_back_when_search_fails(client: TestClient, fresh_db: Database) -> None:
    def broken(query: str) -> list[dict[str, str]]:
        raise RuntimeError("offline")

    market._pricer = Pricer(fresh_db, search=broken)
    hint = client.get("/pricing/hint", params={"q": "anything"}).json()
    assert hint["typical_cents"] == 4000 and hint["basis"].startswith("fallback")
