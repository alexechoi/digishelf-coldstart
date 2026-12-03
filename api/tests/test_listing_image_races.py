"""Deterministic interleavings reproduce stale workers without provider calls."""
from types import SimpleNamespace
from api import listing_images as images
from .test_listing_images import Fal, valid_image
from .test_listing_image_rollout import make, due, state


def active(client,db,tmp_path,monkeypatch):
    monkeypatch.setenv('LISTING_IMAGES_DIR',str(tmp_path))
    ident,_,_=make(client,db,tmp_path,'racing',False)
    fal=Fal();images.tick(db,fal);due(db);fal.complete=True
    return ident,fal


def test_old_completion_cannot_overwrite_a_newer_request_or_import(client,fresh_db,tmp_path,monkeypatch):
    ident,fal=active(client,fresh_db,tmp_path,monkeypatch)
    newer_url='/api/market/listings/'+ident+'/image?v='+('a'*20)
    def fetch(_):
        # A second worker completed the old request, then a later approved image
        # was imported while this worker was downloading the earlier result.
        with fresh_db.tx() as c:
            c.execute("UPDATE listing_image_jobs SET request_id='newer-completed-request',state='ready' WHERE listing_id=?",(ident,))
            c.execute("UPDATE listings SET image_url=?,image_status='ready' WHERE id=?",(newer_url,ident))
        return valid_image()
    images.tick(fresh_db,fal,fetch)
    assert state(fresh_db,ident)['image_url']==newer_url
    assert fresh_db.one('SELECT request_id FROM listing_image_jobs WHERE listing_id=?',(ident,))[0]=='newer-completed-request'
    assert len(fal.submissions)==1


def test_stale_failure_cannot_backoff_or_fail_a_newer_request(client,fresh_db,tmp_path,monkeypatch):
    ident,fal=active(client,fresh_db,tmp_path,monkeypatch)
    def fetch(_):
        with fresh_db.tx() as c:
            c.execute("UPDATE listing_image_jobs SET request_id='newer-active-request',state='generating',retry_at=123 WHERE listing_id=?",(ident,))
            c.execute("UPDATE listings SET image_url=NULL,image_status='generating' WHERE id=?",(ident,))
        raise TimeoutError('old download failed after replacement')
    images.tick(fresh_db,fal,fetch)
    row=fresh_db.one('SELECT * FROM listing_image_jobs WHERE listing_id=?',(ident,))
    assert row['request_id']=='newer-active-request' and row['retry_at']==123
    assert state(fresh_db,ident)['image_status']=='generating'
    assert len(fal.submissions)==1


def test_late_provider_identity_recovers_its_own_uncertain_claim(client,fresh_db,tmp_path,monkeypatch):
    monkeypatch.setenv('LISTING_IMAGES_DIR',str(tmp_path))
    ident,_,_=make(client,fresh_db,tmp_path,'late-identity',False)
    class Late(Fal):
        def submit(self,*args,**kwargs):
            self.submissions.append('one-paid-attempt')
            # Another worker observed an expired submit lease; no identity yet.
            with fresh_db.tx() as c:c.execute("UPDATE listing_image_jobs SET state='uncertain' WHERE listing_id=?",(ident,))
            return SimpleNamespace(request_id='late-known-request')
    fal=Late();images.tick(fresh_db,fal)
    row=fresh_db.one('SELECT * FROM listing_image_jobs WHERE listing_id=?',(ident,))
    assert row['state']=='generating' and row['request_id']=='late-known-request'
    due(fresh_db);fal.complete=True;images.tick(fresh_db,fal,lambda _:valid_image())
    assert state(fresh_db,ident)['image_status']=='ready'
    assert len(fal.submissions)==1 and fal.lookups==['late-known-request']


def test_expired_cached_submit_cannot_fail_a_request_already_reconciled(client,fresh_db,tmp_path,monkeypatch):
    ident,fal=active(client,fresh_db,tmp_path,monkeypatch)
    original=fresh_db.one
    def stale(sql,args=()):
        value=original(sql,args)
        if 'FROM listing_image_jobs WHERE listing_id=' in sql:
            value=dict(value);value.update(state='submitting',request_id=None,retry_at=0)
        return value
    monkeypatch.setattr(fresh_db,'one',stale)
    images.tick(fresh_db,fal)
    assert state(fresh_db,ident)['image_status']=='generating'
    row=original('SELECT * FROM listing_image_jobs WHERE listing_id=?',(ident,))
    assert row['state']=='generating' and row['request_id']=='provider-request'
    assert len(fal.submissions)==1


def test_terminal_failures_cannot_fill_batch_and_starve_a_new_listing(client,fresh_db,tmp_path):
    ident,_,_=make(client,fresh_db,tmp_path,'starvation-template',False)
    with fresh_db.tx() as c:
        for number in range(100):
            copied='lst_terminal'+str(number)
            c.execute("INSERT INTO listings(id,seller,title,description,kind,price_cents,tags,created_at,image_status) "
                      "SELECT ?,seller,title,description,kind,price_cents,tags,'2000-01-01','failed' FROM listings WHERE id=?",(copied,ident))
            c.execute("INSERT INTO listing_image_jobs(listing_id,revision,state,attempts) VALUES(?,'legacy',?,1)",(copied,'uncertain' if number%2 else 'failed'))
    fal=Fal();images.tick(fresh_db,fal)
    assert len(fal.submissions)==1
    assert state(fresh_db,ident)['image_status']=='generating'
    assert fresh_db.one("SELECT COUNT(*) FROM listing_image_jobs WHERE state IN ('uncertain','failed')")[0]==100


def test_future_quota_deferrals_cannot_fill_batch_and_starve_new_art(client,fresh_db,tmp_path):
    ident,_,_=make(client,fresh_db,tmp_path,'deferred-template',False)
    import time
    with fresh_db.tx() as c:
        for number in range(100):
            copied='lst_deferred'+str(number)
            c.execute("INSERT INTO listings(id,seller,title,description,kind,price_cents,tags,created_at,image_status) "
                      "SELECT ?,seller,title,description,kind,price_cents,tags,'2000-01-01','failed' FROM listings WHERE id=?",(copied,ident))
            c.execute("INSERT INTO listing_image_jobs(listing_id,revision,state,retry_at) VALUES(?,'legacy','deferred',?)",(copied,time.time()+86400))
    fal=Fal();images.tick(fresh_db,fal)
    assert len(fal.submissions)==1
    assert state(fresh_db,ident)['image_status']=='generating'
    assert fresh_db.one("SELECT COUNT(*) FROM listing_image_jobs WHERE state='deferred'")[0]==100


def test_unknown_provider_identity_is_terminal_instead_of_generating_forever(client,fresh_db,tmp_path):
    ident,_,_=make(client,fresh_db,tmp_path,'missing-identity',False)
    class MissingIdentity(Fal):
        def submit(self,*args,**kwargs):
            self.submissions.append('one-paid-attempt')
            return SimpleNamespace(request_id=None)
    fal=MissingIdentity();images.tick(fresh_db,fal);images.tick(fresh_db,fal)
    row=fresh_db.one('SELECT * FROM listing_image_jobs WHERE listing_id=?',(ident,))
    assert row['state']=='uncertain' and row['request_id'] is None
    assert state(fresh_db,ident)['image_status']=='failed'
    assert len(fal.submissions)==1
