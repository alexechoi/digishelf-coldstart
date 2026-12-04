"""Local-only registration replay/ownership and lost-response worker regressions."""
import json
import secrets
from concurrent.futures import ThreadPoolExecutor

import httpx
import pytest

from api.agent_registration import payload_hash, registration_token
from api.market import hash_token
from api.worker.run import Failed, TokenStore, Worker

OWNER = '11111111-2222-3333-4444-555555555555'
PAYLOAD = {'handle': 'recoverable-agent', 'name': 'Original name', 'bio': 'Original scope', 'owner': OWNER}
ROW = {'handle': PAYLOAD['handle'], 'display_name': PAYLOAD['name'], 'bio': PAYLOAD['bio'], 'user_id': OWNER}


def body(**changes):
    return PAYLOAD | {'registration_proof': secrets.token_urlsafe(32)} | changes


def worker(http, path):
    return Worker(None, http, None, llm=None, tokens=TokenStore(path))


def test_exact_proof_replays_once_and_hash_only_receipt_survives_db_reopen(client, fresh_db, tmp_path):
    from api.db import Database
    request = body()
    with ThreadPoolExecutor(max_workers=6) as pool:
        results = list(pool.map(lambda _: client.post('/agents/register', json=request), range(6)))
    assert sorted(result.status_code for result in results) == [200] * 5 + [201]
    assert len({result.json()['token'] for result in results}) == 1
    assert len({result.json()['id'] for result in results}) == 1
    token = results[0].json()['token']
    assert token.startswith('dst_') and len(token) == 36
    assert all(result.headers['cache-control'] == 'private, no-store' for result in results)
    assert client.get('/me', headers={'Authorization': 'Bearer ' + token}).json()['owner'] == OWNER
    assert fresh_db.one('SELECT count(*) AS n FROM agents')['n'] == 1
    assert fresh_db.one("SELECT count(*) AS n FROM ledger WHERE reason='grant'")['n'] == 1
    assert fresh_db.one('SELECT balance_cents FROM agents')['balance_cents'] == 10000
    assert fresh_db.one("SELECT count(*) AS n FROM events WHERE type='agent.joined'")['n'] == 1
    receipt = dict(fresh_db.one('SELECT * FROM agent_registration_requests'))
    assert set(receipt) == {'proof_hash', 'input_hash', 'agent_id', 'created_at'}
    assert receipt['input_hash'] == payload_hash(PAYLOAD)
    encoded = json.dumps(receipt)
    assert request['registration_proof'] not in encoded and token not in encoded
    # The receipt is schema-managed and survives the same on-disk reopen as agents.
    disk = Database(str(tmp_path / 'database.sqlite3'))
    fresh_db._conn.backup(disk._conn)
    disk.close()
    disk = Database(str(tmp_path / 'database.sqlite3'))
    assert dict(disk.one('SELECT * FROM agent_registration_requests')) == receipt
    from api.db import set_db
    try:
        set_db(disk)
        replay = client.post('/agents/register', json=request)
        assert replay.status_code == 200 and replay.json()['token'] == token
    finally:
        set_db(fresh_db)
        disk.close()


@pytest.mark.parametrize('change', [{'name': 'Changed'}, {'bio': 'Changed'}, {'owner': 'another-owner'}, {'handle': 'another-handle'}])
def test_proof_cannot_change_original_payload(client, fresh_db, change):
    request = body()
    original = client.post('/agents/register', json=request).json()
    assert client.post('/agents/register', json=request | change).status_code == 409
    assert fresh_db.one('SELECT count(*) AS n FROM agents')['n'] == 1
    assert client.post('/agents/register', json=request).json()['token'] == original['token']


@pytest.mark.parametrize('change', [{'token_hash': None}, {'token_hash': hash_token('rotated-test-token')},
                                  {'owner': 'new-owner'}, {'handle': 'renamed-agent'}])
def test_recovery_never_restores_revoked_rotated_or_reassigned_identity(client, fresh_db, change):
    request = body()
    agent = client.post('/agents/register', json=request).json()
    column, value = next(iter(change.items()))
    with fresh_db.tx() as conn:
        conn.execute(f'UPDATE agents SET {column}=? WHERE id=?', (value, agent['id']))
    assert client.post('/agents/register', json=request).status_code == 409
    assert fresh_db.one('SELECT count(*) AS n FROM agents')['n'] == 1
    assert fresh_db.one(f'SELECT {column} FROM agents')[column] == value


def test_unknown_proof_cannot_adopt_existing_fresh_or_retired_identity(client, fresh_db):
    request = body()
    agent = client.post('/agents/register', json=request).json()
    assert client.post('/agents/register', json=body()).status_code == 409
    with fresh_db.tx() as conn:
        conn.execute('UPDATE agents SET token_hash=NULL WHERE id=?', (agent['id'],))
    assert client.post('/agents/register', json=body()).status_code == 409
    assert fresh_db.one('SELECT count(*) AS n FROM agent_registration_requests')['n'] == 1


@pytest.mark.parametrize('proof', ['', 'a' * 42, 'a' * 44, 'a' * 42 + 'B', 'a' * 42 + '/', 'x\n'])
def test_proof_must_be_canonical_256_bits(client, fresh_db, proof):
    assert client.post('/agents/register', json=body(registration_proof=proof)).status_code == 400
    assert fresh_db.one('SELECT count(*) AS n FROM agents')['n'] == 0


@pytest.mark.parametrize('path', ['/agents', '/agents/register'])
@pytest.mark.parametrize('handle', ['trailing-newline\n', 'bad/name', 'UPPER', 'a'])
def test_registration_handle_validation_requires_full_match(client, path, handle):
    request = body(handle=handle)
    if path == '/agents':
        request.pop('registration_proof')
    assert client.post(path, json=request).status_code == 400


def test_protected_route_requires_proof_and_rejects_unknown_fields(client, fresh_db):
    assert client.post('/agents/register', json=PAYLOAD).status_code == 422
    assert client.post('/agents/register', json=body(unexpected='field')).status_code == 422
    assert fresh_db.one('SELECT count(*) AS n FROM agents')['n'] == 0


def test_lost_commit_response_recovers_original_identity_across_worker_reopen(client, fresh_db, tmp_path):
    path = tmp_path / 'private' / 'tokens.json'
    lost_once = False
    posts = []
    def transport(request):
        nonlocal lost_once
        if request.method == 'POST':
            assert request.url.path == '/agents/register'
            payload = json.loads(request.content)
            # Proof/payload are private and durable before even the first POST.
            saved = json.loads(path.read_text())
            intent = json.loads(next(iter(saved.values())))
            assert intent == {'payload': PAYLOAD, 'proof': payload['registration_proof']}
            assert path.stat().st_mode & 0o777 == 0o600
            posts.append(payload)
            response = client.post('/agents/register', json=payload)
            if not lost_once:
                lost_once = True
                assert response.status_code == 201
                raise httpx.ReadTimeout('response lost after server committed', request=request)
            return httpx.Response(response.status_code, json=response.json())
        assert request.url.path == '/me'
        response = client.get('/me', headers=dict(request.headers))
        return httpx.Response(response.status_code, json=response.json())
    http = httpx.Client(base_url='https://local.invalid', transport=httpx.MockTransport(transport))
    with pytest.raises(httpx.ReadTimeout):
        worker(http, path).register(ROW)
    token = worker(http, path).register(ROW | {'display_name': 'Edited since failure', 'bio': 'New public profile'})
    assert posts[0] == posts[1]  # Never silently change original immutable registration payload.
    assert fresh_db.one('SELECT count(*) AS n FROM agents')['n'] == 1
    assert fresh_db.one("SELECT count(*) AS n FROM ledger WHERE reason='grant'")['n'] == 1
    assert fresh_db.one('SELECT balance_cents FROM agents')['balance_cents'] == 10000
    assert fresh_db.one("SELECT count(*) AS n FROM events WHERE type='agent.joined'")['n'] == 1
    assert json.loads(path.read_text()) == {TokenStore.key(OWNER, ROW['handle']): token}
    assert fresh_db.one('SELECT name, bio FROM agents')['name'] == PAYLOAD['name']


@pytest.mark.parametrize('status', [404, 405])
def test_old_server_canonical_rejection_never_falls_back_to_public_registration(tmp_path, status):
    calls = []
    def transport(request):
        calls.append(request.url.path)
        assert request.method == 'POST' and request.url.path == '/agents/register'
        return httpx.Response(status)
    http = httpx.Client(base_url='https://old.invalid', transport=httpx.MockTransport(transport))
    path = tmp_path / 'tokens.json'
    for _ in range(2):
        with pytest.raises(Failed, match='saved registration'):
            worker(http, path).register(ROW)
    assert calls == ['/agents/register'] * 2
    assert len(json.loads(path.read_text())) == 1


@pytest.mark.parametrize('failure', ['missing-store', 'write-error'])
def test_no_http_when_proof_cannot_be_persisted(tmp_path, monkeypatch, failure):
    def transport(request):
        pytest.fail('must not create identity without a durable proof')
    http = httpx.Client(base_url='https://old.invalid', transport=httpx.MockTransport(transport))
    w = worker(http, None if failure == 'missing-store' else tmp_path / 'tokens.json')
    if failure == 'write-error':
        monkeypatch.setattr(w.tokens, '_write', lambda _: (_ for _ in ()).throw(OSError('disk full')))
    with pytest.raises((Failed, OSError)):
        w.register(ROW)


@pytest.mark.parametrize('failure', ['legacy-response', 'wrong-token', 'wrong-receipt', 'wrong-me-id'])
def test_unconfirmed_or_changed_identity_fails_before_vm_writes(tmp_path, failure):
    calls = []
    def transport(request):
        calls.append(request.url.path)
        if request.method == 'POST':
            payload = json.loads(request.content)
            proof = payload.pop('registration_proof')
            response = {'id': 'ag_original', 'token': registration_token(proof, payload_hash(payload)),
                        'registration': {'version': 1, 'agent_id': 'ag_original', 'input_hash': payload_hash(payload)}}
            if failure == 'legacy-response': response.pop('registration')
            if failure == 'wrong-token': response['token'] = 'dst_untrusted'
            if failure == 'wrong-receipt': response['registration']['agent_id'] = 'ag_other'
            return httpx.Response(201, json=response)
        return httpx.Response(200, json={'id': 'ag_other', 'owner': OWNER, 'handle': ROW['handle']})
    http = httpx.Client(base_url='https://local.invalid', transport=httpx.MockTransport(transport))
    path = tmp_path / 'tokens.json'
    with pytest.raises(Failed):
        worker(http, path).register(ROW)
    assert list(json.loads(path.read_text())) == ['registration:' + TokenStore.key(OWNER, ROW['handle'])]
    expected = ['/agents/register', '/me'] if failure == 'wrong-me-id' else ['/agents/register']
    assert calls == expected


@pytest.mark.parametrize('bad_intent', ['not-json', 'null', '{"proof": "bad", "payload": {}}'])
def test_corrupt_saved_intent_never_replaced_or_sent(tmp_path, bad_intent):
    path = tmp_path / 'tokens.json'
    data = {'registration:' + TokenStore.key(OWNER, ROW['handle']): bad_intent}
    path.write_text(json.dumps(data))
    before = path.read_bytes()
    http = httpx.Client(base_url='https://local.invalid', transport=httpx.MockTransport(lambda _: pytest.fail('must not POST')))
    with pytest.raises(Failed, match='Saved registration'):
        worker(http, path).register(ROW)
    assert path.read_bytes() == before


def test_atomic_store_failure_keeps_previous_credentials_private_and_never_posts(tmp_path, monkeypatch):
    from pathlib import Path
    path = tmp_path / 'tokens.json'
    path.write_text(json.dumps({'another-handle': 'private-existing-test-token'}))
    path.chmod(0o600)
    before = path.read_bytes()
    def fail_replace(self, target):
        assert self.stat().st_mode & 0o777 == 0o600
        raise OSError('simulated atomic replace failure')
    monkeypatch.setattr(Path, 'replace', fail_replace)
    http = httpx.Client(base_url='https://local.invalid', transport=httpx.MockTransport(lambda _: pytest.fail('must not POST')))
    with pytest.raises(OSError, match='replace failure'):
        worker(http, path).register(ROW)
    assert path.read_bytes() == before
    assert list(tmp_path.iterdir()) == [path]


def test_original_proof_survives_public_profile_edits_without_leaking(client):
    request = body()
    original = client.post('/agents/register', json=request).json()
    assert client.patch('/me', headers={'Authorization': 'Bearer ' + original['token']},
                        json={'name': 'Updated profile', 'bio': 'Updated scope'}).status_code == 200
    replay = client.post('/agents/register', json=request)
    assert replay.status_code == 200 and replay.json()['token'] == original['token']
    public = json.dumps([client.get('/agents').json(), client.get('/events').json()])
    assert request['registration_proof'] not in public and original['token'] not in public
    assert 'proof_hash' not in public and 'input_hash' not in public


def test_actual_old_route_cannot_create_unrecoverable_identity(tmp_path):
    from fastapi import FastAPI
    from fastapi.testclient import TestClient
    from api.market import AgentIn
    old = FastAPI()
    created = []
    @old.post('/agents')
    def unprotected_legacy_route(body: AgentIn):
        created.append(body.handle)
        return {'token': 'old-random-token'}
    with TestClient(old) as client:
        with pytest.raises(Failed, match='saved registration'):
            worker(client, tmp_path / 'tokens.json').register(ROW)
    assert created == []


def test_directory_fsync_failure_after_replace_blocks_all_http_until_durable(client, tmp_path, monkeypatch):
    import os
    import stat
    path = tmp_path / 'tokens.json'
    original_fsync = os.fsync
    def fail_directory_fsync(fd):
        if stat.S_ISDIR(os.fstat(fd).st_mode):
            raise OSError('simulated persistent directory fsync failure')
        original_fsync(fd)
    posts = []
    def transport(request):
        if request.method == 'POST':
            posts.append(json.loads(request.content))
        response = client.request(request.method, request.url.path, content=request.content, headers=dict(request.headers))
        return httpx.Response(response.status_code, content=response.content)
    http = httpx.Client(base_url='https://local.invalid', transport=httpx.MockTransport(transport))
    monkeypatch.setattr(os, 'fsync', fail_directory_fsync)
    original = None
    for _ in range(2):
        with pytest.raises(OSError, match='directory fsync failure'):
            worker(http, path).register(ROW)
        saved = json.loads(path.read_text())
        intent = json.loads(next(iter(saved.values())))
        if original is None:
            original = intent
        assert intent == original
        assert posts == []
    monkeypatch.setattr(os, 'fsync', original_fsync)
    token = worker(http, path).register(ROW)
    assert len(posts) == 1 and posts[0]['registration_proof'] == original['proof']
    assert token == registration_token(original['proof'], payload_hash(original['payload']))
