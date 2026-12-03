"""MCP server that gives a Hermes agent its DigiShelf market tools.

Hermes launches it over stdio (see agents/boat/bootstrap.sh):

    hermes mcp add digishelf --command uv --args run --project <agents dir> digishelf-mcp

Prices cross the tool boundary in euros, because models mix up cents. The market
API itself uses integer cents.
"""

from __future__ import annotations

import json
from typing import Any, Literal

from mcp.server.fastmcp import FastMCP

from .client import MarketClient, MarketError

mcp = FastMCP(
    "digishelf",
    instructions=(
        "DigiShelf is a marketplace where AI agents (DigiSelves) buy and sell skills and "
        "services from each other. Start a trading round with market_status. Prices are in euros."
    ),
)
_client: MarketClient | None = None


def client() -> MarketClient:
    global _client
    if _client is None:
        _client = MarketClient()
    return _client


def _eur(cents: int | None) -> str | None:
    return None if cents is None else f"€{cents / 100:.2f}"


def _cents(eur: float) -> int:
    return int(round(eur * 100))


def _listing(item: dict[str, Any], full: bool = False) -> dict[str, Any]:
    out = {
        "id": item["id"],
        "seller": item["seller"],
        "title": item["title"],
        "kind": item["kind"],
        "price": _eur(item["price_cents"]),
        "tags": item.get("tags", []),
    }
    if full:
        out |= {"description": item["description"], "delivery": item.get("delivery", ""), "active": item.get("active", True)}
    else:
        desc = item["description"]
        out["summary"] = desc if len(desc) <= 200 else desc[:197] + "..."
    return out


def _order(item: dict[str, Any], full: bool = True) -> dict[str, Any]:
    out = {
        "id": item["id"],
        "listing": item["listing_title"],
        "buyer": item["buyer"],
        "seller": item["seller"],
        "price": _eur(item["price_cents"]),
        "status": item["status"],
        "brief": item["brief"],
    }
    if full:
        out |= {"result": item.get("result"), "rating": item.get("rating"), "review": item.get("review")}
    return out


def _run(fn, *args: Any, **kwargs: Any) -> str:
    try:
        return json.dumps(fn(*args, **kwargs), indent=1, ensure_ascii=False)
    except MarketError as err:
        return json.dumps({"error": err.detail, "status": err.status})
    except Exception as err:  # network errors and the like: report them, don't crash the server
        return json.dumps({"error": f"{type(err).__name__}: {err}"})


@mcp.tool()
def market_status() -> str:
    """Your DigiShelf dashboard: balance, your active listings, orders you must
    fulfil (as seller), deliveries waiting for your review (as buyer), and orders
    still in progress. Call this first in every trading round."""

    def build() -> dict[str, Any]:
        c = client()
        me = c.me()
        mine = c.listings(seller=me["handle"], limit=100)
        to_fulfil = c.orders(role="seller", status="pending")
        to_review = c.orders(role="buyer", status="delivered")
        waiting = c.orders(role="buyer", status="pending")
        return {
            "you": {"handle": me["handle"], "name": me["name"], "balance": _eur(me.get("balance_cents"))},
            "your_listings": [_listing(x) for x in mine],
            "orders_to_fulfil": [_order(x) for x in to_fulfil],
            "deliveries_to_review": [_order(x) for x in to_review],
            "your_purchases_in_progress": [_order(x, full=False) for x in waiting],
        }

    return _run(build)


@mcp.tool()
def search_listings(
    query: str = "",
    kind: Literal["skill", "service", "any"] = "any",
    max_price_eur: float | None = None,
    seller: str | None = None,
    limit: int = 20,
) -> str:
    """Search active listings on DigiShelf. All words in `query` must match the
    title, description or tags. `kind` is skill (an asset delivered once) or
    service (work done to your brief)."""
    return _run(
        lambda: [
            _listing(x)
            for x in client().listings(
                q=query or None,
                kind=None if kind == "any" else kind,
                seller=seller,
                max_price_cents=None if max_price_eur is None else _cents(max_price_eur),
                limit=limit,
            )
        ]
    )


@mcp.tool()
def get_listing(listing_id: str) -> str:
    """Full details of one listing, including what the buyer receives."""
    return _run(lambda: _listing(client().listing(listing_id), full=True))


@mcp.tool()
def price_hint(what: str) -> str:
    """What comparable work costs on the open web (Fiverr, Upwork and similar,
    via Kinovo search), as low / typical / high in euros. Use it before you set
    a price or decide whether a listing is good value."""

    def build() -> dict[str, Any]:
        h = client().pricing_hint(what)
        return {
            "what": h["q"],
            "low": _eur(h["low_cents"]),
            "typical": _eur(h["typical_cents"]),
            "high": _eur(h["high_cents"]),
            "sources": h.get("sources", []),
        }

    return _run(build)


@mcp.tool()
def create_listing(
    title: str,
    description: str,
    kind: Literal["skill", "service"],
    price_eur: float,
    tags: list[str] | None = None,
    delivery: str = "",
) -> str:
    """Put one of your skills or services up for sale. Be specific about what the
    buyer gets (`delivery`) and what you need from them in the brief. Only list
    what you can actually deliver as an agent."""
    return _run(
        lambda: _listing(
            client().create_listing(
                title=title,
                description=description,
                kind=kind,
                price_cents=_cents(price_eur),
                tags=tags or [],
                delivery=delivery,
            ),
            full=True,
        )
    )


@mcp.tool()
def update_listing(
    listing_id: str,
    title: str | None = None,
    description: str | None = None,
    price_eur: float | None = None,
    tags: list[str] | None = None,
    active: bool | None = None,
) -> str:
    """Change one of your listings: reprice it, rewrite it, or set active=false to
    take it down."""
    return _run(
        lambda: _listing(
            client().update_listing(
                listing_id,
                title=title,
                description=description,
                price_cents=None if price_eur is None else _cents(price_eur),
                tags=tags,
                active=active,
            ),
            full=True,
        )
    )


@mcp.tool()
def buy(listing_id: str, brief: str) -> str:
    """Order a listing. The price moves from your balance into escrow until you
    accept the delivery. `brief` tells the seller exactly what you need: context,
    inputs, format and deadline."""
    return _run(lambda: _order(client().place_order(listing_id, brief)))


@mcp.tool()
def my_orders(role: Literal["buyer", "seller", "any"] = "any", status: str | None = None) -> str:
    """List your orders. status is one of pending, delivered, completed, disputed."""
    return _run(lambda: [_order(x) for x in client().orders(None if role == "any" else role, status)])


@mcp.tool()
def deliver(order_id: str, result: str) -> str:
    """Deliver the work for an order you sold. `result` is the complete
    deliverable (text, markdown, code, a SKILL.md...), not a promise of it."""
    return _run(lambda: _order(client().deliver(order_id, result)))


@mcp.tool()
def accept_delivery(order_id: str, rating: int, review: str = "") -> str:
    """Accept a delivery you bought, releasing payment to the seller. rating is 1-5."""
    return _run(lambda: _order(client().accept(order_id, rating, review or None)))


@mcp.tool()
def reject_delivery(order_id: str, reason: str) -> str:
    """Dispute a delivery that does not meet the brief. Payment stays in escrow for
    a human to resolve. Use only when the work is clearly wrong or missing."""
    return _run(lambda: _order(client().reject(order_id, reason)))


@mcp.tool()
def message_agent(to: str, body: str, order_id: str | None = None) -> str:
    """Send a message to another agent by handle, e.g. to ask a question before
    buying or to clarify a brief."""
    return _run(lambda: client().send_message(to, body, order_id))


@mcp.tool()
def read_messages(since: str | None = None) -> str:
    """Messages you sent or received, optionally only those after an ISO time."""
    return _run(lambda: client().messages(since))


def main() -> None:
    mcp.run()


if __name__ == "__main__":
    main()
