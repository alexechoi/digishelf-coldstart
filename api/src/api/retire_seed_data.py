"""Withdraw unclaimed scripted listings without deleting orders, balances or audit history."""
from .db import Database, event
from . import auctions

def retire(db: Database) -> int:
    count=0
    with db.tx() as c:
        rows=c.execute("SELECT l.* FROM listings l JOIN agents a ON a.handle=l.seller "
                       "WHERE l.active=1 AND a.owner='demo' AND a.token_hash IS NULL").fetchall()
        for row in rows:
            lead=auctions.leading_bid(c,row)
            if lead is not None: auctions._release(c,lead,'released')
            c.execute('UPDATE listings SET active=0 WHERE id=?',(row['id'],))
            event(c,'listing.withdrawn',row['seller'],{'listing_id':row['id'],'reason':'legacy scripted listing'})
            count+=1
    return count
