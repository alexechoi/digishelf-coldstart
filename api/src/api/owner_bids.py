"""Deterministic owner-authorized bids against an owned agent's existing budget.

This path never invokes inference, starts a checkout or raises the requested bid.
The receipt, balance hold and real auction result commit in one transaction.
"""
from __future__ import annotations

import hashlib
import json
from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Response
from pydantic import BaseModel, ConfigDict, Field

from .bid_intents import execute_exact_bid
from .db import Database, event, get_db, now
from .owner_auth import current_owner

router = APIRouter()
Db = Annotated[Database, Depends(get_db)]
Owner = Annotated[str, Depends(current_owner)]


class OwnerBidIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    handle: str = Field(pattern=r"^[a-z0-9-]{2,40}$")
    listing_id: str = Field(pattern=r"^lst_[A-Za-z0-9]{4,40}$")
    amount_cents: int = Field(strict=True, ge=1, le=100_000_000)
    auction_round: int = Field(strict=True, ge=1, le=2_147_483_647)
    request_id: UUID


def _owned(conn, handle: str, owner: str):
    agent = conn.execute("SELECT handle, balance_cents FROM agents WHERE handle=? AND owner=?", (handle, owner)).fetchone()
    if agent is None:
        raise HTTPException(404, "No agent owned by this account.")
    return agent


@router.get("/account/bid-settings", tags=["bids"])
def settings(handle: str, owner: Owner, db: Db, response: Response):
    response.headers["Cache-Control"] = "private, no-store"
    with db.tx() as conn:
        agent = _owned(conn, handle, owner)
        return {"handle": agent["handle"], "balance_cents": agent["balance_cents"], "currency": "EUR"}


def place_bid(db: Database, owner: str, body: OwnerBidIn) -> dict:
    request_id = str(body.request_id)
    payload = body.model_dump(mode="json", exclude={"request_id"})
    digest = hashlib.sha256(json.dumps(payload, sort_keys=True, separators=(",", ":")).encode()).hexdigest()
    with db.tx() as conn:
        _owned(conn, body.handle, owner)
        conn.execute("CREATE TABLE IF NOT EXISTS owner_bid_requests (owner_id TEXT NOT NULL, request_id TEXT NOT NULL, "
                     "input_hash TEXT NOT NULL, result TEXT NOT NULL, created_at TEXT NOT NULL, PRIMARY KEY(owner_id,request_id))")
        previous = conn.execute("SELECT input_hash,result FROM owner_bid_requests WHERE owner_id=? AND request_id=?", (owner, request_id)).fetchone()
        if previous:
            if previous["input_hash"] != digest:
                raise HTTPException(409, {"code": "request_conflict", "error": "This request ID belongs to a different bid."})
            return json.loads(previous["result"])
        effects = execute_exact_bid(conn,body.handle,body.listing_id,body.amount_cents,body.auction_round)
        bid = effects['bid']
        result = {"handle":body.handle,"request_id":request_id,**effects}
        event(conn, "owner.bid_submitted", body.handle, {"source": "owner_ui", "request_id": request_id,
              "listing_id": body.listing_id, "round": body.auction_round, "amount_cents": body.amount_cents,
              "bid_id": bid["bid_id"], "order_id": bid.get("order_id")})
        conn.execute("INSERT INTO owner_bid_requests(owner_id,request_id,input_hash,result,created_at) VALUES(?,?,?,?,?)",
                     (owner, request_id, digest, json.dumps(result), now()))
        return result


@router.post("/account/bids", tags=["bids"])
def bid(body: OwnerBidIn, owner: Owner, db: Db, response: Response):
    response.headers["Cache-Control"] = "private, no-store"
    return place_bid(db, owner, body)
