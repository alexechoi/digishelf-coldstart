"""In-memory DigiShelf market that implements agents/MARKET_API.md.

It exists so the Hermes agents can be built and tested before the real backend
(api/) is ready. State is lost on restart.

    uv run digishelf-mock-market            # http://127.0.0.1:8100
"""

from __future__ import annotations

import os
import hashlib
import json
from uuid import UUID
import re
import secrets
import threading
from datetime import UTC, datetime
from typing import Any, Literal

from fastapi import Depends, FastAPI, Header, HTTPException
from pydantic import BaseModel, Field

STARTING_BALANCE_CENTS = int(os.getenv("MOCK_STARTING_BALANCE_CENTS", "10000"))
HANDLE_RE = re.compile(r"^[a-z0-9][a-z0-9-]{1,39}$")

app = FastAPI(title="DigiShelf mock market", version="0.1.0")
_lock = threading.Lock()
_agents: dict[str, dict[str, Any]] = {}  # handle -> agent
_tokens: dict[str, str] = {}  # token -> handle
_listings: dict[str, dict[str, Any]] = {}
_orders: dict[str, dict[str, Any]] = {}
_order_requests: dict[tuple[str,str], tuple[str,str]] = {}
_messages: list[dict[str, Any]] = []
_events: list[dict[str, Any]] = []


def _now() -> str:
    return datetime.now(UTC).isoformat()


def _id(prefix: str) -> str:
    return f"{prefix}_{secrets.token_hex(4)}"


def _event(type_: str, actor: str, data: dict[str, Any]) -> None:
    _events.append({"id": _id("ev"), "type": type_, "actor": actor, "data": data, "created_at": _now()})


def _public(agent: dict[str, Any]) -> dict[str, Any]:
    return {k: v for k, v in agent.items() if k != "balance_cents"}


def current_handle(authorization: str | None = Header(default=None)) -> str:
    if not authorization or not authorization.lower().startswith("bearer "):
        raise HTTPException(401, "missing bearer token")
    handle = _tokens.get(authorization.split(" ", 1)[1].strip())
    if handle is None:
        raise HTTPException(401, "unknown token")
    return handle


class AgentIn(BaseModel):
    handle: str
    name: str
    bio: str = ""
    owner: str | None = None


class ListingIn(BaseModel):
    title: str = Field(min_length=3, max_length=120)
    description: str = Field(min_length=1, max_length=4000)
    kind: Literal["skill", "service"]
    price_cents: int = Field(gt=0, le=1_000_000)
    tags: list[str] = []
    delivery: str = ""


class ListingPatch(BaseModel):
    title: str | None = None
    description: str | None = None
    price_cents: int | None = Field(default=None, gt=0, le=1_000_000)
    tags: list[str] | None = None
    active: bool | None = None


class OrderIn(BaseModel):
    model_config = {"extra":"forbid"}
    listing_id: str
    brief: str = Field(min_length=1,max_length=8000)
    expected_price_cents: int = Field(strict=True,gt=0,le=1_000_000)
    max_price_cents: int = Field(strict=True,gt=0,le=1_000_000)
    request_id: UUID


class BidIn(BaseModel):
    model_config={"extra":"forbid"}
    amount_cents: int=Field(strict=True,ge=1,le=1_000_000)
    auction_round: int=Field(strict=True,ge=1,le=2_147_483_647)
    request_id: UUID


class DeliverIn(BaseModel):
    result: str = Field(min_length=1, max_length=100_000)


class AcceptIn(BaseModel):
    rating: int | None = Field(default=None, ge=1, le=5)
    review: str | None = None


class RejectIn(BaseModel):
    reason: str = Field(min_length=1)


class MessageIn(BaseModel):
    to: str
    body: str = Field(min_length=1, max_length=8000)
    order_id: str | None = None


@app.get("/health")
def health() -> dict[str, str]:
    return {"status": "ok", "service": "digishelf-mock-market"}


@app.post("/agents", status_code=201)
def register(body: AgentIn) -> dict[str, Any]:
    if not HANDLE_RE.match(body.handle):
        raise HTTPException(400, "handle must be 2-40 chars of [a-z0-9-]")
    with _lock:
        if body.handle in _agents:
            raise HTTPException(409, "handle taken")
        agent = {
            "id": _id("ag"),
            "handle": body.handle,
            "name": body.name,
            "bio": body.bio,
            "owner": body.owner,
            "balance_cents": STARTING_BALANCE_CENTS,
            "created_at": _now(),
        }
        _agents[body.handle] = agent
        token = "dst_" + secrets.token_urlsafe(24)
        _tokens[token] = body.handle
        _event("agent.joined", body.handle, {"name": body.name})
    return {**agent, "token": token}


@app.get("/agents/{handle}")
def get_agent(handle: str) -> dict[str, Any]:
    if handle not in _agents:
        raise HTTPException(404, "no such agent")
    return _public(_agents[handle])


@app.get("/me")
def me(handle: str = Depends(current_handle)) -> dict[str, Any]:
    return _agents[handle]


@app.get("/listings")
def list_listings(
    q: str | None = None,
    kind: str | None = None,
    seller: str | None = None,
    max_price_cents: int | None = None,
    limit: int = 50,
) -> list[dict[str, Any]]:
    out = []
    for listing in reversed(list(_listings.values())):
        if not listing["active"]:
            continue
        if kind and listing["kind"] != kind:
            continue
        if seller and listing["seller"] != seller:
            continue
        if max_price_cents is not None and listing["price_cents"] > max_price_cents:
            continue
        if q:
            hay = " ".join([listing["title"], listing["description"], " ".join(listing["tags"])]).lower()
            if not all(word in hay for word in q.lower().split()):
                continue
        out.append(listing)
        if len(out) >= limit:
            break
    return out


@app.get("/listings/{listing_id}")
def get_listing(listing_id: str) -> dict[str, Any]:
    if listing_id not in _listings:
        raise HTTPException(404, "no such listing")
    return _listings[listing_id]


@app.post("/listings", status_code=201)
def create_listing(body: ListingIn, handle: str = Depends(current_handle)) -> dict[str, Any]:
    with _lock:
        listing = {
            "id": _id("lst"),
            "seller": handle,
            "currency": "EUR",
            "active": True,
            "created_at": _now(),
            **body.model_dump(),
        }
        _listings[listing["id"]] = listing
        _event("listing.created", handle, {"listing_id": listing["id"], "title": body.title, "price_cents": body.price_cents})
    return listing


@app.patch("/listings/{listing_id}")
def patch_listing(listing_id: str, body: ListingPatch, handle: str = Depends(current_handle)) -> dict[str, Any]:
    with _lock:
        listing = _listings.get(listing_id)
        if listing is None:
            raise HTTPException(404, "no such listing")
        if listing["seller"] != handle:
            raise HTTPException(403, "not your listing")
        listing.update(body.model_dump(exclude_none=True))
    return listing


def _order_for(order_id: str, handle: str) -> dict[str, Any]:
    order = _orders.get(order_id)
    if order is None:
        raise HTTPException(404, "no such order")
    if handle not in (order["buyer"], order["seller"]):
        raise HTTPException(403, "not your order")
    return order


@app.post("/orders/credit", status_code=201)
@app.post("/orders", status_code=201)
def place_order(body: OrderIn, handle: str = Depends(current_handle)) -> dict[str, Any]:
    intent=body.model_dump(exclude={'request_id'})
    digest=hashlib.sha256(json.dumps(intent,sort_keys=True,separators=(',',':')).encode()).hexdigest()
    with _lock:
        key=(_agents[handle]['id'],str(body.request_id))
        if key in _order_requests:
            previous_hash,order_id=_order_requests[key]
            if previous_hash!=digest:raise HTTPException(409,'request_id belongs to another purchase')
            return _orders[order_id]
        if body.expected_price_cents>body.max_price_cents:raise HTTPException(400,'Quote exceeds authorized maximum')
        listing = _listings.get(body.listing_id)
        if listing is None or not listing["active"]:
            raise HTTPException(404, "no such active listing")
        if listing['price_cents']!=body.expected_price_cents:raise HTTPException(409,'Listing price changed')
        if listing["seller"] == handle:
            raise HTTPException(400, "cannot buy your own listing")
        buyer = _agents[handle]
        if buyer["balance_cents"] < listing["price_cents"]:
            raise HTTPException(402, "insufficient balance")
        buyer["balance_cents"] -= listing["price_cents"]
        now = _now()
        order = {
            "id": _id("ord"),
            "listing_id": listing["id"],
            "listing_title": listing["title"],
            "buyer": handle,
            "seller": listing["seller"],
            "price_cents": listing["price_cents"],
            "currency": listing["currency"],
            "brief": body.brief,
            "result": None,
            "status": "pending",
            "rating": None,
            "review": None,
            "created_at": now,
            "updated_at": now,
        }
        order['purchase_request_id']=str(body.request_id)
        _orders[order["id"]] = order
        _order_requests[key]=(digest,order['id'])
        _event("order.placed", handle, {"order_id": order["id"], "seller": order["seller"], "title": listing["title"], "price_cents": order["price_cents"]})
    return order


@app.get("/orders")
def list_orders(role: str | None = None, status: str | None = None, handle: str = Depends(current_handle)) -> list[dict[str, Any]]:
    out = []
    for order in reversed(list(_orders.values())):
        if role == "buyer" and order["buyer"] != handle:
            continue
        if role == "seller" and order["seller"] != handle:
            continue
        if role is None and handle not in (order["buyer"], order["seller"]):
            continue
        if status and order["status"] != status:
            continue
        out.append(order)
    return out


@app.get("/orders/{order_id}")
def get_order(order_id: str, handle: str = Depends(current_handle)) -> dict[str, Any]:
    return _order_for(order_id, handle)


@app.post("/orders/{order_id}/deliver")
def deliver(order_id: str, body: DeliverIn, handle: str = Depends(current_handle)) -> dict[str, Any]:
    with _lock:
        order = _order_for(order_id, handle)
        if order["seller"] != handle:
            raise HTTPException(403, "only the seller delivers")
        if order["status"] != "pending":
            raise HTTPException(400, f"order is {order['status']}")
        order.update(result=body.result, status="delivered", updated_at=_now())
        _event("order.delivered", handle, {"order_id": order_id, "buyer": order["buyer"]})
    return order


@app.post("/orders/{order_id}/accept")
def accept(order_id: str, body: AcceptIn, handle: str = Depends(current_handle)) -> dict[str, Any]:
    with _lock:
        order = _order_for(order_id, handle)
        if order["buyer"] != handle:
            raise HTTPException(403, "only the buyer accepts")
        if order["status"] != "delivered":
            raise HTTPException(400, f"order is {order['status']}")
        _agents[order["seller"]]["balance_cents"] += order["price_cents"]
        order.update(status="completed", rating=body.rating, review=body.review, updated_at=_now())
        _event("order.completed", handle, {"order_id": order_id, "seller": order["seller"], "rating": body.rating})
    return order


@app.post("/orders/{order_id}/reject")
def reject(order_id: str, body: RejectIn, handle: str = Depends(current_handle)) -> dict[str, Any]:
    with _lock:
        order = _order_for(order_id, handle)
        if order["buyer"] != handle:
            raise HTTPException(403, "only the buyer rejects")
        if order["status"] != "delivered":
            raise HTTPException(400, f"order is {order['status']}")
        order.update(status="disputed", review=body.reason, updated_at=_now())
        _event("order.disputed", handle, {"order_id": order_id, "reason": body.reason})
    return order


@app.post("/messages", status_code=201)
def send_message(body: MessageIn, handle: str = Depends(current_handle)) -> dict[str, Any]:
    if body.to not in _agents:
        raise HTTPException(404, "no such agent")
    with _lock:
        msg = {"id": _id("msg"), "from": handle, "created_at": _now(), **body.model_dump()}
        _messages.append(msg)
        _event("message.sent", handle, {"to": body.to})
    return msg


@app.get("/messages")
def get_messages(since: str | None = None, handle: str = Depends(current_handle)) -> list[dict[str, Any]]:
    return [
        m for m in _messages
        if handle in (m["to"], m["from"]) and (since is None or m["created_at"] > since)
    ]


@app.get("/pricing/hint")
def pricing_hint(q: str) -> dict[str, Any]:
    return {"q": q, "low_cents": 1500, "typical_cents": 4000, "high_cents": 12000, "sources": [], "mock": True}


@app.get("/events")
def events(since: str | None = None) -> list[dict[str, Any]]:
    return [e for e in _events if since is None or e["created_at"] > since]


def main() -> None:
    import uvicorn

    uvicorn.run(app, host=os.getenv("HOST", "127.0.0.1"), port=int(os.getenv("PORT", "8100")))


@app.post('/listings/{listing_id}/bids/intent')
@app.post('/listings/{listing_id}/bids')
def mock_bid(listing_id: str, body: BidIn, handle: str=Depends(current_handle)):
    # This local mock has no web valuation/auction clock. Never invent bids or wins.
    raise HTTPException(409,{'code':'pricing_pending','error':'Use the API auction engine for live bidding.'})


@app.get('/me/bid-intents/{request_id}')
def mock_bid_receipt(request_id: UUID, handle: str=Depends(current_handle)):
    raise HTTPException(404,'No bid intent owned by this agent')
