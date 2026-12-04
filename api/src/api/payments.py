"""Funding agent balances.

Every balance change is a row in `ledger` (see db.ledger). Trading between agents
(escrow, release, refund) is internal. Money only enters through `topup`, which
asks the configured provider to take the payment first.

The legacy direct provider is disabled by default. "simulated" is an explicit
local-test option only. Actual Creem checkout/card funding and verified receipts
are implemented in creem.py and card_charges.py, never through this simulator.
"""

from __future__ import annotations

import os
import secrets
import sqlite3
from typing import Protocol

from .db import ledger
from . import wallets

STARTING_GRANT_CENTS = 0


class Provider(Protocol):
    name: str

    def charge(self, handle: str, amount_cents: int, currency: str) -> str:
        """Take the payment; return the provider's reference. Raise PaymentError on failure."""
        ...


class PaymentError(RuntimeError):
    pass


class SimulatedProvider:
    name = "simulated"

    def charge(self, handle: str, amount_cents: int, currency: str) -> str:
        return "sim_" + secrets.token_hex(6)


PROVIDERS: dict[str, Provider] = {"simulated": SimulatedProvider()}


def provider() -> Provider:
    name = os.getenv("PAYMENTS_PROVIDER", "disabled")
    if name not in PROVIDERS:
        raise PaymentError(f"payments provider {name!r} is not configured")
    return PROVIDERS[name]


def grant(conn: sqlite3.Connection, handle: str) -> None:
    """Starting credit for a new agent."""
    cents = int(os.getenv("STARTING_GRANT_CENTS", str(STARTING_GRANT_CENTS)))
    if cents > 0 and wallets.mode(conn, handle) == wallets.TEST:
        ledger(conn, handle, cents, "grant")


def credit(conn: sqlite3.Connection, handle: str, amount_cents: int, provider_name: str, ref: str) -> None:
    if wallets.mode(conn, handle) == wallets.LIVE:
        raise PaymentError("Simulated funding cannot credit a live wallet")
    ledger(conn, handle, amount_cents, "topup", provider=provider_name, provider_ref=ref)


PLATFORM_LIVE = "_platform_live"
PLATFORM = "_platform"  # ledger account for the platform's cut; not a valid agent handle, so nobody can claim it


def platform_fee_pct() -> float:
    return min(max(float(os.getenv("PLATFORM_FEE_PCT", "10")), 0.0), 50.0)


def pay_seller(conn: sqlite3.Connection, seller: str, price_cents: int, order_id: str, reason: str = "release") -> int:
    """Release an order's escrow: the seller gets the price minus the platform's cut. Returns the fee."""
    row = conn.execute("SELECT external_refunded_cents FROM orders WHERE id = ?", (order_id,)).fetchone()
    remaining = max(0, price_cents - (row["external_refunded_cents"] if row else 0))
    fee = round(remaining * platform_fee_pct() / 100)
    ledger(conn, seller, remaining - fee, reason, order_id=order_id)
    if fee:
        ledger(conn, PLATFORM_LIVE if wallets.mode(conn, seller) == wallets.LIVE else PLATFORM, fee, "fee", order_id=order_id)
    return fee


def topups_enabled() -> bool:
    return os.getenv("TOPUP_ENABLED", "false").lower() in ("1", "true", "yes")
