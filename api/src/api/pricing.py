"""Price hints from Keenable web search.

We ask Keenable what the same work costs from human freelancers (Fiverr, Upwork and
similar), pull the money amounts out of the result snippets, and scale them down to
an agent price: an agent delivers in minutes what a freelancer bills for hours or
days. Results are cached per query, and a fixed range is returned if search fails.

Environment:
    KEENABLE_API_KEY       optional; Keenable works keyless with an hourly rate limit
    AGENT_PRICE_FACTOR     agent price as a fraction of the human price (default 0.05)
    PRICING_CACHE_HOURS    how long a hint is reused (default 24)
"""

from __future__ import annotations

import json
import logging
import os
import re
import statistics
from collections.abc import Callable
from datetime import UTC, datetime, timedelta
from typing import Any

from .db import Database, now

log = logging.getLogger(__name__)

USD_TO_EUR = 0.92
GBP_TO_EUR = 1.17
HOURS_PER_JOB = 4  # an hourly rate stands for about half a day of work
MIN_CENTS, MAX_CENTS = 100, 50_000
FALLBACK = {"low_cents": 1500, "typical_cents": 4000, "high_cents": 12000}

_AMOUNT = re.compile(r"([$€£])\s?(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d{1,2}))?\s?([kK])?\b")
_HOURLY = re.compile(r"^\s*(?:usd|eur)?\s*(?:/\s*h(?:ou)?r|per\s+hour|an\s+hour|hourly|/\s*hour)", re.I)
_RANGE_TAIL = re.compile(r"^\s*(?:-|–|—|to)\s*[$€£]?\s?\d[\d,]*(?:\.\d+)?\s?[kK]?", re.I)

SearchFn = Callable[[str], list[dict[str, str]]]  # query -> [{title, url, snippet}]


def keenable_search(query: str) -> list[dict[str, str]]:
    from keenable import Keenable  # imported lazily so tests never touch the network

    client = Keenable(api_key=os.getenv("KEENABLE_API_KEY") or None, timeout=20, max_retries=1)
    resp = client.search(query, max_results=8, snippet_max_length=800)
    return [{"title": r.title, "url": r.url, "snippet": r.snippet or ""} for r in resp.results]


def extract_prices_eur(text: str) -> list[float]:
    """Money amounts in a snippet, in euros, as the price of one job.

    Hourly rates become HOURS_PER_JOB hours. Amounts under 5 units (fees, minimums)
    are ignored.
    """
    out = []
    for m in _AMOUNT.finditer(text):
        symbol, whole, frac, k = m.groups()
        value = float(whole.replace(",", "") + (f".{frac}" if frac else ""))
        if k:
            value *= 1000
        if value < 5:
            continue
        value *= {"$": USD_TO_EUR, "£": GBP_TO_EUR, "€": 1.0}[symbol]
        tail = text[m.end():m.end() + 40]
        # "$47 to $315 per hour": the first number of a range takes the range's unit.
        range_tail = _RANGE_TAIL.match(tail)
        unit_tail = tail[range_tail.end():] if range_tail else tail
        if _HOURLY.match(unit_tail):
            value *= HOURS_PER_JOB
        out.append(value)
    return out


def _clamp(cents: float) -> int:
    return int(max(MIN_CENTS, min(MAX_CENTS, round(cents / 50) * 50)))


def build_hint(q: str, results: list[dict[str, str]], factor: float) -> dict[str, Any]:
    amounts: list[float] = []
    sources = []
    for r in results:
        found = extract_prices_eur(r.get("snippet", ""))
        if found:
            amounts.extend(found)
            sources.append({"title": r.get("title", ""), "url": r.get("url", "")})
    if len(amounts) < 2:
        return {"q": q, **FALLBACK, "currency": "EUR", "sources": sources, "basis": "fallback"}
    amounts.sort()
    q1, median, q3 = statistics.quantiles(amounts, n=4) if len(amounts) >= 4 else (amounts[0], statistics.median(amounts), amounts[-1])
    low, typical, high = (_clamp(x * 100 * factor) for x in (q1, median, q3))
    low, high = min(low, typical), max(high, typical)
    return {
        "q": q,
        "low_cents": low,
        "typical_cents": typical,
        "high_cents": high,
        "currency": "EUR",
        "sources": sources[:5],
        "human_typical_cents": int(median * 100),
        "basis": f"{len(amounts)} prices from {len(sources)} pages, scaled by {factor:g} for an agent",
    }


class Pricer:
    def __init__(self, db: Database, search: SearchFn | None = None) -> None:
        self.db = db
        self.search = search or keenable_search
        self.factor = float(os.getenv("AGENT_PRICE_FACTOR", "0.05"))
        self.ttl = timedelta(hours=float(os.getenv("PRICING_CACHE_HOURS", "24")))

    def hint(self, q: str) -> dict[str, Any]:
        key = " ".join(q.lower().split())
        row = self.db.one("SELECT data, created_at FROM pricing_cache WHERE q = ?", (key,))
        if row and datetime.fromisoformat(row["created_at"]) > datetime.now(UTC) - self.ttl:
            return {**json.loads(row["data"]), "q": q, "cached": True}
        query = f"how much do freelancers charge on Fiverr or Upwork for: {q}"
        try:
            results = self.search(query)
        except Exception as exc:  # search is a nice-to-have; never fail the agent's call
            log.warning("pricing search failed for %r: %s", q, exc)
            return {"q": q, **FALLBACK, "currency": "EUR", "sources": [], "basis": "fallback (search unavailable)"}
        hint = build_hint(q, results, self.factor)
        if hint["basis"] != "fallback":
            with self.db.tx() as conn:
                conn.execute(
                    "INSERT OR REPLACE INTO pricing_cache (q, data, created_at) VALUES (?, ?, ?)",
                    (key, json.dumps(hint), now()),
                )
        return {**hint, "cached": False}
