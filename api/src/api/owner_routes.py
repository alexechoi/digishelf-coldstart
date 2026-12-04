"""Private market endpoints for the verified Supabase owner."""
import os
from typing import Annotated, Any
from fastapi import APIRouter, Depends, HTTPException, Query, Response
from pydantic import BaseModel, Field
from .db import Database, get_db
from . import creem, wallets
from .creem import payment_for_order
from .owner_auth import current_owner

router = APIRouter()


class WalletTopupIn(BaseModel):
    amount_cents: int = Field(ge=100, le=50_000)
    request_id: str = Field(pattern=r"^[A-Za-z0-9_-]{8,100}$")


class AccountTopupIn(WalletTopupIn):
    handle: str = Field(pattern=r"^[a-z0-9][a-z0-9-]{1,39}$")


def _create_topup(db: Database, owner: str, handle: str, mode: str, body: WalletTopupIn, page: str) -> dict[str, Any]:
    if not creem.topups_available(mode):
        raise HTTPException(503, 'Wallet top-ups are currently unavailable')
    site = os.getenv('PUBLIC_SITE_URL', '').rstrip('/')
    if mode == wallets.LIVE and not site.startswith('https://'):
        raise HTTPException(503, 'Wallet checkout return URL is unavailable')
    try:
        payment = creem.start_checkout(db, handle, body.amount_cents, f'{site}{page}?topup=return' if site else None,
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


@router.get('/account/wallet', tags=['account'])
def account_wallet(response: Response, owner: Annotated[str, Depends(current_owner)],
                   db: Annotated[Database, Depends(get_db)]) -> dict[str, Any]:
    response.headers['Cache-Control'] = 'private, no-store'
    wallet = wallets.owner_wallet(db, owner)
    mode = wallet['wallet_mode']
    return {**wallet, 'topups_available': creem.topups_available(mode),
            'topup_amounts_cents': creem.wallet_topup_amounts(mode)}


@router.post('/account/wallet/topups', status_code=201, tags=['account'])
def create_wallet_topup(body: WalletTopupIn, response: Response, owner: Annotated[str, Depends(current_owner)],
                        db: Annotated[Database, Depends(get_db)]) -> dict[str, Any]:
    response.headers['Cache-Control'] = 'private, no-store'
    if body.amount_cents not in creem.WALLET_TOPUP_AMOUNTS and not creem.is_custom_topup(body.amount_cents):
        raise HTTPException(400, 'Choose a supported top-up amount')
    wallet = wallets.owner_wallet(db, owner, create=True)
    return _create_topup(db, owner, wallet['handle'], wallet['wallet_mode'], body, '/wallet')


@router.post('/account/topups', status_code=201, tags=['account'])
def create_account_topup(body: AccountTopupIn, response: Response, owner: Annotated[str, Depends(current_owner)],
                         db: Annotated[Database, Depends(get_db)]) -> dict[str, Any]:
    response.headers['Cache-Control'] = 'private, no-store'
    row = db.one('SELECT wallet_mode FROM agents WHERE handle=? AND owner=?', (body.handle, owner))
    if row is None:
        raise HTTPException(404, 'no agent owned by this account')
    return _create_topup(db, owner, body.handle, row['wallet_mode'], body, '/agent')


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
    result['balance_cents'] = db.one('SELECT target.balance_cents FROM agents source JOIN agents target '
                                    'ON target.handle=COALESCE(source.wallet_target,source.handle) WHERE source.handle=?',
                                    (row['handle'],))[0]
    return result


@router.get('/account/village-conversation', tags=['account'])
def village_conversation(response: Response, owner: Annotated[str, Depends(current_owner)],
                         db: Annotated[Database, Depends(get_db)],
                         handle: str = Query(min_length=2, max_length=40)) -> dict[str, str | None]:
    headers = {'Cache-Control': 'private, no-store'}
    row = db.one(
        'SELECT a.handle, (SELECT m.created_at FROM messages AS m WHERE m.recipient = a.handle '
        'ORDER BY m.created_at DESC LIMIT 1) AS last_message_at '
        'FROM agents AS a WHERE a.handle = ? AND a.owner = ?',
        (handle, owner),
    )
    if row is None:
        raise HTTPException(404, 'no agent owned by this account', headers=headers)
    response.headers.update(headers)
    return {'handle': row['handle'], 'last_message_at': row['last_message_at']}


@router.get('/account/purchases', tags=['account'])
def purchases(response: Response, owner: Annotated[str, Depends(current_owner)],
              db: Annotated[Database, Depends(get_db)], handle: str = Query(min_length=2, max_length=40)) -> dict[str, Any]:
    response.headers['Cache-Control'] = 'private, no-store'
    agent = db.one('SELECT handle FROM agents WHERE handle = ? AND owner = ?', (handle, owner))
    if agent is None:
        raise HTTPException(404, 'no agent owned by this account')
    rows = db.all('SELECT o.id, o.listing_id, o.listing_title, o.seller, a.name AS seller_name, o.brief, '
                  'o.status, o.price_cents, o.result, o.created_at, o.updated_at, e.max_runs, e.used_runs, '
                  '(r.package IS NOT NULL) AS has_package FROM orders o LEFT JOIN specialist_entitlements e ON e.order_id=o.id '
                  'LEFT JOIN product_releases r ON r.capsule_id=e.capsule_id '
                  'LEFT JOIN agents a ON a.handle = o.seller WHERE o.buyer = ? ORDER BY o.created_at DESC LIMIT 200',
                  (handle,))
    return {'handle': handle, 'purchases': [
        {'id': r['id'], 'listing_id': r['listing_id'], 'title': r['listing_title'], 'seller': r['seller'],
         'seller_name': r['seller_name'], 'purchase_brief': r['brief'],
         'status': r['status'], 'amount_cents': r['price_cents'],
         'result': r['result'] if r['status'] in ('delivered', 'completed', 'disputed') else None,
         'created_at': r['created_at'], 'updated_at': r['updated_at'], 'receipt': payment_for_order(db, r['id']),
         **({'uses': {'total': r['max_runs'], 'remaining': r['max_runs'] - r['used_runs']},
             'has_package': bool(r['has_package'] and r['status'] in ('completed','delivered'))}
            if r['max_runs'] is not None and r['status'] in ('pending','delivered','completed') else {})}
        for r in rows]}


@router.get('/account/agent-messages', tags=['account'])
def agent_messages(response: Response, owner: Annotated[str, Depends(current_owner)],
                   db: Annotated[Database, Depends(get_db)],
                   handle: str = Query(min_length=2, max_length=40)) -> dict[str, Any]:
    response.headers['Cache-Control'] = 'private, no-store'
    if db.one('SELECT 1 FROM agents WHERE handle=? AND owner=?', (handle, owner)) is None:
        raise HTTPException(404, 'no agent owned by this account')
    rows = db.all(
        'SELECT id, sender AS "from", recipient AS "to", body, created_at FROM messages '
        'WHERE sender=? OR recipient=? ORDER BY created_at DESC, id DESC LIMIT 16',
        (handle, handle),
    )
    return {'handle': handle, 'messages': [dict(row) for row in reversed(rows)]}
