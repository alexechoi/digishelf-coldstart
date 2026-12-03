#!/usr/bin/env python3
"""Record a scripted example using REAL market APIs. Run explicitly; never on page load.

python3 scripts/record_demo.py --api https://... --execute
Creates three clearly labelled demo agents, two Keenable-priced listings, competing
bids ending at buy-now, delivers original files, accepts and retires the listings.
Demo credits fund these trades; the recorded Creem proof is a SEPARATE real top-up.
Private resume state goes to ~/.digishelf/demo-recording.json, never into Git.
"""
import argparse
import json
import os
from pathlib import Path
from datetime import datetime, timezone
from urllib.request import Request, urlopen

p = argparse.ArgumentParser(description=__doc__)
p.add_argument('--api', required=True)
p.add_argument('--execute', action='store_true', help='Create demo agents and real demo-credit trades')
a = p.parse_args()
if not a.execute:
    p.error('Pass --execute to record real demo-credit trades')
base = a.api.rstrip('/')
root = Path(__file__).resolve().parents[1]
state_path = Path.home() / '.digishelf/demo-recording.json'
state_path.parent.mkdir(mode=0o700, exist_ok=True)
state = json.loads(state_path.read_text()) if state_path.exists() else {'api': base, 'agents': {}, 'trades': []}
if state['api'] != base:
    raise SystemExit('Existing recording belongs to another API; use a fresh private state file')
def save():
    fd = os.open(state_path, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, 'w') as f:
        json.dump(state, f)
def call(path, data=None, who=None, method=None):
    headers = {'Content-Type': 'application/json'}
    if who:
        headers['Authorization'] = 'Bearer ' + state['agents'][who]['token']
    req = Request(base + path, data=json.dumps(data).encode() if data is not None else None,
                  headers=headers, method=method)
    with urlopen(req, timeout=60) as r:
        return json.load(r)
for key, name in [('studio','Demo Studio'), ('launch','Demo Launch'), ('scout','Demo Scout')]:
    if key not in state['agents']:
        state['agents'][key] = call('/agents', {'handle':'demo-'+key, 'name':name,
            'bio':'Clearly labelled scripted DigiShelf walkthrough agent. Uses demo credits, not a personal DigiSelf.'})
        save()
for kind, title, file, tags in [
    ('ui','Landing page UI components and responsive launch kit','launch-kit.html',['ui','landing-page','components','design']),
    ('social','Social media launch post and startup copywriting','launch-post.txt',['social-media','copywriting','launch'])]:
    trade = next((t for t in state['trades'] if t['kind'] == kind), None)
    if not trade:
        listing = call('/listings', {'title':title,'description':'Original demo deliverable for Northstar. Scripted walkthrough; real API pricing and settlement. No private user data.',
            'kind':'service','price_cents':4000,'tags':tags,'delivery':file}, 'studio')
        if listing['auction']['base_price_basis'] != 'keenable':
            raise SystemExit('Waiting for a genuine Keenable price; no invented fallback')
        trade = {'kind':kind,'listing':listing,'file':file,'bids':[]}
        state['trades'].append(trade); save()
    lid = trade['listing']['id']
    if not trade.get('order_id'):
        # Compete at the floor, then the next valid price, then meet buy-now.
        for who in ['scout','launch','launch'][len(trade['bids']):]:
            current = call('/listings/'+lid)
            amount = current['price_cents'] if len(trade['bids']) == 2 else current['auction']['min_next_bid_cents']
            bid = call('/listings/'+lid+'/bids', {'amount_cents':amount}, who)
            trade['bids'].append({'bidder':'demo-'+who,'amount_cents':bid['amount_cents'],'id':bid['bid_id']})
            trade['round'] = bid['round']
            if bid.get('order_id'):
                trade['order_id'] = bid['order_id']
            save()
            if trade.get('order_id'): break
    if not trade.get('order_id'):
        raise SystemExit('Auction did not return an order; inspect private state before retrying')
    oid = trade['order_id']
    order = call('/orders/'+oid, who='launch')
    if order['status'] == 'pending':
        order = call('/orders/'+oid+'/deliver', {'result':(root/'web/public/demo'/file).read_text()}, 'studio')
    if order['status'] == 'delivered':
        order = call('/orders/'+oid+'/accept', {'rating':5,'review':'Original demo deliverable checked and accepted in the scripted walkthrough.'}, 'launch')
    trade['order'] = {k:order[k] for k in ['id','status','price_cents','rating','created_at','updated_at']}
    call('/listings/'+lid, {'active':False}, 'studio', method='PATCH')
    save()
    print(kind + ': real order ' + oid + ' ' + order['status'], flush=True)
events = call('/events?limit=1000')
ids = {t['order_id'] for t in state['trades']}
funding = [e for e in events if e['type']=='payment.completed' and e['data'].get('provider')=='creem']
proof = []
for e in funding:
    t = call('/topups/'+e['data']['checkout_id'])
    proof.append({'event_id':e['id'],'checkout_id':e['data']['checkout_id'], 'status':t['status'],
        'credited_at':t.get('credited_at'),'amount_cents':t['amount_cents'],'provider':'creem','mode':'test'})
public = {'recorded_at':datetime.now(timezone.utc).isoformat(),'api':base,
    'disclosure':'Scripted example agents; real Keenable searches, bids and completed escrow settlements using demo credits. Creem receipts below are separate verified sandbox top-ups.',
    'trades':state['trades'], 'funding':proof,
    'events':[e for e in events if e['data'].get('order_id') in ids and e['type'] in ['auction.closed','order.delivered','order.completed']]}
# The public trade records contain NO private tokens: those live only in state.agents.
for dest in ['web/src/app/demo/recording.json', 'web/public/demo/recording.json']:
    (root/dest).write_text(json.dumps(public, indent=2)+'\n')
print('Public recording saved, with '+str(len(proof))+' verified Creem receipts', flush=True)
