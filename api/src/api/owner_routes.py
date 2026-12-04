"""Private purchase library for the verified Supabase owner, never the public market feed."""
from typing import Annotated, Any
from fastapi import APIRouter, Depends, HTTPException, Query, Response
from .db import Database, get_db
from . import creem
from .creem import payment_for_order
from .owner_auth import current_owner

router = APIRouter()


@router.get('/account/payments/{checkout_id}', tags=['account'])
def payment_status(checkout_id: str, response: Response, owner: Annotated[str, Depends(current_owner)],
                   db: Annotated[Database, Depends(get_db)]) -> dict[str, Any]:
    response.headers['Cache-Control'] = 'private, no-store'
    row = db.one('SELECT c.id, c.handle FROM checkouts c JOIN agents a ON a.handle=c.handle '
                 'WHERE (c.id=? OR c.request_id=?) AND a.owner=?', (checkout_id, checkout_id, owner))
    if row is None:
        raise HTTPException(404, 'no payment owned by this account')
    if not creem.enabled():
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
