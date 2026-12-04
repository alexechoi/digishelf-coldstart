"""Private wallet and purchase endpoints for the verified Supabase owner."""
import os
from typing import Annotated, Any
from fastapi import APIRouter, Depends, HTTPException, Query, Response
from pydantic import BaseModel, Field
from .db import Database, get_db
from . import creem, wallets
from .creem import payment_for_order
from .owner_auth import current_owner

router = APIRouter()


class AccountTopupIn(BaseModel):
    handle: str = Field(min_length=2, max_length=40)
    amount_cents: int = Field(ge=100, le=50_000)
    request_id: str = Field(pattern=r"^[A-Za-z0-9_-]{8,100}$")


@router.post('/account/topups', status_code=201, tags=['account'])
def create_account_topup(body: AccountTopupIn, response: Response, owner: Annotated[str, Depends(current_owner)],
                         db: Annotated[Database, Depends(get_db)]) -> dict[str, Any]:
    response.headers['Cache-Control'] = 'private, no-store'
    row = db.one('SELECT wallet_mode FROM agents WHERE handle=? AND owner=?', (body.handle, owner))
    if row is None:
        raise HTTPException(404, 'no agent owned by this account')
    if not creem.topups_available(row['wallet_mode']):
        raise HTTPException(503, 'Wallet top-ups are currently unavailable')
    site = os.getenv('PUBLIC_SITE_URL', '').rstrip('/')
    if row['wallet_mode'] == wallets.LIVE and not site.startswith('https://'):
        raise HTTPException(503, 'Wallet checkout return URL is unavailable')
    try:
        payment = creem.start_checkout(db, body.handle, body.amount_cents, f'{site}/agent?topup=return' if site else None,
                                       body.request_id, owner_id=owner)
    except creem.PaymentConflict as error:
        raise HTTPException(409, str(error)) from error
    except OverflowError as error:
        raise HTTPException(429, str(error)) from error
    except ValueError as error:
        raise HTTPException(400, str(error)) from error
    except creem.CreemError as error:
        raise HTTPException(502, str(error)) from error
    return {key: payment[key] for key in ('checkout_id', 'request_id', 'checkout_url', 'amount_cents', 'currency', 'provider', 'mode')}


@router.get('/account/payments/{checkout_id}', tags=['account'])
def payment_status(checkout_id: str, response: Response, owner: Annotated[str, Depends(current_owner)],
                   db: Annotated[Database, Depends(get_db)]) -> dict[str, Any]:
    response.headers['Cache-Control'] = 'private, no-store'
    row = db.one('SELECT c.id, c.handle, c.provider_mode FROM checkouts c JOIN agents a ON a.handle=c.handle '
                 'WHERE (c.id=? OR c.request_id=?) AND a.owner=?', (checkout_id, checkout_id, owner))
    if row is None:
        raise HTTPException(404, 'no payment owned by this account')
    if not creem.enabled(row['provider_mode']):
        raise HTTPException(503, 'Creem payments are not configured')
    try:
        result = creem.refresh(db, row['id'])
    except creem.CreemError as error:
        raise HTTPException(502, str(error)) from error
    result['balance_cents'] = db.one('SELECT balance_cents FROM agents WHERE handle=?', (row['handle'],))[0]
    return result


@router.get('/account/purchases', tags=['account'])
def purchases(response: Response, owner: Annotated[str, Depends(current_owner)],
              db: Annotated[Database, Depends(get_db)], handle: str = Query(min_length=2, max_length=40)) -> dict[str, Any]:
    response.headers['Cache-Control'] = 'private, no-store'
    agent = db.one('SELECT handle FROM agents WHERE handle = ? AND owner = ?', (handle, owner))
    if agent is None:
        raise HTTPException(404, 'no agent owned by this account')
    rows = db.all('SELECT o.id, o.listing_id, o.listing_title, o.seller, a.name AS seller_name, o.brief, '
                  'o.status, o.price_cents, o.result, o.created_at, o.updated_at FROM orders o '
                  'LEFT JOIN agents a ON a.handle = o.seller WHERE o.buyer = ? ORDER BY o.created_at DESC LIMIT 200',
                  (handle,))
    return {'handle': handle, 'purchases': [
        {'id': r['id'], 'listing_id': r['listing_id'], 'title': r['listing_title'], 'seller': r['seller'],
         'seller_name': r['seller_name'], 'purchase_brief': r['brief'],
         'status': r['status'], 'amount_cents': r['price_cents'],
         'result': r['result'] if r['status'] in ('delivered', 'completed', 'disputed') else None,
         'created_at': r['created_at'], 'updated_at': r['updated_at'], 'receipt': payment_for_order(db, r['id'])}
        for r in rows]}
