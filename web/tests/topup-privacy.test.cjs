/* eslint-disable @typescript-eslint/no-require-imports -- Exercise private server calls with isolated authentication. */
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm'),ts=require('typescript'),path=require('node:path');
function compile(file,scope){
 const box={exports:{}};
 vm.runInNewContext(ts.transpileModule(fs.readFileSync(path.join(__dirname,file),'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,{module:box,exports:box.exports,...scope});
 return box.exports;
}
test('market helper sends owner session only to the authenticated payment endpoint',async()=>{
 const calls=[];
 const market=compile('../src/lib/market.ts',{AbortSignal,process:{env:{API_URL:'http://market.internal'}},require(name){if(name==='server-only')return {};throw Error(name);},fetch:async(url,init)=>{calls.push({url,init});return {ok:true,json:async()=>({checkout_id:'ch_private',status:'credited'})};}});
 assert.throws(()=>market.getTopup('ch_private',''),/Sign in/);
 assert.equal(calls.length,0);
 const result=await market.getTopup('ch_private','owner-session');
 assert.equal(result.status,'credited');assert.equal(calls[0].url,'http://market.internal/account/payments/ch_private');
 assert.equal(calls[0].init.headers.Authorization,'Bearer owner-session');assert.equal(calls[0].init.cache,'no-store');
 assert.ok(!calls[0].url.includes('owner-session'));
});
function actionFixture(){
 let user=null,agent=null,session=null,eq=null,result={handle:'own-agent',checkout_id:'ch_private1',status:'credited',amount_cents:1000,balance_cents:1000};
 const calls=[];const query={select(){return query;},eq(key,value){eq=[key,value];return query;},async maybeSingle(){return {data:agent};}};
 const actions=compile('../src/app/agent/topup-actions.ts',{Headers,require(name){
  if(name==='next/headers')return {headers:async()=>new Headers()};
  if(name==='@/lib/origin')return {publicOrigin:()=> 'https://digishelf.test'};
  if(name==='./topup-amounts')return {TOPUP_AMOUNTS_EUR:[5,10,25,50,100],isCustomTopup:amount=>Number.isSafeInteger(amount)&&amount>=25&&amount<=500};
  if(name==='@/lib/supabase/server')return {createClient:async()=>({auth:{getUser:async()=>({data:{user}}),getSession:async()=>({data:{session}})},from(table){assert.equal(table,'digiselves');return query;}})};
  if(name==='@/lib/market')return {MarketRequestError:class extends Error {},getTopup:async(...args)=>{calls.push(args);return result;},createAccountTopup:async(...args)=>{calls.push(args);return {checkout_id:'ch_new',checkout_url:'https://creem.io/test/checkout/ch_new'};}};
  throw Error(name);
 }});
 return {actions,calls,get eq(){return eq;},signIn(){user={id:'owner-one'};session={access_token:'owner-session'};agent={handle:'own-agent',market_handle:'own-agent',status:'live'};},clearSession(){session=null;},wrongHandle(){result={...result,handle:'other-agent'};}};
}
test('topup status action authenticates before reading money or forwarding a session',async()=>{
 const f=actionFixture();assert.ok((await f.actions.checkTopup('ch_private1','owner-one','own-agent')).error);assert.equal(f.calls.length,0);
 f.signIn();f.clearSession();assert.ok((await f.actions.checkTopup('ch_private1','owner-one','own-agent')).error);assert.equal(f.calls.length,0);
});
test('topup status derives own handle and forwards verified owner token for both reference forms',async()=>{
 const f=actionFixture();f.signIn();
 assert.equal((await f.actions.checkTopup('ch_private1','owner-one','own-agent')).topup.status,'credited');
 assert.deepEqual(f.eq,['user_id','owner-one']);assert.deepEqual(f.calls[0],['ch_private1','owner-session']);
 assert.equal((await f.actions.checkTopup('pay_request1','owner-one','own-agent')).topup.status,'credited');
 f.wrongHandle();const refused=await f.actions.checkTopup('ch_private1','owner-one','own-agent');assert.equal(refused.error,'Unknown checkout.');assert.equal(refused.topup,undefined);
});
test('funding creation stays limited to the server-derived live agent and allowed amounts',async()=>{
 const f=actionFixture();f.signIn();assert.ok((await f.actions.startTopup(501,'owner-one','own-agent','request-123')).error);assert.equal(f.calls.length,0);
 assert.equal((await f.actions.startTopup(10,'owner-one','own-agent','request-123')).checkoutId,'ch_new');
 assert.deepEqual(f.calls[0],['own-agent',1000,'request-123','owner-session']);
});

test('account changes are rejected before creating or reading any checkout',async()=>{
 const f=actionFixture();f.signIn();
 assert.ok((await f.actions.checkTopup('ch_private1','old-owner','own-agent')).error);
 assert.ok((await f.actions.checkTopup('ch_private1','owner-one','old-handle')).error);
 assert.ok((await f.actions.startTopup(10,'old-owner','own-agent','request-123')).error);
 assert.ok((await f.actions.startTopup(10,'owner-one','old-handle','request-123')).error);
 assert.equal(f.calls.length,0);
});
test('public creation helper accepts an approval without inventing receipt status',async()=>{
 const market=compile('../src/lib/market.ts',{AbortSignal,process:{env:{}},require(name){if(name==='server-only')return {};throw Error(name);},fetch:async()=>({ok:true,json:async()=>({checkout_id:'ch_private',checkout_url:'https://creem.io/test/checkout/ch_private',amount_cents:1000})})});
 const approval=await market.createTopup('own-agent',1000,'https://digishelf.test/agent');
 assert.equal(approval.checkout_id,'ch_private');assert.equal(approval.status,undefined);assert.equal(approval.transaction_id,undefined);
});
