"""Owner-authorized Creem card charges, with durable reservations and provider idempotency.

Limits are explicitly in EUR before tax: Creem's documented charge endpoint adds
customer tax and does not accept a maximum gross-total parameter. Card consent
and store capability are enforced by Creem, in addition to our owner grant.
"""
from __future__ import annotations

import hashlib
import json
import os
import re
import sqlite3
from datetime import UTC, datetime, timedelta
from typing import Any

from . import creem
from .db import Database, event, new_id, now

TAX_NOTICE = "Creem adds tax to each saved-card charge. Limits below apply before tax."


def enabled() -> bool:
    return creem.enabled() and os.getenv("CREEM_CARD_CHARGES_ENABLED", "false").lower() in ("true", "1", "yes")


def require_enabled() -> None:
    if not enabled():
        raise creem.CreemError("Saved-card payments are off. The operator must enable Creem card-on-file charges for this store first")


def authorization_out(row: sqlite3.Row) -> dict[str, Any]:
    fields = ("id", "handle", "state", "max_charge_cents", "total_limit_cents", "spent_cents", "reserved_cents", "currency", "expires_at", "created_at")
    result = {field: row[field] for field in fields}
    if result["state"] == "active" and result["expires_at"] <= now():
        result["state"] = "expired"
    return {**result, "cap_basis": "subtotal_before_tax", "tax_notice": TAX_NOTICE}


def owned_agent(db: Database, handle: str, owner: str) -> None:
    if not db.one("SELECT 1 FROM agents WHERE handle = ? AND owner = ?", (handle, owner)):
        raise LookupError("no agent owned by this account")


def authorize(db: Database, owner: str, handle: str, checkout_id: str,
              max_charge_cents: int, total_limit_cents: int, expires_in_hours: int) -> dict[str, Any]:
    require_enabled()
    owned_agent(db, handle, owner)
    row = db.one("SELECT * FROM checkouts WHERE id = ? AND handle = ? AND owner_id = ? AND save_card = 1", (checkout_id, handle, owner))
    if row is None:
        raise LookupError("Complete a payment setup checkout from this account first")
    creem.refresh(db, checkout_id)
    row = db.one("SELECT * FROM checkouts WHERE id = ?", (checkout_id,))
    if row["status"] != "credited" or not row["verified_at"] or not row["customer_id"]:
        raise ValueError("The payment setup checkout has not been verified as paid")
    product = creem.client().get_product(row["product_id"])
    creem.Creem._require_saved_card_product(product, row["product_id"])
    with db.tx() as conn:
        conn.execute("UPDATE card_authorizations SET state = 'expired' WHERE handle = ? AND state = 'active' AND expires_at <= ?", (handle, now()))
        previous = conn.execute("SELECT * FROM card_authorizations WHERE handle = ? AND state = 'active'", (handle,)).fetchone()
        if previous:
            if (previous["setup_checkout_id"] == checkout_id and previous["max_charge_cents"] == max_charge_cents
                    and previous["total_limit_cents"] == total_limit_cents):
                return authorization_out(previous)
            raise creem.PaymentConflict("Revoke the existing authorization before changing its limits")
        aid = new_id("auth")
        conn.execute("INSERT INTO card_authorizations (id,handle,owner_id,setup_checkout_id,customer_id,product_id,"
                     "max_charge_cents,total_limit_cents,expires_at,created_at) VALUES (?,?,?,?,?,?,?,?,?,?)",
                     (aid, handle, owner, checkout_id, row["customer_id"], row["product_id"], max_charge_cents,
                      total_limit_cents, (datetime.now(UTC) + timedelta(hours=expires_in_hours)).isoformat(), now()))
        event(conn, "payment.authorized", handle, {"authorization_id": aid, "max_charge_cents": max_charge_cents,
              "total_limit_cents": total_limit_cents, "currency": "EUR", "cap_basis": "subtotal_before_tax"})
        return authorization_out(conn.execute("SELECT * FROM card_authorizations WHERE id = ?", (aid,)).fetchone())


def revoke(db: Database, owner: str, authorization_id: str) -> dict[str, Any]:
    with db.tx() as conn:
        row = conn.execute("SELECT * FROM card_authorizations WHERE id = ? AND owner_id = ?", (authorization_id, owner)).fetchone()
        if row is None:
            raise LookupError("no such authorization")
        conn.execute("UPDATE card_authorizations SET state = 'revoked' WHERE id = ?", (authorization_id,))
        event(conn, "payment.authorization_revoked", row["handle"], {"authorization_id": authorization_id})
        return authorization_out(conn.execute("SELECT * FROM card_authorizations WHERE id = ?", (authorization_id,)).fetchone())


def revoke_customer(db: Database, customer_id: str) -> int:
    """Called only after a valid signed provider consent-revocation event."""
    with db.tx() as conn:
        rows = conn.execute("SELECT id,handle FROM card_authorizations WHERE customer_id=? AND state='active'", (customer_id,)).fetchall()
        conn.execute("UPDATE card_authorizations SET state='revoked' WHERE customer_id=? AND state='active'", (customer_id,))
        for row in rows:
            event(conn, "payment.authorization_revoked", row["handle"], {"authorization_id": row["id"], "reason": "provider_consent_revoked"})
        return len(rows)


def _charge_id(handle: str, request_id: str) -> str:
    if not re.fullmatch(r"[A-Za-z0-9_-]{8,100}", request_id):
        raise ValueError("request_id must contain 8–100 letters, digits, underscores or hyphens")
    return "chg_" + hashlib.sha256(f"{handle}:{request_id}".encode()).hexdigest()[:32]


def charge_out(db: Database, row: sqlite3.Row) -> dict[str, Any]:
    payment = db.one("SELECT * FROM checkouts WHERE id = ?", (row["checkout_id"],)) if row["checkout_id"] else None
    return {"request_id": row["id"], "authorization_id": row["authorization_id"], "state": row["state"],
            "amount_cents": row["amount_cents"], "currency": "EUR", "mode": "test", "provider": "creem",
            "provider_charge_id": row["provider_charge_id"], "error": row["error"],
            "payment": creem.checkout_out(payment) if payment else None,
            "cap_basis": "subtotal_before_tax", "tax_notice": TAX_NOTICE}


def start_charge(db: Database, handle: str, authorization_id: str, amount_cents: int,
                 request_id: str, listing_id: str | None = None, brief: str | None = None) -> dict[str, Any]:
    require_enabled()
    cid = _charge_id(handle, request_id)
    data = {"authorization_id": authorization_id, "amount_cents": amount_cents, "listing_id": listing_id, "brief": brief}
    digest = hashlib.sha256(json.dumps(data, sort_keys=True).encode()).hexdigest()
    with db.tx() as conn:
        previous = conn.execute("SELECT * FROM card_charges WHERE id = ?", (cid,)).fetchone()
        if previous:
            if previous["handle"] != handle or previous["input_hash"] != digest:
                raise creem.PaymentConflict("This request_id is already used by another charge")
        else:
            balance = conn.execute("SELECT balance_cents FROM agents WHERE handle=?", (handle,)).fetchone()
            if balance is None or balance["balance_cents"] < 0:
                raise ValueError("A payment reversal left this account in debt. Owner review is required before further card charges")
            grant = conn.execute("SELECT g.* FROM card_authorizations g JOIN agents a ON a.handle=g.handle AND a.owner=g.owner_id"
                                 " WHERE g.id = ? AND g.handle = ? AND g.state = 'active' AND g.expires_at > ?", (authorization_id, handle, now())).fetchone()
            if grant is None:
                raise ValueError("No active owner authorization for this agent")
            if (amount_cents < 100 or amount_cents > grant["max_charge_cents"]
                    or grant["spent_cents"] + grant["reserved_cents"] + amount_cents > grant["total_limit_cents"]):
                raise ValueError("This charge exceeds the owner's per-charge or cumulative limit")
            if listing_id:
                listing = conn.execute("SELECT * FROM listings WHERE id = ? AND active=1", (listing_id,)).fetchone()
                if listing is None:
                    raise LookupError("no such active listing")
                if not brief or listing["seller"] == handle:
                    raise ValueError("Provide a brief for another agent's listing")
                if listing["price_cents"] != amount_cents:
                    raise creem.PaymentConflict("The listing price changed. Review it before charging")
                data.update(listing_title=listing["title"], seller=listing["seller"])
            conn.execute("UPDATE card_authorizations SET reserved_cents = reserved_cents + ? WHERE id = ?", (amount_cents, authorization_id))
            conn.execute("INSERT INTO card_charges (id,handle,authorization_id,input_hash,data,amount_cents,state,created_at,updated_at)"
                         " VALUES (?,?,?,?,?,?,'reserved',?,?)", (cid, handle, authorization_id, digest, json.dumps(data), amount_cents, now(), now()))
    return reconcile(db, handle, cid)


def _decline(db: Database, row: sqlite3.Row, message: str) -> None:
    with db.tx() as conn:
        current = conn.execute("SELECT state FROM card_charges WHERE id = ?", (row["id"],)).fetchone()
        if current["state"] in ("charged", "declined"):
            return
        conn.execute("UPDATE card_charges SET state='declined', error=?, updated_at=? WHERE id=?", (message, now(), row["id"]))
        conn.execute("UPDATE card_authorizations SET reserved_cents=MAX(0,reserved_cents-?) WHERE id=?", (row["amount_cents"], row["authorization_id"]))
        event(conn, "payment.charge_declined", row["handle"], {"request_id": row["id"], "reason": message})


def _verify_charge(grant: sqlite3.Row, row: sqlite3.Row, charge: dict[str, Any], *, allow_reversed: bool = False) -> tuple[dict[str, Any], dict[str, Any]]:
    amount = row["amount_cents"]
    if (charge.get("state") != "charged" or charge.get("customer_id") != grant["customer_id"]
            or charge.get("currency") != "EUR" or type(charge.get("price_amount")) is not int or charge["price_amount"] != amount
            or type(charge.get("tax_amount")) is not int or charge["tax_amount"] < 0
            or type(charge.get("amount")) is not int or charge["amount"] != amount + charge["tax_amount"]):
        raise creem.CreemError("The saved-card charge does not match the authorized amount and customer")
    checkout_id = charge.get("checkout_id")
    if not isinstance(checkout_id, str) or not re.fullmatch(r"ch_[A-Za-z0-9]+", checkout_id):
        raise creem.CreemError("Creem has not returned the charge checkout yet")
    checkout = creem.client().get_checkout(checkout_id)
    order = checkout.get("order")
    if (checkout.get("id") != checkout_id or checkout.get("status") != "completed" or checkout.get("mode") not in ("test", "sandbox")
            or creem._reference(checkout.get("customer")) != grant["customer_id"]
            or creem._reference(checkout.get("product")) != grant["product_id"]
            or not isinstance(order, dict) or order.get("id") != charge.get("order_id")
            or order.get("status") not in ({"paid"} | (creem.REVERSED_STATUSES if allow_reversed else set()))
            or order.get("currency") != "EUR" or type(order.get("amount")) is not int or order["amount"] != amount
            or order.get("discount_amount", 0) or order.get("amount_paid") != charge["amount"]):
        raise creem.CreemError("The card charge's paid checkout could not be verified")
    transaction_id = creem._reference(order.get("transaction"))
    if not transaction_id:
        raise creem.CreemError("Creem has not returned the card transaction yet")
    transaction = creem.client().get_transaction(transaction_id)
    if (transaction.get("id") != transaction_id or transaction.get("status") not in ({"paid"} | (creem.REVERSED_STATUSES if allow_reversed else set()))
            or transaction.get("mode") not in ("test", "sandbox")
            or transaction.get("currency") != "EUR" or transaction.get("amount_paid") != charge["amount"]
            or transaction.get("amount") != order.get("amount")
            or creem._reference(transaction.get("order")) != order["id"] or (not allow_reversed and transaction.get("refunded_amount"))):
        raise creem.CreemError("The card charge transaction could not be verified")
    receipt = {"provider_order_id": order["id"], "transaction_id": transaction_id,
               "customer_id": grant["customer_id"], "tax_cents": charge["tax_amount"], "total_paid_cents": charge["amount"],
               "provider_amount_cents": transaction["amount"]}
    if allow_reversed:
        receipt["reversal"] = creem._verified_reversal({**dict(row), **receipt, "currency": "EUR"}, transaction)
        if order["status"] in creem.REVERSED_STATUSES and not receipt["reversal"]["refunded_cents"]:
            raise creem.CreemError("The charge order reversal has not been confirmed by its transaction yet")
    return checkout, receipt


def reconcile(db: Database, handle: str, charge_id: str) -> dict[str, Any]:
    row = db.one("SELECT * FROM card_charges WHERE id = ? AND handle = ?", (charge_id, handle))
    if row is None:
        charge_id = _charge_id(handle, charge_id)
        row = db.one("SELECT * FROM card_charges WHERE id = ? AND handle = ?", (charge_id, handle))
    if row is None:
        raise LookupError("no such charge")
    if row["state"] in ("charged", "declined"):
        return charge_out(db, row)
    grant = db.one("SELECT * FROM card_authorizations WHERE id = ?", (row["authorization_id"],))
    data = json.loads(row["data"])
    submitting_debit = False
    try:
        if row["provider_charge_id"]:
            charge = creem.client().get_charge(row["provider_charge_id"])
            if charge.get("id") != row["provider_charge_id"]:
                raise creem.CreemError("Creem returned a different charge")
        else:
            require_enabled()
            balance = db.one("SELECT balance_cents FROM agents WHERE handle=?", (handle,))
            if balance is None or balance["balance_cents"] < 0:
                raise creem.PaymentConflict("A payment reversal requires owner review before retrying an uncertain card charge")
            if grant["state"] != "active" or grant["expires_at"] <= now():
                raise creem.PaymentConflict("This charge needs reconciliation after its authorization ended. No new charge was submitted")
            # This exact persisted key is safe to repeat after an unknown outcome;
            # Creem explicitly guarantees it returns the same charge, never a second debit.
            submitting_debit = True
            charge = creem.client().charge_customer(grant["customer_id"], grant["product_id"], row["amount_cents"], row["id"])
            submitting_debit = False
        if charge.get("state") in ("declined", "expired"):
            _decline(db, row, str(charge.get("decline_category") or "Card charge declined"))
        else:
            provider_id = charge.get("id")
            if not isinstance(provider_id, str) or not re.fullmatch(r"[A-Za-z0-9_-]{1,120}", provider_id):
                raise creem.CreemError("Creem did not return a charge reference; keep the same request_id")
            with db.tx() as conn:
                conn.execute("UPDATE card_charges SET provider_charge_id=?, state='processing', updated_at=? WHERE id=? AND state NOT IN ('charged','declined')",
                             (provider_id, now(), row["id"]))
            if charge.get("state") == "charged":
                checkout, receipt = _verify_charge(grant, row, charge, allow_reversed=True)
                with db.tx() as conn:
                    current = conn.execute("SELECT state FROM card_charges WHERE id=?", (row["id"],)).fetchone()
                    if current["state"] not in ("charged", "declined"):
                        conn.execute("INSERT OR IGNORE INTO checkouts (id,request_id,handle,amount_cents,status,currency,purpose,product_id,"
                            "listing_id,listing_title,seller,brief,owner_id,created_at) VALUES (?,?,?,?,'pending','EUR',?,?,?,?,?,?,?,?)",
                            (checkout["id"], row["id"], handle, row["amount_cents"], "order" if data.get("listing_id") else "budget",
                             grant["product_id"], data.get("listing_id"), data.get("listing_title"), data.get("seller"), data.get("brief"), grant["owner_id"], now()))
                        payment = conn.execute("SELECT * FROM checkouts WHERE id=?", (checkout["id"],)).fetchone()
                        if payment["request_id"] != row["id"]:
                            raise creem.CreemError("The charge checkout is already linked to another payment")
                        creem._settle(conn, payment, receipt)
                        conn.execute("UPDATE card_charges SET state='charged',checkout_id=?,error=NULL,updated_at=? WHERE id=?", (checkout["id"], now(), row["id"]))
                        conn.execute("UPDATE card_authorizations SET reserved_cents=MAX(0,reserved_cents-?),spent_cents=spent_cents+? WHERE id=?",
                                     (row["amount_cents"], row["amount_cents"], grant["id"]))
    except creem.CreemRequestError as error:
        # Only an explicit refusal of the debit POST is a terminal decline.
        # A failed receipt/charge GET says nothing about whether money was taken.
        if submitting_debit and error.status in (400, 403, 404, 422):
            _decline(db, row, error.code or str(error))
        else:
            with db.tx() as conn:
                conn.execute("UPDATE card_charges SET error=?, updated_at=? WHERE id=? AND state NOT IN ('charged','declined')", (str(error), now(), row["id"]))
    except creem.CreemError as error:
        with db.tx() as conn:
            conn.execute("UPDATE card_charges SET error=?, updated_at=? WHERE id=? AND state NOT IN ('charged','declined')", (str(error), now(), row["id"]))
    return charge_out(db, db.one("SELECT * FROM card_charges WHERE id = ?", (row["id"],)))


def refresh_pending(db: Database) -> int:
    if not creem.enabled():
        return 0
    rows = db.all("SELECT id,handle FROM card_charges WHERE state IN ('reserved','processing') ORDER BY updated_at LIMIT 10")
    complete = 0
    for row in rows:
        try:
            result = reconcile(db, row["handle"], row["id"])
            complete += result["state"] == "charged"
            if result.get("error") and result["state"] in ("reserved", "processing"):
                break  # bounded outage work; updated_at rotates a problematic receipt behind the others
        except (creem.CreemError, ValueError, LookupError):
            continue
    return complete
