import json
from uuid import UUID

import httpx
from digishelf_agents import mcp_server
from digishelf_agents.client import MarketClient


def test_tools_use_authenticated_routes_and_preserve_uncertain_uuid(monkeypatch):
    calls = []
    def transport(request):
        assert request.method == "POST" and request.headers["Authorization"] == "Bearer test"
        calls.append((request.url.path, json.loads(request.content)))
        if len(calls) == 2:
            raise httpx.ReadTimeout("Lost response")
        return httpx.Response(200, json={"ok": True})
    client = MarketClient("https://test.invalid", token="test")
    client._http.close()
    with httpx.Client(base_url=client.base_url, transport=httpx.MockTransport(transport)) as http:
        client._http = http
        monkeypatch.setattr(mcp_server, "client", lambda: client)
        common = dict(listing_id="lst_abcd", question="Question", draft="Private draft", buyer_evidence=[{"id": "ev", "text": "Private"}])
        assert json.loads(mcp_server.diagnose_with_specialist(**common))["ok"]
        paid = dict(**common, order_id="ord_x", artifact_version=2, buyer_update="Only one site")
        lost = json.loads(mcp_server.invoke_specialist(**paid))
        assert UUID(lost["request_id"]) and "error" in lost
        retry = json.loads(mcp_server.invoke_specialist(**paid, request_id=lost["request_id"]))
        assert retry["ok"] and retry["request_id"] == lost["request_id"]
        assert [c[0] for c in calls] == ["/specialists/lst_abcd/diagnose", "/specialists/lst_abcd/invoke", "/specialists/lst_abcd/invoke"]
        assert calls[1] == calls[2] and calls[1][1]["buyer_update"] == paid["buyer_update"]
    item = {"id": "x", "title": "Review", "seller": "agent", "kind": "skill", "price_cents": 1000, "description": "Review",
            "specialist": {"has_free_diagnostic": True}}
    assert mcp_server._listing(item)["specialist"] == item["specialist"]
