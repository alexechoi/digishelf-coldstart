"""Verify a human owner's Supabase session for private market account reads."""

from __future__ import annotations

import os
from uuid import UUID

import httpx
from fastapi import Header, HTTPException


def current_account(authorization: str | None = Header(default=None)) -> dict[str, str]:
    if not authorization or not authorization.lower().startswith("bearer "):
        raise HTTPException(401, "missing owner session")
    token = authorization.split(" ", 1)[1].strip()
    if not token or token.startswith("dst_"):
        raise HTTPException(401, "invalid owner session")
    url = os.getenv("SUPABASE_URL", "").rstrip("/")
    key = os.getenv("SUPABASE_SECRET_KEY", "")
    if not url or not key:
        raise HTTPException(503, "owner authentication unavailable")
    try:
        response = httpx.get(
            f"{url}/auth/v1/user",
            headers={"apikey": key, "Authorization": f"Bearer {token}"},
            timeout=5,
        )
    except httpx.RequestError:
        raise HTTPException(503, "owner authentication unavailable") from None
    if response.status_code in (401, 403):
        raise HTTPException(401, "invalid owner session")
    if response.status_code != 200:
        raise HTTPException(503, "owner authentication unavailable")
    try:
        account = response.json()
        return {"id": str(UUID(account["id"])), "created_at": account.get("created_at", "")}
    except (ValueError, KeyError, TypeError):
        raise HTTPException(503, "owner authentication unavailable") from None


def current_owner(authorization: str | None = Header(default=None)) -> str:
    return current_account(authorization)["id"]
