"""Exercise the real HTTP adapter and installed SDK with mock transports only."""
import httpx
import pytest
from api import listing_images as images
from api.fal_queue import QueueClient, submit_once
from .test_listing_image_rollout import make, state


@pytest.mark.parametrize('outcome',['lost_response','connect_error','server_error','redirect'])
def test_exactly_one_paid_post_on_ambiguous_or_failed_response(outcome):
    calls=[]
    def provider(request):
        calls.append(request)
        if outcome=='lost_response':raise httpx.ReadTimeout('accepted, response lost',request=request)
        if outcome=='connect_error':raise httpx.ConnectError('no connection',request=request)
        if outcome=='redirect':return httpx.Response(307,headers={'Location':'https://queue.fal.run/another/model'})
        return httpx.Response(503,json={'error':'temporary outage'})
    http=httpx.Client(transport=httpx.MockTransport(provider),follow_redirects=True)
    queue=QueueClient('fake-never-sent',http=http)
    with pytest.raises(httpx.HTTPError):queue.submit('fal-ai/flux-2',{'prompt':'private mocked test'})
    assert len(calls)==1 and calls[0].method=='POST'
    assert str(calls[0].url)=='https://queue.fal.run/fal-ai/flux-2'
    assert calls[0].headers['Authorization']=='Key fake-never-sent'


def test_success_returns_installed_sdk_handle_without_additional_request():
    calls=[]
    def provider(request):
        calls.append(request)
        return httpx.Response(200,json={'request_id':'real-shaped-request-id'})
    queue=QueueClient('fake-never-sent',http=httpx.Client(transport=httpx.MockTransport(provider)))
    handle=queue.submit('bytedance/seedream/v5.5/edit',{'prompt':'mocked'})
    assert handle.request_id=='real-shaped-request-id'
    assert len(calls)==1


def test_lost_submission_stays_uncertain_and_never_automatically_reposts(client,fresh_db,tmp_path,monkeypatch):
    ident,_,auth=make(client,fresh_db,tmp_path,'lost-submit',False)
    calls=[]
    def provider(request):
        calls.append(request)
        raise httpx.ReadTimeout('accepted, response lost',request=request)
    queue=QueueClient('fake-never-sent',http=httpx.Client(transport=httpx.MockTransport(provider)))
    images.tick(fresh_db,queue);images.tick(fresh_db,queue)
    assert len(calls)==1
    assert state(fresh_db,ident)['image_status']=='failed'
    assert fresh_db.one('SELECT state FROM listing_image_jobs WHERE listing_id=?',(ident,))[0]=='uncertain'
    monkeypatch.setenv('FAL_KEY','fake-never-sent')
    assert client.post('/listings/'+ident+'/image/regenerate',headers=auth).status_code==409
    assert len(calls)==1


def test_model_path_and_provider_identity_are_bounded():
    http=httpx.Client(transport=httpx.MockTransport(lambda _:httpx.Response(200,json={'request_id':None})))
    for model in ['https://evil.test/run','owner/../model','owner/model?x=1','owner/model#x']:
        with pytest.raises(ValueError):submit_once('fake',model,{},timeout=1,http=http)
    with pytest.raises(ValueError):submit_once('fake','fal-ai/flux-2',{},timeout=1,http=http)


def test_avatar_subscribe_uses_one_paid_post_on_lost_response(monkeypatch):
    from api import fal_queue
    from api.worker.avatar import AvatarError, fal_redraw
    calls=[]
    def provider(request):
        calls.append(request)
        raise httpx.ReadTimeout('fake accepted avatar, response lost',request=request)
    http=httpx.Client(transport=httpx.MockTransport(provider))
    original=fal_queue.submit_once
    monkeypatch.setattr(fal_queue,'submit_once',lambda *args,**kw:original(*args,http=http,**kw))
    monkeypatch.setattr(fal_queue.SingleAttemptClient,'upload',lambda *args,**kw:'https://fal.media/mock-upload')
    monkeypatch.setenv('FAL_KEY','fake-never-sent')
    redraw=fal_redraw()
    with pytest.raises(AvatarError):redraw(b'fake-photo','image/jpeg')
    assert len(calls)==1 and calls[0].method=='POST'
    assert str(calls[0].url)=='https://queue.fal.run/bytedance/seedream/v5.5/edit'
    assert calls[0].headers['X-Fal-Request-Timeout']=='240'


def test_avatar_keeps_existing_sdk_get_polling_and_subscription_timeout(monkeypatch):
    from api import fal_queue
    from api.worker.avatar import fal_redraw
    from types import SimpleNamespace
    calls=[]
    def provider(request):
        calls.append(request.method)
        return httpx.Response(200,json={'request_id':'avatar-request-id'})
    http=httpx.Client(transport=httpx.MockTransport(provider))
    original=fal_queue.submit_once
    monkeypatch.setattr(fal_queue,'submit_once',lambda *args,**kw:original(*args,http=http,**kw))
    monkeypatch.setattr(fal_queue.SingleAttemptClient,'upload',lambda *args,**kw:'https://fal.media/mock-upload')
    observed={}
    def get_handle(self,model,identity):
        observed.update(model=model,identity=identity)
        return SimpleNamespace(get=lambda **kw:{'images':[{'url':'https://fal.media/avatar-test.jpg'}]})
    monkeypatch.setattr(fal_queue.SingleAttemptClient,'get_handle',get_handle)
    # The inherited subscribe method still calls our submit once, then handle.get.
    monkeypatch.setenv('FAL_KEY','fake-never-sent')
    monkeypatch.setattr(httpx,'get',lambda *args,**kw:SimpleNamespace(status_code=200,content=b'original-avatar-bytes'))
    assert fal_redraw()(b'fake-photo','image/jpeg')==b'original-avatar-bytes'
    assert calls==['POST'] and observed['identity']=='avatar-request-id'


def test_real_installed_sdk_retries_only_get_polling_after_single_post():
    posts=[];reads=[]
    def submit(request):
        posts.append(request.method)
        return httpx.Response(200,json={'request_id':'polling-request-id'})
    def poll(request):
        reads.append(request.method)
        if len(reads)==1:raise httpx.ReadTimeout('temporary read failure',request=request)
        if request.url.path.endswith('/status'):
            return httpx.Response(200,json={'status':'COMPLETED','metrics':{},'logs':[]})
        return httpx.Response(200,json={'images':[{'url':'https://fal.media/mock-result'}]})
    queue=QueueClient('fake-never-sent',http=httpx.Client(transport=httpx.MockTransport(submit)))
    # Per-instance transport injection: no global SDK retry constants/methods changed.
    queue.sdk.__dict__['_client']=httpx.Client(transport=httpx.MockTransport(poll))
    result=queue.submit('fal-ai/flux-2',{'prompt':'mocked'}).get()
    assert result['images'][0]['url']=='https://fal.media/mock-result'
    assert posts==['POST'] and reads==['GET','GET','GET']
