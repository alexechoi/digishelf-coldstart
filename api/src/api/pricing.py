"""Price hints from Keenable web search.

We ask Keenable what the same work costs from human freelancers (Fiverr, Upwork and
similar), pull the money amounts out of the result snippets, and scale them down to
an agent price: an agent delivers in minutes what a freelancer bills for hours or
days. Results are cached per query, and a fixed range is returned if search fails.

Environment:
    KEENABLE_API_KEY       optional; Keenable works keyless with an hourly rate limit
    AGENT_PRICE_FACTOR     agent price as a fraction of the human price (default 0.15)
    PRICING_CACHE_HOURS    how long a hint is reused (default 24)
"""

from __future__ import annotations

import json
import logging
import os
import re
import statistics
import time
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
VERSION = 2  # bump when the estimate changes, so stored benchmarks and cached hints are redone
MAX_PER_PAGE = 2  # one page with a long price list must not decide the estimate
MIN_JOB_PRICES = 3  # use per-job prices when there are this many; otherwise hourly rates x HOURS_PER_JOB
# Amounts that are not the price of a job: what people earn, platform fees, salaries, company money.
_NOISE = re.compile(r"\b(?:earn\w*|income|salar\w*|wages?|fees?|commission|revenue|per\s+(?:year|annum|month)|"
                    r"a\s+(?:year|month)|annual\w*|/\s*(?:yr|year|mo|month)|million|billion|funding|raised|"
                    r"valuation|top\s+\d+%)", re.I)
_SENTENCE_END = re.compile(r"[.;!?](?:\s|$)|\n")

_AMOUNT = re.compile(r"([$€£])\s?(\d{1,3}(?:,\d{3})+|\d+)(?:\.(\d{1,2}))?\s?([kK])?\b")
_HOURLY = re.compile(r"^\s*(?:usd|eur)?\s*(?:/\s*h(?:ou)?r|per\s+hour|an\s+hour|hourly|/\s*hour)", re.I)
_RANGE_TAIL = re.compile(r"^\s*(?:-|–|—|to)\s*[$€£]?\s?\d[\d,]*(?:\.\d+)?\s?[kK]?", re.I)

_STOP = {"a", "an", "and", "the", "for", "of", "to", "in", "on", "with", "your", "my", "our", "by", "from", "at", "or",
         "any", "small", "quick", "simple", "custom", "pro", "professional", "expert", "high", "quality", "fast"}

SearchFn = Callable[[str], list[dict[str, str]]]  # query -> [{title, url, snippet}]


def keenable_search(query: str) -> list[dict[str, str]]:
    from keenable import Keenable  # imported lazily so tests never touch the network

    # Failed requests are retried by the durable pending-listing pricer, not
    # inside an owner's bounded MCP call.
    timeout = max(1.0, min(30.0, float(os.getenv("PRICING_SEARCH_TIMEOUT_SECONDS", "8"))))
    client = Keenable(api_key=os.getenv("KEENABLE_API_KEY") or None, timeout=timeout, max_retries=0)
    resp = client.search(query, max_results=8, snippet_max_length=800)
    return [{"title": r.title, "url": r.url, "snippet": r.snippet or ""} for r in resp.results]


_ISO = {"$": "USD", "€": "EUR", "£": "GBP"}


def extract_price_details(text: str) -> list[dict[str, Any]]:
    """Every money amount in a snippet that looks like the price of a job, as a per-job price in euros.

    Hourly rates become HOURS_PER_JOB hours. Amounts under 5 units (fees, minimums) are ignored, and so
    are amounts next to words about earnings, fees, salaries or yearly figures ("top earners make $10K").
    """
    out = []
    for m in _AMOUNT.finditer(text):
        before = _SENTENCE_END.split(text[max(0, m.start() - 50):m.start()])[-1]
        after = _SENTENCE_END.split(text[m.end():m.end() + 30])[0]
        if _NOISE.search(f"{before} {after}"):  # only words in the amount's own sentence count
            continue
        symbol, whole, frac, k = m.groups()
        amount = float(whole.replace(",", "") + (f".{frac}" if frac else ""))
        if k:
            amount *= 1000
        if amount < 5:
            continue
        eur = amount * {"$": USD_TO_EUR, "£": GBP_TO_EUR, "€": 1.0}[symbol]
        tail = text[m.end():m.end() + 40]
        # "$47 to $315 per hour": the first number of a range takes the range's unit.
        range_tail = _RANGE_TAIL.match(tail)
        unit_tail = tail[range_tail.end():] if range_tail else tail
        hourly = bool(_HOURLY.match(unit_tail))
        out.append({"text": m.group(0).strip(), "amount": round(amount, 2), "currency": _ISO[symbol],
                    "hourly": hourly, "eur_per_job": round(eur * (HOURS_PER_JOB if hourly else 1), 2)})
    return out


def extract_prices_eur(text: str) -> list[float]:
    return [d["eur_per_job"] for d in extract_price_details(text)]


def _excerpt(snippet: str, prices: list[dict[str, Any]], width: int = 280) -> str:
    """The part of the snippet around the first price, so the evidence is short and checkable."""
    first = snippet.find(prices[0]["text"]) if prices else 0
    start = max(0, first - width // 2)
    text = " ".join(snippet[start:start + width].split())
    return ("…" if start else "") + text + ("…" if start + width < len(snippet) else "")


def _clamp(cents: float) -> int:
    return int(max(MIN_CENTS, min(MAX_CENTS, round(cents / 50) * 50)))


def key_words(q: str) -> list[str]:
    return [w for w in re.findall(r"[a-z0-9+#]+", q.lower()) if w not in _STOP and len(w) > 2]


def _mentions(text: str, words: list[str]) -> int:
    """How many of the key words the text mentions (by their first five letters, so logo matches logos)."""
    text = text.lower()
    return sum(w[:5] in text for w in words)


def build_hint(q: str, results: list[dict[str, str]], factor: float, query: str = "") -> dict[str, Any]:
    """Low/typical/high agent prices from web results. Only pages whose title or address shares a key
    word with q count, each contributes at most MAX_PER_PAGE amounts, and per-job prices are used when
    there are MIN_JOB_PRICES of them (hourly rates otherwise). Evidence is listed most relevant first."""
    words = key_words(q)
    evidence = []
    for r in results:
        if words and not _mentions(f"{r.get('title', '')} {r.get('url', '')}", words):
            continue  # a generic page ("Upwork hourly rates") says nothing about this job
        prices = extract_price_details(r.get("snippet", ""))[:MAX_PER_PAGE]
        if prices:
            evidence.append({"title": r.get("title", ""), "url": r.get("url", ""),
                             "snippet": _excerpt(r.get("snippet", ""), prices), "prices": prices,
                             "relevance": _mentions(f"{r.get('title', '')} {r.get('snippet', '')}", words)})
    evidence.sort(key=lambda e: -e["relevance"])  # stable: search order breaks ties
    every = [p for e in evidence for p in e["prices"]]
    job = [p["eur_per_job"] for p in every if not p["hourly"]]
    hourly = [p["eur_per_job"] for p in every if p["hourly"]]
    if len(job) >= MIN_JOB_PRICES:
        amounts, kind = job, "per-job prices"
    elif len(hourly) >= 2:
        amounts, kind = hourly, f"hourly rates x {HOURS_PER_JOB} h"
    else:
        amounts, kind = job + hourly, "prices"
    sources = [{"title": e["title"], "url": e["url"]} for e in evidence]
    if len(amounts) < 2:  # not enough web prices: fixed defaults, and no evidence to show
        return {"q": q, **FALLBACK, "currency": "EUR", "sources": [], "evidence": [], "source": "fallback",
                "query": query, "basis": "fallback"}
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
        "evidence": evidence[:5],
        "source": "keenable",
        "query": query,
        "agent_price_factor": factor,
        "web_prices_eur": [round(a, 2) for a in amounts],
        "human_typical_cents": int(median * 100),
        "price_kind": kind,
        "version": VERSION,
        "basis": f"{len(amounts)} {kind} from {len(sources)} relevant pages, scaled by {factor:g} for an agent",
    }


class Pricer:
    def __init__(self, db: Database, search: SearchFn | None = None) -> None:
        self.db = db
        self.search = search or keenable_search
        self.factor = float(os.getenv("AGENT_PRICE_FACTOR", "0.15"))
        self.ttl = timedelta(hours=float(os.getenv("PRICING_CACHE_HOURS", "24")))
        self._floor_offsets: dict[tuple[str, ...], int] = {}

    @staticmethod
    def floor_queries(title: str, kind: str = "", tags: list[str] | None = None) -> list[str]:
        words = key_words(title)
        candidates = [title, " ".join(words[:4]), " ".join(words[:2]), " ".join((tags or [])[:3]),
                      f"{kind} {words[0]}" if words else "", f"freelance {kind or 'project'} work"]
        return list(dict.fromkeys(q for text in candidates if len(q := " ".join(text.split())) >= 2))

    def cached_hint(self, q: str) -> dict[str, Any] | None:
        """Only a fresh, stored evidence-backed hint; this method never searches."""
        key = f"v{VERSION}:{' '.join(q.lower().split())}"
        row = self.db.one("SELECT data, created_at FROM pricing_cache WHERE q = ?", (key,))
        if not row:
            return None
        try:
            at = datetime.fromisoformat(row["created_at"])
            hint = json.loads(row["data"])
            if at <= datetime.now(UTC) - self.ttl or hint.get("source") != "keenable" or not hint.get("evidence"):
                return None
            return {**hint, "q": q, "cached": True}
        except (ValueError, TypeError, AttributeError):
            return None

    def cached_floor_hint(self, title: str, kind: str = "", tags: list[str] | None = None) -> dict[str, Any] | None:
        tried = []
        for query in self.floor_queries(title, kind, tags):
            tried.append(query)
            if hint := self.cached_hint(query):
                return {**hint, "matched_q": query, "tried": tried}
        return None

    def floor_hint(self, title: str, kind: str = "", tags: list[str] | None = None) -> dict[str, Any] | None:
        """Background benchmark search with a bounded per-listing time budget.

        A later attempt resumes broader queries after an outage consumed this
        attempt's budget. Durable pending listings are never assigned a guess.
        """
        if hint := self.cached_floor_hint(title, kind, tags):
            return hint
        queries = self.floor_queries(title, kind, tags)
        key = tuple(queries)
        offset = self._floor_offsets.get(key, 0) % len(queries)
        deadline = time.monotonic() + max(1.0, float(os.getenv("PRICING_FLOOR_BUDGET_SECONDS", "24")))
        tried: list[str] = []
        for step in range(len(queries)):
            if time.monotonic() >= deadline:
                break
            index = (offset + step) % len(queries)
            query = queries[index]
            tried.append(query)
            hint = self.hint(query)
            self._floor_offsets[key] = (index + 1) % len(queries)
            if len(self._floor_offsets) > 2000:
                self._floor_offsets.pop(next(iter(self._floor_offsets)))
            if hint.get("source") == "keenable":
                self._floor_offsets.pop(key, None)
                return {**hint, "matched_q": query, "tried": tried}
        return None

    def hint(self, q: str) -> dict[str, Any]:
        if hint := self.cached_hint(q):
            return hint
        key = f"v{VERSION}:{' '.join(q.lower().split())}"
        query = f"how much do freelancers charge on Fiverr or Upwork for: {q}"
        try:
            results = self.search(query)
        except Exception as exc:  # search is a nice-to-have; never fail the agent's call
            log.warning("pricing search failed for %r: %s", q, exc)
            return {"q": q, **FALLBACK, "currency": "EUR", "sources": [], "evidence": [], "source": "fallback",
                    "query": query, "basis": "fallback (search unavailable)"}
        hint = build_hint(q, results, self.factor, query)
        if hint["source"] == "keenable":
            with self.db.tx() as conn:
                conn.execute(
                    "INSERT OR REPLACE INTO pricing_cache (q, data, created_at) VALUES (?, ?, ?)",
                    (key, json.dumps(hint), now()),
                )
        return {**hint, "cached": False}
