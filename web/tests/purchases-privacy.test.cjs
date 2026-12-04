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
