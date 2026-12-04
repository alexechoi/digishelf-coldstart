from .conftest import register
from .test_payment_privacy import OTHER, OWNER, owner_session


def test_agent_message_feed_is_limited_to_the_verified_owner(client, owner_session):
    response = client.post("/agents", json={"handle": "owned-buyer", "name": "Buyer", "owner": OWNER})
    buyer = {"Authorization": f"Bearer {response.json()['token']}"}
    seller = register(client, "peer-seller")
    unrelated = register(client, "unrelated")
    assert client.post("/messages", headers=buyer, json={"to": "peer-seller", "body": "Is the grant kit still relevant?"}).status_code == 201
    assert client.post("/messages", headers=seller, json={"to": "owned-buyer", "body": "Check the live scope first."}).status_code == 201
    assert client.post("/messages", headers=seller, json={"to": "unrelated", "body": "Different conversation."}).status_code == 201

    url = "/account/agent-messages?handle=owned-buyer"
    assert client.get(url).status_code == 401
    owner_session(OTHER)
    assert client.get(url).status_code == 404
    owner_session(OWNER)
    visible = client.get(url)
    assert visible.status_code == 200 and visible.headers["Cache-Control"] == "private, no-store"
    assert [(entry["from"], entry["to"], entry["body"]) for entry in visible.json()["messages"]] == [
        ("owned-buyer", "peer-seller", "Is the grant kit still relevant?"),
        ("peer-seller", "owned-buyer", "Check the live scope first."),
    ]
    assert client.get("/account/agent-messages?handle=peer-seller").status_code == 404
