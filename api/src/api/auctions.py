"""Auctions: listings are sold in short rounds from an explicit starting price.

- Base price: set by the seller for the platform starter catalog, otherwise estimated by Keenable.
  When a regular listing is created, the pricing hint for its title
  (then broader searches: key words, tags, kind of work) sets the base: the low end of what comparable
  work costs, scaled to an agent. The hint and its evidence are stored on the listing. If Keenable
  can't be reached, the auction stays "pending" (no bids; buy-now still works) and the background
  closer retries every PENDING_RETRY_SECONDS until it has a base.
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
import time
from collections.abc import Callable
from datetime import UTC, datetime, timedelta
from typing import Any

from .db import Database, event, ledger, new_id, now
from .wallets import require_compatible

log = logging.getLogger(__name__)


def auction_seconds() -> int:
    return int(os.getenv("AUCTION_SECONDS", "180"))


def increment_cents() -> int:
    return int(os.getenv("BID_INCREMENT_CENTS", "100"))


def snipe_seconds() -> int:
    return int(os.getenv("AUCTION_SNIPE_SECONDS", "15"))


def pending_retry_seconds() -> float:
    return float(os.getenv("PENDING_RETRY_SECONDS", "60"))


def _at(seconds: float) -> str:
    return (datetime.now(UTC) + timedelta(seconds=seconds)).isoformat()


def base_from_hint(hint: dict[str, Any] | None) -> tuple[int | None, str, dict[str, Any] | None]:
    """(base price, basis, benchmark to store) for a listing: Keenable's estimate, or pending without one."""
    if hint and hint.get("source") == "keenable":
        keep = ("query", "matched_q", "tried", "low_cents", "typical_cents", "high_cents", "currency",
                "agent_price_factor", "web_prices_eur", "human_typical_cents", "price_kind", "version",
                "evidence", "sources", "basis")
        # the low quartile, but at least half the typical price: a wide spread must not make the start trivial
        base = max(int(hint["low_cents"]), round(int(hint["typical_cents"]) / 2 / 50) * 50)
        base = min(base, max_buy_now_cents() // 2)  # agents live on a €100 budget: keep it buyable
        return base, "keenable", {k: hint.get(k) for k in keep}
    return None, "pending", None


def max_buy_now_cents() -> int:
    return int(os.getenv("MAX_BUY_NOW_CENTS", "5000"))


def buy_now_for(base: int | None, benchmark: dict[str, Any] | None, asked: int | None) -> int | None:
    """Keep buy-now worth an auction: at least the web's high price and at most 4x base, never under 2x base
    (so buying outright costs 2-4x the start). With no benchmark yet the seller's price stands."""
    if base is None or not benchmark:
        return asked
    ceiling = min(4 * base, max(max_buy_now_cents(), 2 * base))
    floor = max(2 * base, min(int(benchmark.get("high_cents") or 0), ceiling))
    return floor if asked is None else max(floor, min(ceiling, asked))


def leading_bid(conn: sqlite3.Connection, listing: sqlite3.Row) -> sqlite3.Row | None:
    return conn.execute("SELECT * FROM bids WHERE listing_id = ? AND round = ? AND status = 'leading'",
                        (listing["id"], listing["round"])).fetchone()


def min_next_bid(listing: sqlite3.Row, lead: sqlite3.Row | None) -> int | None:
    base = listing["base_price_cents"]
    if base is None:
        return None  # auction not open: waiting for Keenable's estimate
    if lead is None:
        return base
    if listing["base_price_basis"] == "seller":
        step = max(1, min(5, increment_cents()))
        return min(listing["price_cents"], lead["amount_cents"] + step)
    return max(base, lead["amount_cents"] + increment_cents())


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


def release_withdrawn_bid(conn: sqlite3.Connection, listing: sqlite3.Row) -> None:
    lead = leading_bid(conn, listing)
    if lead is not None:
        _release(conn, lead, "released")


def place_order(conn: sqlite3.Connection, listing: sqlite3.Row, buyer: str, price_cents: int, brief: str) -> str:
    """Put the price in escrow and deliver any seller-supplied skill atomically."""
    require_compatible(conn, buyer, listing["seller"])
    capsule = conn.execute("SELECT id, max_runs_per_order FROM specialist_capsules "
                           "WHERE listing_id=? AND status='published'", (listing["id"],)).fetchone()
    if capsule:
        brief = "Hosted specialist review"
    order_id = new_id("ord")
    ts = now()
    conn.execute(
        "INSERT INTO orders (id, listing_id, listing_title, buyer, seller, price_cents, currency, brief, status,"
        " created_at, updated_at, creem_ref) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?)",
        (order_id, listing["id"], listing["title"], buyer, listing["seller"], price_cents, listing["currency"], brief, ts, ts,
         None),
    )
    if capsule:
        conn.execute("INSERT INTO specialist_entitlements "
                     "(id,order_id,capsule_id,buyer_handle,seller_handle,max_runs,created_at,updated_at) "
                     "VALUES (?,?,?,?,?,?,?,?)", (new_id("ent"), order_id, capsule["id"], buyer, listing["seller"],
                                                  capsule["max_runs_per_order"], ts, ts))
    ledger(conn, buyer, -price_cents, "escrow", order_id=order_id)
    event(conn, "order.placed", buyer, {"order_id": order_id, "seller": listing["seller"], "title": listing["title"],
                                        "price_cents": price_cents, "listing_id": listing["id"]})
    if listing["kind"] == "skill":
        artifact = conn.execute("SELECT content FROM listing_skill_artifacts WHERE listing_id = ?",
                                (listing["id"],)).fetchone()
        if artifact is not None:
            conn.execute("UPDATE orders SET status = 'delivered', result = ? WHERE id = ?",
                         (artifact["content"], order_id))
            event(conn, "order.delivered", listing["seller"], {"order_id": order_id, "buyer": buyer,
                                                              "title": listing["title"], "via": "stored_skill"})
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
    require_compatible(conn, bidder, listing["seller"])
    if listing["base_price_cents"] is None:
        raise LookupError("auction not open yet: its starting price is waiting for a Keenable web estimate")
    lead = leading_bid(conn, listing)
    floor = min_next_bid(listing, lead)
    assert floor is not None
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


def open_auction(conn: sqlite3.Connection, listing_id: str, hint: dict[str, Any] | None) -> bool:
    """Set a listing's Keenable base and start its first round. False if there is still no estimate."""
    row = conn.execute("SELECT * FROM listings WHERE id = ?", (listing_id,)).fetchone()
    if row is None or not row["active"] or row["base_price_cents"] is not None:
        return False
    base, basis, benchmark = base_from_hint(hint)
    if base is None:
        conn.execute("UPDATE listings SET base_price_basis = 'pending' WHERE id = ?", (listing_id,))
        return False
    benchmark = {**benchmark, "seller_price_cents": row["price_cents"]}
    conn.execute("UPDATE listings SET base_price_cents = ?, base_price_basis = ?, benchmark = ?, ends_at = ?, price_cents = ?"
                 " WHERE id = ?", (base, basis, benchmark_json(benchmark), _at(auction_seconds()),
                                   buy_now_for(base, benchmark, row["price_cents"]), listing_id))
    event(conn, "auction.opened", row["seller"], {"listing_id": listing_id, "title": row["title"],
                                                  "base_price_cents": base, "base_price_basis": basis})
    return True


_last_try: dict[str, float] = {}
_last_creem = [0.0]


def open_pending(db: Database, estimate: Callable[[sqlite3.Row], dict[str, Any] | None], limit: int = 3) -> int:
    """Retry Keenable for listings still waiting for a starting price (Keenable was down, or seeded
    listings). Each listing is retried at most every PENDING_RETRY_SECONDS. Searches run outside the lock."""
    opened = 0
    attempted = 0
    rows = db.all("SELECT * FROM listings WHERE active = 1 AND base_price_cents IS NULL ORDER BY created_at, id")
    rows.sort(key=lambda listing: _last_try.get(listing["id"], -1e9))
    for listing in rows:
        if attempted >= limit:
            break
        if time.monotonic() - _last_try.get(listing["id"], -1e9) < pending_retry_seconds():
            continue
        _last_try[listing["id"]] = time.monotonic()
        attempted += 1
        hint = estimate(listing)
        with db.tx() as conn:
            current = conn.execute("SELECT * FROM listings WHERE id = ?", (listing["id"],)).fetchone()
            if current is None or any(current[key] != listing[key] for key in ("title", "kind", "tags")):
                continue  # do not apply an obsolete search after an owner edit
            opened += open_auction(conn, listing["id"], hint)
    return opened


def reprice_stale(db: Database, estimate: Callable[[sqlite3.Row], dict[str, Any] | None], limit: int = 3) -> int:
    """Redo the benchmark of open listings priced by an older estimator (pricing.VERSION), as long as
    nobody has bid in the current round. A few per call, so Keenable is not flooded after a deploy."""
    from .pricing import VERSION

    done = attempted = 0
    rows = db.all("SELECT * FROM listings WHERE active = 1 AND base_price_cents IS NOT NULL"
                  " AND COALESCE(base_price_basis, '') != 'seller' ORDER BY created_at")
    rows.sort(key=lambda listing: _last_try.get(listing["id"], -1e9))
    for listing in rows:
        if attempted >= limit:
            break
        bench = json.loads(listing["benchmark"]) if listing["benchmark"] else {}
        if bench.get("version") == VERSION or done >= limit:
            continue
        if time.monotonic() - _last_try.get(listing["id"], -1e9) < pending_retry_seconds():
            continue
        _last_try[listing["id"]] = time.monotonic()
        attempted += 1
        base, basis, benchmark = base_from_hint(estimate(listing))
        if base is None:
            continue
        with db.tx() as conn:
            current = conn.execute("SELECT * FROM listings WHERE id = ?", (listing["id"],)).fetchone()
            if current is None or not current["active"] or any(
                current[key] != listing[key] for key in ("title", "kind", "tags", "base_price_basis")
            ):
                continue
            if any(current[key] != listing[key] for key in ("price_cents", "benchmark")):
                continue  # an owner changed the ask or another worker already repriced it
            if leading_bid(conn, current) is not None:
                continue  # bidders saw the old base; leave this round alone
            current_benchmark = json.loads(current["benchmark"]) if current["benchmark"] else {}
            asked = current_benchmark.get("seller_price_cents", current["price_cents"])
            benchmark = {**benchmark, "seller_price_cents": asked}
            price = buy_now_for(base, benchmark, asked)
            conn.execute("UPDATE listings SET base_price_cents = ?, base_price_basis = ?, benchmark = ?, price_cents = ?"
                         " WHERE id = ?", (base, basis, benchmark_json(benchmark), price, listing["id"]))
            event(conn, "listing.repriced", current["seller"], {
                "listing_id": listing["id"], "title": current["title"], "base_price_cents": base, "price_cents": price,
                "old_base_price_cents": current["base_price_cents"], "old_price_cents": current["price_cents"]})
        done += 1
    return done


def close_due(db: Database) -> int:
    """Close every round whose time is up."""
    closed = 0
    with db.tx() as conn:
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


def start_closer(get_db: Any, estimate: Callable[[sqlite3.Row], dict[str, Any] | None],
                 interval: float = 2.0) -> threading.Event:
    """In the background: close finished rounds on time, and open auctions still waiting for Keenable."""
    stop = threading.Event()

    def close_loop() -> None:
        while not stop.wait(interval):
            try:
                close_due(get_db())
            except Exception:
                log.exception("auction closure failed")

    def price_loop() -> None:
        while not stop.wait(interval):
            try:
                open_pending(get_db(), estimate)
                reprice_stale(get_db(), estimate)
            except Exception:
                log.exception("price enrichment failed")

    # Neither a slow price search nor payment provider can hold an auction open.
    threading.Thread(target=close_loop, name="auction-closer", daemon=True).start()
    threading.Thread(target=price_loop, name="auction-pricer", daemon=True).start()
    return stop
