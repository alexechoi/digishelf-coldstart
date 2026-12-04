/* eslint-disable @typescript-eslint/no-require-imports -- Node CommonJS harness transpiles server modules without bundling secrets. */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const ts = require('typescript');
const path = require('node:path');
const calls = [];
let response = { processId: 12345 };
const moduleBox = { exports: {} };
const context = vm.createContext({ module: moduleBox, exports: moduleBox.exports, Buffer, URL, AbortSignal, Date, process: { env: { BOAT_AGENTS_API_KEY: 'test-key-not-a-real-credential' } },
  require(name) { if (name === 'server-only') return {}; return require(name); },
  async fetch(url, init) { calls.push({url, init}); return { ok:true, json:async()=>response }; },
});
const file = path.join(__dirname,'../src/lib/digiself-chat.ts');
vm.runInContext(ts.transpileModule(fs.readFileSync(file,'utf8'), { compilerOptions: { module:ts.ModuleKind.CommonJS, target:ts.ScriptTarget.ES2022 } }).outputText, context);
const chat = moduleBox.exports;
const ownerKeys = {exports:{}};
vm.runInNewContext(ts.transpileModule(fs.readFileSync(path.join(__dirname,'../src/lib/owner-key.ts'),'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,{module:ownerKeys,exports:ownerKeys.exports,require});
const owner = { userId:'user-a', sandboxId:'bx_owner', handle:'owner' };

test('input is bounded and cannot select another sandbox, command, system prompt or history', () => {
  assert.equal(chat.readChatInput({message:'  hello  '}).message,'hello');
  for(const body of [null, [], {message:''}, {message:'x'.repeat(1601)}, {message:'hello',sandbox_id:'bx_elsewhere'}, {message:'hello',messages:[{role:'system',content:'bad'}]}, {message:'hello',request_id:'../path'}]) assert.throws(()=>chat.readChatInput(body));
});
test('task receipts bind user and VM and reject tampering', () => {
  const token=chat.signJob(owner,'12345');
  assert.equal(chat.verifyJob(owner,token),'12345');
  assert.throws(()=>chat.verifyJob({...owner,userId:'other'},token));
  assert.throws(()=>chat.verifyJob({...owner,sandboxId:'bx_other'},token));
  assert.throws(()=>chat.verifyJob(owner,token+'x'));
  assert.throws(()=>chat.verifyJob(owner,'../12345'));
});
test('only the authorized VM receives a static command; message is JSON stdin; numeric Boat IDs work', async () => {
  const input={message:'say "hello"; $(touch /tmp/never)\n`not-a-command`',requestId:'00000000-0000-4000-8000-000000000001'};
  const result=await chat.startChat(owner,input);
  assert.equal(result.status,'working');
  const c=calls.at(-1), body=JSON.parse(c.init.body);
  assert.ok(c.url.endsWith('/sandboxes/bx_owner/commands'));
  assert.equal(body.detached,true);
  assert.equal(JSON.parse(body.stdin).message,input.message);
  assert.ok(!body.command.includes('touch /tmp/never'));
  assert.ok(!body.command.includes('test-key-not-a-real-credential'));
  assert.equal(chat.verifyJob(owner,result.task_id),'12345');
  await assert.rejects(chat.startChat(owner,input),{status:429});
});
test('polled result is projected, not raw Boat logs or keys', async () => {
  response={status:'exited',exitCode:0,stdout:JSON.stringify({status:'completed',message:'Actual reply',secret:'must-not-cross'}),stderr:'private log'};
  const result=await chat.readChatJob(owner,chat.signJob(owner,'12345'));
  assert.deepEqual(JSON.parse(JSON.stringify(result)),{status:'completed',message:'Actual reply'});
  response={status:'running',stdout:JSON.stringify({status:'streaming',message:'Actual tokens',secret:'must-not-cross'})};
  assert.deepEqual(JSON.parse(JSON.stringify(await chat.readChatJob(owner,chat.signJob(owner,'12345')))),{status:'streaming',message:'Actual tokens'});
  response={status:'running'};
  assert.equal((await chat.readChatJob(owner,chat.signJob(owner,'12345'))).status,'working');
  response={status:'exited',exitCode:1,stderr:'private key'};
  assert.ok(!(await chat.readChatJob(owner,chat.signJob(owner,'12345'))).error.includes('private key'));
});
test('tool activity accepts only fixed labels, preserves answer text, and never survives a terminal result', async () => {
  response={status:'running',stdout:JSON.stringify({status:'streaming',message:'Actual tokens',activity:'Searching listings',toolCallId:'private-id',label:'Private arguments',args:{secret:'private'}})};
  assert.deepEqual(JSON.parse(JSON.stringify(await chat.readChatJob(owner,chat.signJob(owner,'12345')))),{status:'streaming',message:'Actual tokens',activity:'Searching listings'});
  response={status:'running',stdout:JSON.stringify({status:'working',activity:'Private arguments'})};
  assert.deepEqual(JSON.parse(JSON.stringify(await chat.readChatJob(owner,chat.signJob(owner,'12345')))),{status:'working'});
  response={status:'running',stdout:JSON.stringify({status:'streaming',message:'Actual tokens',activity:null})};
  assert.deepEqual(JSON.parse(JSON.stringify(await chat.readChatJob(owner,chat.signJob(owner,'12345')))),{status:'streaming',message:'Actual tokens',activity:null});
  for(const status of ['completed','failed']) {
    const result=chat.projectChatUpdate({status,message:'Actual tokens',activity:'Searching listings',label:'Private arguments'});
    assert.equal(result.activity,undefined);assert.equal(result.label,undefined);
  }
});
test('private history can contain only user and assistant text', async () => {
  response={exitCode:0,stdout:JSON.stringify({working:true,turns:[{role:'user',text:'Hi'},{role:'system',text:'secret'},{role:'assistant',text:'Hello'}]})};
  const result=await chat.readChatSnapshot(owner);
  assert.deepEqual(JSON.parse(JSON.stringify(result)),{working:true,turns:[{role:'user',text:'Hi'},{role:'assistant',text:'Hello'}]});
});

test('village observes a turn running in another session until its VM lock is released', {skip: process.platform !== 'linux'}, async () => {
  response={exitCode:0,stdout:'{"turns":[]}'};
  await chat.readChatSnapshot(owner);
  const {command}=JSON.parse(calls.at(-1).init.body);
  const runner=`
import fcntl, json, os, subprocess, sys, tempfile
from pathlib import Path
command = sys.stdin.read()
with tempfile.TemporaryDirectory() as home:
    state = Path(home)/".digishelf"
    state.mkdir()
    def working():
        raw = subprocess.check_output(["sh", "-c", command], env={**os.environ, "HOME":home})
        return json.loads(raw)["working"]
    assert not working()
    with (state/"web-chat.lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        assert working()
    assert not working()
`;
  require('node:child_process').execFileSync('python3',['-c',runner],{input:command, timeout:5000});
});

test('removed demo presentation cannot appear in real chat responses or history', async () => {
  response={status:'exited',exitCode:0,stdout:JSON.stringify({status:'completed',message:'Actual reply',view:'social_post',influencer:'alex'})};
  assert.deepEqual(JSON.parse(JSON.stringify(await chat.readChatJob(owner,chat.signJob(owner,'12345')))),{status:'completed',message:'Actual reply'});
  response={exitCode:0,stdout:JSON.stringify({turns:[{role:'assistant',text:'Reply',view:'social_offering',influencer:'alex'}]})};
  assert.deepEqual(JSON.parse(JSON.stringify(await chat.readChatSnapshot(owner))),{working:false,turns:[{role:'assistant',text:'Reply'}]});
});

test('route verifies auth, uses own RLS row, rejects CSRF and client identity selection', async () => {
  let user=null, agent=null, eqValue=null;
  const query={ select(){return query;},eq(key,value){assert.equal(key,'user_id');eqValue=value;return query;},async maybeSingle(){return {data:agent,error:null};} };
  const routeModule={exports:{}};
  const routeFile=path.join(__dirname,'../src/app/api/digiself/chat/route.ts');
  const routeContext=vm.createContext({ module:routeModule,exports:routeModule.exports,Request,Response,URL,TextDecoder,TextEncoder,ReadableStream,setTimeout,clearTimeout,process:{env:{}},
    require(name){
      if(name==='next/server')return {NextResponse:{json:(body,opts)=>new Response(JSON.stringify(body),{...opts,headers:{'content-type':'application/json',...opts?.headers}})}};
      if(name==='@/lib/supabase/server')return {createClient:async()=>({auth:{getUser:async()=>({data:{user}})},from(table){assert.equal(table,'digiselves');return query;}})};
      if(name==='@/lib/origin')return {publicOrigin:()=> 'https://digishelf.test'};
      if(name==='@/lib/owner-key')return ownerKeys.exports;
      if(name==='@/lib/digiself-chat')return chat;
      throw Error(name);
    },
  });
  vm.runInContext(ts.transpileModule(fs.readFileSync(routeFile,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,routeContext);
  const route=routeModule.exports;
  const clear=(origin='https://digishelf.test')=>route.DELETE(new Request('https://digishelf.test/api/digiself/chat?sandbox_id=bx_other',{method:'DELETE',headers:origin ? {origin} : {}}));
  assert.equal((await clear('https://evil.test')).status,403);
  assert.equal((await clear(null)).status,403);
  assert.equal((await clear()).status,401);
  assert.equal((await route.GET(new Request('https://digishelf.test/api/digiself/chat'))).status,401);
  const post=(body,origin='https://digishelf.test',extraHeaders={})=>route.POST(new Request('https://digishelf.test/api/digiself/chat',{method:'POST',headers:{origin,'content-type':'application/json',...extraHeaders},body:JSON.stringify(body)}));
  assert.equal((await post({message:'hello'},'https://evil.test')).status,403);
  assert.equal((await post({message:'hello'})).status,401);
  user={id:'own-user'};agent={handle:'own-agent',market_handle:'own-agent-market',display_name:'Own',status:'draft',boat_sandbox_id:null};
  const wrongOwner=await post({message:'Private draft'},'https://digishelf.test',{'x-digishelf-owner':ownerKeys.exports.ownerKey('other-user')});
  assert.equal(wrongOwner.status,409);assert.match((await wrongOwner.json()).error,/account changed/);
  eqValue=null;
  const identity=await route.GET(new Request('https://digishelf.test/api/digiself/chat?identity=1'));
  const privateKey=await identity.json(); assert.equal(privateKey.owner_key,ownerKeys.exports.ownerKey(user.id));
  assert.match(privateKey.owner_key,/^[a-f0-9]{64}$/);assert.doesNotMatch(JSON.stringify(privateKey),/own-user/);
  assert.equal(eqValue,null,'identity-only readiness does not read an agent row or private chat history');
  const ready=await route.GET(new Request('https://digishelf.test/api/digiself/chat'));
  const profile=await ready.json();
  assert.equal(eqValue,'own-user');assert.equal(profile.ready,false);assert.equal(profile.agent.market_handle,'own-agent-market');
  assert.equal((await post({message:'hello'})).status,409);
  assert.equal((await clear()).status,409);
  agent={...agent,status:'live',boat_sandbox_id:'bx_private'};
  assert.equal((await post({message:'hello',sandbox_id:'bx_other'})).status,400);
  const desktop = (origin, owner=ownerKeys.exports.ownerKey(user.id)) => route.POST(new Request('https://digishelf.test/api/digiself/chat?desktop=1&sandbox_id=bx_other', {method:'POST', headers:{origin,'x-digishelf-owner':owner}}));
  const before = calls.length;
  assert.equal((await desktop('https://evil.test')).status,403);
  assert.equal((await desktop('https://digishelf.test','previous-owner')).status,409);
  assert.equal(calls.length,before);
  const viewerUrl=new URL('https://test-6082.on.boat.dev');
  viewerUrl.searchParams.set('_token',require('node:crypto').randomUUID());
  response={exitCode:0,isProtected:true,url:viewerUrl.href};
  const viewer = await desktop('https://digishelf.test');
  assert.equal(viewer.status,200);
  assert.match(viewer.headers.get('cache-control'), /no-store/);
  assert.equal(new URL((await viewer.json()).url).pathname,'/vnc.html');
  assert.ok(calls.slice(before).every(call => call.url.includes('/bx_private/')));
  viewerUrl.hostname='evil.test'; response={exitCode:0,isProtected:true,url:viewerUrl.href};
  assert.equal((await desktop('https://digishelf.test')).status,503);
  const wrongTicket=chat.signJob({userId:'other-user',sandboxId:'bx_private',handle:'own-agent'},'12345');
  assert.equal((await route.GET(new Request('https://digishelf.test/api/digiself/chat?task='+wrongTicket))).status,404);
  response={status:'exited',exitCode:0,stdout:JSON.stringify({status:'completed',message:'Streamed actual answer'})};
  const ownTicket=chat.signJob({userId:user.id,sandboxId:'bx_private',handle:'own-agent'},'12345');
  const streamed=await route.GET(new Request('https://digishelf.test/api/digiself/chat?task='+ownTicket+'&stream=1'));
  assert.equal(streamed.headers.get('content-type'),'text/event-stream');
  assert.match(await streamed.text(),/event: update\ndata: .*Streamed actual answer/);
  const originalRead=chat.readChatJob;
  try {
    chat.readChatJob=async()=>({status:'working',activity:'Private arguments',args:{private:'secret'}});
    const projected=await route.GET(new Request('https://digishelf.test/api/digiself/chat?task='+ownTicket));
    assert.deepEqual(await projected.json(),{status:'working'});
    chat.readChatJob=async()=>({status:'completed',message:'Done',activity:'Searching listings',args:{private:'secret'}});
    const terminal=await route.GET(new Request('https://digishelf.test/api/digiself/chat?task='+ownTicket+'&stream=1'));
    assert.doesNotMatch(await terminal.text(),/activity|private|secret/);
  } finally { chat.readChatJob=originalRead; }
  response={exitCode:0,stdout:JSON.stringify({status:'cleared'})};
  const cleared=await clear(); assert.equal(cleared.status,200);
  assert.equal(cleared.headers.get('cache-control'),'private, no-store');
  assert.equal(eqValue,'own-user');
  assert.ok(calls.at(-1).url.endsWith('/sandboxes/bx_private/commands'));
  response={exitCode:0,stdout:JSON.stringify({status:'busy'})};
  assert.equal((await clear()).status,409);
});


test('clear history refuses an active turn and changes only the fixed history file', () => {
  const {execFileSync}=require('node:child_process');
  const runner=`
import fcntl, json, os, subprocess, sys, tempfile
from pathlib import Path
script = sys.stdin.read()
with tempfile.TemporaryDirectory() as home:
    root = Path(home)/".digishelf"; root.mkdir()
    history = root/"web-chat-history-v2.json"; history.write_text('[{"role":"user","text":"Private message"}]')
    receipt = root/"web-chat-receipts-v2"; receipt.mkdir(); (receipt/"job.json").write_text("keep receipt")
    (root/"SOUL.md").write_text("keep soul")
    env = dict(os.environ, HOME=home)
    lock = (root/"web-chat.lock").open("a")
    fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
    blocked = subprocess.run([sys.executable,"-c",script],env=env,capture_output=True,text=True,check=True)
    assert json.loads(blocked.stdout)["status"] == "busy"
    assert "Private message" in history.read_text()
    fcntl.flock(lock, fcntl.LOCK_UN)
    done = subprocess.run([sys.executable,"-c",script],env=env,capture_output=True,text=True,check=True)
    assert json.loads(done.stdout)["status"] == "cleared"
    assert json.loads(history.read_text()) == []
    assert history.stat().st_mode & 0o777 == 0o600
    assert (receipt/"job.json").read_text() == "keep receipt"
    assert (root/"SOUL.md").read_text() == "keep soul"
`;
  execFileSync('python3',['-c',runner],{input:chat.CLEAR_HISTORY_SCRIPT});
});
