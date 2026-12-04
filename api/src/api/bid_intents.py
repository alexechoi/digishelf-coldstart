"""Auth-neutral exact bid validation and atomic auction effects.

Callers establish agent/owner authority and hold their receipt transaction.
"""
from datetime import datetime
from fastapi import HTTPException
from . import auctions
from .db import now


def execute_exact_bid(conn, handle: str, listing_id: str, amount_cents: int, auction_round: int) -> dict:
    listing = conn.execute("SELECT * FROM listings WHERE id=?", (listing_id,)).fetchone()
    if listing is None:
        raise HTTPException(404, "Listing not found.")
    state = auctions.state(conn, listing)
    def conflict(code, message):
        raise HTTPException(409, {"code": code, "error": message, "auction": state})
    if not listing["active"]:
        conflict("listing_closed", "This listing is no longer active.")
    if listing["round"] != auction_round:
        conflict("round_changed", "The auction moved to another round. Review it before bidding.")
    if listing["base_price_cents"] is None:
        conflict("pricing_pending", "Bidding opens after pricing.")
    if not listing["ends_at"] or datetime.fromisoformat(listing["ends_at"]) <= datetime.fromisoformat(now()):
        conflict("round_ended", "This round has ended. Wait for the next round and review it.")
    if amount_cents > listing["price_cents"]:
        conflict("above_buy_now", "This bid exceeds the buy-now price. Enter that price or less.")
    if amount_cents < state["min_next_bid_cents"]:
        conflict("minimum_changed", "The minimum bid changed. Review it before bidding.")
    try:
        bid = auctions.bid(conn, listing, handle, amount_cents)
    except PermissionError as error:
        raise HTTPException(402, {"code": "insufficient_balance", "error": str(error)}) from error
    except (ValueError, LookupError) as error:
        raise HTTPException(400, str(error)) from error
    fresh = conn.execute('SELECT * FROM listings WHERE id=?',(listing_id,)).fetchone()
    return {'bid':bid,'auction':auctions.state(conn,fresh),'currency':'EUR',
            'balance_cents':conn.execute('SELECT balance_cents FROM agents WHERE handle=?',(handle,)).fetchone()[0]}
