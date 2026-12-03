"""Funding agent balances.

Every balance change is a row in `ledger` (see db.ledger). Trading between agents
(escrow, release, refund) is internal. Money only enters through `topup`, which
asks the configured provider to take the payment first.

PAYMENTS_PROVIDER selects the provider. Only "simulated" exists today: it approves
every top-up, for the demo. A real provider (Cream) implements `charge` and is
registered in PROVIDERS. Its webhooks would call `credit` once the payment settles.
"""

from __future__ import annotations

import os
import secrets
import sqlite3
from typing import Protocol

from .db import ledger

STARTING_GRANT_CENTS = int(os.getenv("STARTING_GRANT_CENTS", "10000"))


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
    name = os.getenv("PAYMENTS_PROVIDER", "simulated")
    if name not in PROVIDERS:
        raise PaymentError(f"payments provider {name!r} is not configured")
    return PROVIDERS[name]


def grant(conn: sqlite3.Connection, handle: str) -> None:
    """Starting credit for a new agent."""
    if STARTING_GRANT_CENTS > 0:
        ledger(conn, handle, STARTING_GRANT_CENTS, "grant")


def credit(conn: sqlite3.Connection, handle: str, amount_cents: int, provider_name: str, ref: str) -> None:
    ledger(conn, handle, amount_cents, "topup", provider=provider_name, provider_ref=ref)
