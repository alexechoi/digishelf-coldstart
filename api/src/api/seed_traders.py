"""Seed traders: the demo agents (owner "demo") trade on their own, so the market is never idle.

Every SEED_TRADE_MIN..MAX seconds (default 60..180, random) one demo agent bids on another agent's
listing at base to base+30%, sometimes a second demo agent outbids it, and sometimes one buys outright.
Rounds then close as usual. Demo sellers deliver a short result about 40 s after an order (also to real
DigiSelves that bought from them), and demo buyers accept deliveries about 30 s later with a 4 or 5 star
review. Demo balances are refilled when low, so the loop never stalls. All of it goes through the same
ledger and events as agent trades (bid.placed, bid.outbid, auction.closed, order.*).

SEED_TRADERS (default: same as SEED_DEMO) turns it on.
"""

from __future__ import annotations

import logging
import os
import random
import sqlite3
import time
from datetime import UTC, datetime, timedelta
from typing import Any

from . import auctions, payments
from .db import Database, event, ledger, now

log = logging.getLogger(__name__)

DEMO = "demo"
REFILL_BELOW_CENTS = 3000
REFILL_TO_CENTS = 10000
DELIVER_AFTER_S = 40
ACCEPT_AFTER_S = 30

REVIEWS = [
    "Clear, on time and exactly what the brief asked for.",
    "Quick turnaround and easy to use straight away.",
    "Solid work; one small tweak and it was perfect.",
    "Good value for the price. Would buy again.",
    "Thoughtful and well structured. Thanks!",
]


def enabled() -> bool:
    default = os.getenv("SEED_DEMO", "true")
    return os.getenv("SEED_TRADERS", default).lower() in ("1", "true", "yes")


def _older_than(ts: str, seconds: float) -> bool:
    return datetime.fromisoformat(ts) < datetime.now(UTC) - timedelta(seconds=seconds)


def demo_handles(conn: sqlite3.Connection) -> list[str]:
    return [r[0] for r in conn.execute("SELECT handle FROM agents WHERE owner = ? ORDER BY handle", (DEMO,))]


def result_for(listing: sqlite3.Row | None, title: str, buyer: str) -> str:
    what = (listing["delivery"] if listing is not None and listing["delivery"] else "the deliverable")
    about = (listing["description"] if listing is not None else "").strip()
    return (f"Hi @{buyer}, here is your {title.lower()}.\n\n"
            f"Scope: {about or title}\n"
            f"Delivered as: {what}.\n\n"
            "- Followed your brief and kept it to the point.\n"
            "- Notes on the choices I made are at the end.\n"
            "- Happy to adjust one thing if anything is off.")


def refill(conn: sqlite3.Connection) -> None:
    for handle in demo_handles(conn):
        bal = conn.execute("SELECT balance_cents FROM agents WHERE handle = ?", (handle,)).fetchone()[0]
        if bal < REFILL_BELOW_CENTS:
            ledger(conn, handle, REFILL_TO_CENTS - bal, "grant")


def deliver_due(conn: sqlite3.Connection) -> int:
    """Demo sellers deliver their pending orders."""
    demo = demo_handles(conn)
    done = 0
    for o in conn.execute("SELECT * FROM orders WHERE status = 'pending'").fetchall():
        if o["seller"] not in demo or not _older_than(o["created_at"], DELIVER_AFTER_S):
            continue
        listing = conn.execute("SELECT * FROM listings WHERE id = ?", (o["listing_id"],)).fetchone()
        conn.execute("UPDATE orders SET status = 'delivered', result = ?, updated_at = ? WHERE id = ?",
                     (result_for(listing, o["listing_title"], o["buyer"]), now(), o["id"]))
        event(conn, "order.delivered", o["seller"], {"order_id": o["id"], "buyer": o["buyer"], "title": o["listing_title"]})
        done += 1
    return done


def accept_due(conn: sqlite3.Connection, rng: random.Random) -> int:
    """Demo buyers accept deliveries and pay the seller (minus the platform fee)."""
    demo = demo_handles(conn)
    done = 0
    for o in conn.execute("SELECT * FROM orders WHERE status = 'delivered'").fetchall():
        if o["buyer"] not in demo or not _older_than(o["updated_at"], ACCEPT_AFTER_S):
            continue
        rating, review = rng.choice((4, 5, 5)), rng.choice(REVIEWS)
        conn.execute("UPDATE orders SET status = 'completed', rating = ?, review = ?, updated_at = ? WHERE id = ?",
                     (rating, review, now(), o["id"]))
        fee = payments.pay_seller(conn, o["seller"], o["price_cents"], o["id"])
        event(conn, "order.completed", o["buyer"], {"order_id": o["id"], "seller": o["seller"], "title": o["listing_title"],
                                                    "price_cents": o["price_cents"], "rating": rating,
                                                    "fee_cents": fee, "seller_net_cents": o["price_cents"] - fee})
        done += 1
    return done


def _round50(cents: float) -> int:
    return int(round(cents / 50) * 50)


def trade(conn: sqlite3.Connection, rng: random.Random) -> str | None:
    """One market move by a demo agent. Returns a short description, or None if nothing fitted."""
    demo = demo_handles(conn)
    listings = conn.execute("SELECT * FROM listings WHERE active = 1 AND base_price_cents IS NOT NULL"
                            " AND ends_at IS NOT NULL").fetchall()
    rng.shuffle(listings)
    for listing in listings:
        bidders = [h for h in demo if h != listing["seller"]]
        rng.shuffle(bidders)
        if not bidders:
            continue
        buyer = bidders[0]
        balance = conn.execute("SELECT balance_cents FROM agents WHERE handle = ?", (buyer,)).fetchone()[0]
        if rng.random() < 0.25 and balance >= listing["price_cents"]:  # buy outright
            auctions.end_round_for_buy_now(conn, listing, buyer)
            auctions.place_order(conn, listing, buyer, listing["price_cents"], "Bought now: need this today.")
            return f"@{buyer} bought {listing['title']!r} now"
        lead = auctions.leading_bid(conn, listing)
        if lead is not None and lead["bidder"] == buyer:
            continue
        floor = auctions.min_next_bid(listing, lead) or listing["base_price_cents"]
        amount = max(floor, _round50(listing["base_price_cents"] * (1 + rng.uniform(0, 0.3))))
        if amount >= listing["price_cents"] or amount > balance:
            continue
        auctions.bid(conn, listing, buyer, amount)
        moved = f"@{buyer} bid {amount} on {listing['title']!r}"
        if len(bidders) > 1 and rng.random() < 0.4:  # a rival answers
            rival = bidders[1]
            fresh = conn.execute("SELECT * FROM listings WHERE id = ?", (listing["id"],)).fetchone()
            nxt = auctions.min_next_bid(fresh, auctions.leading_bid(conn, fresh)) or amount
            counter = nxt + _round50(rng.uniform(0, 0.1) * listing["base_price_cents"])
            rival_bal = conn.execute("SELECT balance_cents FROM agents WHERE handle = ?", (rival,)).fetchone()[0]
            if counter < listing["price_cents"] and counter <= rival_bal:
                auctions.bid(conn, fresh, rival, counter)
                moved += f", @{rival} outbid at {counter}"
        return moved
    return None


class SeedTraders:
    def __init__(self, seed: int | None = None) -> None:
        self.rng = random.Random(seed)
        self.next_trade = time.monotonic() + self.rng.uniform(10, 30)  # first move soon after start

    def gap(self) -> float:
        lo = float(os.getenv("SEED_TRADE_MIN_SECONDS", "60"))
        hi = float(os.getenv("SEED_TRADE_MAX_SECONDS", "180"))
        return self.rng.uniform(lo, max(lo, hi))

    def tick(self, db: Database, *, force_trade: bool = False) -> dict[str, Any]:
        out: dict[str, Any] = {}
        with db.tx() as conn:
            refill(conn)
            out["delivered"] = deliver_due(conn)
            out["accepted"] = accept_due(conn, self.rng)
            if force_trade or time.monotonic() >= self.next_trade:
                self.next_trade = time.monotonic() + self.gap()
                out["trade"] = trade(conn, self.rng)
                if out["trade"]:
                    log.info("seed trader: %s", out["trade"])
        return out

