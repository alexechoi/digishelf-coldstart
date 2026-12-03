"""Creem (creem.io) sandbox checkouts that fund a DigiSelf's budget. Test mode only, by design.

Flow: POST /topups {handle, amount_cents} creates a Creem checkout for that many euros (one
"DigiSelf budget €N" product per amount, so the payer sees a single price) and returns its checkout_url.
The agent is credited the full amount paid; Creem, as merchant of record, includes VAT in that price. The human pays on Creem.
Creem's webhook (POST /payments/creem/webhook), the success page polling GET /topups/{id},
or the background housekeeping then re-fetch the checkout from Creem with our API key; once Creem
says "completed", the amount is credited to the agent's ledger exactly once (reason "topup",
provider "creem", provider_ref = checkout id).

Re-fetching from Creem is what makes a credit trustworthy, so it works before a webhook secret is
configured. With CREEM_WEBHOOK_SECRET set, webhook signatures (creem-signature, HMAC-SHA256 of the
raw body) are verified too.

Settings: CREEM_API_KEY (required; must be a creem_test_ sandbox key), CREEM_WEBHOOK_SECRET (optional).
"""

from __future__ import annotations

import hashlib
import hmac
import logging
import os
import sqlite3
from datetime import UTC, datetime, timedelta
from typing import Any

import httpx

from .db import Database, event, ledger, new_id, now

log = logging.getLogger(__name__)

PRODUCT_NAME = "DigiSelf budget"
UNIT_CENTS = 100  # top-ups are whole euros
MAX_PENDING = 5  # open checkouts per agent, so nobody can spam checkouts for a handle


class CreemError(RuntimeError):
    pass


def enabled() -> bool:
    return (os.getenv("CREEM_API_KEY") or "").startswith("creem_test_")


BASE_URL = "https://test-api.creem.io/v1"  # the sandbox; live payments are deliberately not supported


class Creem:
    def __init__(self, api_key: str | None = None, http: httpx.Client | None = None):
        key = api_key or os.getenv("CREEM_API_KEY")
        if not key:
            raise CreemError("payments via Creem are off: set CREEM_API_KEY")
        if not key.startswith("creem_test_"):
            raise CreemError("only Creem sandbox keys (creem_test_...) are accepted")
        self.http = http or httpx.Client(base_url=BASE_URL, timeout=20)
        self.http.headers["x-api-key"] = key
        self._products: dict[int, str] = {}

    def _call(self, method: str, path: str, **kwargs: Any) -> dict[str, Any]:
        try:
            resp = self.http.request(method, path, **kwargs)
        except httpx.HTTPError as e:
            raise CreemError(f"Creem {method} {path}: {e}") from e
        if resp.status_code >= 400:
            raise CreemError(f"Creem {method} {path}: {resp.status_code} {resp.text[:300]}")
        return resp.json()

    def product_id(self, amount_cents: int) -> str:
        """The one-time "DigiSelf budget €N" product for this amount: found by name and price, or created once."""
        if amount_cents in self._products:
            return self._products[amount_cents]
        name = f"{PRODUCT_NAME} €{amount_cents // 100}"
        page = 1
        while True:
            found = self._call("GET", "/products/search", params={"page_number": page, "page_size": 100})
            items = found.get("items") or []
            for item in items:
                if item.get("name") == name and item.get("price") == amount_cents and item.get("status") == "active":
                    self._products[amount_cents] = item["id"]
                    return item["id"]
            if len(items) < 100 or page >= 20:
                break
            page += 1
        made = self._call("POST", "/products", json={
            "name": name, "description": "Credit for your DigiSelf's budget on DigiShelf",
            "price": amount_cents, "currency": "EUR", "billing_type": "onetime"})
        self._products[amount_cents] = made["id"]
        return made["id"]

    def create_checkout(self, request_id: str, amount_cents: int, metadata: dict[str, str], success_url: str | None) -> dict[str, Any]:
        body: dict[str, Any] = {"product_id": self.product_id(amount_cents), "units": 1, "request_id": request_id,
                                "metadata": metadata}
        if success_url:
            body["success_url"] = success_url
        return self._call("POST", "/checkouts", json=body)

    def get_checkout(self, checkout_id: str) -> dict[str, Any]:
        return self._call("GET", "/checkouts", params={"checkout_id": checkout_id})


_client: Creem | None = None


def client() -> Creem:
    global _client
    if _client is None:
        _client = Creem()
    return _client


def set_client(c: Creem | None) -> None:
    global _client
    _client = c


def verify_signature(raw: bytes, signature: str | None) -> bool:
    """True when no secret is configured (we re-fetch from Creem anyway) or the signature matches."""
    secret = os.getenv("CREEM_WEBHOOK_SECRET")
    if not secret:
        return True
    expected = hmac.new(secret.encode(), raw, hashlib.sha256).hexdigest()
    return bool(signature) and hmac.compare_digest(expected, signature or "")


def start_checkout(db: Database, handle: str, amount_cents: int, success_url: str | None) -> dict[str, Any]:
    if amount_cents % UNIT_CENTS:
        raise ValueError(f"amount_cents must be whole euros (a multiple of {UNIT_CENTS})")
    if db.one("SELECT 1 FROM agents WHERE handle = ?", (handle,)) is None:
        raise LookupError("no such agent")
    pending = db.one("SELECT COUNT(*) AS n FROM checkouts WHERE handle = ? AND status IN ('pending', 'processing')"
                     " AND created_at > ?", (handle, _ago(minutes=30)))["n"]
    if pending >= MAX_PENDING:
        raise OverflowError(f"@{handle} already has {pending} unpaid checkouts; pay or wait 30 minutes")
    request_id = new_id("pay")
    if success_url:  # the return page learns which top-up to poll (Creem adds its own checkout_id too)
        success_url += ("&" if "?" in success_url else "?") + f"topup_id={request_id}"
    checkout = client().create_checkout(request_id, amount_cents,
                                        {"handle": handle, "amount_cents": str(amount_cents), "purpose": "budget"}, success_url)
    with db.tx() as conn:
        conn.execute("INSERT INTO checkouts (id, request_id, handle, amount_cents, status, checkout_url, created_at)"
                     " VALUES (?, ?, ?, ?, 'pending', ?, ?)",
                     (checkout["id"], request_id, handle, amount_cents, checkout.get("checkout_url"), now()))
        event(conn, "payment.checkout_created", handle, {"checkout_id": checkout["id"], "amount_cents": amount_cents,
                                                         "provider": "creem", "mode": checkout.get("mode")})
    return {"checkout_id": checkout["id"], "request_id": request_id, "checkout_url": checkout.get("checkout_url"),
            "handle": handle, "amount_cents": amount_cents, "status": "pending", "mode": checkout.get("mode")}


def _ago(minutes: int) -> str:
    return (datetime.now(UTC) - timedelta(minutes=minutes)).isoformat()


def _credit(conn: sqlite3.Connection, row: sqlite3.Row, creem_status: str) -> None:
    conn.execute("UPDATE checkouts SET status = 'credited', credited_at = ? WHERE id = ? AND status != 'credited'",
                 (now(), row["id"]))
    if conn.execute("SELECT changes()").fetchone()[0] != 1:
        return  # credited already (webhook and polling raced): credit exactly once
    ledger(conn, row["handle"], row["amount_cents"], "topup", provider="creem", provider_ref=row["id"])
    event(conn, "payment.completed", row["handle"], {"checkout_id": row["id"], "amount_cents": row["amount_cents"],
                                                     "provider": "creem", "creem_status": creem_status})


def refresh(db: Database, checkout_id: str) -> dict[str, Any]:
    """Ask Creem for the checkout's status; credit the agent if it is newly completed."""
    row = db.one("SELECT * FROM checkouts WHERE id = ? OR request_id = ?", (checkout_id, checkout_id))
    if row is None:
        raise LookupError("no such checkout")
    checkout_id = row["id"]
    if row["status"] in ("pending", "processing"):
        status = str(client().get_checkout(checkout_id).get("status") or "pending")
        with db.tx() as conn:
            if status == "completed":
                _credit(conn, row, status)
            elif status != row["status"]:
                conn.execute("UPDATE checkouts SET status = ? WHERE id = ? AND status != 'credited'", (status, checkout_id))
    return checkout_out(db.one("SELECT * FROM checkouts WHERE id = ?", (checkout_id,)))


def refresh_pending(db: Database, max_age_minutes: int = 120) -> int:
    """Housekeeping: poll recent pending checkouts, so credits land even without a webhook."""
    if not enabled():
        return 0
    rows = db.all("SELECT id FROM checkouts WHERE status IN ('pending', 'processing')"
                  " AND created_at > ? ORDER BY created_at", (_ago(max_age_minutes),))
    done = 0
    for r in rows:
        try:
            done += refresh(db, r["id"])["status"] == "credited"
        except CreemError as e:
            log.warning("creem refresh %s: %s", r["id"], e)
    return done


def checkout_out(row: sqlite3.Row) -> dict[str, Any]:
    return {"checkout_id": row["id"], "request_id": row["request_id"], "handle": row["handle"], "amount_cents": row["amount_cents"],
            "status": row["status"], "checkout_url": row["checkout_url"], "created_at": row["created_at"],
            "credited_at": row["credited_at"]}
