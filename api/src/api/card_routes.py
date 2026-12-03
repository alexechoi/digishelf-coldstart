"""Private owner enrollment/grants and agent payment execution, kept separate."""
from datetime import UTC, datetime
from typing import Annotated, Literal

from fastapi import APIRouter, Depends, HTTPException, Response
from pydantic import BaseModel, ConfigDict, Field, model_validator

from . import card_charges, creem
from .db import Database, get_db
from .market import current_handle
from .owner_auth import current_owner

router = APIRouter()
Db = Annotated[Database, Depends(get_db)]
Owner = Annotated[str, Depends(current_owner)]
Agent = Annotated[str, Depends(current_handle)]


class PaymentSetupIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    handle: str = Field(min_length=2, max_length=40)
    amount_cents: int = Field(ge=100, le=50_000)
    request_id: str = Field(pattern=r"^[A-Za-z0-9_-]{8,100}$")
    success_url: str | None = Field(default=None, pattern=r"^https?://", max_length=1000)


class PaymentAuthorizationIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    handle: str = Field(min_length=2, max_length=40)
    setup_checkout_id: str = Field(pattern=r"^ch_[A-Za-z0-9]+$")
    max_charge_cents: int = Field(ge=100, le=50_000)
    total_limit_cents: int = Field(ge=100, le=1_000_000)
    expires_in_hours: int = Field(default=24, ge=1, le=720)
    accept_tax: Literal[True]

    @model_validator(mode="after")
    def limits(self):
        if self.total_limit_cents < self.max_charge_cents:
            raise ValueError("The cumulative limit must be at least the per-charge limit")
        return self


class CardChargeIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    authorization_id: str = Field(pattern=r"^auth_[A-Za-z0-9]+$")
    amount_cents: int = Field(ge=100, le=50_000)
    request_id: str = Field(pattern=r"^[A-Za-z0-9_-]{8,100}$")
    listing_id: str | None = Field(default=None, pattern=r"^lst_[A-Za-z0-9]+$")
    brief: str | None = Field(default=None, min_length=1, max_length=8000)


def _error(error: Exception):
    if isinstance(error, LookupError):
        raise HTTPException(404, str(error)) from error
    if isinstance(error, creem.PaymentConflict):
        raise HTTPException(409, str(error)) from error
    if isinstance(error, ValueError):
        raise HTTPException(400, str(error)) from error
    if isinstance(error, OverflowError):
        raise HTTPException(429, str(error)) from error
    raise HTTPException(503, str(error)) from error


@router.get("/account/payment-settings", tags=["payments"])
def settings(handle: str, owner: Owner, db: Db, response: Response):
    response.headers["Cache-Control"] = "private, no-store"
    try:
        card_charges.owned_agent(db, handle, owner)
    except LookupError as error:
        _error(error)
    authorizations = [card_charges.authorization_out(row) for row in db.all(
        "SELECT * FROM card_authorizations WHERE owner_id=? AND handle=? ORDER BY created_at DESC LIMIT 50", (owner, handle))]
    for authorization in authorizations:
        if authorization["state"] == "active" and authorization["expires_at"] <= datetime.now(UTC).isoformat():
            authorization["state"] = "expired"
    return {"handle": handle, "enabled": card_charges.enabled(), "mode": "test", "currency": "EUR",
            "cap_basis": "subtotal_before_tax", "tax_notice": card_charges.TAX_NOTICE,
            "store_capability": "requires_provider_enablement", "authorizations": authorizations,
            "charges": [card_charges.charge_out(db, row) for row in db.all(
                "SELECT * FROM card_charges WHERE handle=? ORDER BY created_at DESC LIMIT 50", (handle,))],
            "payments": [creem.checkout_out(row) for row in db.all(
                "SELECT * FROM checkouts WHERE handle=? ORDER BY created_at DESC LIMIT 50", (handle,))]}


@router.post("/account/payment-setup", status_code=201, tags=["payments"])
def setup(body: PaymentSetupIn, owner: Owner, db: Db):
    try:
        card_charges.require_enabled()
        card_charges.owned_agent(db, body.handle, owner)
        return creem.start_checkout(db, body.handle, body.amount_cents, body.success_url, body.request_id, owner_id=owner, save_card=True)
    except (creem.CreemError, ValueError, LookupError, OverflowError) as error:
        _error(error)


@router.post("/account/payment-authorizations", status_code=201, tags=["payments"])
def authorize(body: PaymentAuthorizationIn, owner: Owner, db: Db):
    try:
        return card_charges.authorize(db, owner, body.handle, body.setup_checkout_id, body.max_charge_cents,
                                      body.total_limit_cents, body.expires_in_hours)
    except (creem.CreemError, ValueError, LookupError) as error:
        _error(error)


@router.delete("/account/payment-authorizations/{authorization_id}", tags=["payments"])
def revoke(authorization_id: str, owner: Owner, db: Db):
    try:
        return card_charges.revoke(db, owner, authorization_id)
    except LookupError as error:
        _error(error)


@router.post("/me/payments/charge", tags=["payments"])
def charge(body: CardChargeIn, handle: Agent, db: Db):
    try:
        return card_charges.start_charge(db, handle, body.authorization_id, body.amount_cents,
                                         body.request_id, body.listing_id, body.brief)
    except (creem.CreemError, ValueError, LookupError) as error:
        _error(error)


@router.get("/me/payment-authorizations", tags=["payments"])
def agent_authorizations(handle: Agent, db: Db):
    return [card_charges.authorization_out(row) for row in db.all(
        "SELECT * FROM card_authorizations WHERE handle=? ORDER BY created_at DESC LIMIT 50", (handle,))]


@router.get("/me/payments/charges/{request_id}", tags=["payments"])
def charge_status(request_id: str, handle: Agent, db: Db):
    try:
        return card_charges.reconcile(db, handle, request_id)
    except (creem.CreemError, ValueError, LookupError) as error:
        _error(error)
