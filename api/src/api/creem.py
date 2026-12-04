"""Creem checkout payments and verified receipts.

A checkout is an actual provider payment request. A marketplace purchase is only
created after its exact checkout, paid order and transaction have been verified.
Seller settlement remains DigiShelf credits; it is not a Creem bank payout.
"""
from __future__ import annotations

import hashlib
import hmac
import json
import logging
import os
import re
import sqlite3
import threading
from collections.abc import Callable
from datetime import UTC, datetime, timedelta
from typing import Any
from urllib.parse import parse_qsl, urlencode, urlparse, urlunparse

import httpx

from .db import Database, event, ledger, new_id, now
from . import wallets

log = logging.getLogger(__name__)
PRODUCT_NAME = "DigiSelf budget"
UNIT_CENTS = 100
CUSTOM_TOPUP_MIN_CENTS = 2500
CUSTOM_TOPUP_MAX_CENTS = 50_000
MAX_PENDING = 5
BASE_URL = "https://test-api.creem.io/v1"
LIVE_BASE_URL = "https://api.creem.io/v1"
WALLET_TOPUP_AMOUNTS = (100, 200, 500, 1000, 1500, 2000, 2500, 5000, 10000)
BUDGET_TOPUP_AMOUNTS = (500, 1000, 2500, 5000, 10000)
REQUIRED_LIVE_AMOUNTS = (100, 200, 500, 1000, 2500)
LIVE_AMOUNTS = frozenset(REQUIRED_LIVE_AMOUNTS + WALLET_TOPUP_AMOUNTS)
REVERSED_STATUSES = {"refunded", "partialRefund", "partially_refunded", "chargedBack", "chargeback"}


class CreemError(RuntimeError):
    pass


class CreemUnavailable(CreemError):
    pass


class PaymentConflict(CreemError):
    """The request key was reused or its provider outcome needs reconciliation."""


class CreemRequestError(CreemError):
    def __init__(self, status: int, code: str | None = None, provider_message: str | None = None):
        self.status = status
        self.code = code
        self.provider_message = provider_message
        detail = f"Creem refused the request (HTTP {status}" + (f"; {code}" if code else "") + ")"
        super().__init__(detail + (f". {provider_message}" if provider_message else ""))


def _key(mode: str) -> str:
    if mode == wallets.LIVE:
        key = os.getenv("CREEM_LIVE_API_KEY", "")
        return key if key.startswith("creem_") and not key.startswith("creem_test_") else ""
    key = os.getenv("CREEM_API_KEY", "")
    return key if key.startswith("creem_test_") else ""


def enabled(mode: str = wallets.TEST) -> bool:
    if mode == wallets.LIVE and not os.getenv("CREEM_LIVE_WEBHOOK_SECRET"):
        return False
    return bool(_key(mode))


def _mode_matches(value: Any, mode: str) -> bool:
    return value == "prod" if mode == wallets.LIVE else value in ("test", "sandbox")


def _reference(value: Any) -> str | None:
    value = value.get("id") if isinstance(value, dict) else value
    return value if isinstance(value, str) and value else None


def _checkout_url(value: Any) -> str:
    if not isinstance(value, str):
        raise CreemError("Creem returned no checkout URL")
    parsed = urlparse(value)
    if parsed.scheme != "https" or parsed.username or parsed.password or not (
        parsed.hostname == "creem.io" or (parsed.hostname or "").endswith(".creem.io")
    ):
        raise CreemError("Creem returned an invalid checkout URL")
    return value


class Creem:
    def __init__(self, api_key: str | None = None, http: httpx.Client | None = None, *, mode: str = wallets.TEST):
        key = api_key or _key(mode)
        if not key.startswith("creem_") or key.startswith("creem_test_") != (mode == wallets.TEST):
            raise CreemError(f"Creem {mode} payments are not configured")
        self.http = http or httpx.Client(base_url=LIVE_BASE_URL if mode == wallets.LIVE else BASE_URL, timeout=20)
        self.http.headers["x-api-key"] = key
        self._products: dict[str, str] = {}
        self._product_lock = threading.Lock()

    def _call(self, method: str, path: str, **kwargs: Any) -> dict[str, Any]:
        # Never blindly retry payment writes. Callers reconcile the same intent.
        accepted = kwargs.pop("accepted", ())
        try:
            response = self.http.request(method, path, **kwargs)
        except httpx.HTTPError as error:
            raise CreemUnavailable("Creem is temporarily unreachable") from error
        if response.status_code >= 400 and response.status_code not in accepted:
            try:
                body = response.json()
                body = body if isinstance(body, dict) else {}
                error = body.get("error")
                nested = error if isinstance(error, dict) else {}
                code = body.get("code") or nested.get("code") or error
                if not isinstance(code, str) or not re.fullmatch(r"[a-z][a-z0-9_]{2,100}", code):
                    code = None
                message = body.get("message") or nested.get("message")
                if isinstance(message, list):
                    message = "; ".join(value for value in message if isinstance(value, str))
                if isinstance(message, str):
                    message = " ".join(message.split())
                    credential = self.http.headers.get("x-api-key", "")
                    if credential:
                        message = message.replace(credential, "[redacted credential]")
                    message = re.sub(r"\b[\w.+-]+@[\w.-]+\.[A-Za-z]{2,}\b", "[email]", message)[:300]
                else:
                    message = None
            except (ValueError, AttributeError):
                code, message = None, None
            raise CreemRequestError(response.status_code, code, message)
        try:
            result = response.json()
        except ValueError as error:
            raise CreemError("Creem returned an unreadable response") from error
        if not isinstance(result, dict):
            raise CreemError("Creem returned an unreadable response")
        return result

    def product_id(self, amount_cents: int, listing: dict[str, Any] | None = None, *, save_card: bool = False) -> str:
        # external_id is Creem's documented idempotent product upsert key.
        external = f"digishelf-{listing['id'] if listing else 'budget'}-{amount_cents}-eur"
        if save_card:
            external += "-saved-card"
        with self._product_lock:
            if external in self._products:
                product_id = self._products[external]
                if save_card:
                    self._require_saved_card_product(self.get_product(product_id), product_id)
                return product_id
            name = listing["title"] if listing else f"{PRODUCT_NAME} €{amount_cents // 100}"
            body: dict[str, Any] = {
                "external_id": external, "name": name,
                "description": listing["description"][:1000] if listing else "Credit for your DigiSelf's budget on DigiShelf",
                "price": amount_cents, "currency": "EUR", "billing_type": "onetime", "tax_mode": "inclusive",
            }
            if listing and listing.get("image_url"):
                body["image_url"] = listing["image_url"]
            if save_card:
                body["top_ups_enabled"] = True
            made = self._call("POST", "/products", json=body)
            product_id = _reference(made)
            if not product_id or made.get("status") == "archived":
                raise CreemError("The Creem product is unavailable")
            if save_card:
                verified = made if made.get("top_ups_enabled") is True else self.get_product(product_id)
                self._require_saved_card_product(verified, product_id)
            self._products[external] = product_id
            return product_id

    @staticmethod
    def _require_saved_card_product(product: dict[str, Any], product_id: str) -> None:
        # Current Creem test API omits this field even when its hosted checkout
        # displays the save-card consent notice. The acknowledged configuration
        # write and owner-bound setup are required; the charge API remains the
        # authority for store capability and customer consent. Explicit false fails closed.
        flag = product.get("top_ups_enabled")
        if (product.get("id") != product_id or (flag is not None and flag is not True)
                or product.get("billing_type") != "onetime" or product.get("currency") != "EUR"
                or product.get("status") != "active"):
            raise CreemError("Creem saved-card capability could not be verified for this product. No setup checkout was created")

    def create_checkout(self, request_id: str, amount_cents: int, metadata: dict[str, str],
                        success_url: str | None, product_id: str | None = None, *, units: int = 1) -> dict[str, Any]:
        body: dict[str, Any] = {"product_id": product_id or self.product_id(amount_cents),
                                "units": units, "request_id": request_id, "metadata": metadata}
        if success_url:
            body["success_url"] = success_url
        return self._call("POST", "/checkouts", json=body)

    def get_checkout(self, checkout_id: str) -> dict[str, Any]:
        return self._call("GET", "/checkouts", params={"checkout_id": checkout_id})

    def get_transaction(self, transaction_id: str) -> dict[str, Any]:
        return self._call("GET", "/transactions", params={"transaction_id": transaction_id})

    def get_product(self, product_id: str) -> dict[str, Any]:
        return self._call("GET", "/products", params={"product_id": product_id})

    def charge_customer(self, customer_id: str, product_id: str, amount_cents: int, request_id: str) -> dict[str, Any]:
        return self._call("POST", f"/customers/{customer_id}/charge", accepted=(402,),
                          headers={"Idempotency-Key": request_id},
                          json={"product_id": product_id, "currency": "EUR", "amount": amount_cents})

    def get_charge(self, charge_id: str) -> dict[str, Any]:
        return self._call("GET", f"/saved-card-charges/{charge_id}")


_client: Creem | None = None
_live_client: Creem | None = None
_client_lock = threading.Lock()


def client() -> Creem:
    global _client
    with _client_lock:
        if _client is None:
            _client = Creem()
        return _client


def set_client(value: Creem | None) -> None:
    global _client
    _client = value


def provider(mode: str) -> Creem:
    if mode == wallets.TEST:
        return client()
    global _live_client
    with _client_lock:
        if _live_client is None:
            _live_client = Creem(mode=wallets.LIVE)
        return _live_client


def _live_products() -> dict[str, str]:
    try:
        products = json.loads(os.getenv("CREEM_LIVE_TOPUP_PRODUCT_IDS") or "{}")
    except ValueError:
        return {}
    if not isinstance(products, dict):
        return {}
    if not {str(amount) for amount in REQUIRED_LIVE_AMOUNTS} <= products.keys() <= {str(amount) for amount in LIVE_AMOUNTS}:
        return {}
    if not all(isinstance(value, str) and re.fullmatch(r"prod_[A-Za-z0-9]+", value) for value in products.values()):
        return {}
    return products


def topups_available(mode: str) -> bool:
    return enabled(mode) and (mode != wallets.LIVE or bool(_live_products()))


def available_topup_amounts(mode: str, amounts: tuple[int, ...]) -> tuple[int, ...]:
    if mode == wallets.TEST:
        return amounts
    products = _live_products()
    return tuple(amount for amount in amounts if str(amount) in products)


def wallet_topup_amounts(mode: str) -> tuple[int, ...]:
    return available_topup_amounts(mode, WALLET_TOPUP_AMOUNTS)


def is_custom_topup(amount_cents: int) -> bool:
    return CUSTOM_TOPUP_MIN_CENTS <= amount_cents <= CUSTOM_TOPUP_MAX_CENTS and amount_cents % UNIT_CENTS == 0


def _live_product(api: Creem, amount_cents: int) -> str:
    product_id = _live_products().get(str(amount_cents))
    if not product_id:
        raise CreemUnavailable("Live top-ups are currently unavailable")
    product = api.get_product(product_id)
    if (product.get("id") != product_id or not _mode_matches(product.get("mode"), wallets.LIVE)
            or product.get("price") != amount_cents or product.get("currency") != "EUR"
            or product.get("billing_type") != "onetime" or product.get("tax_mode") != "inclusive"
            or product.get("status") != "active" or product.get("pay_what_you_want")):
        raise CreemError("Creem returned an unexpected live top-up product")
    return product_id


def verify_signature(raw: bytes, signature: str | None, mode: str = wallets.TEST) -> bool:
    secret = os.getenv("CREEM_LIVE_WEBHOOK_SECRET" if mode == wallets.LIVE else "CREEM_WEBHOOK_SECRET")
    if not secret:
        return mode == wallets.TEST
    expected = hmac.new(secret.encode(), raw, hashlib.sha256).hexdigest()
    return isinstance(signature, str) and re.fullmatch(r"[a-fA-F0-9]{64}", signature) is not None and hmac.compare_digest(expected, signature.lower())


def _ago(minutes: int) -> str:
    return (datetime.now(UTC) - timedelta(minutes=minutes)).isoformat()


def _request_id(handle: str, request_id: str | None) -> str:
    if request_id is None:
        return new_id("pay")
    if not re.fullmatch(r"[A-Za-z0-9_-]{8,100}", request_id):
        raise ValueError("request_id must contain 8–100 letters, digits, underscores or hyphens")
    return "pay_" + hashlib.sha256(f"{handle}:{request_id}".encode()).hexdigest()[:32]


def _return_url(value: str | None, request_id: str) -> str | None:
    if not value:
        return None
    parts = urlparse(value)
    if parts.scheme not in ("http", "https") or not parts.netloc or parts.username or parts.password:
        raise ValueError("invalid success URL")
    query = [(key, val) for key, val in parse_qsl(parts.query, keep_blank_values=True) if key != "topup_id"]
    return urlunparse(parts._replace(query=urlencode([*query, ("topup_id", request_id)])))


def _save_checkout(conn: sqlite3.Connection, intent: dict[str, Any], checkout: dict[str, Any]) -> None:
    mode = intent.get("provider_mode", wallets.TEST)
    cid = _reference(checkout)
    if not cid or not cid.startswith("ch_"):
        raise CreemError("Creem returned an invalid checkout")
    url = _checkout_url(checkout["checkout_url"]) if checkout.get("checkout_url") else None
    if not url and checkout.get("status") != "completed":
        raise CreemError("Creem returned no checkout URL")
    if checkout.get("request_id") != intent["request_id"] or not _mode_matches(checkout.get("mode"), mode):
        raise CreemError("Creem returned a checkout for a different request or environment")
    units = intent.get("provider_units", 1)
    if units != 1 and checkout.get("units") != units:
        raise CreemError("Creem returned a different top-up quantity")
    inserted = conn.execute(
        "INSERT OR IGNORE INTO checkouts (id, request_id, handle, amount_cents, status, checkout_url, currency, purpose,"
        " product_id, listing_id, listing_title, seller, brief, owner_id, save_card, created_at, provider_mode, provider_units)"
        " VALUES (?, ?, ?, ?, 'pending', ?, 'EUR', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        (cid, intent["request_id"], intent["handle"], intent["amount_cents"], url, intent["purpose"], intent["product_id"],
         intent.get("listing_id"), intent.get("listing_title"), intent.get("seller"), intent.get("brief"),
         intent.get("owner_id"), int(intent.get("save_card", False)), now(), mode, units),
    )
    if inserted.rowcount != 1:
        saved = conn.execute("SELECT request_id, provider_mode FROM checkouts WHERE id=?", (cid,)).fetchone()
        if saved is None or saved["request_id"] != intent["request_id"] or saved["provider_mode"] != mode:
            raise CreemError("Checkout reference conflicts with another payment")
        return  # a completion webhook won the race; preserve its receipt and settled state
    conn.execute("UPDATE payment_requests SET state = 'pending', checkout_id = ?, error = NULL WHERE id = ?",
                 (cid, intent["request_id"]))
    event(conn, "payment.checkout_created", intent["handle"], {"checkout_id": cid, "amount_cents": intent["amount_cents"],
          "provider": "creem", "mode": mode, "purpose": intent["purpose"], "listing_id": intent.get("listing_id")})


def start_checkout(db: Database, handle: str, amount_cents: int, success_url: str | None,
                   request_id: str | None = None, *, listing_id: str | None = None, brief: str | None = None,
                   owner_id: str | None = None, save_card: bool = False) -> dict[str, Any]:
    if type(amount_cents) is not int or not 100 <= amount_cents <= 1_000_000:
        raise ValueError("amount_cents must be an integer between 100 and 1000000")
    if not listing_id and amount_cents % UNIT_CENTS:
        raise ValueError("budget top-ups must be whole euros")
    rid = _request_id(handle, request_id)
    requested = {"handle": handle, "amount_cents": amount_cents, "purpose": "order" if listing_id else "budget",
                 "listing_id": listing_id, "brief": brief, "success_url": success_url, "owner_id": owner_id, "save_card": save_card}
    digest = hashlib.sha256(json.dumps(requested, sort_keys=True).encode()).hexdigest()
    listing = None
    with db.tx() as conn:
        agent = conn.execute("SELECT owner, wallet_mode, balance_cents FROM agents WHERE handle = ?", (handle,)).fetchone()
        if agent is None:
            raise LookupError("no such agent")
        mode = agent["wallet_mode"]
        if handle.startswith("_wallet_") and (not owner_id or owner_id != agent["owner"] or listing_id or save_card):
            raise PaymentConflict("Fund this wallet from the signed-in account")
        if mode == wallets.LIVE:
            if not owner_id or owner_id != agent["owner"] or listing_id or save_card:
                raise PaymentConflict("Add live funds from your signed-in wallet, then use your balance to buy listings")
            if amount_cents not in LIVE_AMOUNTS and not is_custom_topup(amount_cents):
                raise ValueError("Choose a supported top-up amount")
            if not topups_available(mode):
                raise CreemUnavailable("Live top-ups are currently unavailable")
        previous = conn.execute("SELECT * FROM payment_requests WHERE id = ?", (rid,)).fetchone()
        if previous:
            if previous["input_hash"] != digest:
                raise PaymentConflict("This request_id was already used for a different payment")
            if previous["checkout_id"]:
                return checkout_out(conn.execute("SELECT * FROM checkouts WHERE id = ?", (previous["checkout_id"],)).fetchone())
            raise PaymentConflict("This payment request is still being reconciled. Check your payments before creating another")
        pending = conn.execute("SELECT COUNT(*) FROM payment_requests WHERE handle = ? AND state IN ('creating','unknown','pending')"
                               " AND created_at > ?", (handle, _ago(30))).fetchone()[0]
        if pending >= MAX_PENDING:
            raise OverflowError("Too many unpaid payment requests. Complete one or wait 30 minutes")
        if listing_id:
            if agent["balance_cents"] < 0:
                raise PaymentConflict("This account requires owner review after a payment reversal before buying more work")
            row = conn.execute("SELECT * FROM listings WHERE id = ? AND active = 1", (listing_id,)).fetchone()
            if not row:
                raise LookupError("no such active listing")
            if row["seller"] == handle:
                raise ValueError("cannot buy your own listing")
            if wallets.mode(conn, row["seller"]) != mode:
                raise PaymentConflict("Live and sandbox wallets cannot trade with each other")
            if row["price_cents"] != amount_cents:
                raise PaymentConflict("The listing price changed. Review the current price before paying")
            listing = dict(row)
        intent = {**requested, "request_id": rid, "provider_mode": mode}
        if listing:
            intent.update(listing_title=listing["title"], seller=listing["seller"])
        conn.execute("INSERT INTO payment_requests (id, handle, input_hash, state, data, created_at) VALUES (?, ?, ?, 'creating', ?, ?)",
                     (rid, handle, digest, json.dumps(intent), now()))
    checkout_started = False
    try:
        api = provider(mode)
        units = 1
        if mode == wallets.LIVE:
            unit_price = amount_cents
            if is_custom_topup(amount_cents) and str(amount_cents) not in _live_products():
                unit_price = UNIT_CENTS
                units = amount_cents // UNIT_CENTS
            intent["product_id"] = _live_product(api, unit_price)
        else:
            intent["product_id"] = api.product_id(amount_cents, listing, save_card=save_card)
        intent["provider_units"] = units
        with db.tx() as conn:
            conn.execute("UPDATE payment_requests SET data = ? WHERE id = ?", (json.dumps(intent), rid))
        metadata = {"handle": handle, "amount_cents": str(amount_cents), "purpose": intent["purpose"]}
        if listing_id:
            metadata["listing_id"] = listing_id
        if owner_id:
            metadata["owner_id"] = owner_id
        checkout_started = True
        checkout = api.create_checkout(rid, amount_cents, metadata, _return_url(success_url, rid), intent["product_id"], units=units)
        with db.tx() as conn:
            _save_checkout(conn, intent, checkout)
        return checkout_out(db.one("SELECT * FROM checkouts WHERE id = ?", (checkout["id"],)))
    except (CreemError, ValueError):
        with db.tx() as conn:
            if checkout_started:
                conn.execute("UPDATE payment_requests SET state = 'unknown', error = ? WHERE id = ?",
                             ("The provider outcome is uncertain; this request will not be submitted twice", rid))
            else:
                conn.execute("DELETE FROM payment_requests WHERE id = ?", (rid,))
        raise


def _verify_paid(row: sqlite3.Row, checkout: dict[str, Any], *, allow_reversed: bool = False) -> dict[str, Any]:
    """Fail closed: a status string alone never mints credit or creates an order."""
    if checkout.get("id") != row["id"] or checkout.get("request_id") != row["request_id"]:
        raise CreemError("Payment identity does not match the saved request")
    mode = row["provider_mode"]
    if not _mode_matches(checkout.get("mode"), mode) or checkout.get("units") != row["provider_units"]:
        raise CreemError("Payment environment or quantity does not match")
    metadata = checkout.get("metadata")
    expected = {"handle": row["handle"], "amount_cents": str(row["amount_cents"]), "purpose": row["purpose"]}
    if row["listing_id"]:
        expected["listing_id"] = row["listing_id"]
    if row["owner_id"]:
        expected["owner_id"] = row["owner_id"]
    if not isinstance(metadata, dict) or any(metadata.get(key) != value for key, value in expected.items()):
        raise CreemError("Payment metadata does not match the saved request")
    if row["product_id"] and _reference(checkout.get("product")) != row["product_id"]:
        raise CreemError("Payment product does not match")
    order = checkout.get("order")
    if not isinstance(order, dict) or order.get("status") not in ({"paid"} | (REVERSED_STATUSES if allow_reversed else set())) or not _reference(order):
        raise CreemError("Creem has not confirmed a paid order")
    if order.get("currency") != row["currency"] or type(order.get("amount")) is not int or order["amount"] != row["amount_cents"]:
        raise CreemError("Payment amount or currency does not match")
    gross = order.get("amount_paid")
    if type(gross) is not int or gross != row["amount_cents"] or order.get("discount_amount", 0):
        raise CreemError("Payment total differs from the approved quote; review is required")
    transaction_id = _reference(order.get("transaction"))
    if not transaction_id:
        raise CreemError("Creem has not returned the payment transaction yet")
    transaction = provider(mode).get_transaction(transaction_id)
    if (transaction.get("id") != transaction_id or transaction.get("status") not in ({"paid"} | (REVERSED_STATUSES if allow_reversed else set()))
            or not _mode_matches(transaction.get("mode"), mode) or transaction.get("currency") != row["currency"]
            or transaction.get("amount") != row["amount_cents"] or _reference(transaction.get("order")) != order["id"]
            or transaction.get("amount_paid") != gross or (not allow_reversed and transaction.get("refunded_amount", 0))):
        raise CreemError("The Creem transaction could not be verified against this order")
    receipt = {"provider_order_id": order["id"], "transaction_id": transaction_id,
               "tax_cents": order.get("tax_amount") or 0, "total_paid_cents": gross, "provider_amount_cents": transaction["amount"],
               "customer_id": _reference(checkout.get("customer")) or _reference(order.get("customer"))}
    if allow_reversed:
        receipt["reversal"] = _verified_reversal({**dict(row), **receipt}, transaction)
        if order["status"] in REVERSED_STATUSES and not receipt["reversal"]["refunded_cents"]:
            raise CreemError("The order reversal has not been confirmed by its transaction yet")
    return receipt


def _settle(conn: sqlite3.Connection, row: sqlite3.Row, receipt: dict[str, Any]) -> None:
    from . import auctions
    current = conn.execute("SELECT * FROM checkouts WHERE id = ?", (row["id"],)).fetchone()
    # A verifier may resume after another worker settled and then reversed this
    # payment. Receipt/audit states are terminal for minting credit and orders.
    if current["verified_at"] is not None or current["status"] in (
            "credited", "paid", "payment_review", "partially_refunded", "refunded", "chargeback"):
        return
    if wallets.mode(conn, row["handle"]) != row["provider_mode"]:
        raise CreemError("Payment environment does not match the receiving wallet")
    verified = now()
    conn.execute("UPDATE checkouts SET verified_at = ?, provider_order_id = ?, transaction_id = ?, customer_id = ?,"
                 " tax_cents = ?, total_paid_cents = ?, provider_amount_cents = ?, error = NULL WHERE id = ?",
                 (verified, receipt["provider_order_id"], receipt["transaction_id"], receipt["customer_id"],
                  receipt["tax_cents"], receipt["total_paid_cents"], receipt["provider_amount_cents"], row["id"]))
    reversal = receipt.get("reversal")
    # Already-reversed direct payments must never commission fresh work. The
    # unrefunded remainder stays with the provider for explicit owner/support review.
    if row["purpose"] == "order" and reversal and reversal["refunded_cents"]:
        conn.execute("UPDATE checkouts SET status='payment_review',error=? WHERE id=?",
                     ("Payment was reversed before settlement. No order was placed. Contact support to resolve any remaining paid amount", row["id"]))
        conn.execute("UPDATE payment_requests SET state='payment_review' WHERE id=?", (row["request_id"],))
        _apply_reversal(conn, conn.execute("SELECT * FROM checkouts WHERE id=?", (row["id"],)).fetchone(), reversal)
        return
    order_id = None
    if row["purpose"] == "order":
        listing = conn.execute("SELECT * FROM listings WHERE id = ?", (row["listing_id"],)).fetchone()
        if listing is None or not listing["active"] or listing["seller"] != row["seller"]:
            conn.execute("UPDATE checkouts SET status = 'payment_review', error = ? WHERE id = ?",
                         ("The listing was withdrawn before payment. Contact support for a refund; no order was placed", row["id"]))
            conn.execute("UPDATE payment_requests SET state = 'payment_review' WHERE id = ?", (row["request_id"],))
            event(conn, "payment.review_required", row["handle"], {"checkout_id": row["id"], "reason": "listing_unavailable"})
            return
        ledger(conn, row["handle"], row["amount_cents"], "purchase_funding", provider="creem", provider_ref=row["id"])
        auctions.end_round_for_buy_now(conn, listing, row["handle"])
        order_id = auctions.place_order(conn, listing, row["handle"], row["amount_cents"], row["brief"])
        conn.execute("UPDATE orders SET creem_ref = ?, listing_title = ? WHERE id = ?", (row["id"], row["listing_title"], order_id))
        status = "paid"
    else:
        recipient = wallets.recipient(conn, row["handle"])
        if wallets.mode(conn, recipient) != row["provider_mode"]:
            raise CreemError("Payment environment does not match the receiving wallet")
        ledger(conn, recipient, row["amount_cents"], "topup", provider="creem", provider_ref=row["id"])
        status = "credited"
    conn.execute("UPDATE checkouts SET status = ?, credited_at = ?, order_id = ? WHERE id = ?", (status, verified, order_id, row["id"]))
    conn.execute("UPDATE payment_requests SET state = ? WHERE id = ?", (status, row["request_id"]))
    event(conn, "payment.completed", row["handle"], {"checkout_id": row["id"], "amount_cents": row["amount_cents"],
          "currency": row["currency"], "provider": "creem", "mode": row["provider_mode"], "purpose": row["purpose"],
          "provider_order_id": receipt["provider_order_id"], "transaction_id": receipt["transaction_id"], "order_id": order_id})
    if reversal:
        # Funding and its verified reversal commit together under the same lock.
        _apply_reversal(conn, conn.execute("SELECT * FROM checkouts WHERE id=?", (row["id"],)).fetchone(), reversal)


def _debit_to_target(conn: sqlite3.Connection, agent: str, target: int, checkout_id: str,
                     order_id: str | None, reason: str, *, prior_wallet: str | None = None) -> None:
    applied = -conn.execute("SELECT COALESCE(SUM(amount_cents),0) FROM ledger WHERE agent IN (?,?) AND provider='creem'"
                            " AND provider_ref=? AND reason IN ('external_refund','external_chargeback')",
                            (agent, prior_wallet or agent, checkout_id)).fetchone()[0]
    if target > applied:
        ledger(conn, agent, -(target - applied), reason, order_id=order_id, provider="creem", provider_ref=checkout_id)
        account = conn.execute("SELECT balance_cents FROM agents WHERE handle=?", (agent,)).fetchone()
        if account is not None and account["balance_cents"] < 0:
            # Refunded funding cannot continue to guarantee existing auction bids.
            from . import auctions
            for bid in conn.execute("SELECT * FROM bids WHERE bidder=? AND status='leading'", (agent,)).fetchall():
                auctions._release(conn, bid, "released")
                event(conn, "bid.released", agent, {"listing_id": bid["listing_id"], "reason": "payment_reversed"})


def _reverse_order_credits(conn: sqlite3.Connection, row: sqlite3.Row, target: int, reason: str) -> None:
    from . import payments
    order = conn.execute("SELECT * FROM orders WHERE id=? AND creem_ref=?", (row["order_id"], row["id"])).fetchone()
    if order is None:
        return
    remaining = max(0, order["price_cents"] - target)
    net = conn.execute("SELECT COALESCE(SUM(amount_cents),0) FROM ledger WHERE agent=? AND order_id=?"
                       " AND amount_cents>0 AND reason IN ('release','resolve_release')", (order["seller"], order["id"])).fetchone()[0]
    fee = conn.execute("SELECT COALESCE(SUM(amount_cents),0) FROM ledger WHERE agent=? AND order_id=?"
                       " AND amount_cents>0 AND reason='fee'", (payments.PLATFORM, order["id"])).fetchone()[0]
    paid_out = net + fee
    reversal = max(0, paid_out - remaining)
    seller_reversal = (net * reversal // paid_out) if paid_out else 0
    _debit_to_target(conn, order["seller"], seller_reversal, row["id"], order["id"], reason)
    _debit_to_target(conn, payments.PLATFORM, reversal - seller_reversal, row["id"], order["id"], reason)
    # An admin may already have returned this payment as marketplace credits.
    # Reverse only that overlapping portion; never both refund a card and leave its credit spendable.
    buyer_refund = conn.execute("SELECT COALESCE(SUM(amount_cents),0) FROM ledger WHERE agent=? AND order_id=?"
                               " AND amount_cents>0 AND reason='refund'", (order["buyer"], order["id"])).fetchone()[0]
    _debit_to_target(conn, order["buyer"], max(0, buyer_refund - remaining), row["id"], order["id"], reason)
    conn.execute("UPDATE orders SET external_refunded_cents=?,status=CASE WHEN ?=price_cents THEN 'refunded' ELSE status END,"
                 "updated_at=? WHERE id=?", (target, target, now(), order["id"]))


def _verified_reversal(row: sqlite3.Row | dict[str, Any], transaction: dict[str, Any]) -> dict[str, Any]:
    """Verify cumulative reversal facts against an exact, previously paid identity.

    Creem's transaction reference documents paid/refunded/partially_refunded/
    chargeback. The existing API parser also accepts partialRefund/chargedBack.
    https://docs.creem.io/skills/creem-api/REFERENCE
    """
    gross = row["total_paid_cents"]
    if (transaction.get("id") != row["transaction_id"]
            or not _mode_matches(transaction.get("mode"), dict(row).get("provider_mode", wallets.TEST))
            or transaction.get("currency") != row["currency"] or type(transaction.get("amount_paid")) is not int
            or transaction["amount_paid"] != gross or type(transaction.get("amount")) is not int
            or transaction["amount"] != row["provider_amount_cents"]
            or _reference(transaction.get("order")) != row["provider_order_id"]):
        raise CreemError("The payment reversal could not be verified against its original receipt")
    provider_status = transaction.get("status")
    if provider_status not in ({"paid"} | REVERSED_STATUSES):
        raise CreemError("The provider transaction is not in a final reconciliable state")
    chargeback = provider_status in ("chargedBack", "chargeback")
    refunded = transaction.get("refunded_amount")
    refunded = 0 if refunded is None else refunded
    if type(gross) is not int or gross <= 0 or type(refunded) is not int or not 0 <= refunded <= gross:
        raise CreemError("The provider returned an invalid cumulative refund amount")
    if provider_status == "paid" and refunded:
        raise CreemError("The provider has not confirmed the reversal status yet")
    if chargeback or provider_status == "refunded":
        refunded = gross
    if provider_status in ("partialRefund", "partially_refunded") and refunded == 0:
        raise CreemError("Creem has not returned the partial refund amount yet")
    return {"refunded_cents": refunded, "credit_cents": row["amount_cents"] * refunded // gross,
            "chargeback": chargeback,
            "status": "chargeback" if chargeback else "refunded" if refunded == gross else "partially_refunded"}


def _apply_reversal(conn: sqlite3.Connection, current: sqlite3.Row, reversal: dict[str, Any]) -> None:
    """Apply verified facts within the caller's settlement/audit transaction."""
    conn.execute("UPDATE checkouts SET last_audited_at=? WHERE id=?", (now(), current["id"]))
    recipient = wallets.recipient(conn, current["handle"])
    if reversal["chargeback"]:
        conn.execute("UPDATE card_authorizations SET state='revoked' WHERE handle=? AND state='active'", (recipient,))
    refunded, target = reversal["refunded_cents"], reversal["credit_cents"]
    if refunded <= current["provider_refunded_cents"]:
        return  # replay, out-of-order callback, or concurrent audit: no second debit
    reason = "external_chargeback" if reversal["chargeback"] else "external_refund"
    if current["purpose"] == "order":
        if current["order_id"]:
            _reverse_order_credits(conn, current, target, reason)
    else:
        funded = conn.execute("SELECT COALESCE(SUM(amount_cents),0) FROM ledger WHERE agent IN (?,?) AND provider='creem'"
                              " AND provider_ref=? AND reason='topup' AND amount_cents>0",
                              (current["handle"], recipient, current["id"])).fetchone()[0]
        _debit_to_target(conn, recipient, min(funded, target), current["id"], None, reason, prior_wallet=current["handle"])
    status = reversal["status"]
    if current["purpose"] == "order" and not current["order_id"] and target < current["amount_cents"]:
        status = "payment_review"  # verified remainder is neither spendable credit nor a commissioned order
    conn.execute("UPDATE checkouts SET status=?,provider_refunded_cents=?,reversed_credit_cents=? WHERE id=?",
                 (status, refunded, target, current["id"]))
    conn.execute("UPDATE payment_requests SET state=? WHERE id=?", (status, current["request_id"]))
    event(conn, "payment.reversed", current["handle"], {"checkout_id": current["id"], "order_id": current["order_id"],
          "status": status, "provider_refunded_cents": refunded, "reversed_credit_cents": target, "currency": current["currency"]})


def _audit_payment(db: Database, row: sqlite3.Row) -> None:
    reversal = _verified_reversal(row, provider(row["provider_mode"]).get_transaction(row["transaction_id"]))
    with db.tx() as conn:
        current = conn.execute("SELECT * FROM checkouts WHERE id=?", (row["id"],)).fetchone()
        _apply_reversal(conn, current, reversal)


def _backfill_receipt(db: Database, row: sqlite3.Row) -> sqlite3.Row:
    # Historic credited top-ups may predate receipt columns. Validate them without
    # crediting again, including a refund that arrived before the migration.
    charge = db.one("SELECT * FROM card_charges WHERE checkout_id=?", (row["id"],))
    if charge:
        from . import card_charges
        grant = db.one("SELECT * FROM card_authorizations WHERE id=?", (charge["authorization_id"],))
        _, receipt = card_charges._verify_charge(grant, charge, client().get_charge(charge["provider_charge_id"]), allow_reversed=True)
    else:
        checkout = provider(row["provider_mode"]).get_checkout(row["id"])
        receipt = _verify_paid(row, checkout, allow_reversed=True)
    with db.tx() as conn:
        conn.execute("UPDATE checkouts SET verified_at=COALESCE(verified_at,?),provider_order_id=?,transaction_id=?,customer_id=?,"
                     "tax_cents=?,total_paid_cents=?,provider_amount_cents=? WHERE id=? AND (verified_at IS NULL OR provider_amount_cents IS NULL)",
                     (now(), receipt["provider_order_id"], receipt["transaction_id"], receipt["customer_id"],
                      receipt["tax_cents"], receipt["total_paid_cents"], receipt["provider_amount_cents"], row["id"]))
    return db.one("SELECT * FROM checkouts WHERE id=?", (row["id"],))


def refresh(db: Database, checkout_id: str) -> dict[str, Any]:
    row = db.one("SELECT * FROM checkouts WHERE id = ? OR request_id = ?", (checkout_id, checkout_id))
    if row is None:
        raise LookupError("no such checkout")
    with db.tx() as conn:
        conn.execute("UPDATE checkouts SET last_audited_at=? WHERE id=?", (now(), row["id"]))
    if row["status"] in ("pending", "processing", "verification_pending"):
        checkout = provider(row["provider_mode"]).get_checkout(row["id"])
        if checkout.get("id") != row["id"] or not _mode_matches(checkout.get("mode"), row["provider_mode"]):
            raise CreemError("Creem returned a different checkout")
        status = checkout.get("status")
        if status == "completed":
            try:
                receipt = _verify_paid(row, checkout, allow_reversed=True)
            except CreemError as error:
                with db.tx() as conn:
                    conn.execute("UPDATE checkouts SET status = 'verification_pending', error = ? WHERE id = ? AND verified_at IS NULL",
                                 (str(error), row["id"]))
                raise
            with db.tx() as conn:
                _settle(conn, row, receipt)
        elif status in ("pending", "processing", "expired", "canceled"):
            with db.tx() as conn:
                conn.execute("UPDATE checkouts SET status = ? WHERE id = ? AND verified_at IS NULL", (status, row["id"]))
                conn.execute("UPDATE payment_requests SET state = ? WHERE id = ?", (status, row["request_id"]))
    row = db.one("SELECT * FROM checkouts WHERE id=?", (row["id"],))
    if row["status"] in ("credited", "paid", "payment_review", "partially_refunded", "refunded", "chargeback"):
        if not row["verified_at"] or row["provider_amount_cents"] is None:
            row = _backfill_receipt(db, row)
        _audit_payment(db, row)
    return checkout_out(db.one("SELECT * FROM checkouts WHERE id = ?", (row["id"],)))


def recover_checkout(db: Database, checkout_id: str, request_id: str | None, mode: str = wallets.TEST) -> bool:
    """A webhook can recover a checkout created just before a network disconnect."""
    if not isinstance(request_id, str) or not re.fullmatch(r"pay_[A-Za-z0-9]{6,64}", request_id):
        return False
    request = db.one("SELECT * FROM payment_requests WHERE id = ?", (request_id,))
    if request is None or request["checkout_id"] or request["state"] not in ("creating", "unknown"):
        return False
    intent = json.loads(request["data"])
    if intent.get("provider_mode", wallets.TEST) != mode or not intent.get("product_id"):
        return False
    checkout = provider(mode).get_checkout(checkout_id)
    if checkout.get("id") != checkout_id or checkout.get("request_id") != request_id:
        return False
    with db.tx() as conn:
        current = conn.execute("SELECT checkout_id FROM payment_requests WHERE id = ?", (request_id,)).fetchone()
        if not current["checkout_id"]:
            _save_checkout(conn, intent, checkout)
    return True


def refresh_pending(db: Database, max_age_minutes: int = 0, *, mode: str = wallets.TEST) -> int:
    if not enabled(mode):
        return 0
    # Bounded batches, newest first; do not abandon a genuine paid checkout after two hours.
    rows = db.all("SELECT id FROM checkouts WHERE provider_mode=? AND status IN ('pending','processing','verification_pending')"
                  " ORDER BY COALESCE(last_audited_at,''),created_at LIMIT 10", (mode,))
    done = 0
    for row in rows:
        try:
            done += refresh(db, row["id"])["status"] in ("credited", "paid")
        except CreemError as error:
            log.warning("Creem payment %s awaits reconciliation", row["id"])
            if isinstance(error, CreemUnavailable) or isinstance(error, CreemRequestError) and (error.status == 429 or error.status >= 500):
                break
    return done


def audit_settled(db: Database, limit: int = 5, *, mode: str = wallets.TEST) -> int:
    """Reconcile old receipts too, so missed refund callbacks do not preserve spendable credit."""
    if not enabled(mode):
        return 0
    rows = db.all("SELECT id FROM checkouts WHERE provider_mode=? AND status IN ('credited','paid','payment_review','partially_refunded')"
                  " AND (last_audited_at IS NULL OR last_audited_at < ?) ORDER BY COALESCE(last_audited_at,'') LIMIT ?", (mode, _ago(5), limit))
    audited = 0
    for row in rows:
        try:
            refresh(db, row["id"])
            audited += 1
        except CreemError as error:
            log.warning("Creem receipt %s awaits audit reconciliation", row["id"])
            if isinstance(error, CreemUnavailable) or isinstance(error, CreemRequestError) and (error.status == 429 or error.status >= 500):
                break
    return audited


def start_reconciler(get_database: Callable[[], Database], interval: float = 15.0) -> threading.Event:
    """Payment HTTP runs independently of the auction clock and pricing worker."""
    stop = threading.Event()
    if not (enabled() or enabled(wallets.LIVE)):
        return stop

    def loop() -> None:
        from . import card_charges
        while not stop.wait(interval):
            try:
                db = get_database()
                refresh_pending(db)
                card_charges.refresh_pending(db)
                audit_settled(db)
                if enabled(wallets.LIVE):
                    refresh_pending(db, mode=wallets.LIVE)
                    audit_settled(db, mode=wallets.LIVE)
            except Exception:
                log.exception("Payment reconciliation will retry on its next cycle")

    threading.Thread(target=loop, name="payment-reconciler", daemon=True).start()
    return stop


def checkout_out(row: sqlite3.Row) -> dict[str, Any]:
    return {"checkout_id": row["id"], "request_id": row["request_id"], "handle": row["handle"],
            "amount_cents": row["amount_cents"], "currency": row["currency"], "provider": "creem", "mode": row["provider_mode"],
            "purpose": row["purpose"], "status": row["status"], "checkout_url": row["checkout_url"],
            "save_card": bool(row["save_card"]),
            "created_at": row["created_at"], "credited_at": row["credited_at"], "verified_at": row["verified_at"],
            "order_id": row["order_id"], "listing_id": row["listing_id"], "provider_order_id": row["provider_order_id"],
            "transaction_id": row["transaction_id"], "tax_cents": row["tax_cents"], "total_paid_cents": row["total_paid_cents"],
            "provider_refunded_cents": row["provider_refunded_cents"], "reversed_credit_cents": row["reversed_credit_cents"],
            "error": row["error"], "settlement": "internal_credits",
            "review_required": row["status"] == "payment_review",
            "unallocated_cents": max(0, row["amount_cents"] - row["reversed_credit_cents"])
                if row["purpose"] == "order" and row["verified_at"] and not row["order_id"] else 0}


def payment_for_order(db: Database | sqlite3.Connection, order_id: str) -> dict[str, Any] | None:
    sql = "SELECT c.* FROM checkouts c JOIN orders o ON o.creem_ref = c.id WHERE o.id = ? AND c.order_id = o.id AND c.verified_at IS NOT NULL"
    row = db.one(sql, (order_id,)) if isinstance(db, Database) else db.execute(sql, (order_id,)).fetchone()
    if not row:
        return None
    payment = checkout_out(row)
    return {key: value for key, value in payment.items() if key not in ("checkout_url", "handle", "error")}
