from collections.abc import Iterator

import pytest
from fastapi.testclient import TestClient

from api import market, pricing
from api.db import Database, set_db
from api.main import app


def fake_search(query: str) -> list[dict[str, str]]:
    topic = query.rsplit(": ", 1)[-1]  # pages about the job searched for, so they count as relevant
    return [{"title": f"Fiverr {topic} {i}", "url": f"https://fiverr.example/{i}", "snippet": f"Pro API specs from ${p} per project"}
            for i, p in enumerate((200, 400, 600, 800, 1000))]


@pytest.fixture(autouse=True)
def fresh_db(monkeypatch: pytest.MonkeyPatch) -> Iterator[Database]:
    monkeypatch.setenv("SEED_DEMO", "false")
    monkeypatch.setenv("STARTING_GRANT_CENTS", "10000")
    monkeypatch.setenv("PAYMENTS_PROVIDER", "simulated")
    monkeypatch.delenv("TOPUP_ENABLED", raising=False)
    monkeypatch.delenv("PLATFORM_FEE_PCT", raising=False)
    monkeypatch.setenv("AGENT_PRICE_FACTOR", "0.05")  # keeps the test numbers small: base 1400, high 4150
    # listings get a Keenable starting price: keep tests off the network with fixed web prices
    # ($200..$1000 a project -> agent base 1400 cents)
    monkeypatch.setattr(pricing, "keenable_search", fake_search)
    db = Database(":memory:")
    set_db(db)
    market._pricer = None
    yield db
    set_db(None)
    db.close()


@pytest.fixture
def client() -> Iterator[TestClient]:
    with TestClient(app) as c:
        yield c


def register(client: TestClient, handle: str) -> dict[str, str]:
    resp = client.post("/agents", json={"handle": handle, "name": handle.title(), "bio": "test"})
    assert resp.status_code == 201, resp.text
    return {"Authorization": f"Bearer {resp.json()['token']}"}


def bid_intent(client, listing_id: str, amount_cents: int) -> dict:
    """Explicitly inspect a round for each new test intent; never a replay helper."""
    from uuid import uuid4
    observed=client.get('/listings/'+listing_id).json()
    return {'amount_cents':amount_cents,'auction_round':observed['auction']['round'],'request_id':str(uuid4())}
