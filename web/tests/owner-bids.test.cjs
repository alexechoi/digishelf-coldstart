/* eslint-disable @typescript-eslint/no-require-imports -- Exercise the bid relay with isolated auth and HTTP transport. */
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm'),ts=require('typescript'),path=require('node:path');
const intent={listing_id:'lst_abc123',amount_cents:650,auction_round:4,request_id:'11111111-1111-4111-8111-111111111111'};
function fixture(){
 let user=null,agent=null,eq=null,error=null,transportError=false;const calls=[],box={exports:{}};
 const query={select(){return query;},eq(key,value){eq=[key,value];return query;},async maybeSingle(){return {data:agent,error};}};
 vm.runInNewContext(ts.transpileModule(fs.readFileSync(path.join(__dirname,'../src/app/api/digiself/bids/route.ts'),'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,{
 module:box,exports:box.exports,Buffer,URL,AbortSignal,Response,Request,
 require(name){
 if(name==='next/server')return {NextResponse:{json:(data,options)=>new Response(JSON.stringify(data),options)}};
 if(name==='@/lib/supabase/server')return {createClient:async()=>({auth:{getUser:async()=>({data:{user}}),getSession:async()=>({data:{session:{access_token:'verified-owner-session'}}})},from:()=>query})};
 if(name==='@/lib/market')return {marketUrl:()=> 'http://market.internal'};
 if(name==='@/lib/origin')return {publicOrigin:()=> 'https://digishelf.test'};
 throw Error(name);
 },
 fetch:async(url,init)=>{calls.push({url,init});if(transportError)throw Error('response lost');return new Response(JSON.stringify({handle:'owned-market-agent',balance_cents:9000,bid:{bid_id:'bid_actual',amount_cents:650}}),{status:200});}
 });
 return {route:box.exports,calls,signIn(status='live'){user={id:'owner-one'};agent={handle:'own-agent',market_handle:'owned-market-agent',status};},failRead(){error={message:'offline'};},loseResponse(){transportError=true;},get eq(){return eq;}};
}
const post=(body,origin='https://digishelf.test')=>new Request('https://digishelf.test/api/digiself/bids',{method:'POST',headers:{origin,'content-type':'application/json','x-digishelf-user':'owner-one'},body:JSON.stringify(body)});
test('bid relay requires CSRF and a verified live owner agent',async()=>{
 const f=fixture();assert.equal((await f.route.GET()).status,401);assert.equal((await f.route.POST(post(intent))).status,401);
 assert.equal((await f.route.POST(post(intent,'https://evil.test'))).status,403);assert.equal(f.calls.length,0);
 f.signIn('queued');const setup=await f.route.POST(post(intent));assert.equal(setup.status,409);assert.equal((await setup.json()).setup_url,'/agent');assert.equal(f.calls.length,0);
});
test('exact bid amount round and UUID use only the server-derived handle',async()=>{
 const f=fixture();f.signIn();const result=await f.route.POST(post(intent));assert.equal(result.status,200);assert.deepEqual(f.eq,['user_id','owner-one']);
 const call=f.calls.at(-1),body=JSON.parse(call.init.body);assert.deepEqual(body,{...intent,handle:'owned-market-agent'});assert.equal(call.init.headers.Authorization,'Bearer verified-owner-session');
 assert.equal(result.headers.get('cache-control'),'private, no-store');assert.equal((await result.json()).user_key,'owner-one');
 await f.route.GET();assert.equal(f.calls.at(-1).url,'http://market.internal/account/bid-settings?handle=owned-market-agent');
});
test('invalid bodies are 400 and bounded in bytes without any bid mutation',async()=>{
 const f=fixture();f.signIn();for(const body of [null,[],{...intent,handle:'somebody-else'},{...intent,amount_cents:true},{...intent,amount_cents:6.5},{...intent,auction_round:0},{...intent,request_id:'../path'}])assert.equal((await f.route.POST(post(body))).status,400);
 assert.equal((await f.route.POST(post({...intent,padding:'€'.repeat(2000)}))).status,413);assert.equal(f.calls.length,0);
 f.failRead();assert.equal((await f.route.GET()).status,503);assert.equal(f.calls.length,0);
});
test('uncertain transport failure keeps the same bid UUID and amount',async()=>{
 const f=fixture();f.signIn();f.loseResponse();assert.equal((await f.route.POST(post(intent))).status,503);assert.equal((await f.route.POST(post(intent))).status,503);
 assert.equal(f.calls.length,2);assert.equal(f.calls[0].init.body,f.calls[1].init.body);assert.equal(JSON.parse(f.calls[1].init.body).request_id,intent.request_id);
});
test('an intent from a previous signed-in owner cannot run on another account',async()=>{
 const f=fixture();f.signIn();const request=post(intent);request.headers.set('x-digishelf-user','previous-owner');assert.equal((await f.route.POST(request)).status,403);assert.equal(f.calls.length,0);
});
