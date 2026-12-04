/* eslint-disable @typescript-eslint/no-require-imports -- Execute the real VM script against a local gateway. */
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
const ts = require('typescript'), { spawnSync } = require('node:child_process');
const box = { exports: {} };
vm.runInNewContext(ts.transpileModule(fs.readFileSync(path.join(__dirname, '../src/lib/digiself-chat.ts'), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText, { module: box, exports: box.exports, require(name) { return name === 'server-only' ? {} : require(name); } });
const runner = String.raw`
import http.server, json, os, subprocess, sys, tempfile, threading, time
from pathlib import Path
script = sys.stdin.read()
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
    return original(request, *args, **kwargs)
urllib.request.urlopen = tracked
''')
    calls = []; effects = []; failures = []; mode = ['keepalive']; partial_seen = threading.Event(); closed = threading.Event()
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
            self.send_header('Content-Type', 'application/json' if selected == 'json' else 'text/event-stream')
            self.end_headers()
            def event(data, name='message'):
                self.wfile.write(('event: '+name+'\ndata: '+json.dumps(data)+'\n\n').encode()); self.wfile.flush()
            try:
                if selected == 'effect':
                    event({'tool': 'mcp__digishelf__create_listing', 'toolCallId': 'one-listing', 'status': 'running'}, 'hermes.tool.progress')
                    effects.append('lst_deadline_fixture')  # Completed tool effect before losing the final answer.
                    event({'choices': [{'delta': {'content': 'Saved lst_deadline_fixture; pricing is pending.'}}]})
                    if not partial_seen.wait(3):
                        failures.append('partial answer was not delivered before timeout'); return
                    event({'tool': 'mcp__digishelf__create_listing', 'toolCallId': 'one-listing', 'status': 'completed'}, 'hermes.tool.progress')
                for n in range(20):
                    set_clock(1000+n*10)
                    self.wfile.write(b' ' if selected == 'json' else b': keepalive\n\n')
                    self.wfile.flush(); time.sleep(.025)
            except (BrokenPipeError, ConnectionResetError, OSError):
                closed.set()
    server = http.server.ThreadingHTTPServer(('127.0.0.1', 0), Handler)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    script = script.replace('127.0.0.1:8642', '127.0.0.1:'+str(server.server_port))
    env = dict(os.environ, HOME=str(home), PATH=str(bin_dir)+os.pathsep+os.environ.get('PATH',''),
               PYTHONPATH=str(home), CHAT_TEST_CLOCK=str(clock), CHAT_TEST_TIMEOUTS=str(timeout_log))
    def run(rid, text='Create my authorized original listing.'):
        child = subprocess.Popen([sys.executable, '-c', script], stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True, env=env)
        child.stdin.write(json.dumps({'request_id': rid, 'message': text})); child.stdin.close()
        updates = []
        for line in child.stdout:
            item = json.loads(line); updates.append(item)
            if item.get('status') == 'streaming' and 'lst_deadline_fixture' in item.get('message',''):
                partial_seen.set()
        assert child.wait(timeout=3) == 0, child.stderr.read()
        assert updates, child.stderr.read()
        return updates[-1]
    def receipt(rid):
        path = root/'web-chat-receipts-v2'/(rid+'.json')
        assert path.stat().st_mode & 0o777 == 0o600
        assert not path.with_suffix('.pending').exists()
        return json.loads(path.read_text())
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

    mode[0] = 'preflight'; set_clock(1000)
    prep_id = '00000000-0000-4000-8000-000000000104'
    prep = run(prep_id)
    assert prep['status'] == 'failed' and 'time limit' in prep['error']
    assert len(calls) == 3, 'expired preparation must not begin model execution'
    assert run(prep_id) == prep and len(calls) == 3
    assert config.read_text() == 'agent:\n  max_turns: 500\n'
    assert all('max_turns' not in body and 'max_iterations' not in body for body in calls)
    timeouts = [json.loads(line) for line in timeout_log.read_text().splitlines()]
    assert all(0 < item['timeout'] <= 30 for item in timeouts), timeouts
    assert all(item['timeout'] == 30 for item in timeouts if item['url'].endswith('/v1/chat/completions'))
    assert not failures, failures
    server.shutdown()
print('actual script deadline, response closure, partial effects and exact UUID replay verified')
`;
test('actual VM script bounds keepalives, preparation and JSON; retains partial tool effects exactly once', () => {
  const result = spawnSync('python3', ['-c', runner], { input: box.exports.CHAT_SCRIPT, encoding: 'utf8', timeout: 20000 });
  assert.equal(result.status, 0, result.stderr || result.error?.message);
  assert.match(result.stdout, /exact UUID replay verified/);
});
