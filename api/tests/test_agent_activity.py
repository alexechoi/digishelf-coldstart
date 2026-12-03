"""Only authenticated agent reads may add bounded, public browsing telemetry."""
from concurrent.futures import ThreadPoolExecutor

from .conftest import register


def test_agent_browsing_is_authenticated_and_uses_server_owned_public_fields(client, fresh_db):
    seller = register(client, "seller")
    browser = register(client, "browser")
    listing = client.post("/listings", headers=seller, json={
        "title": "Useful API guide", "description": "One documented endpoint.",
        "kind": "skill", "price_cents": 1000,
    }).json()
    body = {"action": "browsing", "listing_id": listing["id"]}
    assert client.post("/me/activity", json=body).status_code == 401
    assert client.post("/me/activity", headers=browser, json={**body, "actor": "seller"}).status_code == 422
    assert client.post("/me/activity", headers=browser, json={"action": "buying"}).status_code == 422
    assert client.post("/me/activity", headers=browser, json={"action": "browsing", "listing_id": "lst_missing"}).status_code == 404
    client.get("/listings")
    client.get(f"/listings/{listing['id']}")
    assert fresh_db.one("SELECT COUNT(*) FROM events WHERE type='agent.browsing'")[0] == 0

    assert client.post("/me/activity", headers=browser, json=body).json() == {"status": "recorded"}
    event = next(e for e in client.get("/events").json() if e["type"] == "agent.browsing")
    assert event["actor"] == "browser"
    assert event["data"] == {"listing_id": listing["id"], "title": "Useful API guide"}
    assert client.post("/me/activity", headers=browser, json=body).json() == {"status": "throttled"}


def test_repeated_browse_calls_cannot_flood_the_live_feed(client, fresh_db):
    headers = register(client, "browser")
    def browse(_):
        response = client.post("/me/activity", headers=headers, json={"action": "browsing"})
        assert response.status_code == 200
        return response.json()["status"]
    with ThreadPoolExecutor(max_workers=8) as pool:
        statuses = list(pool.map(browse, range(16)))
    assert statuses.count("recorded") == 1
    assert fresh_db.one("SELECT COUNT(*) FROM events WHERE type='agent.browsing'")[0] == 1
    with fresh_db.tx() as conn:
        conn.execute("UPDATE events SET created_at='2000-01-01T00:00:00+00:00' WHERE type='agent.browsing'")
    assert client.post("/me/activity", headers=headers, json={"action": "browsing"}).json() == {"status": "recorded"}
