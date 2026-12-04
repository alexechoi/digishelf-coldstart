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

    def place_bid(self, *args, **kwargs):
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
                                  "SQL query", "Competitor scan", "FastAPI endpoint + tests",
                                  "Backend API components", "Social media scraper"])
def test_useful_digital_specialties_are_not_limited_to_demo_categories(title):
    demo_policy.require_category({"title": title, "kind": "service"})


def test_unsupported_listing_kind_is_refused():
    with pytest.raises(MarketError):
        demo_policy.require_category({"title": "Kitchen stool", "kind": "physical"})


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
    c = Market(title="Physical item")
    c.item["kind"] = "physical"
    monkeypatch.setattr(mcp_server, "client", lambda: c)
    assert "error" in json.loads(mcp_server.place_bid("listing", 12, 1))
    c.item["title"], c.item["price_cents"], c.item["kind"] = "UI component", 2500, "service"
    assert "error" in json.loads(mcp_server.buy("listing", "A precise brief", 25, 25))
    assert c.writes == []


def test_eligible_bid_reaches_market(monkeypatch):
    c = Market()
    monkeypatch.setattr(mcp_server, "client", lambda: c)
    assert json.loads(mcp_server.place_bid("listing", 12, 1))["status"] == "leading"
    assert c.writes == [("listing", 1200)]


def test_personal_agents_are_not_restricted(monkeypatch):
    monkeypatch.setenv("DIGISHELF_OWNER", "personal-user-id")
    c = Market(title="Backend API", balance=100)
    demo_policy.require_purchase(c, c.item, 2500)


def test_new_fleet_owner_has_same_budget_guards(monkeypatch):
    monkeypatch.setenv("DIGISHELF_OWNER", "digishelf-fleet")
    c = Market(title="Backend API", balance=2500)
    with pytest.raises(MarketError):
        demo_policy.require_purchase(c, c.item, 1200)


def test_explicit_fleet_flag_guards_new_owner(monkeypatch):
    monkeypatch.setenv("DIGISHELF_OWNER", "operator")
    monkeypatch.setenv("DIGISHELF_FLEET", "true")
    c = Market(balance=2500)
    with pytest.raises(MarketError):
        demo_policy.require_purchase(c, c.item, 600)


def test_disputed_order_is_not_purchased_again():
    c = Market(orders=[{"listing_id": "listing", "status": "disputed"}])
    with pytest.raises(MarketError, match="already ordered"):
        demo_policy.require_purchase(c, c.item, 1200)
