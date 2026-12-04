/* eslint-disable @typescript-eslint/no-require-imports -- Verify the fixture's actual network boundary without launching a browser. */
const test=require('node:test'),assert=require('node:assert/strict');
const {chromium,isFixtureUrl,browserResource}=require('./browser-fixture.cjs');
test('browser fixtures accept only explicit local HTTP servers',()=>{
 for(const value of ['http://127.0.0.1:1234/api/digiself/bids','http://localhost:3001/','http://[::1]:4000/'])assert.equal(isFixtureUrl(value),true);
 for(const value of ['https://box-node-419fe69737d1bd53-3000.on.boat.dev','https://creem.io/checkouts','http://127.0.0.1.evil.invalid:1234','http://127.0.0.1:1234@evil.invalid:80','http://user:pass@127.0.0.1:1234','http://localhost/','file:///etc/passwd','javascript:alert(1)'])assert.equal(isFixtureUrl(value),false);
 assert.equal(browserResource('data:image/svg+xml,test'),true);assert.equal(browserResource('blob:http://127.0.0.1:1234/id'),true);assert.equal(browserResource('blob:https://creem.io/id'),false);
});

test('cache-enabled fixture rejects every nonlocal proxy before launching a browser',async()=>{
 for(const value of ['https://external.test','http://external.test:8080','http://user:pass@127.0.0.1:8080'])
  await assert.rejects(chromium.launch({fixtureCacheProxy:value}),/local HTTP deny proxy/);
});
