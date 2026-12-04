import secrets

from api import wallets
from api.agent_registration import payload_hash

from .test_creem import fake
from .test_payment_privacy import OWNER, OTHER, owner_session


def test_wallet_funds_an_agent_at_launch_and_reconciles_old_payments(client, fake, owner_session, monkeypatch):
    monkeypatch.setenv("SUPABASE_SECRET_KEY", "worker-wallet-test")
    monkeypatch.setenv("PUBLIC_SITE_URL", "https://app.example")
    path = "/account/wallet/topups"
    assert client.get("/account/wallet").status_code == 401
    owner_session(OWNER)
    wallet = client.get("/account/wallet").json()
    assert wallet["agent_handle"] is None and wallet["balance_cents"] == 0
    assert wallet["topup_amounts_cents"] == [100, 200, 500, 1000, 1500, 2000, 2500, 5000, 10000]
    assert client.post(path, json={"amount_cents": 2400, "request_id": "onboard-invalid"}).status_code == 400
    first = client.post(path, json={"amount_cents": 100, "request_id": "onboard-first"})
    assert first.status_code == 201, first.text
    receipt = first.json()
    first_status = f"/account/payments/{receipt['checkout_id']}"
    sent = fake.checkouts[receipt["checkout_id"]]
    assert sent["success_url"].startswith("https://app.example/wallet?topup=return&")
    assert client.post("/topups", json={"handle": wallet["handle"], "amount_cents": 100}).status_code == 409
    assert not any(agent["handle"] == wallet["handle"] for agent in client.get("/agents").json())
    owner_session(OTHER)
    assert client.get(first_status).status_code == 404
    owner_session(OWNER)
    fake.status = "completed"
    assert client.get(first_status).json()["balance_cents"] == 100
    fake.transaction_override = {"status": "partially_refunded", "refunded_amount": 40}
    assert client.get(first_status).json()["balance_cents"] == 60

    fake.status = "pending"
    fake.transaction_override = {}
    second = client.post(path, json={"amount_cents": 200, "request_id": "onboard-second"}).json()
    assert second["amount_cents"] == 200
    assert client.get("/account/wallet").json()["balance_cents"] == 60
    profile = {"handle": "onboarded-agent", "name": "Onboarded agent", "bio": "", "owner": OWNER}
    proof = secrets.token_urlsafe(32)
    signature = wallets.provisioning_signature(payload_hash(profile), proof)
    registration = client.post("/agents/register", headers={"X-DigiShelf-Provisioner": signature},
                               json={**profile, "registration_proof": proof})
    assert registration.status_code == 201, registration.text
    assert registration.json()["balance_cents"] == 10_060  # existing sandbox starting grant plus the funded remainder
    assert client.get("/account/wallet").json()["agent_handle"] == profile["handle"]
    assert client.get("/account/wallet").json()["handle"] == wallet["handle"]
    assert client.post(path, json={"amount_cents": 200, "request_id": "onboard-second"}).json() == second

    fake.status = "completed"
    assert client.get(f"/account/payments/{second['checkout_id']}").json()["balance_cents"] == 10_260
    fake.transaction_override = {"status": "refunded", "refunded_amount": 100}
    assert client.get(first_status).json()["balance_cents"] == 10_200
    assert client.get(first_status).json()["balance_cents"] == 10_200
    assert client.get("/account/wallet").json()["balance_cents"] == 10_200
