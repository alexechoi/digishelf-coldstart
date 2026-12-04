/* eslint-disable @typescript-eslint/no-require-imports -- Verify build-time hashes/origin and the fixed API asset contract. */
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm'),crypto=require('node:crypto');
const source=fs.readFileSync(path.join(__dirname,'../scripts/build-village-art.mjs'),'utf8');
const names=vm.runInNewContext(source.match(/export const names = (\[[\s\S]*?\]);/)[1]);
const publicOrigin=vm.runInNewContext('('+source.match(/export function publicOrigin[\s\S]*?\n}/)[0].replace('export ','')+')',{URL});
test('manifest accepts only a credential-free public API origin and loopback development',()=>{
 for(const value of ['https://api.example.test','https://api.example.test/','http://127.0.0.1:8000'])assert.ok(publicOrigin(value));
 for(const value of [undefined,'','https://secret@api.example.test','https://api.example.test/private','https://api.example.test?token=secret','https://api.example.test#secret','http://external.test','file:///private',' https://api.example.test'])assert.equal(publicOrigin(value),null,String(value));
});
test('web, API, and deployment allow the same 20 bundled images',()=>{
 const api=fs.readFileSync(path.join(__dirname,'../../api/src/api/village_art.py'),'utf8');
 const apiNames=[...api.match(/NAMES = \(([\s\S]*?)\n\)/)[1].matchAll(/'([^']+)'/g)].map(match=>match[1]);
 assert.deepEqual([...names].sort(),apiNames.sort());assert.equal(names.length,20);
 const docker=fs.readFileSync(path.join(__dirname,'../../api/Dockerfile.dockerignore'),'utf8');
 const packagedNames=[...docker.matchAll(/^!web\/public\/willowbay\/assets\/(.+\.webp)$/gm)].map(match=>match[1]);
 assert.deepEqual([...names].sort(),packagedNames.sort());
 for(const name of names){assert.match(name,/^[a-z0-9-]+\.webp$/);assert.match(crypto.createHash('sha256').update(fs.readFileSync(path.join(__dirname,'../public/willowbay/assets',name))).digest('hex'),/^[a-f0-9]{64}$/);}
});
test('early head manifest precedes CSS and the former local-map preload is absent',()=>{
 const html=fs.readFileSync(path.join(__dirname,'../public/willowbay/index.html'),'utf8');
 assert.ok(html.indexOf('village-art.bundle.js')<html.indexOf('style.css'));
 assert.doesNotMatch(html,/<link[^>]+preload[^>]+christmas-market/);
});
