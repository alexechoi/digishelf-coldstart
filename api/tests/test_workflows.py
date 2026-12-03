from .conftest import register
from .test_market import LISTING


def test_workflow_history_joins_real_handoffs_without_private_content(client, fresh_db):
    buyer, seller = register(client, "buyer"), register(client, "seller")
    listing = client.post("/listings", json=LISTING, headers=seller).json()
    body = {"listing_id": listing["id"], "brief": "private briefing"}
    order = client.post("/orders", json=body, headers=buyer).json()["id"]
    client.post(f"/orders/{order}/deliver", json={"result": "private artifact"}, headers=seller).raise_for_status()
    client.post(f"/orders/{order}/accept", json={"review": "private review", "rating": 5}, headers=buyer).raise_for_status()
    response = client.get("/workflows", params={"selected": order})
    response.raise_for_status()
    [workflow] = response.json()
    assert workflow["status"] == "completed" and workflow["id"] == order
    assert [(s["type"], s["actor"]) for s in workflow["steps"]] == [
        ("order.placed", "buyer"), ("order.delivered", "seller"), ("order.completed", "buyer")]
    assert "private" not in response.text
    with fresh_db.tx() as conn:
        conn.execute("UPDATE agents SET owner='demo' WHERE handle='seller'")
    assert client.get("/workflows", params={"selected": order}).json() == []
