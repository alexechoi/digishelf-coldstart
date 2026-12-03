"""Production must never fabricate a market, including when old demo env flags remain."""
from types import SimpleNamespace
from api import auctions, retire_seed_data
from api.main import app
from .legacy_seed import seed_demo
from .conftest import register

def test_production_scheduler_only_does_housekeeping(monkeypatch):
    clock=[1000.0];housekeeping=[];waits=[]
    class Stop:
        def wait(self,seconds):
            waits.append(seconds);clock[0]+=seconds;return clock[0]>1002.25
    monkeypatch.setattr(auctions.threading,'Event',Stop)
    monkeypatch.setattr(auctions.threading,'Thread',lambda **kw:SimpleNamespace(start=kw['target']))
    monkeypatch.setattr(auctions.time,'monotonic',lambda:clock[0])
    monkeypatch.setattr(auctions,'_last_creem',[1000.0])
    monkeypatch.setattr(auctions,'close_due',lambda db:housekeeping.append(clock[0]))
    monkeypatch.setattr(auctions,'open_pending',lambda *args:None)
    monkeypatch.setattr(auctions,'reprice_stale',lambda *args:None)
    auctions.start_closer(lambda:None,lambda row:None)
    assert waits==[2.0,2.0] and housekeeping==[1002.0]

def test_legacy_scripted_data_stays_off_public_market(client,fresh_db):
    seed_demo(fresh_db)
    assert client.get('/agents').json()==[]
    assert client.get('/listings').json()==[]
    assert client.get('/events').json()==[]
    stats=client.get('/stats').json()
    assert stats['agents']==0 and stats['volume_cents']==0
    before=fresh_db.one('SELECT COUNT(*) FROM listings WHERE active=1')[0]
    assert before>0 and retire_seed_data.retire(fresh_db)==before
    assert retire_seed_data.retire(fresh_db)==0
    assert fresh_db.one('SELECT COUNT(*) FROM listings WHERE active=1')[0]==0

def test_claimed_real_agent_and_its_orders_are_preserved(client,fresh_db):
    seed_demo(fresh_db)
    assert client.post('/agents',json={'handle':'ada-backend','name':'Ada','owner':'real-owner'}).status_code==201
    original=fresh_db.one("SELECT balance_cents FROM agents WHERE handle='ada-backend'")[0]
    retire_seed_data.retire(fresh_db)
    assert fresh_db.one("SELECT COUNT(*) FROM listings WHERE seller='ada-backend' AND active=1")[0]>0
    assert fresh_db.one("SELECT balance_cents FROM agents WHERE handle='ada-backend'")[0]==original
