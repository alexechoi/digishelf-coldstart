/* eslint-disable @typescript-eslint/no-require-imports -- Execute the real VM script against a local gateway. */
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
const ts = require('typescript'), { spawnSync } = require('node:child_process');
const box = { exports: {} };
vm.runInNewContext(ts.transpileModule(fs.readFileSync(path.join(__dirname, '../src/lib/digiself-chat.ts'), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText, { module: box, exports: box.exports, require(name) { return name === 'server-only' ? {} : require(name); } });
const runner = String.raw`
import hashlib, http.server, json, os, sqlite3, subprocess, sys, tempfile, threading, time
from pathlib import Path
scripts = json.loads(sys.stdin.read()); script = scripts['chat']
with tempfile.TemporaryDirectory() as home:
    home = Path(home); root = home/'.digishelf'; root.mkdir()
    root.joinpath('api_server_key').write_text('fixture-local-gateway-key')
    hermes_home = home/'.hermes'; hermes_home.mkdir()
    config = hermes_home/'config.yaml'; config.write_text('agent:\n  max_turns: 500\n')
    bin_dir = home/'bin'; bin_dir.mkdir()
    hermes = bin_dir/'hermes'; hermes.write_text('#!/bin/sh\nexit 0\n'); hermes.chmod(0o700)
    clock = home/'clock'; timeout_log = home/'timeouts'
    def set_clock(value):
        tmp = clock.with_suffix('.tmp'); tmp.write_text(str(value)); tmp.replace(clock)
    set_clock(1000)
    # Only inject a clock in the child, never alter CHAT_SCRIPT's trusted fixed budget.
    # Requests still traverse a real HTTP connection and exercise its closure.
    home.joinpath('sitecustomize.py').write_text('''
import json, os, time, urllib.request
from pathlib import Path
clock = Path(os.environ['CHAT_TEST_CLOCK'])
time.monotonic = lambda: float(clock.read_text())
original = urllib.request.urlopen
def tracked(request, *args, **kwargs):
    with Path(os.environ['CHAT_TEST_TIMEOUTS']).open('a') as log:
        log.write(json.dumps({'url': request.full_url, 'timeout': kwargs.get('timeout')})+'\\n')
    response = original(request, *args, **kwargs)
    if os.environ.get('CHAT_TEST_MODE') == 'unicode':
        read = response.read1
        response.read1 = lambda size=65536: read(1)
    return response
urllib.request.urlopen = tracked
''')
    calls = []; effects = []; failures = []; mode = ['keepalive']; partial_seen = threading.Event(); closed = threading.Event(); unicode_seen = threading.Event(); newline_sent = []
    class Handler(http.server.BaseHTTPRequestHandler):
        def log_message(self, *args): pass
        def do_GET(self):
            if mode[0] == 'preflight': set_clock(1121)
            self.send_response(200); self.end_headers()
            self.wfile.write(json.dumps({'data': [{'name': 'digishelf', 'enabled': True}]}).encode())
        def do_POST(self):
            calls.append(json.loads(self.rfile.read(int(self.headers['Content-Length']))))
            selected = mode[0]
            self.send_response(200)
            self.send_header('Content-Type', 'application/json' if selected in ('json', 'oversized-json', 'complete') else 'text/event-stream')
            self.end_headers()
            def event(data, name='message'):
                self.wfile.write(('event: '+name+'\ndata: '+json.dumps(data)+'\n\n').encode()); self.wfile.flush()
            try:
                if selected == 'complete':
                    self.wfile.write(json.dumps({'choices': [{'message': {'content': 'One completed authorized task.'}, 'finish_reason': 'stop'}]}).encode()); self.wfile.flush(); return
                if selected == 'unicode':
                    def fragmented_event(data, name='message'):
                        payload = json.dumps(data, ensure_ascii=False, indent=2)
                        self.wfile.write(('event: '+name+'\r\n'+''.join('data: '+line+'\r\n' for line in payload.splitlines())+'\r\n').encode()); self.wfile.flush()
                    fragmented_event({'tool': 'mcp__digishelf__search_listings', 'toolCallId': 'unicode-1', 'status': 'running'}, 'hermes.tool.progress')
                    for n, piece in enumerate(('Résumé ', '🧊', ' — prêt')):
                        unicode_seen.clear(); set_clock(1001+n)
                        fragmented_event({'choices': [{'delta': {'content': piece}}]})
                        if not unicode_seen.wait(3): failures.append('UTF-8 cumulative snapshot missing'); return
                    fragmented_event({'tool': 'mcp__digishelf__search_listings', 'toolCallId': 'unicode-1', 'status': 'completed'}, 'hermes.tool.progress')
                    fragmented_event({'choices': [{'delta': {}, 'finish_reason': 'stop'}], 'hermes': {'completed': True}})
                    self.wfile.write(b'data: [DONE]\r\n\r\n'); self.wfile.flush(); return
                if selected.startswith('oversized-'):
                    payload = {'oversized-line': b':' + b'x'*70000,
                               'oversized-frame': (b'data: '+b'x'*1000+b'\n')*70,
                               'oversized-json': b' '*1048577}[selected]
                    self.wfile.write(payload); self.wfile.flush(); return
                if selected in ('effect', 'drip'):

                    event({'tool': 'mcp__digishelf__create_listing', 'toolCallId': 'one-listing', 'status': 'running'}, 'hermes.tool.progress')
                    effects.append('lst_deadline_fixture')  # Completed tool effect before losing the final answer.
                    event({'choices': [{'delta': {'content': 'Saved lst_deadline_fixture; pricing is pending.'}}]})
                    if not partial_seen.wait(3):
                        failures.append('partial answer was not delivered before timeout'); return
                    event({'tool': 'mcp__digishelf__create_listing', 'toolCallId': 'one-listing', 'status': 'completed'}, 'hermes.tool.progress')
                if selected == 'drip':
                    self.wfile.write(b':'); self.wfile.flush()
                for n in range(20):
                    set_clock(1000+n*10)
                    self.wfile.write(b'x' if selected == 'drip' else b' ' if selected == 'json' else b': keepalive\n\n')
                    self.wfile.flush(); time.sleep(.025)
                if selected == 'drip':
                    time.sleep(3); newline_sent.append(True)
                    self.wfile.write(b'\n\n'); self.wfile.flush()
            except (BrokenPipeError, ConnectionResetError, OSError):
                closed.set()
    server = http.server.ThreadingHTTPServer(('127.0.0.1', 0), Handler)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    script = script.replace('127.0.0.1:8642', '127.0.0.1:'+str(server.server_port))
    env = dict(os.environ, HOME=str(home), PATH=str(bin_dir)+os.pathsep+os.environ.get('PATH',''),
               PYTHONPATH=str(home), CHAT_TEST_CLOCK=str(clock), CHAT_TEST_TIMEOUTS=str(timeout_log))
    last_updates = []
    def run(rid, text='Create my authorized original listing.'):
        child = subprocess.Popen([sys.executable, '-c', script], stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, env=dict(env, CHAT_TEST_MODE=mode[0]))
        child.stdin.write(json.dumps({'request_id': rid, 'message': text})); child.stdin.close()
        updates = []
        for line in child.stdout:
            item = json.loads(line); updates.append(item)
            if item.get('status') == 'streaming' and item.get('message', '').startswith('Résumé '): unicode_seen.set()
            if item.get('status') == 'streaming' and 'lst_deadline_fixture' in item.get('message',''):
                partial_seen.set()
        assert child.wait(timeout=3) == 0, child.stderr.read()
        assert updates, child.stderr.read()
        last_updates[:] = updates
        return updates[-1]
    def receipt(rid):
        path = root/'web-chat-receipts-v2'/(rid+'.json')
        assert path.stat().st_mode & 0o777 == 0o600
        assert not path.with_suffix('.pending').exists()
        return json.loads(path.read_text())
    # First invocation can be a surviving legacy receipt, not a new task.
    legacy_id = '00000000-0000-4000-8000-000000000901'
    legacy_message = 'Private synthetic legacy owner request.'
    pending_id = '00000000-0000-4000-8000-000000000902'
    old_receipts = root/'web-chat-receipts-v2'; old_receipts.mkdir()
    hashless_id = '00000000-0000-4000-8000-000000000900'
    hashless_path = old_receipts/(hashless_id+'.json')
    hashless_text = 'Private early v2 response without an input hash.'
    hashless_path.write_text(json.dumps({'status':'completed', 'message':hashless_text}))
    legacy_path = old_receipts/(legacy_id+'.json')
    legacy = {'status': 'completed', 'message': 'Legacy completed task.', 'input_hash': hashlib.sha256(legacy_message.encode()).hexdigest()}
    legacy_path.write_text(json.dumps(legacy))
    old_receipts.joinpath(pending_id+'.pending').write_text(hashlib.sha256(b'Legacy orphaned task.').hexdigest())
    assert run(legacy_id, legacy_message) == legacy and not calls
    unavailable = run(hashless_id, 'The original input cannot be verified.')
    assert unavailable['status'] == 'failed' and not calls
    assert hashless_path.exists(), 'migration must preserve the original private receipt'
    hashless_path.unlink()
    assert run(hashless_id, 'A new input cannot reuse a retired UUID.')['status'] == 'failed' and not calls
    # A missing hash in an old text receipt cannot overwrite a known journal claim.
    legacy_path.write_text(json.dumps({'status':'completed', 'message':legacy['message']}))
    assert run(legacy_id, legacy_message)['status'] == 'failed' and not calls
    legacy_path.unlink()
    old = run(legacy_id, legacy_message)
    assert old['status'] == 'failed' and 'previous attempt' in old['error'] and not calls
    old_pending = run(pending_id, 'Legacy orphaned task.')
    assert old_pending['status'] == 'failed' and 'previous attempt' in old_pending['error'] and not calls

    first_id = '00000000-0000-4000-8000-000000000101'
    first = run(first_id)
    assert first['status'] == 'failed' and 'time limit' in first['error'], first
    assert 'Check completed actions' in first['error']
    assert closed.wait(3), 'deadline must close the response'
    assert receipt(first_id) == first
    assert run(first_id) == first and len(calls) == 1, 'replay must not start another turn'

    mode[0] = 'effect'; set_clock(1000); closed.clear(); partial_seen.clear()
    effect_id = '00000000-0000-4000-8000-000000000102'
    stopped = run(effect_id)
    assert stopped['status'] == 'failed' and 'time limit' in stopped['error'], stopped
    assert stopped['message'] == 'Saved lst_deadline_fixture; pricing is pending.'
    assert closed.wait(3)
    assert receipt(effect_id) == stopped and run(effect_id) == stopped
    assert len(calls) == 2 and effects == ['lst_deadline_fixture'], 'lost completion must never repeat an existing tool effect'
    history = json.loads(root.joinpath('web-chat-history-v2.json').read_text())
    assert history[-1]['role'] == 'assistant' and 'Verify existing marketplace actions' in history[-1]['text']
    assert 'lst_deadline_fixture' in history[-1]['text']

    mode[0] = 'json'; set_clock(1000); closed.clear()
    fallback_id = '00000000-0000-4000-8000-000000000103'
    fallback = run(fallback_id)
    assert fallback['status'] == 'failed' and 'time limit' in fallback['error'], fallback
    assert closed.wait(3), 'JSON fallback reads must also honor the budget'
    assert receipt(fallback_id) == fallback

    mode[0] = 'drip'; set_clock(1000); closed.clear(); partial_seen.clear()
    drip_id = '00000000-0000-4000-8000-000000000105'
    prior_calls, prior_effects = len(calls), len(effects)
    dripped = run(drip_id)
    assert dripped['status'] == 'failed' and 'time limit' in dripped['error'], dripped
    assert dripped['message'] == 'Saved lst_deadline_fixture; pricing is pending.'
    assert not newline_sent, 'deadline receipt must exist BEFORE the unfinished SSE line receives a newline'
    assert receipt(drip_id) == dripped and closed.wait(3)
    assert run(drip_id) == dripped and len(calls) == prior_calls+1 and len(effects) == prior_effects+1

    mode[0] = 'unicode'; set_clock(1000)
    decoded = run('00000000-0000-4000-8000-000000000106')
    assert decoded['status'] == 'completed' and decoded['message'] == 'Résumé 🧊 — prêt', decoded
    snapshots = [item['message'] for item in last_updates if item['status'] == 'streaming']
    assert snapshots[:3] == ['Résumé ', 'Résumé 🧊', 'Résumé 🧊 — prêt'], snapshots
    assert all(item.get('activity') == 'Searching listings' for item in last_updates[:-2]), last_updates
    assert last_updates[-2]['activity'] is None

    for n, kind in enumerate(('oversized-line', 'oversized-frame', 'oversized-json')):
        mode[0] = kind; set_clock(1000)
        oversized = run('00000000-0000-4000-8000-00000000011'+str(n))
        expected = 'response' if kind == 'oversized-json' else kind.removeprefix('oversized-')
        assert oversized['status'] == 'failed' and 'oversized' in oversized['error'] and expected in oversized['error'], oversized

    before_prep = len(calls)
    mode[0] = 'preflight'; set_clock(1000)
    prep_id = '00000000-0000-4000-8000-000000000104'
    prep = run(prep_id)
    assert prep['status'] == 'failed' and 'time limit' in prep['error']
    assert len(calls) == before_prep, 'expired preparation must not begin model execution'
    assert run(prep_id) == prep and len(calls) == before_prep
    assert config.read_text() == 'agent:\n  max_turns: 500\n'
    assert all('max_turns' not in body and 'max_iterations' not in body for body in calls)
    timeouts = [json.loads(line) for line in timeout_log.read_text().splitlines()]
    assert all(0 < item['timeout'] <= 30 for item in timeouts), timeouts
    assert all(item['timeout'] == 30 for item in timeouts if item['url'].endswith('/v1/chat/completions'))
    # Text receipts remain bounded to 40; hash-only claims outlive that pruning.
    mode[0] = 'complete'; set_clock(1000)
    before_bulk = len(calls); completed = []
    for n in range(41):
        rid = '00000000-0000-4000-8000-'+str(200+n).zfill(12)
        done = run(rid)
        assert done['status'] == 'completed', done
        completed.append(done)
    assert len(calls) == before_bulk+41
    assert len(list(old_receipts.glob('*.json'))) == 40
    oldest = '00000000-0000-4000-8000-000000000200'
    assert not old_receipts.joinpath(oldest+'.json').exists()
    blocked = run(oldest)
    assert blocked['status'] == 'failed' and 'previous attempt' in blocked['error']
    conflict = run(oldest, 'A different request using an old UUID.')
    assert conflict['status'] == 'failed' and 'another message' in conflict['error']
    assert len(calls) == before_bulk+41
    latest = '00000000-0000-4000-8000-000000000240'
    assert run(latest) == completed[-1] and len(calls) == before_bulk+41
    journal = root/'web-chat-executed-v1.sqlite3'
    assert journal.stat().st_mode & 0o777 == 0o600
    with sqlite3.connect(journal) as db:
        columns = [row[1] for row in db.execute('PRAGMA table_info(executed_requests)')]
        assert columns == ['request_id', 'input_hash', 'claimed_at'], columns
        claims = db.execute('SELECT request_id,input_hash,claimed_at FROM executed_requests').fetchall()
        assert len(claims) >= 43 and any(row[0] == oldest for row in claims)
        assert all(len(row[1]) == 64 and isinstance(row[2], (int, float)) for row in claims)
    raw_journal = journal.read_bytes()
    for private in (b'fixture-local-gateway-key', legacy_message.encode(), hashless_text.encode(), b'Create my authorized original listing.', b'One completed authorized task.'):
        assert private not in raw_journal, 'journal must retain hashes, not owner text or credentials'
    clear = subprocess.run([sys.executable, '-c', scripts['clear']], env=env, capture_output=True, text=True, check=True)
    assert json.loads(clear.stdout)['status'] == 'cleared'
    assert journal.read_bytes() == raw_journal, 'clearing private history must not erase executed UUIDs'
    assert run(oldest)['status'] == 'failed' and len(calls) == before_bulk+41

    backup = journal.with_suffix('.backup'); journal.replace(backup)
    journal.write_bytes(b'corrupt private replay journal'); journal.chmod(0o600)
    corrupt = run('00000000-0000-4000-8000-000000000903')
    assert corrupt['status'] == 'failed' and 'replay journal' in corrupt['error']
    journal.unlink(); backup.replace(journal); journal.chmod(0o400)
    readonly = run('00000000-0000-4000-8000-000000000904')
    assert readonly['status'] == 'failed' and 'replay journal' in readonly['error']
    assert len(calls) == before_bulk+41, 'corrupt/unwritable journal must fail before model/tool effects'
    journal.chmod(0o600)
    assert run(latest) == completed[-1] and len(calls) == before_bulk+41
    assert not failures, failures
    server.shutdown()
print('actual script deadline, response closure, partial effects and exact UUID replay verified')
`;
test('actual VM script bounds dripped SSE, frames, preparation and JSON; preserves UTF-8 and durable hash-only replay', () => {
  const result = spawnSync('python3', ['-c', runner], { input: JSON.stringify({ chat: box.exports.CHAT_SCRIPT, clear: box.exports.CLEAR_HISTORY_SCRIPT }), encoding: 'utf8', timeout: 20000 });
  assert.equal(result.status, 0, result.stderr || result.error?.message);
  assert.match(result.stdout, /exact UUID replay verified/);
});
