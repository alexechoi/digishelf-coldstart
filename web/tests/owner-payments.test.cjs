/* eslint-disable @typescript-eslint/no-require-imports -- Exercise the server relay with isolated auth and transport. */
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm'),ts=require('typescript'),path=require('node:path');
function fixture(){
 let user=null,agent=null,eq=null;const calls=[];const box={exports:{}};
 const query={select(){return query;},eq(key,value){eq=[key,value];return query;},async maybeSingle(){return {data:agent};}};
 vm.runInNewContext(ts.transpileModule(fs.readFileSync(path.join(__dirname,'../src/app/api/digiself/payments/route.ts'),'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,{
 module:box,exports:box.exports,Buffer,URL,AbortSignal,TextDecoder,Response,Request,
 require(name){
 if(name==='next/server')return {NextResponse:{json:(data,options)=>new Response(JSON.stringify(data),options)}};
 if(name==='@/lib/supabase/server')return {createClient:async()=>({auth:{getUser:async()=>({data:{user}}),getSession:async()=>({data:{session:{access_token:'owner-session'}}})},from:()=>query})};
 if(name==='@/lib/market')return {marketUrl:()=> 'http://market.internal'};
 if(name==='@/lib/origin')return {publicOrigin:()=> 'https://digishelf.test'};
 throw Error(name);
 },
 fetch:async(url,init)=>{calls.push({url,init});return new Response(JSON.stringify({enabled:false,authorizations:[],payments:[]}),{status:200});}
 });
 return {route:box.exports,calls,signIn(id='owner-one',handle='own-agent'){user={id};agent={handle,market_handle:handle,status:'live'};},get eq(){return eq;}};
}
const scopeHeaders=(account='owner-one',handle='own-agent')=>({'X-DigiShelf-Account':account,'X-DigiShelf-Handle':handle});
const get=(account,handle)=>new Request('https://digishelf.test/api/digiself/payments',{headers:scopeHeaders(account,handle)});
const post=(body,origin='https://digishelf.test',scope=scopeHeaders())=>new Request('https://digishelf.test/api/digiself/payments',{method:'POST',headers:{origin,'content-type':'application/json',...scope},body:JSON.stringify(body)});
test('owner payment relay rejects CSRF and signed-out calls without touching provider',async()=>{
 const f=fixture();assert.equal((await f.route.GET(get())).status,401);assert.equal((await f.route.POST(post({action:'setup'},'https://evil.test'))).status,403);assert.equal(f.calls.length,0);
});
test('owner handle is server-derived; caller cannot enroll or authorize another agent',async()=>{
 const f=fixture();f.signIn();const response=await f.route.POST(post({action:'authorize',handle:'other-agent',setup_checkout_id:'ch_own',max_charge_cents:500,total_limit_cents:2000,expires_in_hours:24,accept_tax:true}));
 assert.equal(response.status,200);assert.deepEqual(f.eq,['user_id','owner-one']);
 const call=f.calls.at(-1),body=JSON.parse(call.init.body);assert.equal(body.handle,'own-agent');assert.equal(call.init.headers.Authorization,'Bearer owner-session');assert.equal(response.headers.get('cache-control'),'private, no-store');
});
test('malformed and oversized payment bodies are rejected with no provider mutation',async()=>{
 const f=fixture();f.signIn();for(const body of [null,[],{action:'unknown'}])assert.equal((await f.route.POST(post(body))).status,400);
 assert.equal((await f.route.POST(post({action:'setup',padding:'x'.repeat(9000)}))).status,413);assert.equal(f.calls.length,0);
});

test('payment GET and all actions bind the initiating UI to current verified owner and handle',async()=>{
 const f=fixture();f.signIn('owner-new','new-agent');
 for(const [account,handle] of [['owner-one','own-agent'],['owner-new','old-agent'],['owner-old','new-agent']]){
  assert.equal((await f.route.GET(get(account,handle))).status,409);
  for(const action of ['setup','authorize','revoke']){
   const response=await f.route.POST(post({action,authorization_id:'auth_old'},undefined,scopeHeaders(account,handle)));
   assert.equal(response.status,409);assert.match((await response.json()).error,/account changed/);
  }
 }
 assert.equal(f.calls.length,0,'stale UI never touches the provider-facing API');
 const current=await f.route.GET(get('owner-new','new-agent'));
 assert.equal(current.status,200);assert.equal(f.calls.length,1);
 assert.equal(f.calls[0].url,'http://market.internal/account/payment-settings?handle=new-agent');
});
test('missing owner assertions fail closed instead of silently adopting a new login',async()=>{
 const f=fixture();f.signIn();
 assert.equal((await f.route.GET(new Request('https://digishelf.test/api/digiself/payments'))).status,409);
 assert.equal((await f.route.POST(post({action:'setup'},undefined,{}))).status,409);
 assert.equal(f.calls.length,0);
});
