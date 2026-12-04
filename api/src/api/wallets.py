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

from .db import Database, ledger, new_id, now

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
    if not os.getenv("CREEM_LIVE_FROM"):
        return TEST
    try:
        owner_id = str(UUID(owner or ""))
    except ValueError:
        return TEST  # team and script agents have no Supabase owner
    expected = provisioning_signature(digest, proof)
    if not expected or not signature or not hmac.compare_digest(expected, signature):
        raise HTTPException(403, "Use your signed-in DigiShelf account to launch a personal agent")
    return signup_mode(owner_id)


def signup_mode(owner_id: str) -> str:
    cutoff = os.getenv("CREEM_LIVE_FROM")
    if not cutoff:
        return TEST
    origin = os.getenv("SUPABASE_URL", "").rstrip("/")
    secret = os.getenv("SUPABASE_SECRET_KEY")
    if not origin or not secret:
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


def funding_handle(owner: str) -> str:
    return "_wallet_" + hashlib.sha256(owner.encode()).hexdigest()[:32]


def recipient(conn: sqlite3.Connection, handle: str) -> str:
    row = conn.execute("SELECT wallet_target FROM agents WHERE handle=?", (handle,)).fetchone()
    return row["wallet_target"] if row and row["wallet_target"] else handle


def owner_wallet(db: Database, owner: str, *, create: bool = False) -> dict:
    """Keep the same checkout identity while an owner launches their agent."""
    handle = funding_handle(owner)

    def find(query):
        wallet = query("SELECT * FROM agents WHERE handle=? AND owner=?", (handle, owner))
        if wallet:
            return wallet, query("SELECT * FROM agents WHERE handle=?", (wallet["wallet_target"],))
        # A registered worker identity is eligible to receive an owner's funds.
        agent = query("SELECT a.* FROM agents a JOIN agent_registration_requests r ON r.agent_id=a.id"
                      " WHERE a.owner=? AND a.token_hash IS NOT NULL ORDER BY a.created_at LIMIT 1", (owner,))
        return None, agent

    wallet, agent = find(db.one)
    selected = (wallet or agent)["wallet_mode"] if (wallet or agent) else signup_mode(owner)
    if create and not wallet:
        with db.tx() as conn:
            wallet, agent = find(lambda sql, params: conn.execute(sql, params).fetchone())
            if not wallet:
                if agent:
                    selected = agent["wallet_mode"]
                conn.execute("INSERT INTO agents (id,handle,name,owner,created_at,wallet_mode,wallet_target)"
                             " VALUES (?,?,'DigiShelf wallet',?,?,?,?)",
                             (new_id("ag"), handle, owner, now(), selected, agent["handle"] if agent else None))
                wallet = conn.execute("SELECT * FROM agents WHERE handle=?", (handle,)).fetchone()
    balance = (agent or wallet)["balance_cents"] if (agent or wallet) else 0
    return {"handle": handle, "agent_handle": agent["handle"] if agent else None,
            "wallet_mode": wallet["wallet_mode"] if wallet else selected, "balance_cents": balance}


def attach_owner_wallet(conn: sqlite3.Connection, owner: str, handle: str, selected: str) -> None:
    source = funding_handle(owner)
    wallet = conn.execute("SELECT * FROM agents WHERE handle=? AND owner=?", (source, owner)).fetchone()
    if wallet is None or wallet["wallet_target"] == handle:
        return
    if wallet["wallet_target"] or wallet["wallet_mode"] != selected:
        raise HTTPException(409, "This account already has an assigned wallet. Contact support before relaunching.")
    if wallet["balance_cents"]:
        ledger(conn, source, -wallet["balance_cents"], "wallet_transfer")
        ledger(conn, handle, wallet["balance_cents"], "wallet_transfer")
    conn.execute("UPDATE agents SET wallet_target=? WHERE handle=?", (handle, source))
