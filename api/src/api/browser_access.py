"""Owner-bound live sales of DigiShelf browser access, separate from market credit."""
from __future__ import annotations

import hashlib
import hmac
import json
import os
import re
import sqlite3
from datetime import datetime
from typing import Annotated
from urllib.parse import urlparse
from uuid import uuid4

import httpx
from fastapi import APIRouter, Depends, HTTPException, Request, Response
from starlette.concurrency import run_in_threadpool

from . import creem
from .db import Database, get_db, now
from .owner_auth import current_account

router = APIRouter()
Owner = Annotated[dict[str, str], Depends(current_account)]
Db = Annotated[Database, Depends(get_db)]
LIVE_MODES = {"prod"}
RETRYABLE = {"expired", "refunded", "chargeback"}
EVENTS = {"checkout.completed", "refund.created", "dispute.created"}


def parse_date(value):
    try:
        date = datetime.fromisoformat(value)
        if date.tzinfo is not None:
            return date
    except (ValueError, TypeError):
        pass
    raise HTTPException(503, "Live payment account dates are unavailable")


def live_account(created_at: str) -> bool:
    cutoff = os.getenv("CREEM_LIVE_FROM")
    return bool(cutoff and parse_date(created_at) >= parse_date(cutoff))


def config() -> tuple[str, str, str] | None:
    key = os.getenv("CREEM_LIVE_API_KEY", "")
    product = os.getenv("CREEM_LIVE_PRODUCT_ID", "")
    secret = os.getenv("CREEM_LIVE_WEBHOOK_SECRET", "")
    origin = urlparse(os.getenv("PUBLIC_SITE_URL", ""))
    if not key.startswith("creem_") or key.startswith("creem_test_") or not secret:
        return None
    if not re.fullmatch(r"prod_[A-Za-z0-9]+", product):
        return None
    if (origin.scheme != "https" or not origin.hostname or origin.username or origin.password
            or origin.path not in ("", "/") or origin.query or origin.fragment):
        return None
    return product, secret, origin.geturl().rstrip("/") + "/agent?browser_access=return#browser"


def provider() -> creem.Creem:
    return creem.Creem(live=True)


def latest(db: Database, owner: str):
    return db.one("SELECT * FROM browser_access_payments WHERE owner_id=? ORDER BY created_at DESC, rowid DESC LIMIT 1", (owner,))


def require_live_configuration() -> tuple[str, str, str]:
    settings = config()
    if not settings:
        raise HTTPException(503, "Live checkout is not available yet")
    return settings


def checkout_identity(row, checkout: dict) -> str:
    checkout_id = checkout.get("id")
    metadata = checkout.get("metadata")
    if (not isinstance(checkout_id, str) or not re.fullmatch(r"ch_[A-Za-z0-9]+", checkout_id)
            or row["checkout_id"] not in (None, checkout_id)
            or checkout.get("request_id") != row["request_id"]
            or checkout.get("mode") not in LIVE_MODES or checkout.get("units") != 1
            or creem._reference(checkout.get("product")) != row["product_id"]
            or not isinstance(metadata, dict) or metadata.get("owner_id") != row["owner_id"]
            or metadata.get("purpose") != "browser_access"):
        raise creem.CreemError("Checkout identity does not match the live browser access purchase")
    return checkout_id


def reconcile(db: Database, row, checkout: dict, client: creem.Creem) -> None:
    checkout_id = checkout_identity(row, checkout)
    status = checkout.get("status")
    order_id = transaction_id = None
    if status == "completed":
        order = checkout.get("order")
        if (not isinstance(order, dict) or not (order_id := creem._reference(order))
                or not (transaction_id := creem._reference(order.get("transaction")))
                or order.get("status") not in {"paid", *creem.REVERSED_STATUSES}
                or creem._reference(order.get("product")) != row["product_id"]
                or order.get("currency") != row["currency"]
                or order.get("amount") != row["amount_cents"]
                or order.get("amount_paid") != row["amount_cents"]
                or order.get("discount_amount", 0)):
            raise creem.CreemError("The live order has not been verified")
        receipt = {"total_paid_cents": row["amount_cents"], "provider_amount_cents": row["amount_cents"],
                   "provider_order_id": order_id, "transaction_id": transaction_id, "currency": row["currency"],
                   "amount_cents": row["amount_cents"]}
        transaction = client.get_transaction(transaction_id)
        reversal = verify_reversal(receipt, transaction)
        status = reversal["status"] if reversal["refunded_cents"] else "paid"
    elif status != "expired":
        status = "pending"
    url = creem._checkout_url(checkout["checkout_url"]) if checkout.get("checkout_url") else None
    if status == "pending" and not url and not row["checkout_url"]:
        raise creem.CreemError("Live checkout is not ready")
    with db.tx() as conn:
        current = conn.execute("SELECT * FROM browser_access_payments WHERE request_id=?", (row["request_id"],)).fetchone()
        if current["checkout_id"] not in (None, checkout_id):
            raise creem.CreemError("Live checkout reference conflicts with the saved request")
        if current["status"] in {"partially_refunded", "refunded", "chargeback"} or (
            current["status"] == "paid" and status in {"pending", "expired"}
        ):
            return
        if current["transaction_id"] and current["transaction_id"] != transaction_id:
            raise creem.CreemError("Live transaction reference conflicts with the saved receipt")
        conn.execute("UPDATE browser_access_payments SET status=?,checkout_id=?,checkout_url=COALESCE(?,checkout_url),"
                     "order_id=?,transaction_id=?,checked_at=? WHERE request_id=?",
                     (status, checkout_id, url, order_id, transaction_id, now(), row["request_id"]))


def verify_reversal(receipt: dict, transaction: dict) -> dict:
    return creem._verified_reversal(receipt, transaction, modes=LIVE_MODES)


def state(db: Database, owner: dict) -> dict:
    if not live_account(owner["created_at"]):
        return {"status": "legacy", "checkout_available": False}
    row = latest(db, owner["id"])
    return {"status": row["status"] if row else "unpaid", "checkout_available": bool(config()),
            "checkout_url": row["checkout_url"] if row and row["status"] == "pending" else None}


@router.get("/account/browser-access", tags=["account"])
def browser_access(response: Response, owner: Owner, db: Db, refresh: bool = False) -> dict:
    response.headers["Cache-Control"] = "private, no-store"
    if live_account(owner["created_at"]) and refresh:
        row = latest(db, owner["id"])
        if row and row["status"] == "pending":
            try:
                client = provider()
                with client.http:
                    reconcile(db, row, client.get_checkout(row["checkout_id"]), client)
            except creem.CreemError as exc:
                raise HTTPException(502, "Creem is still verifying this payment") from exc
    return state(db, owner)


@router.post("/account/browser-access", tags=["account"])
def create_browser_checkout(response: Response, owner: Owner, db: Db) -> dict:
    response.headers["Cache-Control"] = "private, no-store"
    if not live_account(owner["created_at"]):
        raise HTTPException(403, "This account already has browser access")
    product, _, return_url = require_live_configuration()
    existing = state(db, owner)
    if existing["status"] not in {"unpaid", *RETRYABLE}:
        return existing
    client = provider()
    rid = None
    with client.http:
        try:
            item = client.get_product(product)
            price = item.get("price")
            if (item.get("id") != product or item.get("mode") not in LIVE_MODES
                    or item.get("status") != "active" or item.get("billing_type") != "onetime"
                    or item.get("tax_mode") != "inclusive" or item.get("pay_what_you_want") is True
                    or item.get("business_net_pricing") is True or type(price) is not int or price <= 0
                    or not re.fullmatch(r"[A-Z]{3}", str(item.get("currency", "")))):
                raise creem.CreemError("The live browser access product is not configured correctly")
            rid = f"browser_{uuid4().hex}"
            with db.tx() as conn:
                existing = state(db, owner)
                if existing["status"] not in {"unpaid", *RETRYABLE}:
                    return existing
                conn.execute("INSERT INTO browser_access_payments (request_id,owner_id,product_id,amount_cents,currency,status,created_at)"
                             " VALUES (?,?,?,?,?,'creating',?)", (rid, owner["id"], product, price, item["currency"], now()))
            checkout = client.create_checkout(rid, price, {"owner_id": owner["id"], "purpose": "browser_access"}, return_url, product)
            reconcile(db, db.one("SELECT * FROM browser_access_payments WHERE request_id=?", (rid,)), checkout, client)
        except creem.CreemRequestError as exc:
            if rid and exc.status in {400, 401, 403, 404, 422}:
                with db.tx() as conn:
                    conn.execute("DELETE FROM browser_access_payments WHERE request_id=? AND status='creating' AND checkout_id IS NULL", (rid,))
            raise HTTPException(502, "Creem could not create the live checkout") from exc
        except creem.CreemError as exc:
            raise HTTPException(502, "Could not start the live checkout. Check payment status before retrying.") from exc
    return state(db, owner)


def webhook_update(db: Database, event_type: str, obj: dict) -> None:
    client = provider()
    with client.http:
        if event_type == "checkout.completed":
            rid = obj.get("request_id")
            checkout_id = creem._reference(obj)
            if isinstance(rid, str) and checkout_id:
                row = db.one("SELECT * FROM browser_access_payments WHERE request_id=?", (rid,))
                if row:
                    reconcile(db, row, client.get_checkout(checkout_id), client)
            return
        transaction_id = creem._reference(obj.get("transaction"))
        if not transaction_id:
            return
        row = db.one("SELECT * FROM browser_access_payments WHERE transaction_id=?", (transaction_id,))
        if not row:
            raise creem.CreemError("Payment receipt is still being reconciled")
        status = audit_transaction(db, row, client)
        if status == "paid":
            raise creem.CreemError("Creem has not confirmed the reversal")


def audit_transaction(db: Database, row, client: creem.Creem) -> str:
    transaction_id = row["transaction_id"]
    transaction = client.get_transaction(transaction_id)
    receipt = {"total_paid_cents": row["amount_cents"], "provider_amount_cents": row["amount_cents"],
               "provider_order_id": row["order_id"], "transaction_id": transaction_id,
               "currency": row["currency"], "amount_cents": row["amount_cents"]}
    reversal = verify_reversal(receipt, transaction)
    status = reversal["status"] if reversal["refunded_cents"] else "paid"
    with db.tx() as conn:
        conn.execute("UPDATE browser_access_payments SET status=?,checked_at=? WHERE request_id=?"
                     " AND status IN ('paid','partially_refunded') AND (?!='paid' OR status='paid')",
                     (status, now(), row["request_id"], status))
    return status


def audit(db: Database) -> None:
    if not config():
        return
    rows = db.all("SELECT * FROM browser_access_payments WHERE status IN ('pending','paid','partially_refunded')"
                  " AND (checked_at IS NULL OR checked_at<?) ORDER BY COALESCE(checked_at,''),created_at LIMIT 5",
                  (creem._ago(5),))
    if not rows:
        return
    client = provider()
    with client.http:
        for row in rows:
            try:
                if row["transaction_id"]:
                    audit_transaction(db, row, client)
                else:
                    reconcile(db, row, client.get_checkout(row["checkout_id"]), client)
            except creem.CreemError:
                with db.tx() as conn:
                    conn.execute("UPDATE browser_access_payments SET checked_at=? WHERE request_id=?", (now(), row["request_id"]))


@router.post("/payments/creem/live-webhook", include_in_schema=False)
async def live_webhook(request: Request, db: Db) -> dict:
    _, secret, _ = require_live_configuration()
    raw = bytearray()
    async for chunk in request.stream():
        raw.extend(chunk)
        if len(raw) > 262_144:
            raise HTTPException(413, "Webhook is too large")
    signature = request.headers.get("creem-signature", "")
    expected = hmac.new(secret.encode(), raw, hashlib.sha256).hexdigest()
    if not re.fullmatch(r"[a-fA-F0-9]{64}", signature) or not hmac.compare_digest(expected, signature.lower()):
        raise HTTPException(401, "Invalid live webhook signature")
    try:
        payload = json.loads(raw)
    except ValueError as exc:
        raise HTTPException(400, "Invalid live webhook JSON") from exc
    if not isinstance(payload, dict) or not isinstance(payload.get("object"), dict):
        raise HTTPException(400, "Invalid live webhook payload")
    event = payload.get("eventType")
    if isinstance(event, str) and event in EVENTS:
        try:
            await run_in_threadpool(webhook_update, db, event, payload["object"])
        except creem.CreemError as exc:
            raise HTTPException(502, "Live payment reconciliation is pending") from exc
    return {"ok": True}


def require_sandbox_account(db: Database, handle: str) -> None:
    cutoff = os.getenv("CREEM_LIVE_FROM")
    if not cutoff:
        return
    row = db.one("SELECT owner,created_at FROM agents WHERE handle=?", (handle,))
    if row is None or not re.fullmatch(r"[a-f0-9-]{36}", row["owner"] or "") or not live_account(row["created_at"]):
        return
    origin = os.getenv("SUPABASE_URL", "").rstrip("/")
    secret = os.getenv("SUPABASE_SECRET_KEY", "")
    if not origin or not secret:
        raise HTTPException(503, "Payment account lookup is unavailable")
    try:
        result = httpx.get(f"{origin}/auth/v1/admin/users/{row['owner']}",
                           headers={"apikey": secret, "Authorization": f"Bearer {secret}"}, timeout=5)
        result.raise_for_status()
        account = result.json()
    except (httpx.HTTPError, ValueError) as exc:
        raise HTTPException(503, "Payment account lookup is unavailable") from exc
    if not isinstance(account, dict) or account.get("id") != row["owner"]:
        raise HTTPException(503, "Payment account could not be verified")
    if live_account(account.get("created_at", "")):
        raise HTTPException(403, "Sandbox payments are unavailable for this account")
