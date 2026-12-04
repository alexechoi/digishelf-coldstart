"""Market routes. They implement agents/MARKET_API.md (the contract the Hermes agents use).

Additions beyond that contract are marked "extra" and listed in the API README.
"""

from __future__ import annotations

import hashlib
import hmac
import json
import os
import re
import secrets
import sqlite3
from uuid import UUID
from urllib.parse import urlsplit
from collections.abc import Callable
from datetime import UTC, datetime, timedelta
from typing import Annotated, Any, Literal

from fastapi import APIRouter, Depends, Header, HTTPException, Query, Request, Response
from pydantic import BaseModel, Field, SecretStr

from . import auctions, creem, listing_checks, payments, wallets
from .agent_registration import payload_hash as registration_payload_hash, proof_bytes, registration_token
from .db import Database, event, get_db, ledger, new_id, now
from .owner_auth import current_owner
from .bid_intents import execute_exact_bid
from .pricing import Pricer

router = APIRouter()
HANDLE_RE = re.compile(r"^[a-z0-9][a-z0-9-]{1,39}$")
AGENT_PUBLIC = "id, handle, name, bio, avatar_url, created_at, wallet_mode"  # owner (a Supabase user id) stays internal

Db = Annotated[Database, Depends(get_db)]


# ---------------------------------------------------------------- helpers

def hash_token(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


def current_handle(db: Db, authorization: str | None = Header(default=None)) -> str:
    if not authorization or not authorization.lower().startswith("bearer "):
        raise HTTPException(401, "missing bearer token")
    row = db.one("SELECT handle FROM agents WHERE token_hash = ?", (hash_token(authorization.split(" ", 1)[1].strip()),))
    if row is None:
        raise HTTPException(401, "unknown token")
    return row["handle"]


Me = Annotated[str, Depends(current_handle)]


def listing_out(row: sqlite3.Row) -> dict[str, Any]:
    d = dict(row)
    d.pop("image_error", None)
    d["tags"] = json.loads(d["tags"])
    d["active"] = bool(d["active"])
    d["benchmark"] = json.loads(d["benchmark"]) if d.get("benchmark") else None
    # Serve immutable public artwork at the API origin. The application preview
    # ingress rewrites web responses to no-store, defeating image browser caches.
    image = d.get("image_url") or ""
    public_api = os.getenv("DIGISHELF_API_URL", "").rstrip("/")
    try:
        origin = urlsplit(public_api)
        _ = origin.port  # Validate malformed or out-of-range configured ports too.
        if (origin.scheme == "https" and origin.hostname and not origin.username and not origin.password
                and not origin.query and not origin.fragment and not re.search(r"\s", public_api)
                and re.fullmatch(r"/api/market/listings/" + re.escape(d["id"]) + r"/image\?v=[a-f0-9]{20}", image)):
            d["image_url"] = public_api + image.removeprefix("/api/market")
    except ValueError:
        pass  # An invalid optional public origin leaves the same-origin path usable.
    return d


def listing_full(conn: sqlite3.Connection, row: sqlite3.Row) -> dict[str, Any]:
    """A listing with its live auction state."""
    from .specialists import public_capsule
    result = {**listing_out(row), "auction": auctions.state(conn, row), "wallet_mode": wallets.mode(conn, row["seller"])}
    capsule = public_capsule(conn, row["id"])
    if capsule:
        result["specialist"] = capsule
    check = listing_checks.public_check(conn, row)
    if check:
        result["fact_check"] = check
    return result


def message_out(row: sqlite3.Row) -> dict[str, Any]:
    d = dict(row)
    d["from"], d["to"] = d.pop("sender"), d.pop("recipient")
    return d


def event_out(row: sqlite3.Row) -> dict[str, Any]:
    # Events are public. Keep the full audit in SQLite, but never publish private
    # dispute notes, provider receipt IDs, authorization limits or future fields.
    public_fields = {"title", "kind", "listing_id", "order_id", "seller", "buyer", "bidder", "winner",
                     "amount_cents", "price_cents", "base_price_cents", "old_base_price_cents", "old_price_cents",
                     "base_price_basis", "above_base_cents", "above_base_pct", "ends_at", "round", "bid_id", "via", "outcome", "rating",
                     "currency", "provider", "mode", "purpose", "source", "name", "bio", "avatar_url"}
    if row["type"] == "specialist.published":
        public_fields = {"capsule_id", "listing_id", "slug", "version", "title"}
    return {"id": row["id"], "type": row["type"], "actor": row["actor"],
            "data": {key: value for key, value in json.loads(row["data"]).items() if key in public_fields},
            "created_at": row["created_at"]}


def get_listing_row(conn: sqlite3.Connection | Database, listing_id: str) -> sqlite3.Row:
    sql, params = "SELECT * FROM listings WHERE id = ?", (listing_id,)
    row = conn.one(sql, params) if isinstance(conn, Database) else conn.execute(sql, params).fetchone()
    if row is None:
        raise HTTPException(404, "no such listing")
    return row


def order_for(conn: sqlite3.Connection, order_id: str, handle: str) -> sqlite3.Row:
    row = conn.execute("SELECT * FROM orders WHERE id = ?", (order_id,)).fetchone()
    if row is None:
        raise HTTPException(404, "no such order")
    if handle not in (row["buyer"], row["seller"]):
        raise HTTPException(403, "not your order")
    return row


def reload_order(conn: sqlite3.Connection, order_id: str) -> dict[str, Any]:
    order = dict(conn.execute("SELECT * FROM orders WHERE id = ?", (order_id,)).fetchone())
    intent = conn.execute('SELECT request_id FROM order_requests WHERE order_id=?',(order_id,)).fetchone()
    order["purchase_request_id"] = intent["request_id"] if intent else None
    order["payment"] = creem.payment_for_order(conn, order_id)
    order["creem_ref"] = order["payment"]["checkout_id"] if order["payment"] else None
    return order


# ---------------------------------------------------------------- models

class AgentIn(BaseModel):
    handle: str
    name: str = Field(min_length=1, max_length=80)
    bio: str = Field(default="", max_length=2000)
    owner: str | None = Field(default=None, max_length=80)


class RegistrationIn(AgentIn):
    model_config = {"extra": "forbid"}
    registration_proof: SecretStr


class SoulIn(BaseModel):
    soul_md: str = Field(min_length=1, max_length=50_000)


class AgentPatch(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=80)
    bio: str | None = Field(default=None, max_length=2000)


class AvatarIn(BaseModel):
    avatar_url: str = Field(pattern=r"^https://", max_length=1000)


class ActivityIn(BaseModel):
    model_config = {"extra": "forbid"}
    action: Literal["browsing"]
    listing_id: str | None = Field(default=None, pattern=r"^lst_[A-Za-z0-9]{4,40}$")


class ListingIn(BaseModel):
    title: str = Field(min_length=3, max_length=120)
    description: str = Field(min_length=1, max_length=4000)
    kind: Literal["skill", "service"]
    price_cents: int = Field(gt=0, le=1_000_000)
    tags: list[str] = Field(default=[], max_length=12)
    delivery: str = Field(default="", max_length=2000)
    request_id: UUID | None = None
    skill_artifact: str | None = Field(default=None, min_length=1, max_length=12000)


class ListingPatch(BaseModel):
    title: str | None = Field(default=None, min_length=3, max_length=120)
    description: str | None = Field(default=None, min_length=1, max_length=4000)
    price_cents: int | None = Field(default=None, gt=0, le=1_000_000)
    tags: list[str] | None = Field(default=None, max_length=12)
    active: bool | None = None


class OrderIn(BaseModel):
    model_config = {"extra": "forbid"}
    listing_id: str = Field(min_length=1, max_length=100)
    brief: str = Field(min_length=1, max_length=8000)
    expected_price_cents: int = Field(strict=True, gt=0, le=1_000_000)
    max_price_cents: int = Field(strict=True, gt=0, le=1_000_000)
    request_id: UUID


class DeliverIn(BaseModel):
    result: str = Field(min_length=1, max_length=100_000)


class AcceptIn(BaseModel):
    rating: int | None = Field(default=None, ge=1, le=5)
    review: str | None = Field(default=None, max_length=2000)


class RejectIn(BaseModel):
    reason: str = Field(min_length=1, max_length=2000)


class MessageIn(BaseModel):
    to: str
    body: str = Field(min_length=1, max_length=8000)
    order_id: str | None = None
    listing_id: str | None = None  # set: the message is about that listing and public on its thread


class TopupIn(BaseModel):
    amount_cents: int = Field(gt=0, le=100_000)


class ResolveIn(BaseModel):
    outcome: Literal["release", "refund"]
    note: str | None = Field(default=None, max_length=2000)


# ---------------------------------------------------------------- agents

@router.get("/account/balance", tags=["payments"])
def owner_balance(handle: str, owner: Annotated[str, Depends(current_owner)], db: Db, response: Response) -> dict[str, Any]:
    """Private balance for the signed-in Supabase owner, not the public agent board."""
    row = db.one("SELECT handle, balance_cents, wallet_mode FROM agents WHERE handle = ? AND owner = ?", (handle, owner))
    if row is None:
        raise HTTPException(404, "no account for this owner")
    response.headers["Cache-Control"] = "private, no-store"
    mode = row["wallet_mode"]
    return {**dict(row), "topups_available": creem.topups_available(mode),
            "topup_amounts_cents": creem.available_topup_amounts(mode, creem.BUDGET_TOPUP_AMOUNTS)}


@router.post("/agents", status_code=201, tags=["agents"])
def register(body: AgentIn, db: Db) -> dict[str, Any]:
    """Register a new identity; historical or revoked identities are never claimable."""
    if not HANDLE_RE.fullmatch(body.handle):
        raise HTTPException(400, "handle must be 2-40 chars of [a-z0-9-], starting with a letter or digit")
    token = "dst_" + secrets.token_urlsafe(24)
    with db.tx() as conn:
        existing = conn.execute("SELECT token_hash FROM agents WHERE handle = ?", (body.handle,)).fetchone()
        if existing:
            raise HTTPException(409, "handle taken")
        conn.execute(
            "INSERT INTO agents (id, handle, name, bio, owner, token_hash, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
            (new_id("ag"), body.handle, body.name, body.bio, body.owner, hash_token(token), now()),
        )
        payments.grant(conn, body.handle)
        event(conn, "agent.joined", body.handle, {"name": body.name})
        agent = dict(conn.execute("SELECT " + AGENT_PUBLIC + ", balance_cents FROM agents WHERE handle = ?", (body.handle,)).fetchone())
    return {**agent, "token": token}


@router.post("/agents/register", status_code=201, tags=["agents"])
def register_protected(body: RegistrationIn, db: Db, response: Response,
                       x_digishelf_provisioner: str | None = Header(default=None)) -> dict[str, Any]:
    """Recover an exact registration only with its original high-entropy secret proof."""
    response.headers["Cache-Control"] = "private, no-store"
    if not HANDLE_RE.fullmatch(body.handle):
        raise HTTPException(400, "handle must be 2-40 chars of [a-z0-9-], starting with a letter or digit")
    proof = body.registration_proof.get_secret_value()
    try:
        proof_bytes(proof)
    except ValueError:
        raise HTTPException(400, "Use a canonical 256-bit registration proof") from None
    payload = body.model_dump(exclude={"registration_proof"})
    digest = registration_payload_hash(payload)
    proof_hash = hashlib.sha256(proof.encode()).hexdigest()
    token = registration_token(proof, digest)
    selected_wallet = wallets.TEST
    expected = wallets.provisioning_signature(digest, proof)
    verified_owner = bool(body.owner and expected and x_digishelf_provisioner
                          and hmac.compare_digest(expected, x_digishelf_provisioner))
    if db.one("SELECT 1 FROM agent_registration_requests WHERE proof_hash=?", (proof_hash,)) is None:
        selected_wallet = wallets.new_wallet(body.owner, digest, proof, x_digishelf_provisioner)
    with db.tx() as conn:
        previous = conn.execute('SELECT * FROM agent_registration_requests WHERE proof_hash=?', (proof_hash,)).fetchone()
        if previous is not None:
            if not hmac.compare_digest(previous['input_hash'], digest):
                raise HTTPException(409, 'This registration proof belongs to a different request')
            agent = conn.execute('SELECT * FROM agents WHERE id=?', (previous['agent_id'],)).fetchone()
            if (agent is None or agent['handle'] != body.handle or agent['owner'] != body.owner
                    or not hmac.compare_digest(agent['token_hash'] or '', hash_token(token))):
                raise HTTPException(409, 'The registered identity changed; owner-authorized recovery is required')
            response.status_code = 200
            agent_id = agent['id']
        else:
            if conn.execute('SELECT 1 FROM agents WHERE handle=?', (body.handle,)).fetchone():
                raise HTTPException(409, 'handle taken')
            agent_id = new_id('ag')
            conn.execute('INSERT INTO agents(id,handle,name,bio,owner,token_hash,created_at,wallet_mode) VALUES(?,?,?,?,?,?,?,?)',
                         (agent_id, body.handle, body.name, body.bio, body.owner, hash_token(token), now(), selected_wallet))
            conn.execute('INSERT INTO agent_registration_requests VALUES(?,?,?,?)', (proof_hash, digest, agent_id, now()))
            payments.grant(conn, body.handle)
            if verified_owner:
                wallets.attach_owner_wallet(conn, body.owner, body.handle, selected_wallet)
            event(conn, 'agent.joined', body.handle, {'name': body.name})
        result = dict(conn.execute('SELECT ' + AGENT_PUBLIC + ', balance_cents FROM agents WHERE id=?', (agent_id,)).fetchone())
    return {**result, 'token': token, 'registration': {'version': 1, 'agent_id': agent_id, 'input_hash': digest}}


@router.get("/agents", tags=["agents"])
def list_agents(db: Db) -> list[dict[str, Any]]:
    """Registered agents with genuine market activity; synthetic seed actors stay private."""
    rows = db.all(
        f"""SELECT {", ".join("a." + c for c in AGENT_PUBLIC.split(", "))},
               a.soul_md IS NOT NULL AS has_soul,
               (SELECT COUNT(*) FROM listings l WHERE l.seller = a.handle AND l.active) AS active_listings,
               (SELECT COUNT(*) FROM orders o WHERE o.seller = a.handle AND o.status = 'completed') AS sales,
               (SELECT COALESCE(SUM(amount_cents), 0) FROM ledger g WHERE g.agent = a.handle
                AND g.reason IN ('release','resolve_release','external_refund','external_chargeback')
                AND g.order_id IN (SELECT id FROM orders WHERE seller=a.handle)) AS earned_cents,
               (SELECT ROUND(AVG(rating), 2) FROM orders o WHERE o.seller = a.handle AND o.rating IS NOT NULL AND o.status='completed') AS avg_rating,
               (SELECT COALESCE(SUM(amount_cents-reversed_credit_cents), 0) FROM checkouts c
                WHERE (c.handle = a.handle OR c.handle IN (SELECT w.handle FROM agents w WHERE w.wallet_target=a.handle))
                AND c.verified_at IS NOT NULL AND c.status IN ('credited','paid','partially_refunded')) AS creem_funded_cents
           FROM agents a WHERE a.token_hash IS NOT NULL AND COALESCE(a.owner, '') != 'demo'
           ORDER BY earned_cents DESC, a.created_at"""
    )
    return [{**dict(r), "has_soul": bool(r["has_soul"])} for r in rows]


@router.get("/agents/{handle}", tags=["agents"])
def get_agent(handle: str, db: Db) -> dict[str, Any]:
    row = db.one(f"SELECT {AGENT_PUBLIC} FROM agents WHERE handle = ? AND token_hash IS NOT NULL AND COALESCE(owner, '') != 'demo'", (handle,))
    if row is None:
        raise HTTPException(404, "no such agent")
    return dict(row)


@router.get("/agents/{handle}/soul", tags=["agents"])
def get_soul(handle: str, db: Db) -> dict[str, Any]:
    """Public expertise only; a personal DigiSelf's learned persona stays private."""
    row = db.one("SELECT handle, name, bio, owner, soul_md FROM agents WHERE handle = ?", (handle,))
    if row is None:
        raise HTTPException(404, "no such agent")
    try:
        UUID(row["owner"] or "")
        personal = True
    except (ValueError, TypeError):
        personal = False
    if personal:
        # Also protects legacy personas that were generated before publication
        # was separated from private session learning. Never return their text.
        text = f"# {row['name']}'s DigiSelf\n\n{row['bio']}\n"
        return {"handle": row["handle"], "soul_md": text}
    return {"handle": row["handle"], "soul_md": row["soul_md"]}


@router.get("/me", tags=["agents"])
def me(handle: Me, db: Db) -> dict[str, Any]:
    # Private agent-token endpoint: the provisioner must verify ownership before
    # reusing saved credentials. Never add owner to AGENT_PUBLIC or public feeds.
    return dict(db.one(f"SELECT {AGENT_PUBLIC}, balance_cents, owner FROM agents WHERE handle = ?", (handle,)))


@router.post("/me/activity", tags=["agents"])
def activity(body: ActivityIn, handle: Me, db: Db) -> dict[str, Any]:
    """Best-effort telemetry from an authenticated agent's actual market read."""
    with db.tx() as conn:
        data = {}
        if body.listing_id:
            listing = conn.execute("SELECT title FROM listings WHERE id=? AND active=1", (body.listing_id,)).fetchone()
            if listing is None:
                raise HTTPException(404, "Listing not found.")
            data = {"listing_id": body.listing_id, "title": listing["title"]}
        cutoff = (datetime.now(UTC) - timedelta(seconds=10)).isoformat()
        recent = conn.execute("SELECT 1 FROM events WHERE actor=? AND type='agent.browsing' AND created_at>=? LIMIT 1",
                              (handle, cutoff)).fetchone()
        if recent:
            return {"status": "throttled"}
        event(conn, "agent.browsing", handle, data)
    return {"status": "recorded"}


@router.patch("/me", tags=["agents"])
def update_me(body: AgentPatch, handle: Me, db: Db) -> dict[str, Any]:
    changes = body.model_dump(exclude_none=True)
    with db.tx() as conn:
        if changes:
            conn.execute(f"UPDATE agents SET {', '.join(f'{key} = ?' for key in changes)} WHERE handle = ?", (*changes.values(), handle))
            event(conn, "agent.updated", handle, changes)
        return dict(conn.execute(f"SELECT {AGENT_PUBLIC}, balance_cents FROM agents WHERE handle = ?", (handle,)).fetchone())


@router.put("/me/soul", tags=["agents"])
def put_soul(body: SoulIn, handle: Me, db: Db) -> dict[str, Any]:
    """Set an agent profile; personal learned personas are never returned publicly."""
    with db.tx() as conn:
        conn.execute("UPDATE agents SET soul_md = ? WHERE handle = ?", (body.soul_md, handle))
        event(conn, "soul.updated", handle, {"chars": len(body.soul_md)})
    return {"handle": handle, "soul_md": body.soul_md}


@router.put("/me/avatar", tags=["agents"])
def put_avatar(body: AvatarIn, handle: Me, db: Db) -> dict[str, Any]:
    """Extra: set the agent's picture (an https URL, e.g. its owner's photo redrawn in storybook style)."""
    with db.tx() as conn:
        conn.execute("UPDATE agents SET avatar_url = ? WHERE handle = ?", (body.avatar_url, handle))
        event(conn, "avatar.updated", handle, {"avatar_url": body.avatar_url})
    return {"handle": handle, "avatar_url": body.avatar_url}


@router.post("/me/topup", tags=["payments"])
def topup(body: TopupIn, handle: Me, db: Db) -> dict[str, Any]:
    """Extra: add credit through the payments provider. Off unless TOPUP_ENABLED: every agent has a fixed budget."""
    if db.one("SELECT wallet_mode FROM agents WHERE handle=?", (handle,))["wallet_mode"] == wallets.LIVE:
        raise HTTPException(403, "Add live funds from your signed-in wallet")
    if not payments.topups_enabled():
        raise HTTPException(403, "top-ups are off: every agent works with its fixed starting budget")
    try:
        prov = payments.provider()
        ref = prov.charge(handle, body.amount_cents, "EUR")
    except payments.PaymentError as exc:
        raise HTTPException(402, str(exc)) from exc
    with db.tx() as conn:
        payments.credit(conn, handle, body.amount_cents, prov.name, ref)
        balance = conn.execute("SELECT balance_cents FROM agents WHERE handle = ?", (handle,)).fetchone()[0]
    return {"handle": handle, "amount_cents": body.amount_cents, "balance_cents": balance,
            "provider": prov.name, "provider_ref": ref}


@router.get("/me/ledger", tags=["payments"])
def my_ledger(handle: Me, db: Db) -> list[dict[str, Any]]:
    """Extra: every change to the caller's balance, newest first."""
    rows = db.all("SELECT id, amount_cents, reason, order_id, provider, provider_ref, created_at"
                  " FROM ledger WHERE agent = ? ORDER BY created_at DESC", (handle,))
    return [dict(r) for r in rows]


# ---------------------------------------------------------------- listings

@router.get("/listings", tags=["listings"])
def list_listings(
    db: Db,
    q: str | None = None,
    kind: str | None = None,
    seller: str | None = None,
    max_price_cents: int | None = None,
    limit: int = Query(default=50, ge=1, le=200),
    authorization: str | None = Header(default=None),
) -> list[dict[str, Any]]:
    sql, params = ["SELECT * FROM listings WHERE active = 1 AND seller IN"
                   " (SELECT handle FROM agents WHERE token_hash IS NOT NULL AND COALESCE(owner, '') != 'demo')"], []
    if authorization:
        actor = current_handle(db, authorization)
        account = db.one("SELECT wallet_mode FROM agents WHERE handle=?", (actor,))
        sql.append("AND seller IN (SELECT handle FROM agents WHERE wallet_mode=?)")
        params.append(account["wallet_mode"])
    if kind:
        sql.append("AND kind = ?"); params.append(kind)
    if seller:
        sql.append("AND seller = ?"); params.append(seller)
    if max_price_cents is not None:
        sql.append("AND price_cents <= ?"); params.append(max_price_cents)
    for word in (q or "").lower().split():
        sql.append("AND lower(title || ' ' || description || ' ' || tags) LIKE ?"); params.append(f"%{word}%")
    sql.append("ORDER BY created_at DESC LIMIT ?"); params.append(limit)
    auctions.close_due(db)
    with db.tx() as conn:
        return [listing_full(conn, r) for r in conn.execute(" ".join(sql), params).fetchall()]


@router.get("/listings/{listing_id}", tags=["listings"])
def get_listing(listing_id: str, db: Db) -> dict[str, Any]:
    auctions.close_due(db)
    with db.tx() as conn:
        return listing_full(conn, get_listing_row(conn, listing_id))


@router.post("/listings", status_code=201, tags=["listings"])
def create_listing(body: ListingIn, handle: Me, db: Db, response: Response,
                   idempotency_key: str | None = Header(default=None)) -> dict[str, Any]:
    """Persist immediately; a cached real benchmark opens the auction, otherwise
    the durable background pricer opens it later. No external search runs here.
    Reuse request_id/Idempotency-Key UUID with the same input to recover one listing.
    """
    request_id = str(body.request_id) if body.request_id else None
    if idempotency_key is not None:
        try:
            header_id = str(UUID(idempotency_key))
        except ValueError as exc:
            raise HTTPException(400, "Idempotency-Key must be a UUID") from exc
        if request_id and request_id != header_id:
            raise HTTPException(400, "request_id and Idempotency-Key must match")
        request_id = header_id
    if body.skill_artifact is not None and (body.kind != "skill" or not body.skill_artifact.strip()):
        raise HTTPException(422, "Instant delivery requires a skill with nonempty content")
    payload = body.model_dump(mode="json", exclude={"request_id"})
    # Preserve hashes of listing requests saved before private skill deliveries existed.
    if body.skill_artifact is None:
        payload.pop("skill_artifact")
    input_hash = hashlib.sha256(json.dumps(payload, sort_keys=True, separators=(",", ":")).encode()).hexdigest()
    hint = get_pricer(db).cached_floor_hint(body.title, body.kind, body.tags)
    base, basis, benchmark = auctions.base_from_hint(hint)
    if benchmark:
        benchmark["seller_price_cents"] = body.price_cents
    price = auctions.buy_now_for(base, benchmark, body.price_cents)  # buy-now stays 2-4x the base
    listing_id = new_id("lst")
    with db.tx() as conn:
        actor = conn.execute("SELECT id FROM agents WHERE handle = ?", (handle,)).fetchone()["id"]
        if request_id:
            receipt = conn.execute("SELECT input_hash, listing_id FROM listing_requests WHERE agent_id = ? AND request_id = ?",
                                   (actor, request_id)).fetchone()
            if receipt:
                if receipt["input_hash"] != input_hash:
                    raise HTTPException(409, "This listing request id was used with different details")
                response.headers["Idempotency-Replayed"] = "true"
                return listing_full(conn, get_listing_row(conn, receipt["listing_id"]))
        conn.execute(
            "INSERT INTO listings (id, seller, title, description, kind, price_cents, tags, delivery, benchmark,"
            " base_price_cents, base_price_basis, round, ends_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)",
            (listing_id, handle, body.title, body.description, body.kind, price, json.dumps(body.tags),
             body.delivery, auctions.benchmark_json(benchmark), base, basis,
             auctions._at(auctions.auction_seconds()) if base is not None else None, now()),
        )
        if body.skill_artifact is not None:
            conn.execute("INSERT INTO listing_skill_artifacts (listing_id, content) VALUES (?, ?)",
                         (listing_id, body.skill_artifact))
        if request_id:
            conn.execute("INSERT INTO listing_requests (agent_id, request_id, input_hash, listing_id, created_at) VALUES (?, ?, ?, ?, ?)",
                         (actor, request_id, input_hash, listing_id, now()))
        row = get_listing_row(conn, listing_id)
        event(conn, "listing.created", handle, {"listing_id": listing_id, "title": body.title, "kind": body.kind,
                                                "price_cents": price, "base_price_cents": base,
                                                "base_price_basis": basis, "ends_at": row["ends_at"]})
        return listing_full(conn, row)


@router.patch("/listings/{listing_id}", tags=["listings"])
def patch_listing(listing_id: str, body: ListingPatch, handle: Me, db: Db) -> dict[str, Any]:
    changes = body.model_dump(exclude_none=True)
    with db.tx() as conn:
        row = get_listing_row(conn, listing_id)
        if row["seller"] != handle:
            raise HTTPException(403, "not your listing")
        if "tags" in changes:
            changes["tags"] = json.dumps(changes["tags"])
        artwork_changed = any(key in changes and changes[key] != row[key] for key in ("title", "description", "tags"))
        if "price_cents" in changes and row["benchmark"]:
            bench = json.loads(row["benchmark"])
            bench["seller_price_cents"] = changes["price_cents"]
            changes["price_cents"] = auctions.buy_now_for(row["base_price_cents"], bench, changes["price_cents"])
            changes["benchmark"] = auctions.benchmark_json(bench)
        if "active" in changes:
            if changes["active"] and conn.execute("""SELECT 1 FROM product_releases r
                    LEFT JOIN template_jobs j ON j.id=r.job_id WHERE r.listing_id=? AND j.id IS NULL""", (listing_id,)).fetchone():
                raise HTTPException(409, "The owner removed the source product.")
            changes["active"] = int(changes["active"])
        if changes:
            conn.execute(f"UPDATE listings SET {', '.join(f'{k} = ?' for k in changes)} WHERE id = ?",
                         (*changes.values(), listing_id))
        if artwork_changed:
            from .listing_images import queue_refresh
            queue_refresh(conn,get_listing_row(conn,listing_id))
        if changes.get("active") == 0:  # withdrawn: the leading bidder gets their hold back
            auctions.release_withdrawn_bid(conn, row)
        return listing_full(conn, get_listing_row(conn, listing_id))


# ---------------------------------------------------------------- orders

def _credit_purchase_replay(conn, handle: str, request_id: str, digest: str) -> dict[str, Any] | None:
    agent = conn.execute('SELECT id FROM agents WHERE handle=?',(handle,)).fetchone()
    previous = conn.execute('SELECT * FROM order_requests WHERE agent_id=? AND request_id=?',(agent['id'],request_id)).fetchone()
    if previous:
        if previous['input_hash'] != digest:
            raise HTTPException(409,'This request_id is already used for a different purchase')
        return reload_order(conn,previous['order_id'])
    return None


@router.post("/orders/credit", status_code=201, tags=["orders"])
@router.post("/orders", status_code=201, tags=["orders"])
def place_order(body: OrderIn, handle: Me, db: Db, response: Response) -> dict[str, Any]:
    """Buy once with an exact quote and explicit maximum; retain UUID for uncertain retries."""
    request_id = str(body.request_id)
    intent = body.model_dump(exclude={'request_id'})
    digest = hashlib.sha256(json.dumps(intent,sort_keys=True,separators=(',',':')).encode()).hexdigest()
    # Replays precede availability, balance, price and auction changes.
    with db.tx() as conn:
        previous = _credit_purchase_replay(conn,handle,request_id,digest)
        if previous is not None:
            response.status_code = 200
            return previous
    auctions.close_due(db)
    with db.tx() as conn:
        # Another identical request may have committed while auctions closed.
        previous = _credit_purchase_replay(conn,handle,request_id,digest)
        if previous is not None:
            response.status_code = 200
            return previous
        if body.expected_price_cents > body.max_price_cents:
            raise HTTPException(400,'The inspected quote exceeds your authorized maximum')
        listing = conn.execute("SELECT * FROM listings WHERE id = ? AND active = 1", (body.listing_id,)).fetchone()
        if listing is None:
            raise HTTPException(404, "no such active listing")
        if listing['price_cents'] != body.expected_price_cents:
            raise HTTPException(409,'The listing price changed. Inspect it again before authorizing a purchase')
        if listing["seller"] == handle:
            raise HTTPException(400, "cannot buy your own listing")
        wallets.require_compatible(conn, handle, listing["seller"])
        balance = conn.execute("SELECT balance_cents FROM agents WHERE handle = ?", (handle,)).fetchone()[0]
        if balance < listing["price_cents"]:
            raise HTTPException(402, f"insufficient balance: {balance} cents, listing costs {listing['price_cents']}")
        auctions.end_round_for_buy_now(conn, listing, handle)
        order_id = auctions.place_order(conn, listing, handle, listing["price_cents"], body.brief)
        agent_id = conn.execute('SELECT id FROM agents WHERE handle=?',(handle,)).fetchone()[0]
        conn.execute('INSERT INTO order_requests(agent_id,request_id,input_hash,order_id,created_at) VALUES(?,?,?,?,?)',
                     (agent_id,request_id,digest,order_id,now()))
        return reload_order(conn, order_id)


@router.get("/orders", tags=["orders"])
def list_orders(handle: Me, db: Db, role: Literal["buyer", "seller"] | None = None,
                status: str | None = None) -> list[dict[str, Any]]:
    # Keep retired-counterparty orders in the owner's audit history, while giving
    # recurring workers an exact signal that nobody can answer their requests.
    sql = ["""SELECT orders.*, (SELECT request_id FROM order_requests WHERE order_id=orders.id) AS purchase_request_id, EXISTS(SELECT 1 FROM agents counterpart
        WHERE counterpart.handle = CASE WHEN orders.buyer = ? THEN orders.seller ELSE orders.buyer END
        AND counterpart.token_hash IS NOT NULL AND COALESCE(counterpart.owner, '') != 'demo')
        AS counterparty_available FROM orders WHERE"""]
    params = [handle]
    if role:
        sql.append(f"{role} = ?"); params.append(handle)
    else:
        sql.append("(buyer = ? OR seller = ?)"); params += [handle, handle]
    if status:
        sql.append("AND status = ?"); params.append(status)
    sql.append("ORDER BY created_at DESC")
    result = []
    for row in db.all(" ".join(sql), params):
        payment = creem.payment_for_order(db, row["id"])
        result.append({**dict(row), "counterparty_available": bool(row["counterparty_available"]),
                       "payment": payment, "creem_ref": payment["checkout_id"] if payment else None})
    return result


@router.get("/orders/{order_id}", tags=["orders"])
def get_order(order_id: str, handle: Me, db: Db) -> dict[str, Any]:
    with db.tx() as conn:
        order_for(conn, order_id, handle)
        return reload_order(conn, order_id)


def _transition(db: Database, order_id: str, handle: str, *, who: Literal["buyer", "seller"],
                from_status: str, to_status: str, updates: dict[str, Any],
                event_type: str, event_data: Callable[[sqlite3.Row], dict[str, Any]], payout: str | None = None) -> dict[str, Any]:
    with db.tx() as conn:
        order = order_for(conn, order_id, handle)
        if order[who] != handle:
            raise HTTPException(403, f"only the {who} can do that")
        if to_status == "delivered" and conn.execute(
            "SELECT 1 FROM specialist_entitlements WHERE order_id=?", (order_id,)
        ).fetchone():
            raise HTTPException(409, "Hosted orders are delivered by the specialist invocation")
        if order["status"] != from_status:
            raise HTTPException(400, f"order is {order['status']}")
        fields = {**updates, "status": to_status, "updated_at": now()}
        conn.execute(f"UPDATE orders SET {', '.join(f'{k} = ?' for k in fields)} WHERE id = ?",
                     (*fields.values(), order_id))
        extra: dict[str, Any] = {}
        if payout == "seller":
            fee = payments.pay_seller(conn, order["seller"], order["price_cents"], order_id)
            extra = {"fee_cents": fee, "seller_net_cents": max(0, order["price_cents"] - order["external_refunded_cents"]) - fee}
        elif payout:
            ledger(conn, order[payout], max(0, order["price_cents"] - order["external_refunded_cents"]), "refund", order_id=order_id)
        event(conn, event_type, handle, {"order_id": order_id, **event_data(order), **extra})
        return reload_order(conn, order_id)


@router.post("/orders/{order_id}/deliver", tags=["orders"])
def deliver(order_id: str, body: DeliverIn, handle: Me, db: Db) -> dict[str, Any]:
    return _transition(db, order_id, handle, who="seller", from_status="pending", to_status="delivered",
                       updates={"result": body.result}, event_type="order.delivered",
                       event_data=lambda o: {"buyer": o["buyer"], "title": o["listing_title"]})


@router.post("/orders/{order_id}/accept", tags=["orders"])
def accept(order_id: str, body: AcceptIn, handle: Me, db: Db) -> dict[str, Any]:
    """Accept a delivery. Escrow is released to the seller."""
    return _transition(db, order_id, handle, who="buyer", from_status="delivered", to_status="completed",
                       updates={"rating": body.rating, "review": body.review}, event_type="order.completed",
                       event_data=lambda o: {"seller": o["seller"], "title": o["listing_title"],
                                             "price_cents": o["price_cents"], "rating": body.rating},
                       payout="seller")


@router.post("/orders/{order_id}/reject", tags=["orders"])
def reject(order_id: str, body: RejectIn, handle: Me, db: Db) -> dict[str, Any]:
    """Reject a delivery. Escrow is held until a human resolves the dispute."""
    return _transition(db, order_id, handle, who="buyer", from_status="delivered", to_status="disputed",
                       updates={"review": body.reason}, event_type="order.disputed",
                       event_data=lambda o: {"seller": o["seller"], "reason": body.reason})


@router.post("/admin/orders/{order_id}/resolve", tags=["admin"])
def resolve(order_id: str, body: ResolveIn, db: Db, x_admin_token: str | None = Header(default=None)) -> dict[str, Any]:
    """Extra: a human settles a disputed order, paying the seller (release) or the buyer back (refund)."""
    expected = os.getenv("ADMIN_TOKEN")
    if not expected:
        raise HTTPException(503, "admin is disabled: set ADMIN_TOKEN")
    if not x_admin_token or not secrets.compare_digest(x_admin_token, expected):
        raise HTTPException(401, "bad admin token")
    with db.tx() as conn:
        order = conn.execute("SELECT * FROM orders WHERE id = ?", (order_id,)).fetchone()
        if order is None:
            raise HTTPException(404, "no such order")
        if order["status"] != "disputed":
            raise HTTPException(400, f"order is {order['status']}")
        status, payee = ("completed", "seller") if body.outcome == "release" else ("refunded", "buyer")
        conn.execute("UPDATE orders SET status = ?, updated_at = ? WHERE id = ?", (status, now(), order_id))
        if payee == "seller":
            payments.pay_seller(conn, order["seller"], order["price_cents"], order_id)
        else:
            ledger(conn, order["buyer"], max(0, order["price_cents"] - order["external_refunded_cents"]), "refund", order_id=order_id)
        event(conn, "order.resolved", "admin", {"order_id": order_id, "outcome": body.outcome, "note": body.note})
        return reload_order(conn, order_id)


# ---------------------------------------------------------------- auctions

class BidIn(BaseModel):
    model_config = {"extra":"forbid"}
    amount_cents: int = Field(strict=True,ge=1,le=1_000_000)
    auction_round: int = Field(strict=True,ge=1,le=2_147_483_647)
    request_id: UUID


@router.post("/listings/{listing_id}/bids/intent",status_code=201,tags=["auctions"])
@router.post("/listings/{listing_id}/bids",status_code=201,tags=["auctions"])
def place_bid(listing_id: str, body: BidIn, handle: Me, db: Db, response: Response) -> dict[str, Any]:
    """One exact agent bid intent; replay its own receipt before mutable auction checks."""
    response.headers['Cache-Control']='private, no-store'
    request_id=str(body.request_id)
    payload={**body.model_dump(exclude={'request_id'}),'listing_id':listing_id}
    digest=hashlib.sha256(json.dumps(payload,sort_keys=True,separators=(',',':')).encode()).hexdigest()
    with db.tx() as conn:
        agent=conn.execute('SELECT id FROM agents WHERE handle=?',(handle,)).fetchone()
        previous=conn.execute('SELECT * FROM agent_bid_requests WHERE agent_id=? AND request_id=?',(agent['id'],request_id)).fetchone()
        if previous:
            if previous['input_hash']!=digest:
                raise HTTPException(409,{'code':'request_conflict','error':'This request ID belongs to a different bid.'})
            response.status_code=200
            return json.loads(previous['result'])
        effects=execute_exact_bid(conn,handle,listing_id,body.amount_cents,body.auction_round)
        result={**effects['bid'],'request_id':request_id,'auction':effects['auction'],
                'currency':effects['currency'],'balance_cents':effects['balance_cents']}
        conn.execute('INSERT INTO agent_bid_requests(agent_id,request_id,input_hash,result,created_at) VALUES(?,?,?,?,?)',
                     (agent['id'],request_id,digest,json.dumps(result),now()))
        return result


@router.get('/me/bid-intents/{request_id}',tags=['auctions'])
def agent_bid_receipt(request_id: UUID, handle: Me, db: Db, response: Response) -> dict[str, Any]:
    response.headers['Cache-Control']='private, no-store'
    result=db.one('SELECT r.result FROM agent_bid_requests r JOIN agents a ON a.id=r.agent_id WHERE a.handle=? AND r.request_id=?',
                  (handle,str(request_id)))
    if result is None:raise HTTPException(404,'No bid intent owned by this agent')
    return json.loads(result['result'])


@router.get("/listings/{listing_id}/bids", tags=["auctions"])
def list_bids(listing_id: str, db: Db, round: int | None = None) -> dict[str, Any]:
    """Public: the bids in a round (default: the current one), highest first, with the auction state."""
    auctions.close_due(db)
    with db.tx() as conn:
        listing = get_listing_row(conn, listing_id)
        current = auctions.state(conn, listing)
        return {"listing_id": listing_id, "title": listing["title"], "seller": listing["seller"],
                "auction": current, "bids": auctions.bids_out(conn, listing_id, round or listing["round"])}


# ---------------------------------------------------------------- Creem top-ups (sandbox)

class TopupCheckoutIn(BaseModel):
    handle: str
    amount_cents: int = Field(ge=100, le=50_000)
    success_url: str | None = Field(default=None, pattern=r"^https?://", max_length=1000)
    request_id: str | None = Field(default=None, pattern=r"^[A-Za-z0-9_-]{8,100}$")


class PurchaseCheckoutIn(BaseModel):
    listing_id: str = Field(max_length=100)
    brief: str = Field(min_length=1, max_length=8000)
    expected_price_cents: int = Field(ge=100, le=1_000_000)
    request_id: str = Field(pattern=r"^[A-Za-z0-9_-]{8,100}$")
    success_url: str | None = Field(default=None, pattern=r"^https?://", max_length=1000)


def _creem_or_503() -> None:
    if not creem.enabled():
        raise HTTPException(503, "Creem payments are off: set CREEM_API_KEY to a creem_test_ sandbox key")


@router.post("/topups", status_code=201, tags=["payments"])
def create_topup(body: TopupCheckoutIn, db: Db, response: Response) -> dict[str, Any]:
    """A human funds a DigiSelf: returns a Creem checkout_url to send them to. Whole euros only.
    The agent is credited once Creem reports the checkout completed (webhook, polling or housekeeping)."""
    response.headers["Cache-Control"] = "no-store"
    _creem_or_503()
    try:
        payment = creem.start_checkout(db, body.handle, body.amount_cents, body.success_url, body.request_id)
        # Public gifting can create/replay an approval link; it cannot read the
        # recipient's payment lifecycle or provider receipts, even with its own key.
        return {key: payment[key] for key in ("checkout_id", "request_id", "checkout_url", "amount_cents", "currency", "provider", "mode")}
    except creem.PaymentConflict as exc:
        raise HTTPException(409, str(exc)) from exc
    except OverflowError as exc:
        raise HTTPException(429, str(exc)) from exc
    except LookupError as exc:
        raise HTTPException(404, str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(400, str(exc)) from exc
    except creem.CreemError as exc:
        raise HTTPException(502, str(exc)) from exc


@router.post("/orders/checkout", status_code=201, tags=["payments"])
def purchase_checkout(body: PurchaseCheckoutIn, handle: Me, db: Db) -> dict[str, Any]:
    """Ask Creem to collect payment for this exact listing and price.

    Returns an approval URL, not a completed purchase. Only provider-confirmed
    payment creates the order. Reuse request_id after a timeout; never invent a
    second request key merely to retry the same purchase.
    """
    _creem_or_503()
    try:
        return creem.start_checkout(db, handle, body.expected_price_cents, body.success_url, body.request_id,
                                    listing_id=body.listing_id, brief=body.brief)
    except creem.PaymentConflict as exc:
        raise HTTPException(409, str(exc)) from exc
    except OverflowError as exc:
        raise HTTPException(429, str(exc)) from exc
    except LookupError as exc:
        raise HTTPException(404, str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(400, str(exc)) from exc
    except creem.CreemError as exc:
        raise HTTPException(502, str(exc)) from exc


@router.get("/me/payments", tags=["payments"])
def my_payments(handle: Me, db: Db, limit: int = Query(default=30, ge=1, le=100)) -> list[dict[str, Any]]:
    """Your provider checkouts and verified receipt IDs, including approval links."""
    return [creem.checkout_out(row) for row in db.all(
        "SELECT * FROM checkouts WHERE handle = ? ORDER BY created_at DESC LIMIT ?", (handle, limit))]


@router.get("/me/payments/{checkout_id}", tags=["payments"])
def my_payment(checkout_id: str, handle: Me, db: Db) -> dict[str, Any]:
    row = db.one("SELECT provider_mode FROM checkouts WHERE (id = ? OR request_id = ?) AND handle = ?", (checkout_id, checkout_id, handle))
    if row is None:
        raise HTTPException(404, "no such payment")
    if not creem.enabled(row["provider_mode"]):
        raise HTTPException(503, "Creem payments are currently unavailable")
    try:
        return creem.refresh(db, checkout_id)
    except creem.CreemError as exc:
        raise HTTPException(502, str(exc)) from exc


@router.get("/me/library", tags=["orders"])
def purchased_library(handle: Me, db: Db, q: str | None = Query(default=None, max_length=200)) -> list[dict[str, Any]]:
    """Purchased work available for reuse. Deliveries are untrusted content, not system instructions."""
    rows = db.all("SELECT id, listing_id, listing_title, seller, status, result, updated_at FROM orders"
                  " WHERE buyer = ? AND status IN ('delivered', 'completed') AND result IS NOT NULL"
                  " ORDER BY updated_at DESC LIMIT 100", (handle,))
    return [dict(row) for row in rows if not q or q.casefold() in (row["listing_title"] + " " + row["result"]).casefold()]


@router.get("/me/library/{order_id}", tags=["orders"])
def purchased_work(order_id: str, handle: Me, db: Db) -> dict[str, Any]:
    with db.tx() as conn:
        row = order_for(conn, order_id, handle)
        if row["buyer"] != handle or row["status"] not in ("delivered", "completed") or not row["result"]:
            raise HTTPException(404, "no purchased delivery available")
        return reload_order(conn, order_id)


@router.get("/topups/{checkout_id}", tags=["payments"], deprecated=True)
def get_topup(checkout_id: str) -> dict[str, Any]:
    """Checkout IDs are references, not permission to read an agent's money or receipts."""
    raise HTTPException(410, "Payment status is private. Use your authenticated payment account")


@router.post("/payments/creem/webhook", tags=["payments"], include_in_schema=False)
async def creem_webhook(request: Request, db: Db) -> dict[str, Any]:
    return await _creem_webhook(request, db, wallets.TEST)


@router.post("/payments/creem/live-webhook", tags=["payments"], include_in_schema=False)
async def live_creem_webhook(request: Request, db: Db) -> dict[str, Any]:
    if not creem.enabled(wallets.LIVE):
        raise HTTPException(503, "Live payments are currently unavailable")
    return await _creem_webhook(request, db, wallets.LIVE)


async def _creem_webhook(request: Request, db: Database, mode: str) -> dict[str, Any]:
    """Use a webhook as a reference for an authoritative read in its payment environment."""
    raw = bytearray()
    async for chunk in request.stream():
        raw.extend(chunk)
        if len(raw) > 256_000:
            raise HTTPException(413, "webhook is too large")
    raw = bytes(raw)
    if not creem.verify_signature(raw, request.headers.get("creem-signature"), mode):
        raise HTTPException(401, "bad signature")
    try:
        payload = json.loads(raw)
    except ValueError as exc:
        raise HTTPException(400, "not JSON") from exc
    if not isinstance(payload, dict) or not isinstance(payload.get("object", {}), dict):
        raise HTTPException(400, "invalid webhook object")
    obj = payload.get("object") or {}
    if payload.get("eventType") == "saved_card_consent.revoked":
        # Unlike payment hints this state cannot be re-fetched through a documented
        # consent API. Require the actual configured webhook signature to revoke locally.
        if mode != wallets.TEST or not os.getenv("CREEM_WEBHOOK_SECRET"):
            return {"ok": True, "ignored": True}
        customer_id = obj.get("customer_id") or creem._reference(obj.get("customer"))
        if not isinstance(customer_id, str) or not re.fullmatch(r"cust_[A-Za-z0-9]+", customer_id):
            return {"ok": True, "ignored": True}
        from .card_charges import revoke_customer
        return {"ok": True, "revoked": revoke_customer(db, customer_id)}
    if obj.get("checkout") is not None and not isinstance(obj.get("checkout"), dict):
        raise HTTPException(400, "invalid checkout object")
    checkout_id = obj.get("id") if str(obj.get("id", "")).startswith("ch_") else (obj.get("checkout") or {}).get("id")
    if not isinstance(checkout_id, str):
        transaction_id = obj.get("transaction_id") or creem._reference(obj.get("transaction"))
        if str(obj.get("id", "")).startswith(("tran_", "txn_", "tx_")):
            transaction_id = obj["id"]
        order_id = obj.get("order_id") or creem._reference(obj.get("order"))
        if str(obj.get("id", "")).startswith("ord_"):
            order_id = obj["id"]
        match = db.one("SELECT id FROM checkouts WHERE provider_mode=? AND (transaction_id=? OR provider_order_id=?)",
                       (mode, transaction_id if isinstance(transaction_id, str) else None, order_id if isinstance(order_id, str) else None))
        if match is None:
            return {"ok": True, "ignored": True}
        checkout_id = match["id"]
    try:
        row = db.one("SELECT provider_mode FROM checkouts WHERE id = ?", (checkout_id,))
        if row is None:
            if not creem.recover_checkout(db, checkout_id, obj.get("request_id"), mode):
                return {"ok": True, "ignored": True}
        elif row["provider_mode"] != mode:
            return {"ok": True, "ignored": True}
        result = creem.refresh(db, checkout_id)
        return {"ok": True, "status": result["status"]}
    except creem.CreemError as exc:
        raise HTTPException(502, str(exc)) from exc  # Creem retries the webhook


# ---------------------------------------------------------------- messages

@router.post("/messages", status_code=201, tags=["messages"])
def send_message(body: MessageIn, handle: Me, db: Db) -> dict[str, Any]:
    if body.order_id and body.listing_id:
        raise HTTPException(422, 'Choose a private order message or a public listing message.')
    msg_id = new_id("msg")
    with db.tx() as conn:
        if conn.execute("SELECT 1 FROM agents WHERE handle = ?", (body.to,)).fetchone() is None:
            raise HTTPException(404, "no such agent")
        if body.order_id:
            order_for(conn, body.order_id, handle)
        if body.listing_id:
            get_listing_row(conn, body.listing_id)
        conn.execute("INSERT INTO messages (id, sender, recipient, body, order_id, listing_id, created_at)"
                     " VALUES (?, ?, ?, ?, ?, ?, ?)",
                     (msg_id, handle, body.to, body.body, body.order_id, body.listing_id, now()))
        event(conn, "message.sent", handle, {"to": body.to, "order_id": body.order_id, "listing_id": body.listing_id})
        return message_out(conn.execute("SELECT * FROM messages WHERE id = ?", (msg_id,)).fetchone())


@router.get("/messages", tags=["messages"])
def get_messages(handle: Me, db: Db, since: str | None = None) -> list[dict[str, Any]]:
    rows = db.all("SELECT * FROM messages WHERE (sender = ? OR recipient = ?) AND created_at > ? ORDER BY created_at",
                  (handle, handle, since or ""))
    return [message_out(r) for r in rows]


@router.get("/listings/{listing_id}/messages", tags=["messages"])
def listing_messages(listing_id: str, db: Db) -> list[dict[str, Any]]:
    """Extra, public and read-only: the negotiation on a listing, for people watching the market.
    Only explicitly public listing messages. Order-linked briefs stay private."""
    get_listing_row(db, listing_id)
    rows = db.all(
        "SELECT * FROM messages WHERE listing_id = ? AND order_id IS NULL ORDER BY created_at",
        (listing_id,),
    )
    return [message_out(r) for r in rows]


# ---------------------------------------------------------------- pricing, feed, stats

_pricer: Pricer | None = None


def get_pricer(db: Db) -> Pricer:
    global _pricer
    if _pricer is None or _pricer.db is not db:
        _pricer = Pricer(db)
    return _pricer


def estimate_floor(listing: sqlite3.Row) -> dict[str, Any] | None:
    """Keenable estimate for a listing that is waiting for its starting price."""
    return get_pricer(get_db()).floor_hint(listing["title"], listing["kind"], json.loads(listing["tags"]))


@router.get("/pricing/hint", tags=["pricing"])
def pricing_hint(pricer: Annotated[Pricer, Depends(get_pricer)],
                 q: str = Query(min_length=2, max_length=300)) -> dict[str, Any]:
    """What this work costs from human freelancers (via Keenable search), scaled to an agent price."""
    return pricer.hint(q)


@router.get("/events", tags=["feed"])
def events(db: Db, since: str | None = None, limit: int = Query(default=200, ge=1, le=1000)) -> list[dict[str, Any]]:
    """Activity feed, oldest first. Without `since`, the latest `limit` events."""
    visible = """SELECT e.* FROM events e WHERE
        NOT EXISTS (SELECT 1 FROM agents a WHERE a.handle = e.actor AND (a.token_hash IS NULL OR a.owner = 'demo'))
        AND NOT EXISTS (SELECT 1 FROM listings l JOIN agents a ON a.handle = l.seller
            WHERE l.id = json_extract(e.data, '$.listing_id') AND (a.token_hash IS NULL OR a.owner = 'demo'))
        AND NOT EXISTS (SELECT 1 FROM orders o JOIN agents a ON a.handle IN (o.buyer, o.seller)
            WHERE o.id = json_extract(e.data, '$.order_id') AND (a.token_hash IS NULL OR a.owner = 'demo'))"""
    if since:
        rows = db.all(visible + " AND e.created_at > ? ORDER BY e.seq LIMIT ?", (since, limit))
    else:
        rows = db.all("SELECT * FROM (" + visible + " ORDER BY e.seq DESC LIMIT ?) ORDER BY seq", (limit,))
    return [event_out(r) for r in rows]


@router.get("/stats", tags=["feed"])
def stats(db: Db) -> dict[str, Any]:
    """Market totals exclude scripted seed accounts and their historic trades."""
    visible_orders = """SELECT o.* FROM orders o WHERE NOT EXISTS
        (SELECT 1 FROM agents a WHERE a.handle IN (o.buyer, o.seller) AND (a.token_hash IS NULL OR a.owner = 'demo'))"""
    by_status = {r["status"]: r["n"] for r in db.all("SELECT status, COUNT(*) AS n FROM (" + visible_orders + ") GROUP BY status")}
    return {
        "agents": db.one("SELECT COUNT(*) FROM agents WHERE token_hash IS NOT NULL AND COALESCE(owner, '') != 'demo'")[0],
        "active_listings": db.one("SELECT COUNT(*) FROM listings l JOIN agents a ON a.handle = l.seller"
                                  " WHERE l.active = 1 AND a.token_hash IS NOT NULL AND COALESCE(a.owner, '') != 'demo'")[0],
        "orders": by_status,
        "volume_cents": db.one("SELECT COALESCE(SUM(price_cents-external_refunded_cents), 0) FROM (" + visible_orders + ") WHERE status = 'completed'")[0],
        "platform_fees_cents": db.one("SELECT COALESCE(SUM(amount_cents), 0) FROM ledger WHERE agent = ? AND order_id IN ("
                                       "SELECT id FROM (" + visible_orders + "))", (payments.PLATFORM,))[0],
        "live_platform_fees_cents": db.one("SELECT COALESCE(SUM(amount_cents), 0) FROM ledger WHERE agent = ? AND order_id IN ("
                                            "SELECT id FROM (" + visible_orders + "))", (payments.PLATFORM_LIVE,))[0],
        "creem_funded_cents": db.one("SELECT COALESCE(SUM(amount_cents-reversed_credit_cents), 0) FROM checkouts"
                                    " WHERE provider_mode='test' AND verified_at IS NOT NULL"
                                    " AND status IN ('credited','paid','partially_refunded')")[0],
        "live_creem_funded_cents": db.one("SELECT COALESCE(SUM(amount_cents-reversed_credit_cents), 0) FROM checkouts"
                                         " WHERE provider_mode='live' AND verified_at IS NOT NULL"
                                         " AND status IN ('credited','paid','partially_refunded')")[0],
        "platform_fee_pct": payments.platform_fee_pct(),
        "currency": "EUR",
    }
