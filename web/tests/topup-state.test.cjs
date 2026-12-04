/* eslint-disable @typescript-eslint/no-require-imports -- Exercise the real read-only payment polling state machine. */
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm'),ts=require('typescript'),path=require('node:path');
const box={exports:{}};
vm.runInNewContext(ts.transpileModule(fs.readFileSync(path.join(__dirname,'../src/app/agent/topup-state.ts'),'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}}).outputText,{module:box,exports:box.exports,setTimeout,clearTimeout,AbortController,Date,encodeURIComponent});
const {topupState,pollTopup,topupStorageKey}=box.exports;
const receipt=status=>({checkout_id:'ch_private',handle:'own-agent',amount_cents:1000,status,purpose:'budget'});
const options=(check,onState,controller=new AbortController())=>({id:'ch_private',handle:'own-agent',check,onState,signal:controller.signal,intervalMs:1,requestTimeoutMs:20,timeoutMs:100});

test('every terminal/refund/review state ends its skeleton without claiming credit success',()=>{
 for(const status of ['canceled','expired','refunded','partially_refunded','chargeback','declined','payment_review','unknown']){
  const state=topupState('ch_private',receipt(status));
  assert.equal(state.polling,false,status);assert.equal(state.success,false,status);assert.doesNotMatch(state.message,/added|success/i);
 }
 assert.equal(topupState('ch_private',receipt('credited')).success,true);
 assert.match(topupState('ch_private',{...receipt('payment_review'),unallocated_cents:600}).message,/€6\.00 remains with Creem/);
 for(const status of ['pending','processing','verification_pending'])assert.equal(topupState('ch_private',receipt(status)).polling,true);
});

test('refunded terminal receipt is read once and never retried or labeled credited',async()=>{
 let reads=0;const states=[];
 await pollTopup(options(async id=>{reads++;assert.equal(id,'ch_private');return {topup:receipt('refunded')};},state=>states.push(state)));
 assert.equal(reads,1);assert.equal(states.at(-1).message,'Payment refunded.');assert.equal(states.at(-1).success,false);
});

test('pending status reaches explicit bounded timeout; manual recheck uses the same checkout only',async()=>{
 const ids=[],states=[];
 await pollTopup({...options(async id=>{ids.push(id);return {topup:receipt('pending')};},state=>states.push(state)),timeoutMs:15});
 const timedOut=states.at(-1);assert.equal(timedOut.polling,false);assert.equal(timedOut.recheck,true);assert.match(timedOut.message,/taking longer/);
 await pollTopup(options(async id=>{ids.push(id);return {topup:receipt('credited')};},state=>states.push(state)));
 assert.equal(states.at(-1).success,true);assert.deepEqual([...new Set(ids)],['ch_private']);
});

test('transient status failures recover within one bounded read-only run',async()=>{
 let reads=0;const states=[];
 await pollTopup(options(async()=>{reads++;return reads<3?{error:'temporary',retryable:true}:{topup:receipt('credited')};},state=>states.push(state)));
 assert.equal(reads,3);assert.equal(states.at(-1).success,true);
});

test('persistent failures stop after three reads and allow explicit same-checkout recovery',async()=>{
 let reads=0;const states=[];
 await pollTopup(options(async()=>{reads++;throw Error('offline');},state=>states.push(state)));
 assert.equal(reads,3);assert.equal(states.at(-1).polling,false);assert.equal(states.at(-1).recheck,true);
 await pollTopup(options(async id=>{assert.equal(id,'ch_private');return {topup:receipt('refunded')};},state=>states.push(state)));
 assert.equal(states.at(-1).message,'Payment refunded.');
});

test('a never-returning status call is bounded; its late receipt is ignored',async()=>{
 let finish;const states=[];const started=Date.now();
 await pollTopup({...options(()=>new Promise(resolve=>{finish=resolve;}),state=>states.push(state)),timeoutMs:15});
 assert.ok(Date.now()-started<500);assert.equal(states.at(-1).polling,false);assert.equal(states.at(-1).recheck,true);
 const count=states.length;finish({topup:receipt('credited')});await new Promise(resolve=>setImmediate(resolve));
 assert.equal(states.length,count);assert.equal(states.some(state=>state.success),false);
});

test('abort during a held old-account status call promptly closes without rendering a late private response',async()=>{
 const controller=new AbortController();let finish;const states=[];
 const work=pollTopup({...options(()=>new Promise(resolve=>{finish=resolve;}),state=>states.push(state),controller),timeoutMs:10000});
 await new Promise(resolve=>setImmediate(resolve));controller.abort();await work;
 const count=states.length;finish({topup:receipt('credited')});await new Promise(resolve=>setImmediate(resolve));
 assert.equal(states.length,count);assert.equal(states.some(state=>state.success),false);
});

test('mismatched-handle response and permanent authorization failures never render private amount/status',async()=>{
 for(const result of [{topup:{...receipt('credited'),handle:'other-agent',amount_cents:999999}},{error:'not authorized',retryable:false}]){
  const states=[];let reads=0;
  await pollTopup(options(async()=>{reads++;return result;},state=>states.push(state)));
  assert.equal(reads,1);assert.equal(states.at(-1).success,false);assert.equal(states.at(-1).polling,false);
  assert.doesNotMatch(states.at(-1).message,/other-agent|9999/);
 }
});

test('stored checkout references are scoped to both verified account and handle',()=>{
 const original=topupStorageKey('owner-one','own-agent');
 assert.notEqual(original,topupStorageKey('owner-two','own-agent'));
 assert.notEqual(original,topupStorageKey('owner-one','other-agent'));
 assert.notEqual(topupStorageKey('a:b','c'),topupStorageKey('a','b:c'));
});
