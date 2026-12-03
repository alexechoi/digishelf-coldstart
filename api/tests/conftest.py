from collections.abc import Iterator

import pytest
from fastapi.testclient import TestClient

from api import market, pricing
from api.db import Database, set_db
from api.main import app


@pytest.fixture(autouse=True)
def fresh_db(monkeypatch: pytest.MonkeyPatch) -> Iterator[Database]:
    monkeypatch.setenv("SEED_DEMO", "false")
    monkeypatch.delenv("TOPUP_ENABLED", raising=False)
    monkeypatch.delenv("PLATFORM_FEE_PCT", raising=False)
    # listings get a web price benchmark after creation: keep tests off the network
    monkeypatch.setattr(pricing, "keenable_search", lambda query: [])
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
