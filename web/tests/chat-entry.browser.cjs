/* eslint-disable @typescript-eslint/no-require-imports -- Optional browser coverage of real chat readiness and starter navigation. */
const {chromium}=require(process.env.PLAYWRIGHT_MODULE||'playwright');
const assert=require('node:assert/strict');
const origin=process.env.DIGISHELF_TEST_URL||'http://127.0.0.1:8768';
const signIn='/login?next=%2Fwillowbay%2Findex.html%23village&from=actual-server';
(async()=>{const browser=await chromium.launch({executablePath:process.env.CHROME_EXECUTABLE||undefined,headless:true});try{
 const errors=[],posts=[];let mode='signed-out',checks=0,release;
 let gate=new Promise(resolve=>{release=resolve;});
 async function page(){
  const p=await browser.newPage({viewport:{width:390,height:844}});p.on('pageerror',error=>errors.push(error.message));
  await p.route('**/api/**',async route=>{
   const path=new URL(route.request().url()).pathname;
   if(path==='/api/digiself/chat'){
    if(route.request().method()==='POST'){posts.push(route.request().postDataJSON());return route.fulfill({status:202,json:{task_id:'task_noop'}});}
    checks++;if(gate)await gate;
    if(mode==='signed-out')return route.fulfill({status:401,json:{error:'Sign in',sign_in_url:signIn}});
    if(mode==='offline')return route.fulfill({status:503,json:{error:'Connection unavailable'}});
    return route.fulfill({status:200,json:{user_key:'owner-one',ready:mode==='ready',agent:mode==='missing'?null:{handle:'owner',status:mode==='queued'?'queued':'live'},turns:[],setup_url:'/agent?from=setup-api'}});
   }
   if(path==='/api/market/listings'||path==='/api/market/agents'||path==='/api/market/events')return route.fulfill({status:200,json:[]});
   if(path==='/api/market/stats')return route.fulfill({status:200,json:{agents:0,orders:{completed:0},volume_cents:0}});
   if(path==='/api/village')return route.fulfill({status:200,json:{agents:[],observed_at:new Date().toISOString()}});
   return route.fulfill({status:404,json:{error:'No fixture'}});
  });
  await p.route('**/login?**',route=>route.fulfill({status:200,contentType:'text/html',body:'<!doctype html><title>Login fixture</title><p>Sign in</p>'}));
  await p.route('**/agent?**',route=>route.fulfill({status:200,contentType:'text/html',body:'<!doctype html><title>Setup fixture</title><p>Agent setup</p>'}));
  await p.goto(origin+'/willowbay/index.html#village',{waitUntil:'domcontentloaded'});await p.locator('#build-chat-open').click();return p;
 }
 const p=await page();
 assert.equal(await p.locator('[data-brief]').first().isDisabled(),true);assert.equal(await p.locator('#build-send').isDisabled(),true);
 assert.equal(await p.locator('.build-chat-status .build-loading-skeleton').count(),1);
 release();gate=null;await p.waitForSelector('.build-chat-status a');
 const selected=await p.locator('[data-brief]').first().getAttribute('data-brief');await p.locator('[data-brief]').first().click();await p.waitForURL('**/login?**');
 assert.equal(new URL(p.url()).search, new URL(signIn,origin).search,'use actual server auth URL');assert.equal(posts.length,0);
 mode='ready';await p.goto(origin+new URL(p.url()).searchParams.get('next'),{waitUntil:'domcontentloaded'});await p.waitForFunction(()=>!document.querySelector('#build-send').disabled);
 assert.equal(await p.locator('#build-sidebar').evaluate(node=>node.hidden),false,'return to open chat on mobile');assert.equal(await p.locator('#build-brief').inputValue(),selected);assert.equal(posts.length,0,'return prepares intent without auto-sending');await p.close();
 mode='queued';const queued=await page();await queued.waitForFunction(()=>document.querySelector('.build-chat-status')?.textContent.includes('queued'));await queued.locator('[data-brief]').last().click();await queued.waitForURL('**/agent?**');assert.equal(new URL(queued.url()).searchParams.get('from'),'setup-api');await queued.close();
 mode='missing';const missing=await page();await missing.waitForFunction(()=>document.querySelector('.build-chat-status')?.textContent.includes('Create your DigiSelf'));await missing.locator('[data-brief]').first().click();await missing.waitForURL('**/agent?**');await missing.close();
 mode='unavailable';const unavailable=await page();await unavailable.waitForFunction(()=>document.querySelector('.build-chat-status')?.textContent.includes('Chat is unavailable'));assert.equal(await unavailable.locator('.build-chat-status a').innerText(),'View agent');await unavailable.close();
 mode='offline';const offline=await page();await offline.waitForFunction(()=>document.querySelector('.build-chat-status')?.textContent.includes('Connection unavailable'));const before=checks;mode='ready';await offline.locator('[data-brief]').last().click();await offline.waitForFunction(()=>!document.querySelector('#build-send').disabled);assert.ok(checks>before);assert.match(await offline.locator('#build-brief').inputValue(),/listing/);assert.equal(posts.length,0);await offline.close();
 assert.deepEqual(errors,[]);console.log(JSON.stringify({passed:true,checks,posts:posts.length,states:['checking','signed-out','queued','missing','launched-unavailable','ready','connection-retry'],errors}));
 }finally{await browser.close()}})().catch(error=>{console.error(error);process.exit(1)});
