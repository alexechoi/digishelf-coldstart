"""Service-role downloads cannot normalize an own-prefix key into another owner."""
from urllib.parse import urlsplit
import httpx
import pytest
from api.worker.run import TokenStore, Worker
from api.worker.supabase import Supabase, canonical_storage_key
OWNER = '11111111-2222-4333-8444-555555555555'
OTHER = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee'
BAD_KEYS = [f'{OWNER}/../{OTHER}/photo.png', f'{OWNER}/../../sessions/{OTHER}/sessions.tar.gz',
    f'{OWNER}/./photo.png', f'{OWNER}//photo.png', f'/{OWNER}/photo.png', f'{OWNER}/photo.png/',
    f'{OWNER}/%2e%2e/{OTHER}/photo.png', f'{OWNER}/%252e%252e/{OTHER}/photo.png',
    f'{OWNER}/%2f{OTHER}/photo.png', f'{OWNER}/%5c..%5c{OTHER}/photo.png',
    f'{OWNER}/..\\{OTHER}/photo.png', f'{OTHER}/photo.png', f'{OWNER}/photo\x00.png']

@pytest.mark.parametrize('path', BAD_KEYS)
def test_avatar_rejects_bad_key_before_service_role_market_or_provider(path):
    touched = []
    def forbidden(request):
        touched.append(request.url.path); pytest.fail('Invalid avatar made a service-role/market request')
    sb = Supabase('https://storage.invalid', 'synthetic-service-key', http=httpx.Client(base_url='https://storage.invalid', transport=httpx.MockTransport(forbidden)))
    market = httpx.Client(base_url='https://market.invalid', transport=httpx.MockTransport(forbidden))
    def redraw(*args): pytest.fail('Invalid object reached provider')
    Worker(sb, market, None, llm=None, tokens=TokenStore(None), redraw=redraw).avatar(
        {'id':'row_fixture','handle':'owner','user_id':OWNER,'avatar_path':path}, 'synthetic-token')
    assert touched == []
    sb._http.close(); market.close()

@pytest.mark.parametrize('method', ['download','download_with_type','upload_public'])
@pytest.mark.parametrize('path', [f'{OWNER}/../{OTHER}/photo.png',f'{OWNER}/%2e%2e/photo.png',f'{OWNER}//photo.png'])
def test_storage_client_rejects_traversal_without_owner_context(method,path):
    sb = Supabase('https://storage.invalid','synthetic-service-key',http=httpx.Client(base_url='https://storage.invalid',transport=httpx.MockTransport(lambda _:pytest.fail('Unsafe object request'))))
    with pytest.raises(ValueError):
        if method=='download': sb.download(path)
        elif method=='download_with_type': sb.download_with_type('avatar-uploads',path)
        else: sb.upload_public('avatars',path,b'fixture','image/png')
    sb._http.close()

def test_owned_unicode_spaces_query_fragment_names_are_quoted_and_still_work():
    path=f'{OWNER}/José family #1?.png'; assert canonical_storage_key(path,owner_id=OWNER)==path
    seen=[];redraws=[]
    def storage(request):
        seen.append((request.method,request.url.raw_path,request.url.query,request.url.fragment))
        if request.method=='GET':
            assert request.url.path=='/storage/v1/object/avatar-uploads/'+path
            return httpx.Response(200,content=b'\x89PNG own synthetic photo',headers={'content-type':'image/png'})
        return httpx.Response(200,json={})
    sb=Supabase('https://storage.invalid','synthetic-service-key',http=httpx.Client(base_url='https://storage.invalid',transport=httpx.MockTransport(storage)))
    market_calls=[]
    def market_reply(request): market_calls.append(request.url.path);return httpx.Response(200,json={})
    market=httpx.Client(base_url='https://market.invalid',transport=httpx.MockTransport(market_reply))
    def redraw(photo,kind): redraws.append((photo,kind));return b'\x89PNG own synthetic result'
    Worker(sb,market,None,llm=None,tokens=TokenStore(None),redraw=redraw).avatar({'id':'row_fixture','handle':'owner','user_id':OWNER,'avatar_path':path},'synthetic-token')
    get=next(row for row in seen if row[0]=='GET')
    assert get[1].endswith(b'/Jos%C3%A9%20family%20%231%3F.png') and get[2:]==(b'','')
    assert redraws==[(b'\x89PNG own synthetic photo','image/png')] and market_calls==['/me/avatar']
    url=sb.upload_public('avatars',path,b'\x89PNG fixture','image/png')
    assert url.endswith('/Jos%C3%A9%20family%20%231%3F.png') and not urlsplit(url).query and not urlsplit(url).fragment
    sb._http.close();market.close()
