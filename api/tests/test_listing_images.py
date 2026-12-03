from types import SimpleNamespace
from api import listing_images as images
from .conftest import register

class Completed: pass
class InProgress: pass
class Fal:
    def __init__(self): self.submissions=[];self.lookups=[];self.complete=False
    def submit(self,model,arguments):
        self.submissions.append((model,arguments));return SimpleNamespace(request_id='provider-request')
    def get_handle(self,model,rid):
        self.lookups.append(rid)
        return SimpleNamespace(status=lambda **kwargs:Completed() if self.complete else InProgress(),
            get=lambda:{'images':[{'url':'https://v3.fal.media/file/real.jpg'}], 'has_nsfw_concepts':[False]})

def listing(client):
    seller=register(client,'seller')
    return client.post('/listings',headers=seller,json={'title':'An invoice reconciliation API','description':'FastAPI endpoint comparing CSV invoices to receipts','kind':'service','price_cents':500,'tags':['python','invoices']}).json()

def test_image_job_survives_worker_restart_without_resubmitting(client,fresh_db,monkeypatch,tmp_path):
    row=listing(client);fal=Fal();monkeypatch.setenv('LISTING_IMAGES_DIR',str(tmp_path))
    images.tick(fresh_db,fal)
    assert len(fal.submissions)==1
    assert row['title'] in fal.submissions[0][1]['prompt']
    assert 'CSV invoices' in fal.submissions[0][1]['prompt']
    assert fresh_db.one('SELECT image_status FROM listings WHERE id=?',(row['id'],))[0]=='generating'
    with fresh_db.tx() as c:c.execute('UPDATE listing_image_jobs SET retry_at=0')
    images.tick(fresh_db,fal)
    assert len(fal.submissions)==1 and fal.lookups==['provider-request']
    fal.complete=True;images.tick(fresh_db,fal,lambda url:b'\xff\xd8\xffimage')
    result=client.get('/listings/'+row['id']).json()
    assert result['image_status']=='ready'
    assert result['image_url'].startswith('/api/market/listings/'+row['id']+'/image?v=')
    assert 'image_error' not in result
    actual=client.get(result['image_url'].replace('/api/market',''))
    assert actual.status_code==200 and actual.content==b'\xff\xd8\xffimage'
    assert actual.headers['x-content-type-options']=='nosniff'
    images.tick(fresh_db,fal)
    assert len(fal.submissions)==1

def test_ambiguous_provider_submit_does_not_duplicate_charge(client,fresh_db):
    row=listing(client)
    class Uncertain:
        def __init__(self):self.calls=0
        def submit(self,*args,**kwargs):self.calls+=1;raise TimeoutError()
    fal=Uncertain();images.tick(fresh_db,fal);images.tick(fresh_db,fal)
    assert fal.calls==1
    assert fresh_db.one('SELECT image_status FROM listings WHERE id=?',(row['id'],))[0]=='failed'

def test_image_path_and_remote_download_are_bounded(client):
    import pytest
    for url in ['http://127.0.0.1/admin','https://evil.test/image.jpg','file:///etc/passwd','https://fal.media.evil.test/x']:
        with pytest.raises(ValueError):images.download(url)
    assert client.get('/listings/lst_unknown/image?v='+('a'*20)).status_code==404
    assert client.get('/listings/lst_unknown/image?v=../../secret').status_code==404

def test_orphaned_submission_becomes_terminal_instead_of_shimmering_forever(client,fresh_db):
    row=listing(client);images.setup(fresh_db);fal=Fal()
    current=fresh_db.one('SELECT * FROM listings WHERE id=?',(row['id'],))
    with fresh_db.tx() as c:
        c.execute("INSERT INTO listing_image_jobs(listing_id,revision,state,retry_at) VALUES(?,?,'submitting',0)",(row['id'],images.revision(current)))
    images.tick(fresh_db,fal)
    assert fal.submissions==[]
    assert fresh_db.one('SELECT image_status FROM listings WHERE id=?',(row['id'],))[0]=='failed'
