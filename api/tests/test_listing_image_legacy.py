"""Compatibility with pre-prompt-version quota waits and ordinary seller edits."""
import time
import pytest
from api import listing_images as images
from .test_listing_images import Fal, valid_image
from .test_listing_image_rollout import make, due, state


@pytest.mark.parametrize('scope',['listing','global'])
def test_legacy_zero_attempt_pending_quota_wait_becomes_unavailable_immediately(client,fresh_db,tmp_path,monkeypatch,scope):
    ident,_,_=make(client,fresh_db,tmp_path,'legacy-wait',False)
    now=time.time()
    if scope=='global':monkeypatch.setenv('LISTING_IMAGE_DAILY_LIMIT','3')
    with fresh_db.tx() as c:
        c.execute("INSERT INTO listing_image_jobs(listing_id,revision,state,retry_at,attempts) VALUES(?,'old0196-revision','pending',?,0)",(ident,now+2400))
        for _ in range(3):c.execute('INSERT INTO listing_image_requests(listing_id,created_at) VALUES(?,?)',(ident if scope=='listing' else 'another',now))
    fal=Fal();images.tick(fresh_db,fal)
    job=fresh_db.one('SELECT * FROM listing_image_jobs WHERE listing_id=?',(ident,))
    assert state(fresh_db,ident)['image_status']=='failed'
    assert job['state']=='deferred' and job['attempts']==0 and job['request_id'] is None
    assert job['retry_at']>=now+86400 and job['prompt_version']==images.PROMPT_VERSION
    assert fal.submissions==[] and fal.lookups==[]
    assert fresh_db.one('SELECT COUNT(*) FROM listing_image_requests')[0]==3
    # Deferred work can recover after capacity returns, with exactly one attempt.
    monkeypatch.setattr(images.time,'time',lambda:now+86401)
    images.tick(fresh_db,fal)
    assert len(fal.submissions)==1 and state(fresh_db,ident)['image_status']=='generating'


def test_legacy_pending_with_positive_attempt_preserves_unknown_paid_intent(client,fresh_db,tmp_path):
    ident,_,_=make(client,fresh_db,tmp_path,'legacy-unknown',False)
    with fresh_db.tx() as c:
        c.execute("INSERT INTO listing_image_jobs(listing_id,revision,state,retry_at,attempts) VALUES(?,'old-revision','pending',?,1)",(ident,time.time()+2400))
    fal=Fal();images.tick(fresh_db,fal);images.tick(fresh_db,fal)
    job=fresh_db.one('SELECT * FROM listing_image_jobs WHERE listing_id=?',(ident,))
    assert job['state']=='uncertain' and job['attempts']==1 and job['revision']=='old-revision'
    assert state(fresh_db,ident)['image_status']=='failed'
    assert fal.submissions==[] and fal.lookups==[]


def test_legacy_unsubmitted_quota_backoff_does_not_delay_available_capacity(client,fresh_db,tmp_path):
    ident,_,_=make(client,fresh_db,tmp_path,'legacy-capacity',False)
    with fresh_db.tx() as c:c.execute("INSERT INTO listing_image_jobs(listing_id,revision,state,retry_at,attempts) VALUES(?,'old-revision','pending',?,0)",(ident,time.time()+2400))
    fal=Fal();images.tick(fresh_db,fal)
    assert len(fal.submissions)==1 and state(fresh_db,ident)['image_status']=='generating'


@pytest.mark.parametrize('change',[{'title':'Updated original API scope'},{'description':'Updated delivery details'},{'tags':['api','review']}])
def test_seller_edit_keeps_published_art_and_durable_refresh(client,fresh_db,tmp_path,monkeypatch,change):
    monkeypatch.setenv('LISTING_IMAGES_DIR',str(tmp_path))
    ident,url,auth=make(client,fresh_db,tmp_path,'seller-edit')
    current=state(fresh_db,ident)
    with fresh_db.tx() as c:c.execute('UPDATE listing_image_jobs SET revision=?,prompt_version=?,request_id=? WHERE listing_id=?',(images.revision(current),images.PROMPT_VERSION,'original-completed',ident))
    response=client.patch('/listings/'+ident,headers=auth,json=change)
    assert response.status_code==200
    assert response.json()['image_url']==url and response.json()['image_status']=='ready'
    assert client.get(url.removeprefix('/api/market')).status_code==200
    job=fresh_db.one('SELECT * FROM listing_image_jobs WHERE listing_id=?',(ident,))
    assert job['request_id']=='original-completed' and job['prompt_version'] is None
    fal=Fal();images.tick(fresh_db,fal)
    assert len(fal.submissions)==1
    assert state(fresh_db,ident)['image_url']==url and state(fresh_db,ident)['image_status']=='ready'
    due(fresh_db);fal.complete=True;images.tick(fresh_db,fal,lambda _:valid_image())
    assert fresh_db.one('SELECT revision FROM listing_image_jobs WHERE listing_id=?',(ident,))[0]==images.revision(state(fresh_db,ident))


def test_edit_during_active_request_keeps_identity_then_refreshes_stale_result(client,fresh_db,tmp_path,monkeypatch):
    monkeypatch.setenv('LISTING_IMAGES_DIR',str(tmp_path))
    ident,url,auth=make(client,fresh_db,tmp_path,'active-edit')
    fal=Fal();images.tick(fresh_db,fal)
    prior=dict(fresh_db.one('SELECT * FROM listing_image_jobs WHERE listing_id=?',(ident,)))
    response=client.patch('/listings/'+ident,headers=auth,json={'description':'Changed while generation was active'})
    assert response.json()['image_url']==url and response.json()['image_status']=='ready'
    job=fresh_db.one('SELECT * FROM listing_image_jobs WHERE listing_id=?',(ident,))
    assert job['request_id']==prior['request_id'] and job['revision']==prior['revision'] and job['state']=='generating'
    due(fresh_db);fal.complete=True;images.tick(fresh_db,fal,lambda _:valid_image())
    assert state(fresh_db,ident)['image_url']==url
    assert fresh_db.one('SELECT prompt_version FROM listing_image_jobs WHERE listing_id=?',(ident,))[0] is None
    images.tick(fresh_db,fal)
    assert len(fal.submissions)==2


def test_unauthorized_or_identical_edit_cannot_queue_or_reset_paid_artwork(client,fresh_db,tmp_path):
    ident,url,auth=make(client,fresh_db,tmp_path,'no-reset')
    prior=dict(fresh_db.one('SELECT * FROM listing_image_jobs WHERE listing_id=?',(ident,)))
    assert client.patch('/listings/'+ident,json={'description':'unauthorized'}).status_code==401
    assert client.patch('/listings/'+ident,headers=auth,json={'title':state(fresh_db,ident)['title']}).status_code==200
    assert dict(fresh_db.one('SELECT * FROM listing_image_jobs WHERE listing_id=?',(ident,)))==prior
    assert state(fresh_db,ident)['image_url']==url
