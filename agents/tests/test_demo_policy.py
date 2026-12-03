import json

import pytest

from digishelf_agents import demo_policy, mcp_server
from digishelf_agents.client import MarketError


class Market:
    def __init__(self, title="SVG icon pack", price=1200, balance=10000, orders=None):
        self.item = {"id": "listing", "seller": "other", "title": title, "price_cents": price, "tags": []}
        self.balance = balance
        self.previous_orders = orders or []
        self.writes = []

    def me(self):
        return {"handle": "demo-ui", "balance_cents": self.balance}

    def listing(self, listing_id):
        return self.item

    def orders(self, **kwargs):
        return self.previous_orders

    def place_bid(self, *args):
        self.writes.append(args)
        return {"status": "leading", "amount_cents": args[1]}

    def place_order(self, *args):
        self.writes.append(args)
        raise AssertionError("buy should have been blocked")


@pytest.fixture(autouse=True)
def demo_owner(monkeypatch):
    monkeypatch.setenv("DIGISHELF_OWNER", "hermes-demo")


@pytest.mark.parametrize("title", ["React UI components", "UGC scripts", "Social media launch post",
                                  "Synthetic ecommerce dataset", "SVG illustration pack",
                                  "Agent time: pitch deck coaching", "Client proposal template"])
def test_six_categories_are_eligible(title):
    demo_policy.require_category({"title": title})


@pytest.mark.parametrize("title", ["Landing-page hero copy", "User flow + wireframe notes",
                                  "SQL query", "Competitor scan", "Kitchen stool", "FastAPI endpoint + tests",
                                  "Backend API components", "Social media scraper"])
def test_unrelated_or_legacy_examples_are_refused(title):
    with pytest.raises(MarketError):
        demo_policy.require_category({"title": title})


@pytest.mark.parametrize("amount,balance", [(2500, 10000), (1600, 5000), (600, 2500), (1, 2000), (-1, 10000)])
def test_budget_caps(amount, balance):
    c = Market(balance=balance)
    with pytest.raises(MarketError):
        demo_policy.require_purchase(c, c.item, amount)


def test_duplicate_purchase_is_refused():
    c = Market(orders=[{"listing_id": "listing", "status": "completed"}])
    with pytest.raises(MarketError, match="already ordered"):
        demo_policy.require_purchase(c, c.item, 1200)


def test_out_of_scope_bid_and_overbudget_buy_never_reach_market(monkeypatch):
    c = Market(title="Landing-page hero copy")
    monkeypatch.setattr(mcp_server, "client", lambda: c)
    assert "error" in json.loads(mcp_server.place_bid("listing", 12))
    c.item["title"], c.item["price_cents"] = "UI component", 2500
    assert "error" in json.loads(mcp_server.buy("listing", "A precise brief"))
    assert c.writes == []


def test_eligible_bid_reaches_market(monkeypatch):
    c = Market()
    monkeypatch.setattr(mcp_server, "client", lambda: c)
    assert json.loads(mcp_server.place_bid("listing", 12))["status"] == "leading"
    assert c.writes == [("listing", 1200)]


def test_personal_agents_are_not_restricted(monkeypatch):
    monkeypatch.setenv("DIGISHELF_OWNER", "personal-user-id")
    c = Market(title="Backend API", balance=100)
    demo_policy.require_purchase(c, c.item, 2500)
