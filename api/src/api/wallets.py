"""Financial boundaries for demo agents and verified live owner accounts."""
from __future__ import annotations

import hashlib
import hmac
import os
import sqlite3
from datetime import datetime
from uuid import UUID

import httpx
from fastapi import HTTPException

TEST = "test"
LIVE = "live"


def mode(conn: sqlite3.Connection, handle: str) -> str:
    row = conn.execute("SELECT wallet_mode FROM agents WHERE handle=?", (handle,)).fetchone()
    if row is None:
        raise LookupError("Unknown wallet")
    return row["wallet_mode"]


def require_compatible(conn: sqlite3.Connection, buyer: str, seller: str) -> None:
    if mode(conn, buyer) != mode(conn, seller):
        raise HTTPException(409, "Live and sandbox wallets cannot trade with each other")


def provisioning_signature(digest: str, proof: str) -> str:
    key = os.getenv("SUPABASE_SECRET_KEY", "")
    if not key:
        return ""
    return hmac.new(key.encode(), f"digishelf-wallet:v1:{digest}:{proof}".encode(), hashlib.sha256).hexdigest()


def new_wallet(owner: str | None, digest: str, proof: str, signature: str | None) -> str:
    cutoff = os.getenv("CREEM_LIVE_FROM")
    if not cutoff:
        return TEST
    try:
        owner_id = str(UUID(owner or ""))
    except ValueError:
        return TEST  # team and script agents have no Supabase owner
    expected = provisioning_signature(digest, proof)
    if not expected or not signature or not hmac.compare_digest(expected, signature):
        raise HTTPException(403, "Use your signed-in DigiShelf account to launch a personal agent")
    origin = os.getenv("SUPABASE_URL", "").rstrip("/")
    secret = os.environ["SUPABASE_SECRET_KEY"]
    if not origin:
        raise HTTPException(503, "Wallet account verification unavailable")
    headers = {"apikey": secret}
    if secret.startswith("eyJ"):
        headers["Authorization"] = f"Bearer {secret}"
    try:
        response = httpx.get(f"{origin}/auth/v1/admin/users/{owner_id}", headers=headers, timeout=5)
        response.raise_for_status()
        owner_record = response.json()
        created = datetime.fromisoformat(owner_record["created_at"])
        start = datetime.fromisoformat(cutoff)
        if str(UUID(owner_record["id"])) != owner_id or not created.tzinfo or not start.tzinfo:
            raise ValueError("unverified account")
    except (httpx.HTTPError, ValueError, KeyError, TypeError) as exc:
        raise HTTPException(503, "Could not verify the wallet account's signup date") from exc
    return LIVE if created >= start else TEST
