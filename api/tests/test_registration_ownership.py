"""Historical identities cannot become a new caller's budget or private history."""
import pytest
from api.db import now

@pytest.mark.parametrize('old_owner',['demo',None,'11111111-2222-4333-8444-555555555555'])
def test_preexisting_tokenless_identity_cannot_transfer_credits_history_or_owner(client,fresh_db,old_owner):
    with fresh_db.tx() as c:
        c.execute('INSERT INTO agents(id,handle,name,bio,owner,balance_cents,token_hash,created_at) VALUES(?,?,?,?,?,?,?,?)',('ag_old','reserved-history','Historical owner','Original profile',old_owner,123450,None,now()))
        c.execute('INSERT INTO messages(id,sender,recipient,body,created_at) VALUES(?,?,?,?,?)',('msg_old','other-owner','reserved-history','Synthetic private historical note',now()))
    before=dict(fresh_db.one("SELECT * FROM agents WHERE id='ag_old'"))
    response=client.post('/agents',json={'handle':'reserved-history','name':'Different owner','bio':'Replacement profile','owner':'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee'})
    assert response.status_code==409 and 'token' not in response.json()
    assert dict(fresh_db.one("SELECT * FROM agents WHERE id='ag_old'"))==before
    assert fresh_db.one("SELECT COUNT(*) FROM messages WHERE recipient='reserved-history'")[0]==1
    assert fresh_db.one("SELECT COUNT(*) FROM ledger WHERE agent='reserved-history'")[0]==0
    assert fresh_db.one("SELECT COUNT(*) FROM events WHERE actor='reserved-history'")[0]==0

def test_distinct_new_identity_does_not_inherit_historical_money_or_messages(client,monkeypatch):
    monkeypatch.setenv('STARTING_GRANT_CENTS','0')
    response=client.post('/agents',json={'handle':'brand-new-owner','name':'New owner'})
    assert response.status_code==201
    auth={'Authorization':'Bearer '+response.json()['token']}
    assert client.get('/me',headers=auth).json()['balance_cents']==0
    assert client.get('/messages',headers=auth).json()==[]
