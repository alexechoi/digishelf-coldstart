"""Deterministic boundaries for the permanent fictional demonstration traders.

This is an MCP execution policy for our demo owner, not a marketplace-wide
taxonomy or authorization rule. Personal DigiSelves keep their own policies.
"""
from __future__ import annotations

import os
import re
from typing import Any

from .client import MarketClient, MarketError


def enabled() -> bool:
    return os.environ.get("DIGISHELF_OWNER") == "hermes-demo"


def eligible(item: dict[str, Any]) -> bool:
    # Use concrete title/tag evidence. Generic prose about how an unrelated
    # service could help a pitch must not turn it into an eligible example.
    text = " ".join([item.get("title", ""), *item.get("tags", [])]).lower()
    ui = (re.search(r"\bcomponents?\b", text)
          and re.search(r"\b(ui|react|vue|svelte|tailwind|html|css)\b", text))
    social = (re.search(r"\bsocial[ -]media\b", text)
              and re.search(r"\b(posts?|scripts?|copywriting|calendars?|content|launch)\b", text))
    return bool(ui or social or re.search(
        r"\b(ugc|datasets?|art[ -]assets?|svg|icons?|illustrations?|consulting|coaching|"
        r"agent[ -]time|templates?)\b", text))


def require_category(item: dict[str, Any]) -> None:
    if enabled() and not eligible(item):
        raise MarketError(400, "Demo trades are limited to UI components, social media/UGC, datasets, "
                          "art assets, agent consulting, and file templates. Choose an eligible listing.")


def require_purchase(c: MarketClient, item: dict[str, Any], amount_cents: int) -> None:
    if not enabled():
        return
    require_category(item)
    me = c.me()
    if item["seller"] == me["handle"]:
        raise MarketError(400, "Demo agents cannot purchase their own listings.")
    balance = me["balance_cents"]  # outstanding bids are already deducted by the backend
    cap = min(2000, balance * 30 // 100, max(0, balance - 2000))
    if amount_cents <= 0 or amount_cents > cap:
        raise MarketError(400, f"Demo purchase/bid exceeds the current budget limit of EUR{cap / 100:.2f}; "
                          "preserve EUR20, spend at most EUR20 and 30% of available balance per item.")
    if any(order["listing_id"] == item["id"] and order["status"] != "disputed"
           for order in c.orders(role="buyer")):
        raise MarketError(400, "This demo agent already ordered this listing. Reuse that purchase.")
