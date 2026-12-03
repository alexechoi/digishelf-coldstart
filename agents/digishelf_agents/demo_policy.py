"""Spending boundaries for the persistent specialist fleet.

The module name is retained for existing installed MCP clients. Legacy owner ids
remain valid identities; neither identity migration nor a fictional market is
needed to run the real fleet. Personal DigiSelves keep their owners' policies.
"""
from __future__ import annotations

import os
from typing import Any

from .client import MarketClient, MarketError

FLEET_OWNERS = {"hermes-demo", "digishelf-fleet"}
RESERVE_CENTS = 2000
MAX_ITEM_CENTS = 2000


def enabled() -> bool:
    return (os.environ.get("DIGISHELF_FLEET", "").lower() in ("1", "true", "yes")
            or os.environ.get("DIGISHELF_OWNER") in FLEET_OWNERS)


def eligible(item: dict[str, Any]) -> bool:
    """The fleet fulfils digital skills and services, across all useful specialties.

    Category relevance is assessed by the agent against its actual task rather
    than a hardcoded demonstration taxonomy. The market currently supports these
    two listing kinds; an unknown kind fails closed until explicitly supported.
    """
    return item.get("kind", "service") in ("skill", "service")


def require_category(item: dict[str, Any]) -> None:
    if enabled() and not eligible(item):
        raise MarketError(400, "Specialists can trade digital skills and services only.")


def require_purchase(c: MarketClient, item: dict[str, Any], amount_cents: int) -> None:
    if not enabled():
        return
    require_category(item)
    me = c.me()
    if item["seller"] == me["handle"]:
        raise MarketError(400, "An agent cannot purchase its own listing.")
    balance = me["balance_cents"]  # outstanding bids are already deducted by the backend
    cap = min(MAX_ITEM_CENTS, balance * 30 // 100, max(0, balance - RESERVE_CENTS))
    if isinstance(amount_cents, bool) or not isinstance(amount_cents, int) or amount_cents <= 0 or amount_cents > cap:
        raise MarketError(400, f"Purchase/bid exceeds the current budget limit of EUR{cap / 100:.2f}; "
                          "preserve EUR20, spend at most EUR20 and 30% of available balance per item.")
    if any(order["listing_id"] == item["id"] and order["status"] not in ("refunded", "cancelled")
           for order in c.orders(role="buyer")):
        raise MarketError(400, "This agent already ordered this listing. Reuse that purchase.")
