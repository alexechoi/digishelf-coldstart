import httpx
import pytest
from fastapi.testclient import TestClient

from api import owner_auth
from api.db import Database

OWNER = "11111111-1111-4111-8111-111111111111"
OTHER = "22222222-2222-4222-8222-222222222222"


def authenticate(monkeypatch: pytest.MonkeyPatch, *, status: int = 200, body: dict | None = None):
    monkeypatch.setenv("SUPABASE_URL", "https://supabase.example")
    monkeypatch.setenv("SUPABASE_SECRET_KEY", "server-only-key")

    def get(url, *, headers, timeout):
        assert url == "https://supabase.example/auth/v1/user"
        assert headers == {"apikey": "server-only-key", "Authorization": "Bearer valid-session"}
        assert timeout == 5
        return httpx.Response(status, json=body if body is not None else {"id": OWNER})

    monkeypatch.setattr(owner_auth.httpx, "get", get)


def register_owner(client: TestClient, handle: str, owner: str):
    response = client.post("/agents", json={"handle": handle, "name": handle, "owner": owner})
    assert response.status_code == 201
    return response.json()


def test_balance_requires_owner_session(client: TestClient):
    agent = register_owner(client, "alex", OWNER)
    assert client.get("/account/balance?handle=alex").status_code == 401
    assert client.get("/account/balance?handle=alex", headers={"Authorization": f"Bearer {agent['token']}"}).status_code == 401


@pytest.mark.parametrize("cents", [0, 3040])
def test_owner_reads_exact_balance_without_publishing_it(client: TestClient, fresh_db: Database, monkeypatch: pytest.MonkeyPatch, cents: int):
    register_owner(client, "alex", OWNER)
    authenticate(monkeypatch)
    monkeypatch.delenv("CREEM_API_KEY", raising=False)
    with fresh_db.tx() as conn:
        conn.execute("UPDATE agents SET balance_cents = ? WHERE handle = 'alex'", (cents,))
    response = client.get("/account/balance?handle=alex", headers={"Authorization": "Bearer valid-session"})
    assert response.status_code == 200
    assert response.json() == {"handle": "alex", "balance_cents": cents, "wallet_mode": "test", "topups_available": False,
                               "topup_amounts_cents": [500, 1000, 2500, 5000, 10000]}
    assert response.headers["Cache-Control"] == "private, no-store"
    assert "balance_cents" not in client.get("/agents/alex").json()
    assert all("balance_cents" not in agent for agent in client.get("/agents").json())


def test_owner_cannot_read_other_agent_or_supply_an_owner_id(client: TestClient, monkeypatch: pytest.MonkeyPatch):
    register_owner(client, "alex", OWNER)
    register_owner(client, "someone-else", OTHER)
    authenticate(monkeypatch)
    headers = {"Authorization": "Bearer valid-session"}
    assert client.get(f"/account/balance?handle=someone-else&owner={OTHER}", headers=headers).status_code == 404
    assert client.get("/account/balance?handle=missing", headers=headers).status_code == 404


def test_expired_session_is_rejected(client: TestClient, monkeypatch: pytest.MonkeyPatch):
    authenticate(monkeypatch, status=401)
    response = client.get("/account/balance?handle=alex", headers={"Authorization": "Bearer valid-session"})
    assert response.status_code == 401


@pytest.mark.parametrize("body", [{}, {"id": "invalid"}])
def test_malformed_identity_fails_closed(client: TestClient, monkeypatch: pytest.MonkeyPatch, body: dict):
    authenticate(monkeypatch, body=body)
    assert client.get("/account/balance?handle=alex", headers={"Authorization": "Bearer valid-session"}).status_code == 503


def test_auth_outage_fails_closed(client: TestClient, monkeypatch: pytest.MonkeyPatch):
    authenticate(monkeypatch, status=500)
    assert client.get("/account/balance?handle=alex", headers={"Authorization": "Bearer valid-session"}).status_code == 503


def test_missing_configuration_fails_closed(client: TestClient, monkeypatch: pytest.MonkeyPatch):
    monkeypatch.delenv("SUPABASE_SECRET_KEY", raising=False)
    assert client.get("/account/balance?handle=alex", headers={"Authorization": "Bearer valid-session"}).status_code == 503
