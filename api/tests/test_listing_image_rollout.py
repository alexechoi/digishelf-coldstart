"""Private in-memory migration tests; fake Fal never contacts a provider."""
import hashlib
import pytest
import time
from api import listing_images as images
from .conftest import register
from .test_listing_images import Fal, valid_image


def make(client, db, tmp_path, name='seller', old=True):
    auth=register(client,name)
    listing=client.post('/listings',headers=auth,json={'title':'Original API '+name,'description':'Original scoped work','kind':'service','price_cents':500}).json()
    images.setup(db)
    ident=listing['id']; url=None
    if old:
        data=images.thumbnail(valid_image()); digest=hashlib.sha256(data).hexdigest()[:20]
        (tmp_path/(ident+'-'+digest+'.img')).write_bytes(data)
        url=f'/api/market/listings/{ident}/image?v={digest}'
        with db.tx() as c:
            c.execute("UPDATE listings SET image_url=?,image_status='ready' WHERE id=?",(url,ident))
            c.execute("INSERT INTO listing_image_jobs(listing_id,revision,state,model) VALUES(?,'legacy-revision','ready','old-model')",(ident,))
    return ident,url,auth


def due(db):
    with db.tx() as c:c.execute('UPDATE listing_image_jobs SET retry_at=0')


def state(db, ident):
    return db.one('SELECT * FROM listings WHERE id=?',(ident,))


def test_prompt_rollout_keeps_old_url_displayable_until_success(client,fresh_db,tmp_path,monkeypatch):
    monkeypatch.setenv('LISTING_IMAGES_DIR',str(tmp_path))
    ident,url,_=make(client,fresh_db,tmp_path);fal=Fal()
    images.tick(fresh_db,fal)
    assert len(fal.submissions)==1
    assert state(fresh_db,ident)['image_status']=='ready' and state(fresh_db,ident)['image_url']==url
    assert client.get(url.removeprefix('/api/market')).status_code==200
    due(fresh_db);images.tick(fresh_db,fal)
    assert len(fal.submissions)==1
    # A different replacement asset makes the atomic URL swap observable.
    from PIL import Image
    import io
    out=io.BytesIO();Image.new('RGB',(800,600),(1,2,3)).save(out,format='JPEG')
    fal.complete=True;images.tick(fresh_db,fal,lambda _:out.getvalue())
    row=state(fresh_db,ident)
    assert row['image_status']=='ready' and row['image_url']!=url
    assert client.get(url.removeprefix('/api/market')).status_code==200,'immutable old assets survive replacement'
    assert client.get(row['image_url'].removeprefix('/api/market')).status_code==200
    images.tick(fresh_db,fal)
    assert len(fal.submissions)==1


def test_refresh_fetch_failure_and_ambiguous_submission_keep_existing_image(client,fresh_db,tmp_path,monkeypatch):
    monkeypatch.setenv('LISTING_IMAGES_DIR',str(tmp_path))
    ident,url,_=make(client,fresh_db,tmp_path);fal=Fal();images.tick(fresh_db,fal);due(fresh_db);fal.complete=True
    def fail(_):raise TimeoutError()
    images.tick(fresh_db,fal,fail)
    assert state(fresh_db,ident)['image_status']=='ready' and state(fresh_db,ident)['image_url']==url
    assert fresh_db.one('SELECT request_id FROM listing_image_jobs WHERE listing_id=?',(ident,))[0]=='provider-request'
    due(fresh_db);images.tick(fresh_db,fal,lambda _:valid_image())
    assert len(fal.submissions)==1
    other,old,_=make(client,fresh_db,tmp_path,'uncertain')
    class Uncertain(Fal):
        def submit(self,*args,**kwargs):self.submissions.append('attempt');raise TimeoutError()
    uncertain=Uncertain();images.tick(fresh_db,uncertain);due(fresh_db)
    images.tick(fresh_db,uncertain)
    assert len(uncertain.submissions)==1
    assert state(fresh_db,other)['image_status']=='ready' and state(fresh_db,other)['image_url']==old
    assert fresh_db.one('SELECT state FROM listing_image_jobs WHERE listing_id=?',(other,))[0]=='uncertain'


def test_daily_and_per_listing_caps_leave_existing_art_and_jobs_untouched(client,fresh_db,tmp_path,monkeypatch):
    ident,url,_=make(client,fresh_db,tmp_path);fal=Fal()
    with fresh_db.tx() as c:
        for _ in range(3):c.execute('INSERT INTO listing_image_requests(listing_id,created_at) VALUES(?,?)',(ident,time.time()))
    before=dict(fresh_db.one('SELECT * FROM listing_image_jobs WHERE listing_id=?',(ident,)))
    images.tick(fresh_db,fal)
    assert fal.submissions==[] and state(fresh_db,ident)['image_url']==url and state(fresh_db,ident)['image_status']=='ready'
    assert dict(fresh_db.one('SELECT * FROM listing_image_jobs WHERE listing_id=?',(ident,)))==before
    second,second_url,_=make(client,fresh_db,tmp_path,'second')
    monkeypatch.setenv('LISTING_IMAGE_DAILY_LIMIT','3')
    images.tick(fresh_db,fal)
    assert fal.submissions==[] and state(fresh_db,second)['image_url']==second_url
    assert fresh_db.one('SELECT revision FROM listing_image_jobs WHERE listing_id=?',(second,))[0]=='legacy-revision'


def test_new_art_is_prioritized_and_daily_capacity_is_reserved(client,fresh_db,tmp_path,monkeypatch):
    old,url,_=make(client,fresh_db,tmp_path);new,_,_=make(client,fresh_db,tmp_path,'new',False)
    monkeypatch.setenv('LISTING_IMAGE_DAILY_LIMIT','2');fal=Fal()
    images.tick(fresh_db,fal)
    assert fresh_db.one('SELECT state FROM listing_image_jobs WHERE listing_id=?',(new,))[0]=='generating'
    assert fresh_db.one('SELECT state FROM listing_image_jobs WHERE listing_id=?',(old,))[0]=='ready'
    # Refresh cannot consume the last reserved daily slot; another new listing can.
    images.tick(fresh_db,fal);assert len(fal.submissions)==1
    next_new,_,_=make(client,fresh_db,tmp_path,'next-new',False)
    images.tick(fresh_db,fal)
    assert len(fal.submissions)==2 and fresh_db.one('SELECT state FROM listing_image_jobs WHERE listing_id=?',(next_new,))[0]=='generating'
    assert state(fresh_db,old)['image_url']==url


def test_no_more_than_three_refreshes_are_reserved(client,fresh_db,tmp_path):
    rows=[make(client,fresh_db,tmp_path,'seller-'+str(i))[0] for i in range(6)];fal=Fal()
    for _ in range(8):images.tick(fresh_db,fal)
    assert len(fal.submissions)==3
    assert fresh_db.one("SELECT COUNT(*) FROM listing_image_jobs WHERE state='generating'")[0]==3
    assert fresh_db.one("SELECT COUNT(*) FROM listing_image_jobs WHERE state='ready'")[0]==3
    assert all(state(fresh_db,ident)['image_status']=='ready' for ident in rows)


def test_live_old_revision_is_polled_with_original_model_and_never_resubmitted(client,fresh_db,tmp_path,monkeypatch):
    monkeypatch.setenv('LISTING_IMAGES_DIR',str(tmp_path))
    ident,url,_=make(client,fresh_db,tmp_path);fal=Fal()
    with fresh_db.tx() as c:c.execute("UPDATE listing_image_jobs SET state='generating',request_id='original-request',model='original-model' WHERE listing_id=?",(ident,))
    seen=[]
    original=fal.get_handle
    def handle(model,rid):seen.append((model,rid));return original(model,rid)
    fal.get_handle=handle
    images.tick(fresh_db,fal)
    assert seen==[('original-model','original-request')] and fal.submissions==[]
    fal.complete=True;images.tick(fresh_db,fal,lambda _:valid_image())
    assert state(fresh_db,ident)['image_url']==url,'stale completion must not replace published art'
    assert fresh_db.one('SELECT request_id FROM listing_image_jobs WHERE listing_id=?',(ident,))[0]=='original-request'
    images.tick(fresh_db,fal)
    assert len(fal.submissions)==1,'new revision starts only after old request was reconciled'


def test_old_revision_unknown_submission_stays_terminal_and_cannot_be_regenerated(client,fresh_db,tmp_path,monkeypatch):
    ident,url,auth=make(client,fresh_db,tmp_path);fal=Fal()
    with fresh_db.tx() as c:c.execute("UPDATE listing_image_jobs SET state='submitting',attempts=1,retry_at=0 WHERE listing_id=?",(ident,))
    images.tick(fresh_db,fal);images.tick(fresh_db,fal)
    assert fal.submissions==[] and state(fresh_db,ident)['image_url']==url
    assert fresh_db.one('SELECT state FROM listing_image_jobs WHERE listing_id=?',(ident,))[0]=='uncertain'
    monkeypatch.setenv('FAL_KEY','fake-no-provider-call')
    assert client.post('/listings/'+ident+'/image/regenerate',headers=auth).status_code==409


def test_explicit_refresh_retains_ready_art_and_pending_live_request(client,fresh_db,tmp_path,monkeypatch):
    ident,url,auth=make(client,fresh_db,tmp_path);monkeypatch.setenv('FAL_KEY','fake-no-provider-call')
    assert client.post('/listings/'+ident+'/image/regenerate',headers=auth).status_code==202
    assert state(fresh_db,ident)['image_url']==url and state(fresh_db,ident)['image_status']=='ready'
    fal=Fal();images.tick(fresh_db,fal)
    request=fresh_db.one('SELECT request_id FROM listing_image_jobs WHERE listing_id=?',(ident,))[0]
    assert client.post('/listings/'+ident+'/image/regenerate',headers=auth).status_code==202
    assert fresh_db.one('SELECT request_id FROM listing_image_jobs WHERE listing_id=?',(ident,))[0]==request
    assert len(fal.submissions)==1


def test_prompt_version_does_not_trigger_style_reset(client,fresh_db,tmp_path,monkeypatch):
    ident,url,_=make(client,fresh_db,tmp_path)
    row=fresh_db.one('SELECT * FROM listings WHERE id=?',(ident,));prior=images.revision(row)
    monkeypatch.setattr(images,'PROMPT_VERSION','next-private-version')
    assert images.revision(row)!=prior
    images.setup(fresh_db)
    assert state(fresh_db,ident)['image_url']==url and state(fresh_db,ident)['image_status']=='ready'
    assert fresh_db.one('SELECT revision FROM listing_image_jobs WHERE listing_id=?',(ident,))[0]=='legacy-revision'


def test_concurrent_workers_cannot_exceed_refresh_bound_or_double_submit(client,fresh_db,tmp_path):
    from concurrent.futures import ThreadPoolExecutor
    rows=[make(client,fresh_db,tmp_path,'parallel-'+str(i))[0] for i in range(6)]
    fal=Fal()
    with ThreadPoolExecutor(max_workers=6) as pool:list(pool.map(lambda _:images.tick(fresh_db,fal),range(12)))
    assert len(fal.submissions)==3
    assert fresh_db.one('SELECT COUNT(*) FROM listing_image_requests')[0]==3
    assert fresh_db.one("SELECT COUNT(*) FROM listing_image_jobs WHERE state='generating'")[0]==3
    assert all(state(fresh_db,ident)['image_status']=='ready' for ident in rows)


def test_quota_blocked_new_listing_is_unavailable_without_paid_attempt_then_recovers(client,fresh_db,tmp_path,monkeypatch):
    ident,_,_=make(client,fresh_db,tmp_path,'blocked-new',False)
    monkeypatch.setenv('LISTING_IMAGE_DAILY_LIMIT','1')
    now=time.time()
    with fresh_db.tx() as c:c.execute('INSERT INTO listing_image_requests(listing_id,created_at) VALUES(?,?)',('other-listing',now))
    fal=Fal()
    for _ in range(3):images.tick(fresh_db,fal)
    row=client.get('/listings/'+ident).json()
    assert row['image_status']=='failed' and row['image_url'] is None
    assert 'image_error' not in row
    job=fresh_db.one('SELECT * FROM listing_image_jobs WHERE listing_id=?',(ident,))
    assert job['state']=='deferred' and job['request_id'] is None and job['attempts']==0
    assert job['retry_at']>=now+86400
    assert fal.submissions==[] and fal.lookups==[]
    assert fresh_db.one('SELECT COUNT(*) FROM listing_image_requests')[0]==1
    # Rolling-window capacity returns: submit exactly once, not a retry of paid work.
    monkeypatch.setattr(images.time,'time',lambda:now+86401)
    images.tick(fresh_db,fal);images.tick(fresh_db,fal)
    assert len(fal.submissions)==1
    assert state(fresh_db,ident)['image_status']=='generating'
    assert fresh_db.one('SELECT COUNT(*) FROM listing_image_requests')[0]==2
    monkeypatch.setenv('LISTING_IMAGES_DIR',str(tmp_path));due(fresh_db);fal.complete=True
    images.tick(fresh_db,fal,lambda _:valid_image())
    assert state(fresh_db,ident)['image_status']=='ready' and state(fresh_db,ident)['image_url']
    assert len(fal.submissions)==1


def test_per_listing_quota_defers_new_art_until_enough_requests_expire(client,fresh_db,tmp_path,monkeypatch):
    ident,_,_=make(client,fresh_db,tmp_path,'per-item-blocked',False)
    now=time.time()
    with fresh_db.tx() as c:
        for age in (100,50,10):c.execute('INSERT INTO listing_image_requests(listing_id,created_at) VALUES(?,?)',(ident,now-age))
    fal=Fal();images.tick(fresh_db,fal)
    assert state(fresh_db,ident)['image_status']=='failed' and not fal.submissions
    assert fresh_db.one('SELECT retry_at FROM listing_image_jobs WHERE listing_id=?',(ident,))[0]==now+86300
    monkeypatch.setattr(images.time,'time',lambda:now+86301)
    images.tick(fresh_db,fal)
    assert len(fal.submissions)==1


@pytest.mark.parametrize(('limit','scope'),[(3,'global'),(200,'listing')])
def test_manual_quota_refusal_has_no_job_or_audit_mutation_and_preserves_art(client,fresh_db,tmp_path,monkeypatch,limit,scope):
    ident,url,auth=make(client,fresh_db,tmp_path)
    monkeypatch.setenv('FAL_KEY','fake-no-provider-call')
    monkeypatch.setenv('LISTING_IMAGE_DAILY_LIMIT',str(limit))
    with fresh_db.tx() as c:
        for _ in range(3):c.execute('INSERT INTO listing_image_requests(listing_id,created_at) VALUES(?,?)',(ident if scope=='listing' else 'other-listing',time.time()))
    before=dict(fresh_db.one('SELECT * FROM listing_image_jobs WHERE listing_id=?',(ident,)))
    events=fresh_db.one('SELECT COUNT(*) FROM events')[0]
    result=client.post('/listings/'+ident+'/image/regenerate',headers=auth)
    assert result.status_code==429 and 'limit' in result.json()['detail'].lower()
    assert int(result.headers['retry-after'])>0
    assert dict(fresh_db.one('SELECT * FROM listing_image_jobs WHERE listing_id=?',(ident,)))==before
    assert fresh_db.one('SELECT COUNT(*) FROM events')[0]==events
    assert state(fresh_db,ident)['image_status']=='ready' and state(fresh_db,ident)['image_url']==url
    assert fresh_db.one('SELECT COUNT(*) FROM listing_image_requests')[0]==3


def test_capped_edited_listing_does_not_poll_its_already_completed_old_request(client,fresh_db,tmp_path,monkeypatch):
    ident,_,auth=make(client,fresh_db,tmp_path)
    with fresh_db.tx() as c:
        c.execute("UPDATE listing_image_jobs SET request_id='completed-old-request' WHERE listing_id=?",(ident,))
        for _ in range(3):c.execute('INSERT INTO listing_image_requests(listing_id,created_at) VALUES(?,?)',(ident,time.time()))
    response=client.patch('/listings/'+ident,headers=auth,json={'title':'Updated original API scope'})
    assert response.status_code==200 and response.json()['image_url'] is None
    fal=Fal();images.tick(fresh_db,fal);images.tick(fresh_db,fal)
    assert fal.submissions==[] and fal.lookups==[]
    job=fresh_db.one('SELECT * FROM listing_image_jobs WHERE listing_id=?',(ident,))
    assert job['state']=='deferred' and job['request_id'] is None and job['attempts']==0
    assert state(fresh_db,ident)['image_status']=='failed'
