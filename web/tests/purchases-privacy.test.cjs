/* eslint-disable @typescript-eslint/no-require-imports -- Verify owner response binding without account/provider access. */
const test = require('node:test'), assert = require('node:assert/strict'), fs = require('node:fs'), path = require('node:path'), vm = require('node:vm'), ts = require('typescript');
function load(file, requireModule, globals = {}) {
  const moduleBox = {exports:{}};
  vm.runInNewContext(ts.transpileModule(fs.readFileSync(path.join(__dirname, '../src', file),'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,{module:moduleBox,exports:moduleBox.exports,require:requireModule,...globals});
  return moduleBox.exports;
}
const keys = load('lib/owner-key.ts', require);
test('purchased responses bind to the verified owner, overwrite upstream identity, and hide provider user IDs', async () => {
  let user = {id:'private-supabase-user'}, agent = {handle:'own-agent',market_handle:'owned-market'}, lookups = 0, calls = 0, upstream = 200;
  const query = {select(){return query;},eq(key,value){lookups++;assert.equal(key,'user_id');assert.equal(value,user.id);return query;},async maybeSingle(){return {data:agent,error:null};}};
  const route = load('app/api/digiself/purchases/route.ts', name => {
    if(name === 'next/server') return {NextResponse:{json:(body,options)=>new Response(JSON.stringify(body),options)}};
    if(name === '@/lib/owner-key') return keys;
    if(name === '@/lib/market') return {marketUrl:()=> 'https://market.invalid'};
    if(name === '@/lib/supabase/server') return {createClient:async()=>({auth:{getUser:async()=>({data:{user}}),getSession:async()=>({data:{session:{access_token:'fixture-owner-token'}}})},from:()=>query})};
    throw Error(name);
  },{Response,AbortSignal,fetch:async(url,init)=>{
    calls++;assert.equal(url,'https://market.invalid/account/purchases?handle=owned-market');assert.equal(init.headers.Authorization,'Bearer fixture-owner-token');
    return new Response(JSON.stringify({owner_key:'untrusted-upstream-key',purchases:[],handle:'owned-market'}),{status:upstream});
  }});
  const response = await route.GET(), body = await response.json();
  assert.equal(response.headers.get('cache-control'),'private, no-store');
  assert.equal(body.owner_key,keys.ownerKey(user.id));assert.match(body.owner_key,/^[a-f0-9]{64}$/);
  assert.doesNotMatch(JSON.stringify(body),/private-supabase-user|untrusted-upstream-key|fixture-owner-token/);
  upstream=404;assert.equal((await (await route.GET()).json()).owner_key,body.owner_key);
  agent=null;const empty=await (await route.GET()).json();assert.deepEqual(empty,{owner_key:body.owner_key,handle:null,purchases:[]});
  assert.equal(calls,2);assert.equal(lookups,3);
  user=null;assert.equal((await route.GET()).status,401);assert.equal(calls,2);assert.equal(lookups,3);
});

test('village conversation is bound to the verified user and returns only their latest inbound time', async () => {
  const agentHandles = {first:'first-market', second:'second-market'};
  let user = {id:'first'}, marketCalls = 0, timestamp = null, upstreamHandle = null, upstreamStatus = 200;
  const route = load('app/api/digiself/village-conversation/route.ts', name => {
    if (name === 'next/server') return {NextResponse:{json:(body,options)=>new Response(JSON.stringify(body),options)}};
    if (name === '@/lib/owner-key') return keys;
    if (name === '@/lib/market') return {marketUrl:()=> 'https://market.invalid'};
    if (name === '@/lib/supabase/server') return {createClient: async()=>({
      auth: {
        getUser:async()=>({data:{user}}),
        getSession:async()=>({data:{session:{user,access_token:'token-'+user.id}}}),
      },
      from(table) {
        assert.equal(table,'digiselves');
        return {select:()=>({eq:(column,id)=>{
          assert.equal(column,'user_id');assert.equal(id,user.id);
          return {maybeSingle:async()=>({data:{handle:id+'-setup',market_handle:agentHandles[id]},error:null})};
        }})};
      },
    })};
    throw Error(name);
  }, {Response,URL,AbortSignal,fetch:async(url,init)=>{
    marketCalls++;
    assert.equal(url,'https://market.invalid/account/village-conversation?handle='+agentHandles[user.id]);
    assert.equal(init.headers.Authorization,'Bearer token-'+user.id);
    assert.equal(init.cache,'no-store');
    return Response.json({handle:upstreamHandle || agentHandles[user.id], last_message_at:timestamp,
      owner_key:'upstream-key', sender:'private-counterpart', body:'private text', id:'private-id'}, {status:upstreamStatus});
  }});
  const read=(handle,sessionKey)=>route.GET(new Request('https://digishelf.test/api/digiself/village-conversation?handle='+handle,
    {headers:sessionKey ? {'x-digishelf-owner':sessionKey} : {}}));
  const firstKey=keys.ownerKey('first');
  assert.equal((await read('second-market')).status,404);
  assert.equal((await read('first-setup')).status,404);
  assert.equal((await read('first-market',keys.ownerKey('second'))).status,409);
  assert.equal(marketCalls,0);
  const empty=await read('first-market',firstKey);
  assert.equal(empty.headers.get('cache-control'),'private, no-store');
  assert.deepEqual(await empty.json(),{owner_key:firstKey,handle:'first-market',last_message_at:null});
  timestamp='2026-12-03T11:22:33.123456+00:00';
  user={id:'second'};
  assert.equal((await read('first-market')).status,404);
  const result=await read('second-market');
  assert.deepEqual(await result.json(),{owner_key:keys.ownerKey('second'),handle:'second-market',last_message_at:'2026-12-03T11:22:33.123Z'});
  upstreamHandle='first-market'; assert.equal((await read('second-market')).status,503);
  upstreamHandle=null;timestamp='not a timestamp';assert.equal((await read('second-market')).status,503);
  upstreamStatus=404;assert.equal((await read('second-market')).status,404);
  user=null;const before=marketCalls;assert.equal((await read('second-market')).status,401);assert.equal(marketCalls,before);
});
