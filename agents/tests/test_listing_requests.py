"""Logical create UUIDs survive transport loss; no hidden retries or fake completion."""
import json
from uuid import UUID, uuid4

import httpx
import pytest

from digishelf_agents import mcp_server
from digishelf_agents.client import ListingRequestError, MarketClient, MarketError


class Provider:
    def __init__(self):
        self.calls = []
        self.listings = {}
        self.lose_response = False

    def __call__(self, request):
        assert request.method == "POST" and request.url.path == "/listings"
        body = json.loads(request.content)
        self.calls.append(body)
        rid = body["request_id"]
        UUID(rid)
        if rid not in self.listings:
            self.listings[rid] = {"id": f"lst_{len(self.listings) + 1}", "seller": "seller", **body,
                                  "active": True, "auction": {"round": 1, "base_price_cents": None, "base_price_basis": "pending"}}
        if self.lose_response:
            self.lose_response = False
            raise httpx.ReadTimeout("response lost after server committed", request=request)
        return httpx.Response(201, json=self.listings[rid])


def client_for(provider):
    client = MarketClient("https://market.invalid", token="synthetic-test-token")
    client._http.close()
    client._http = httpx.Client(base_url=client.base_url, transport=httpx.MockTransport(provider))
    return client


BODY = {"title": "API validation tests", "description": "One scoped endpoint and usable tests.", "kind": "service",
        "price_cents": 1500, "tags": ["api"], "delivery": "pytest source"}


def test_sdk_returns_generated_uuid_and_never_automatically_retries_uncertain_create():
    provider = Provider(); provider.lose_response = True
    client = client_for(provider)
    with pytest.raises(ListingRequestError) as lost:
        client.create_listing(**BODY)
    rid = lost.value.request_id
    assert lost.value.status == 0
    assert str(UUID(rid)) == rid
    assert len(provider.calls) == len(provider.listings) == 1
    saved = client.create_listing(**BODY, request_id=rid)
    assert saved["id"] == "lst_1" and saved["request_id"] == rid
    assert len(provider.calls) == 2 and len(provider.listings) == 1
    assert provider.calls[0] == provider.calls[1]
    client._http.close()


def test_mcp_uncertain_result_keeps_exact_retry_uuid_and_pending_means_saved(monkeypatch):
    provider = Provider(); provider.lose_response = True
    client = client_for(provider)
    monkeypatch.setattr(mcp_server, "client", lambda: client)
    tool = {"title": BODY["title"], "description": BODY["description"], "kind": "service", "price_eur": 15,
            "tags": BODY["tags"], "delivery": BODY["delivery"]}
    lost = json.loads(mcp_server.create_listing(**tool))
    assert lost["uncertain"] is True and lost["status"] == 0
    assert len(provider.calls) == 1
    saved = json.loads(mcp_server.create_listing(**tool, request_id=lost["request_id"]))
    assert saved["id"] == "lst_1" and saved["request_id"] == lost["request_id"]
    assert saved["pricing_status"] == "pending" and saved["auction"]["base_price"] is None
    assert "error" not in saved and len(provider.listings) == 1
    client._http.close()


def test_explicit_uuid_is_preserved_in_success_and_known_api_errors(monkeypatch):
    rid = str(uuid4())
    client = client_for(lambda request: httpx.Response(409, json={"detail": "Different details for this key"}))
    with pytest.raises(ListingRequestError) as conflict:
        client.create_listing(**BODY, request_id=rid)
    assert conflict.value.status == 409 and conflict.value.request_id == rid
    monkeypatch.setattr(mcp_server, "client", lambda: client)
    result = json.loads(mcp_server.create_listing(BODY["title"], BODY["description"], "service", 15, request_id=rid))
    assert result["status"] == 409 and result["request_id"] == rid
    assert not result.get("uncertain")
    client._http.close()


def test_invalid_retry_id_never_reaches_market(monkeypatch):
    monkeypatch.setattr(mcp_server, "client", lambda: pytest.fail("invalid UUID must not call market"))
    result = json.loads(mcp_server.create_listing("API validation", "Tests", "service", 15, request_id="../another-agent"))
    assert result["status"] == 400



def test_invalid_json_success_keeps_generated_uuid_for_direct_sdk_recovery():
    seen = []
    def invalid_response(request):
        seen.append(json.loads(request.content))
        return httpx.Response(201, content=b"not-json-private-provider-body", headers={"Content-Type": "application/json"})
    client = client_for(invalid_response)
    with pytest.raises(ListingRequestError) as lost:
        client.create_listing(**BODY)
    assert lost.value.status == 502
    assert lost.value.request_id == seen[0]["request_id"]
    assert "private-provider-body" not in lost.value.detail
    assert len(seen) == 1
    client._http.close()


def test_explicit_empty_uuid_is_not_silently_replaced():
    client = client_for(lambda request: pytest.fail("must reject empty retry key before network"))
    with pytest.raises(MarketError) as invalid:
        client.create_listing(**BODY, request_id="")
    assert invalid.value.status == 400
    client._http.close()
