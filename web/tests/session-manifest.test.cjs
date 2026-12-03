/* eslint-disable @typescript-eslint/no-require-imports -- Exercise server parsing with synthetic archives and no storage credentials. */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const { Readable } = require('node:stream');
const { gzipSync, createGunzip } = require('node:zlib');
const ts = require('typescript');
const box = {exports:{}};
vm.runInNewContext(ts.transpileModule(fs.readFileSync(path.join(__dirname,'../src/lib/session-manifest.ts'),'utf8'), {
  compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022}
}).outputText, {module:box,exports:box.exports,Buffer,setTimeout,clearTimeout,Date,
  require(name){return name==='server-only'?{}:require(name);}});
const {filesFromArchive,scanArchiveHeaders,ARCHIVE_LIMITS}=box.exports;

function header(name,size,type='0'){
  const h=Buffer.alloc(512);h.write(name.slice(0,100),0,100);
  h.write('0000644\0',100);h.write('0000000\0',108);h.write('0000000\0',116);
  h.write(size.toString(8).padStart(11,'0')+'\0',124);h.write('00000000001\0',136);
  h.fill(32,148,156);h.write(type,156);h.write('ustar\0',257);h.write('00',263);
  const sum=h.reduce((n,b)=>n+b,0);h.write(sum.toString(8).padStart(6,'0')+'\0 ',148);
  return h;
}
function entry(name,body,type='0'){
  body=Buffer.from(body);return Buffer.concat([header(name,body.length,type),body,Buffer.alloc((512-body.length%512)%512)]);
}
function archive(...entries){return gzipSync(Buffer.concat([...entries,Buffer.alloc(1024)]));}
function admin(blob){return {storage:{from(){return {async download(){return {data:new Blob([blob]),error:null};}};}}};}
function scan(blob,limits){return scanArchiveHeaders(Readable.from([blob]).pipe(createGunzip()),limits);}
function pax(key,value){
  const record=Buffer.from(`${key}=${value}\n`);let size=record.length+3;
  while(Buffer.byteLength(String(size))+1+record.length!==size)size=Buffer.byteLength(String(size))+1+record.length;
  return Buffer.concat([Buffer.from(`${size} `),record]);
}

test('normal tar headers skip transcript bodies and preserve GNU/PAX legacy names',async()=>{
  const long='project/'+('nested-'.repeat(20))+'session.jsonl';
  const payload=archive(entry('old.jsonl','private synthetic transcript'),
    entry('././@LongLink',long+'\0','L'),entry('short.jsonl','other body'),
    entry('PaxHeader',pax('path','unicode/café.jsonl'),'x'),entry('placeholder','pax body'),
    entry('._metadata.jsonl','not a transcript'));
  const rows=await filesFromArchive(admin(payload),'owner/upload.tar.gz');
  assert.deepEqual(Array.from(rows,r=>r.path),['old.jsonl',long,'unicode/café.jsonl']);
  assert.equal(rows[0].bytes,28);assert.ok(rows.every(r=>!('content' in r)));
});

for(const type of ['x','g','L','K'])test(`compressible oversized ${type} metadata is rejected`,async()=>{
  const payload=archive(entry('metadata',Buffer.alloc(ARCHIVE_LIMITS.maxMetadataBytes+1,120),type));
  assert.ok(payload.length<2048);
  await assert.rejects(filesFromArchive(admin(payload),'owner/upload.tar.gz'),/metadata/);
});

test('ignored non-JSONL bodies still consume the bounded expansion budget',async()=>{
  const payload=archive(...Array.from({length:3},(_,i)=>entry(`ignored-${i}.bin`,Buffer.alloc(32000))));
  assert.ok(payload.length<1024);
  const expanded=Readable.from([payload]).pipe(createGunzip());
  await assert.rejects(scanArchiveHeaders(expanded,{maxExpandedBytes:64*1024}),/expanded byte/);
  assert.equal(expanded.destroyed,true);
});

test('huge declared entry is rejected without collecting or reading its payload',async()=>{
  const payload=gzipSync(Buffer.concat([header('ignored.bin',ARCHIVE_LIMITS.maxExpandedBytes+1),Buffer.alloc(1024)]));
  await assert.rejects(scan(payload),/entry exceeds/);
});

test('entry count is bounded even when none of the entries is a session',async()=>{
  const payload=archive(...Array.from({length:5},(_,i)=>entry(`ignored-${i}`,'','5')));
  await assert.rejects(scan(payload,{maxEntries:3}),/too many entries/);
});

test('truncated payload and invalid numeric header fail clearly',async()=>{
  const payload=gzipSync(Buffer.concat([header('broken.jsonl',2048),Buffer.from('short')]));
  await assert.rejects(scan(payload),/truncated/);
  const bad=header('bad.jsonl',0);bad.write('not-a-size\0',124);
  await assert.rejects(scan(gzipSync(Buffer.concat([bad,Buffer.alloc(1024)]))),/numeric field/);
});

test('idle or stalled parser stream is destroyed when the deadline expires',async()=>{
  const stream=new Readable({read(){}});
  await assert.rejects(scanArchiveHeaders(stream,{maxMilliseconds:10}),/time limit/);
  assert.equal(stream.destroyed,true);
});


test('corrupt gzip trailer is rejected even after valid tar end markers',async()=>{
  const payload=Buffer.from(archive(entry('s.jsonl','{}\n')));payload[payload.length-8]^=1;
  await assert.rejects(filesFromArchive(admin(payload),'owner/upload.tar.gz'));
});
