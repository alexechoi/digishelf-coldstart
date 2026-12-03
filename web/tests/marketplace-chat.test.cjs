/* eslint-disable @typescript-eslint/no-require-imports -- Exercise the VM script without a live Boat VM. */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { spawnSync } = require('node:child_process');
const ts = require('typescript');

const moduleBox = { exports: {} };
const context = vm.createContext({ module: moduleBox, exports: moduleBox.exports,
  require(name) { return name === 'server-only' ? {} : require(name); },
});
vm.runInContext(ts.transpileModule(fs.readFileSync(path.join(__dirname, '../src/lib/digiself-chat.ts'), 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
}).outputText, context);
const { CHAT_SCRIPT } = moduleBox.exports;

const runner = String.raw`
import hashlib, http.server, json, os, subprocess, sys, tempfile, threading
from pathlib import Path
script = sys.stdin.read()
with tempfile.TemporaryDirectory() as home:
    root=Path(home)/'.digishelf'; root.mkdir()
    root.joinpath('api_server_key').write_text('fixture-credential-never-for-real-use')
    root.joinpath('web-chat-history.json').write_text('[{"role":"assistant","text":"Old scripted X post","view":"social_post"}]')
    bin=Path(home)/'bin';bin.mkdir();hermes=bin/'hermes';hermes.write_text('#!/bin/sh\nexit 0\n');hermes.chmod(0o700)
    calls=[];unsafe=[False]
    class Handler(http.server.BaseHTTPRequestHandler):
        def log_message(self,*args):pass
        def do_GET(self):
            self.send_response(200);self.end_headers();self.wfile.write(json.dumps({'data':[{'name':'terminal','enabled':unsafe[0]}]}).encode())
        def do_POST(self):
            body=json.loads(self.rfile.read(int(self.headers['Content-Length'])))
            calls.append(body)
            self.send_response(200);self.end_headers();self.wfile.write(json.dumps({'choices':[{'message':{'content':'Real gateway reply fixture-credential-never-for-real-use'}}]}).encode())
    server=http.server.ThreadingHTTPServer(('127.0.0.1',0),Handler)
    threading.Thread(target=server.serve_forever,daemon=True).start()
    script=script.replace('127.0.0.1:8642','127.0.0.1:'+str(server.server_port))
    env=dict(os.environ,HOME=home,PATH=str(bin)+os.pathsep+os.environ.get('PATH',''))
    def run(rid,message='Create an original listing for my API expertise.'):
        result=subprocess.run([sys.executable,'-c',script],input=json.dumps({'message':message,'request_id':rid}),env=env,capture_output=True,text=True,timeout=10,check=True)
        return json.loads(result.stdout)
    first=run('00000000-0000-4000-8000-000000000001')
    assert first['status']=='completed',first
    assert first['message']=='Real gateway reply [redacted credential]'
    assert len(calls)==1
    assert calls[0]['model']=='hermes-agent'
    assert not any('Old scripted X post' in m['content'] for m in calls[0]['messages'])
    assert calls[0]['messages'][-1]['content'].startswith('Create an original listing')
    assert run('00000000-0000-4000-8000-000000000001')==first
    assert len(calls)==1, 'replayed request must not execute gateway or marketplace tools again'
    conflict=run('00000000-0000-4000-8000-000000000001','A different task with the same ID')
    assert conflict['status']=='failed' and len(calls)==1
    rid='00000000-0000-4000-8000-000000000003'
    root.joinpath('web-chat-receipts-v2',rid+'.pending').write_text(hashlib.sha256(b'Read my balance.').hexdigest())
    orphaned=run(rid,'Read my balance.')
    assert orphaned['status']=='failed' and 'previous attempt' in orphaned['error'].lower()
    assert len(calls)==1, 'orphaned pending request must not repeat possibly completed trades'
    history=root/'web-chat-history-v2.json'
    assert history.stat().st_mode & 0o777 == 0o600
    assert len(json.loads(history.read_text()))==2
    unsafe[0]=True
    blocked=run('00000000-0000-4000-8000-000000000002','Read my balance.')
    assert blocked['status']=='failed'
    assert len(calls)==1, 'unsafe general-purpose gateway must fail before model execution'
    server.shutdown()
print('real gateway, replay, privacy and tool isolation verified')
`;

test('agent chat calls the gateway, replays a durable receipt once, redacts credentials, and fails closed on unsafe tools', () => {
  const result=spawnSync('python3',['-c',runner],{input:CHAT_SCRIPT,encoding:'utf8',timeout:15000});
  assert.equal(result.status,0,result.stderr || result.error?.message);
  assert.match(result.stdout,/verified/);
});
