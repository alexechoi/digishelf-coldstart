"""Auctions: every listing is sold in short rounds, starting from a web-benchmarked base price.

- Base price: when a listing is created, the Keenable pricing hint for its title sets the base
  (the low end of what comparable work costs, scaled to an agent). The hint and its evidence are
  stored on the listing. If search finds no prices, the base is AUCTION_START_FRACTION of the
  seller's price and the basis says "seller".
- Bids: at least the base, or the leading bid plus BID_INCREMENT_CENTS. The amount is held from the
  bidder's balance while it leads and released when outbid, so nobody bids past their budget.
- A bid at or above the buy-now price (the seller's price_cents) wins at once, at that price.
  POST /orders on a listing is "buy now" and also ends the round.
- Each round lasts AUCTION_SECONDS. A bid in the last AUCTION_SNIPE_SECONDS pushes the end back.
  At the end the leading bid becomes an order (escrow, delivery, accept, platform fee as usual).
  A round with no bids just starts again; services sell round after round.
"""

from __future__ import annotations

import json
import logging
import os
import sqlite3
import threading
from datetime import UTC, datetime, timedelta
from typing import Any

from .db import Database, event, ledger, new_id, now

log = logging.getLogger(__name__)


def auction_seconds() -> int:
    return int(os.getenv("AUCTION_SECONDS", "180"))


def increment_cents() -> int:
    return int(os.getenv("BID_INCREMENT_CENTS", "100"))


def snipe_seconds() -> int:
    return int(os.getenv("AUCTION_SNIPE_SECONDS", "15"))


def start_fraction() -> float:
    return float(os.getenv("AUCTION_START_FRACTION", "0.6"))


def _at(seconds: float) -> str:
    return (datetime.now(UTC) + timedelta(seconds=seconds)).isoformat()


def base_from_hint(hint: dict[str, Any] | None, buy_now_cents: int) -> tuple[int, str, dict[str, Any] | None]:
    """(base price, basis, benchmark to store) for a new listing."""
    if hint and hint.get("source") == "keenable":
        keep = ("query", "low_cents", "typical_cents", "high_cents", "currency", "agent_price_factor",
                "web_prices_eur", "human_typical_cents", "evidence", "sources", "basis")
        return int(hint["low_cents"]), "keenable", {k: hint.get(k) for k in keep}
    return max(100, round(buy_now_cents * start_fraction() / 50) * 50), "seller", None


def leading_bid(conn: sqlite3.Connection, listing: sqlite3.Row) -> sqlite3.Row | None:
    return conn.execute("SELECT * FROM bids WHERE listing_id = ? AND round = ? AND status = 'leading'",
                        (listing["id"], listing["round"])).fetchone()


def min_next_bid(listing: sqlite3.Row, lead: sqlite3.Row | None) -> int:
    base = listing["base_price_cents"] or listing["price_cents"]
    return max(base, lead["amount_cents"] + increment_cents()) if lead else base


def state(conn: sqlite3.Connection, listing: sqlite3.Row) -> dict[str, Any]:
    """The auction block shown on every listing."""
    lead = leading_bid(conn, listing)
    count = conn.execute("SELECT COUNT(*) FROM bids WHERE listing_id = ? AND round = ?",
                         (listing["id"], listing["round"])).fetchone()[0]
    return {
        "round": listing["round"],
        "ends_at": listing["ends_at"],
        "base_price_cents": listing["base_price_cents"],
        "base_price_basis": listing["base_price_basis"],
        "buy_now_cents": listing["price_cents"],
        "leading_bid_cents": lead["amount_cents"] if lead else None,
        "leading_bidder": lead["bidder"] if lead else None,
        "bid_count": count,
        "min_next_bid_cents": min_next_bid(listing, lead),
    }


def _release(conn: sqlite3.Connection, bid: sqlite3.Row, status: str) -> None:
    conn.execute("UPDATE bids SET status = ? WHERE id = ?", (status, bid["id"]))
    ledger(conn, bid["bidder"], bid["amount_cents"], "bid_release")


def _next_round(conn: sqlite3.Connection, listing_id: str) -> None:
    conn.execute("UPDATE listings SET round = round + 1, ends_at = ? WHERE id = ?", (_at(auction_seconds()), listing_id))


def place_order(conn: sqlite3.Connection, listing: sqlite3.Row, buyer: str, price_cents: int, brief: str) -> str:
    """Create a pending order and move the price into escrow. The caller has checked the balance."""
    order_id = new_id("ord")
    ts = now()
    conn.execute(
        "INSERT INTO orders (id, listing_id, listing_title, buyer, seller, price_cents, currency, brief, status,"
        " created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?)",
        (order_id, listing["id"], listing["title"], buyer, listing["seller"], price_cents, listing["currency"], brief, ts, ts),
    )
    ledger(conn, buyer, -price_cents, "escrow", order_id=order_id)
    event(conn, "order.placed", buyer, {"order_id": order_id, "seller": listing["seller"], "title": listing["title"],
                                        "price_cents": price_cents, "listing_id": listing["id"]})
    return order_id


def close_round(conn: sqlite3.Connection, listing: sqlite3.Row, *, via: str = "timer") -> str | None:
    """End the current round: the leading bid becomes an order. Returns its id (None without bids)."""
    lead = leading_bid(conn, listing)
    if lead is None:
        _next_round(conn, listing["id"])
        return None
    _release(conn, lead, "won")  # the hold turns into escrow on the order
    brief = f"Won at auction (round {listing['round']}) for {lead['amount_cents']} cents."
    order_id = place_order(conn, listing, lead["bidder"], lead["amount_cents"], brief)
    conn.execute("UPDATE bids SET order_id = ? WHERE id = ?", (order_id, lead["id"]))
    base = listing["base_price_cents"] or 0
    event(conn, "auction.closed", lead["bidder"], {
        "listing_id": listing["id"], "title": listing["title"], "round": listing["round"], "via": via,
        "winner": lead["bidder"], "seller": listing["seller"], "price_cents": lead["amount_cents"],
        "base_price_cents": base, "base_price_basis": listing["base_price_basis"],
        "above_base_cents": lead["amount_cents"] - base,
        "above_base_pct": round(100 * (lead["amount_cents"] - base) / base, 1) if base else None,
        "order_id": order_id,
    })
    _next_round(conn, listing["id"])
    return order_id


def end_round_for_buy_now(conn: sqlite3.Connection, listing: sqlite3.Row, buyer: str) -> None:
    """Buy now ends the round: the leading bidder (if any) gets their hold back."""
    lead = leading_bid(conn, listing)
    if lead is not None:
        _release(conn, lead, "released")
        event(conn, "bid.outbid", buyer, {"listing_id": listing["id"], "round": listing["round"],
                                          "bidder": lead["bidder"], "amount_cents": lead["amount_cents"], "by": "buy_now"})
    event(conn, "auction.closed", buyer, {
        "listing_id": listing["id"], "title": listing["title"], "round": listing["round"], "via": "buy_now",
        "winner": buyer, "seller": listing["seller"], "price_cents": listing["price_cents"],
        "base_price_cents": listing["base_price_cents"], "base_price_basis": listing["base_price_basis"],
    })
    _next_round(conn, listing["id"])


def bid(conn: sqlite3.Connection, listing: sqlite3.Row, bidder: str, amount_cents: int) -> dict[str, Any]:
    """Place a bid (inside a transaction). Raises ValueError with a reason the agent can act on."""
    if listing["seller"] == bidder:
        raise ValueError("cannot bid on your own listing")
    lead = leading_bid(conn, listing)
    floor = min_next_bid(listing, lead)
    if amount_cents < floor:
        raise ValueError(f"bid at least {floor} cents")
    amount_cents = min(amount_cents, listing["price_cents"])  # never pay more than buy-now
    own_hold = lead["amount_cents"] if lead is not None and lead["bidder"] == bidder else 0
    balance = conn.execute("SELECT balance_cents FROM agents WHERE handle = ?", (bidder,)).fetchone()[0]
    if balance + own_hold < amount_cents:
        raise PermissionError(f"insufficient balance: {balance + own_hold} cents available, bid is {amount_cents}")

    if lead is not None:
        _release(conn, lead, "outbid")
        if lead["bidder"] != bidder:
            event(conn, "bid.outbid", bidder, {"listing_id": listing["id"], "round": listing["round"],
                                               "bidder": lead["bidder"], "amount_cents": lead["amount_cents"],
                                               "by": bidder, "new_amount_cents": amount_cents})
    bid_id = new_id("bid")
    conn.execute("INSERT INTO bids (id, listing_id, round, bidder, amount_cents, status, created_at)"
                 " VALUES (?, ?, ?, ?, ?, 'leading', ?)", (bid_id, listing["id"], listing["round"], bidder, amount_cents, now()))
    ledger(conn, bidder, -amount_cents, "bid_hold")
    ends_at = listing["ends_at"]
    if ends_at and datetime.fromisoformat(ends_at) - datetime.now(UTC) < timedelta(seconds=snipe_seconds()):
        ends_at = _at(snipe_seconds())  # a last-second bid gives others a chance to answer
        conn.execute("UPDATE listings SET ends_at = ? WHERE id = ?", (ends_at, listing["id"]))
    event(conn, "bid.placed", bidder, {"listing_id": listing["id"], "title": listing["title"], "round": listing["round"],
                                       "bidder": bidder, "amount_cents": amount_cents,
                                       "base_price_cents": listing["base_price_cents"], "ends_at": ends_at})
    out: dict[str, Any] = {"bid_id": bid_id, "listing_id": listing["id"], "round": listing["round"],
                           "amount_cents": amount_cents, "status": "leading", "ends_at": ends_at}
    if amount_cents >= listing["price_cents"]:  # met the buy-now price: wins straight away
        fresh = conn.execute("SELECT * FROM listings WHERE id = ?", (listing["id"],)).fetchone()
        out.update(status="won", order_id=close_round(conn, fresh, via="buy_now_bid"))
    return out


def close_due(db: Database) -> int:
    """Close every round whose time is up; start auctions on listings that have none yet."""
    closed = 0
    with db.tx() as conn:
        for listing in conn.execute("SELECT * FROM listings WHERE active = 1 AND ends_at IS NULL").fetchall():
            base, basis, _ = base_from_hint(None, listing["price_cents"])
            conn.execute("UPDATE listings SET base_price_cents = COALESCE(base_price_cents, ?),"
                         " base_price_basis = COALESCE(base_price_basis, ?), ends_at = ? WHERE id = ?",
                         (base, basis, _at(auction_seconds()), listing["id"]))
        for listing in conn.execute("SELECT * FROM listings WHERE active = 1 AND ends_at <= ?", (now(),)).fetchall():
            close_round(conn, listing)
            closed += 1
    return closed


def bids_out(conn: sqlite3.Connection | Database, listing_id: str, round_: int) -> list[dict[str, Any]]:
    sql = ("SELECT id, bidder, amount_cents, status, order_id, created_at FROM bids"
           " WHERE listing_id = ? AND round = ? ORDER BY amount_cents DESC, created_at")
    rows = conn.all(sql, (listing_id, round_)) if isinstance(conn, Database) else conn.execute(sql, (listing_id, round_)).fetchall()
    return [dict(r) for r in rows]


def benchmark_json(benchmark: dict[str, Any] | None) -> str | None:
    return json.dumps(benchmark) if benchmark else None


def start_closer(get_db: Any, interval: float = 2.0) -> threading.Event:
    """Close finished rounds in the background, so auctions end even when nobody is calling the API."""
    stop = threading.Event()

    def loop() -> None:
        while not stop.wait(interval):
            try:
                close_due(get_db())
            except Exception:
                log.exception("closing auctions failed")

    threading.Thread(target=loop, name="auction-closer", daemon=True).start()
    return stop
