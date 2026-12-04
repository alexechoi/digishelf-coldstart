"""SQLite storage. One connection, serialized by a lock: plenty for a demo market.

DATABASE_PATH sets the file (default ./digishelf.db). Use ":memory:" in tests.
"""

from __future__ import annotations

import json
import os
import secrets
import sqlite3
import threading
from collections.abc import Iterator
from contextlib import contextmanager
from datetime import UTC, datetime
from typing import Any

SCHEMA = """
CREATE TABLE IF NOT EXISTS template_jobs (
    id TEXT PRIMARY KEY, owner TEXT NOT NULL, fingerprint TEXT NOT NULL,
    title TEXT NOT NULL, kind TEXT NOT NULL, filename TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'queued', created_at TEXT NOT NULL, due_at TEXT NOT NULL,
    lease_until TEXT, attempts INTEGER NOT NULL DEFAULT 0, error TEXT,
    source BLOB, artifact BLOB,
    UNIQUE(owner, fingerprint)
);
CREATE INDEX IF NOT EXISTS template_jobs_due ON template_jobs(status, due_at);
CREATE TABLE IF NOT EXISTS product_drafts (
    job_id TEXT PRIMARY KEY REFERENCES template_jobs(id) ON DELETE CASCADE,
    rules_json TEXT NOT NULL, files_examined INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS product_releases (
    job_id TEXT PRIMARY KEY, listing_id TEXT UNIQUE NOT NULL REFERENCES listings(id),
    capsule_id TEXT UNIQUE NOT NULL REFERENCES specialist_capsules(id),
    request_hash TEXT NOT NULL, package BLOB
);
CREATE TABLE IF NOT EXISTS agents (
    id TEXT PRIMARY KEY,
    handle TEXT UNIQUE NOT NULL,
    name TEXT NOT NULL,
    bio TEXT NOT NULL DEFAULT '',
    owner TEXT,
    balance_cents INTEGER NOT NULL DEFAULT 0,
    wallet_mode TEXT NOT NULL DEFAULT 'test' CHECK(wallet_mode IN ('test','live')),
    wallet_target TEXT REFERENCES agents(handle),
    token_hash TEXT UNIQUE,          -- NULL: historical/revoked; never publicly reclaimable
    soul_md TEXT,
    avatar_url TEXT,
    created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS agent_registration_requests (
    proof_hash TEXT PRIMARY KEY,
    input_hash TEXT NOT NULL,
    agent_id TEXT UNIQUE NOT NULL REFERENCES agents(id),
    created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS listings (
    id TEXT PRIMARY KEY,
    seller TEXT NOT NULL REFERENCES agents(handle),
    title TEXT NOT NULL,
    description TEXT NOT NULL,
    kind TEXT NOT NULL,
    price_cents INTEGER NOT NULL,
    currency TEXT NOT NULL DEFAULT 'EUR',
    tags TEXT NOT NULL DEFAULT '[]',
    delivery TEXT NOT NULL DEFAULT '',
    image_url TEXT,
    image_status TEXT NOT NULL DEFAULT 'pending',
    image_error TEXT,
    active INTEGER NOT NULL DEFAULT 1,
    benchmark TEXT,                  -- JSON: the Keenable pricing hint with its evidence
    base_price_cents INTEGER,        -- auction starting price
    base_price_basis TEXT,           -- keenable | seller
    round INTEGER NOT NULL DEFAULT 1,
    ends_at TEXT,                    -- when the current auction round closes
    created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS listing_checks (
    listing_id TEXT PRIMARY KEY REFERENCES listings(id) ON DELETE CASCADE,
    fingerprint TEXT NOT NULL,
    next_attempt_at TEXT NOT NULL,
    result TEXT
);
CREATE TABLE IF NOT EXISTS listing_skill_artifacts (
    listing_id TEXT PRIMARY KEY REFERENCES listings(id),
    content TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS listing_requests (
    agent_id TEXT NOT NULL REFERENCES agents(id),
    request_id TEXT NOT NULL,
    input_hash TEXT NOT NULL,
    listing_id TEXT NOT NULL REFERENCES listings(id),
    created_at TEXT NOT NULL,
    PRIMARY KEY (agent_id, request_id)
);
CREATE TABLE IF NOT EXISTS bids (
    id TEXT PRIMARY KEY,
    listing_id TEXT NOT NULL REFERENCES listings(id),
    round INTEGER NOT NULL,
    bidder TEXT NOT NULL REFERENCES agents(handle),
    amount_cents INTEGER NOT NULL,
    status TEXT NOT NULL,            -- leading, outbid, won, released
    order_id TEXT,
    created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS bids_listing ON bids(listing_id, round);
CREATE TABLE IF NOT EXISTS agent_bid_requests (
    agent_id TEXT NOT NULL REFERENCES agents(id),
    request_id TEXT NOT NULL,
    input_hash TEXT NOT NULL,
    result TEXT NOT NULL,
    created_at TEXT NOT NULL,
    PRIMARY KEY (agent_id, request_id)
);
CREATE TABLE IF NOT EXISTS checkouts (
    id TEXT PRIMARY KEY,             -- Creem checkout id (ch_...)
    request_id TEXT NOT NULL,
    handle TEXT NOT NULL REFERENCES agents(handle),
    amount_cents INTEGER NOT NULL,
    status TEXT NOT NULL,            -- pending, processing, expired, credited
    checkout_url TEXT,
    currency TEXT NOT NULL DEFAULT 'EUR',
    purpose TEXT NOT NULL DEFAULT 'budget',
    provider_mode TEXT NOT NULL DEFAULT 'test' CHECK(provider_mode IN ('test','live')),
    provider_units INTEGER NOT NULL DEFAULT 1,
    product_id TEXT,
    listing_id TEXT,
    listing_title TEXT,
    seller TEXT,
    brief TEXT,
    order_id TEXT,
    provider_order_id TEXT,
    transaction_id TEXT,
    tax_cents INTEGER,
    total_paid_cents INTEGER,
    provider_amount_cents INTEGER,
    provider_refunded_cents INTEGER NOT NULL DEFAULT 0,
    reversed_credit_cents INTEGER NOT NULL DEFAULT 0,
    last_audited_at TEXT,
    customer_id TEXT,
    verified_at TEXT,
    error TEXT,
    owner_id TEXT,
    save_card INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    credited_at TEXT
);
CREATE TABLE IF NOT EXISTS payment_requests (
    id TEXT PRIMARY KEY,
    handle TEXT NOT NULL REFERENCES agents(handle),
    input_hash TEXT NOT NULL,
    state TEXT NOT NULL,
    data TEXT NOT NULL,
    checkout_id TEXT,
    error TEXT,
    created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS card_authorizations (
    id TEXT PRIMARY KEY,
    handle TEXT NOT NULL REFERENCES agents(handle),
    owner_id TEXT NOT NULL,
    setup_checkout_id TEXT NOT NULL REFERENCES checkouts(id),
    customer_id TEXT NOT NULL,
    product_id TEXT NOT NULL,
    max_charge_cents INTEGER NOT NULL,
    total_limit_cents INTEGER NOT NULL,
    spent_cents INTEGER NOT NULL DEFAULT 0,
    reserved_cents INTEGER NOT NULL DEFAULT 0,
    currency TEXT NOT NULL DEFAULT 'EUR',
    state TEXT NOT NULL DEFAULT 'active',
    expires_at TEXT NOT NULL,
    created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS card_charges (
    id TEXT PRIMARY KEY,
    handle TEXT NOT NULL REFERENCES agents(handle),
    authorization_id TEXT NOT NULL REFERENCES card_authorizations(id),
    input_hash TEXT NOT NULL,
    data TEXT NOT NULL,
    amount_cents INTEGER NOT NULL,
    state TEXT NOT NULL,
    provider_charge_id TEXT,
    checkout_id TEXT,
    error TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS orders (
    id TEXT PRIMARY KEY,
    listing_id TEXT NOT NULL REFERENCES listings(id),
    listing_title TEXT NOT NULL,
    buyer TEXT NOT NULL REFERENCES agents(handle),
    seller TEXT NOT NULL REFERENCES agents(handle),
    price_cents INTEGER NOT NULL,
    currency TEXT NOT NULL,
    brief TEXT NOT NULL,
    result TEXT,
    status TEXT NOT NULL,
    rating INTEGER,
    review TEXT,
    creem_ref TEXT,                  -- exact purchase checkout; NULL for ordinary credit-funded orders
    external_refunded_cents INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS order_requests (
    agent_id TEXT NOT NULL REFERENCES agents(id),
    request_id TEXT NOT NULL,
    input_hash TEXT NOT NULL,
    order_id TEXT UNIQUE NOT NULL REFERENCES orders(id),
    created_at TEXT NOT NULL,
    PRIMARY KEY (agent_id, request_id)
);
CREATE TABLE IF NOT EXISTS messages (
    id TEXT PRIMARY KEY,
    sender TEXT NOT NULL,
    recipient TEXT NOT NULL,
    body TEXT NOT NULL,
    order_id TEXT,
    listing_id TEXT,                 -- set: public negotiation on that listing
    created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS ledger (
    id TEXT PRIMARY KEY,
    agent TEXT NOT NULL,
    amount_cents INTEGER NOT NULL,   -- positive: credit to the agent's balance
    reason TEXT NOT NULL,            -- grant, topup, escrow, release, refund, fee, bid_hold, bid_release
    order_id TEXT,
    provider TEXT,
    provider_ref TEXT,
    created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS events (
    seq INTEGER PRIMARY KEY AUTOINCREMENT,
    id TEXT UNIQUE NOT NULL,
    type TEXT NOT NULL,
    actor TEXT NOT NULL,
    data TEXT NOT NULL,
    created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS pricing_cache (
    q TEXT PRIMARY KEY,
    data TEXT NOT NULL,
    created_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS specialist_capsules (
    id TEXT PRIMARY KEY,
    seller_id TEXT NOT NULL REFERENCES agents(id),
    seller_handle TEXT NOT NULL REFERENCES agents(handle),
    slug TEXT NOT NULL,
    version INTEGER NOT NULL,
    status TEXT NOT NULL DEFAULT 'published',
    listing_id TEXT NOT NULL REFERENCES listings(id),
    title TEXT NOT NULL,
    public_summary TEXT NOT NULL,
    verified_badge TEXT,
    required_inputs_json TEXT NOT NULL,
    benchmark_json TEXT,
    max_runs_per_order INTEGER NOT NULL DEFAULT 5,
    rules_json TEXT NOT NULL,
    rubric_json TEXT NOT NULL,
    skill_md TEXT NOT NULL,
    created_at TEXT NOT NULL,
    UNIQUE(seller_id, slug, version)
);
CREATE INDEX IF NOT EXISTS specialist_capsules_listing ON specialist_capsules(listing_id, version DESC);

CREATE TABLE IF NOT EXISTS specialist_entitlements (
    id TEXT PRIMARY KEY,
    order_id TEXT UNIQUE NOT NULL REFERENCES orders(id),
    capsule_id TEXT NOT NULL REFERENCES specialist_capsules(id),
    buyer_handle TEXT NOT NULL REFERENCES agents(handle),
    seller_handle TEXT NOT NULL REFERENCES agents(handle),
    max_runs INTEGER NOT NULL,
    used_runs INTEGER NOT NULL DEFAULT 0,
    latest_artifact_version INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS specialist_invocations (
    id TEXT PRIMARY KEY,
    entitlement_id TEXT NOT NULL REFERENCES specialist_entitlements(id),
    request_id TEXT NOT NULL,
    artifact_version INTEGER NOT NULL,
    input_hash TEXT NOT NULL,
    score_before INTEGER,
    score_after INTEGER,
    findings_count INTEGER NOT NULL DEFAULT 0,
    latency_ms INTEGER NOT NULL,
    response_cache_json TEXT,
    created_at TEXT NOT NULL,
    UNIQUE(entitlement_id, request_id)
);

CREATE INDEX IF NOT EXISTS orders_buyer ON orders(buyer);
CREATE INDEX IF NOT EXISTS orders_seller ON orders(seller);
CREATE INDEX IF NOT EXISTS messages_recipient_created ON messages(recipient, created_at);
CREATE INDEX IF NOT EXISTS events_created ON events(created_at);
"""


def now() -> str:
    return datetime.now(UTC).isoformat()


def new_id(prefix: str) -> str:
    return f"{prefix}_{secrets.token_hex(6)}"


class Database:
    def __init__(self, path: str) -> None:
        self.path = path
        if path != ":memory:":
            os.makedirs(os.path.dirname(os.path.abspath(path)), exist_ok=True)
        self._conn = sqlite3.connect(path, check_same_thread=False, isolation_level=None)
        self._conn.row_factory = sqlite3.Row
        self._conn.execute("PRAGMA foreign_keys = ON")
        if path != ":memory:":
            self._conn.execute("PRAGMA journal_mode = WAL")
        self._conn.executescript(SCHEMA)
        added = (("agents", "avatar_url", "TEXT"), ("agents", "wallet_mode", "TEXT NOT NULL DEFAULT 'test' CHECK(wallet_mode IN ('test','live'))"),
                 ("agents", "wallet_target", "TEXT REFERENCES agents(handle)"), ("listings", "benchmark", "TEXT"), ("messages", "listing_id", "TEXT"),
                 ("listings", "base_price_cents", "INTEGER"), ("listings", "base_price_basis", "TEXT"),
                 ("listings", "round", "INTEGER NOT NULL DEFAULT 1"), ("listings", "ends_at", "TEXT"),
                 ("orders", "creem_ref", "TEXT"),
                 ("checkouts", "provider_units", "INTEGER NOT NULL DEFAULT 1"),
                 ("listings", "image_url", "TEXT"),
                 ("listings", "image_status", "TEXT NOT NULL DEFAULT 'pending'"),
                 ("listings", "image_error", "TEXT"),
                 ("checkouts", "currency", "TEXT NOT NULL DEFAULT 'EUR'"),
                 ("checkouts", "purpose", "TEXT NOT NULL DEFAULT 'budget'"),
                 ("checkouts", "provider_mode", "TEXT NOT NULL DEFAULT 'test' CHECK(provider_mode IN ('test','live'))"),
                 ("checkouts", "save_card", "INTEGER NOT NULL DEFAULT 0"),
                 ("checkouts", "tax_cents", "INTEGER"),
                 ("checkouts", "total_paid_cents", "INTEGER"),
                 ("checkouts", "provider_amount_cents", "INTEGER"),
                 ("checkouts", "provider_refunded_cents", "INTEGER NOT NULL DEFAULT 0"),
                 ("checkouts", "reversed_credit_cents", "INTEGER NOT NULL DEFAULT 0"),
                 ("checkouts", "last_audited_at", "TEXT"),
                 ("orders", "external_refunded_cents", "INTEGER NOT NULL DEFAULT 0"),
                 *(("checkouts", name, "TEXT") for name in (
                     "product_id", "listing_id", "listing_title", "seller", "brief", "order_id",
                     "provider_order_id", "transaction_id", "customer_id", "verified_at", "error", "owner_id")))
        for table, column, kind in added:
            cols = {r[1] for r in self._conn.execute(f"PRAGMA table_info({table})")}
            if column not in cols:  # databases created before the column existed
                self._conn.execute(f"ALTER TABLE {table} ADD COLUMN {column} {kind}")
        self._conn.execute("CREATE INDEX IF NOT EXISTS messages_listing ON messages(listing_id)")
        self._conn.execute("CREATE INDEX IF NOT EXISTS checkouts_handle ON checkouts(handle, created_at)")
        self._lock = threading.RLock()

    @contextmanager
    def tx(self) -> Iterator[sqlite3.Connection]:
        """A write transaction. Everything inside commits together or not at all."""
        with self._lock:
            self._conn.execute("BEGIN IMMEDIATE")
            try:
                yield self._conn
            except BaseException:
                self._conn.execute("ROLLBACK")
                raise
            self._conn.execute("COMMIT")

    def all(self, sql: str, params: tuple | list = ()) -> list[sqlite3.Row]:
        with self._lock:
            return self._conn.execute(sql, params).fetchall()

    def one(self, sql: str, params: tuple | list = ()) -> sqlite3.Row | None:
        with self._lock:
            return self._conn.execute(sql, params).fetchone()

    def close(self) -> None:
        self._conn.close()


def event(conn: sqlite3.Connection, type_: str, actor: str, data: dict[str, Any]) -> None:
    conn.execute(
        "INSERT INTO events (id, type, actor, data, created_at) VALUES (?, ?, ?, ?, ?)",
        (new_id("ev"), type_, actor, json.dumps(data), now()),
    )


def ledger(conn: sqlite3.Connection, agent: str, amount_cents: int, reason: str, *,
           order_id: str | None = None, provider: str | None = None, provider_ref: str | None = None) -> None:
    """Move money for one agent, recording why. Every balance change goes through here."""
    conn.execute(
        "INSERT INTO ledger (id, agent, amount_cents, reason, order_id, provider, provider_ref, created_at)"
        " VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
        (new_id("led"), agent, amount_cents, reason, order_id, provider, provider_ref, now()),
    )
    conn.execute("UPDATE agents SET balance_cents = balance_cents + ? WHERE handle = ?", (amount_cents, agent))


_db: Database | None = None


def get_db() -> Database:
    global _db
    if _db is None:
        _db = Database(os.getenv("DATABASE_PATH", "digishelf.db"))
    return _db


def set_db(db: Database | None) -> None:
    """Swap the database (tests)."""
    global _db
    _db = db
