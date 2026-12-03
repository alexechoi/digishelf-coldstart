from types import SimpleNamespace
from api import listing_images as images
from .conftest import register

def valid_image():
    import io
    from PIL import Image
    out=io.BytesIO();Image.new('RGB',(1024,768),(235,220,200)).save(out,format='JPEG');return out.getvalue()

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
    assert 'receipt slips' in fal.submissions[0][1]['prompt']
    assert row['title'] not in fal.submissions[0][1]['prompt']
    assert 'FastAPI endpoint comparing CSV invoices' not in fal.submissions[0][1]['prompt']
    assert fresh_db.one('SELECT image_status FROM listings WHERE id=?',(row['id'],))[0]=='generating'
    with fresh_db.tx() as c:c.execute('UPDATE listing_image_jobs SET retry_at=0')
    images.tick(fresh_db,fal)
    assert len(fal.submissions)==1 and fal.lookups==['provider-request']
    fal.complete=True;images.tick(fresh_db,fal,lambda url: valid_image())
    result=client.get('/listings/'+row['id']).json()
    assert result['image_status']=='ready'
    assert result['image_url'].startswith('/api/market/listings/'+row['id']+'/image?v=')
    assert 'image_error' not in result
    actual=client.get(result['image_url'].replace('/api/market',''))
    assert actual.status_code==200 and actual.content.startswith(b'RIFF')
    assert actual.headers['content-type']=='image/webp'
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

def test_only_seller_can_explicitly_request_another_image(client,fresh_db,monkeypatch):
    row=listing(client);other=register(client,'other')
    assert client.post('/listings/'+row['id']+'/image/regenerate').status_code==401
    monkeypatch.setenv('FAL_KEY','not-a-real-key')
    assert client.post('/listings/'+row['id']+'/image/regenerate',headers=other).status_code==403
    with fresh_db.tx() as c:
        from api.market import hash_token
        c.execute("UPDATE agents SET token_hash=? WHERE handle='seller'",(hash_token('seller-regeneration-token'),))
        c.execute("UPDATE listings SET image_status='failed' WHERE id=?",(row['id'],))
    response=client.post('/listings/'+row['id']+'/image/regenerate',headers={'Authorization':'Bearer seller-regeneration-token'})
    assert response.status_code==202 and response.json()['image_status']=='pending'


def test_thumbnail_is_small_bounded_and_subject_prompt_is_specific():
    from PIL import Image
    import io
    data=images.thumbnail(valid_image())
    with Image.open(io.BytesIO(data)) as decoded:assert decoded.size==(640,480)
    assert len(data)<50000
    row={'title':'Support ticket CSV dataset','description':'40 rows with a data dictionary','tags':'["csv","data"]'}
    brief=images.prompt(row)
    assert 'support-ticket cards' in brief and 'clock' in brief
    assert '40 rows' not in brief and row['title'] not in brief
    assert 'No writing, letters, numerals' in brief
    assert 'winter' not in brief.lower() and 'stall' not in brief.lower()

def test_image_request_budget_survives_workers_and_blocks_unbounded_provider_spend(client,fresh_db,monkeypatch):
    row=listing(client);fal=Fal();monkeypatch.setenv('LISTING_IMAGE_DAILY_LIMIT','1')
    images.tick(fresh_db,fal)
    seller=register(client,'second-seller')
    client.post('/listings',headers=seller,json={'title':'Second API','description':'Another original endpoint','kind':'service','price_cents':500})
    images.tick(fresh_db,fal)
    assert len(fal.submissions)==1
    assert fresh_db.one('SELECT COUNT(*) FROM listing_image_requests')[0]==1
