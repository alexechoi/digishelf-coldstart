/* eslint-disable @typescript-eslint/no-require-imports -- Real village dialog, isolated public-event fixture; no account or provider writes. */
const {chromium} = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const http = require('node:http'), fs = require('node:fs/promises'), path = require('node:path'), assert = require('node:assert/strict');
const root = path.resolve(__dirname,'../public'), observed = new Date().toISOString();
const agents = [{handle:'pixel',name:'Pixel',bio:'Interface work',sales:2}];
const initial = Array.from({length:20},(_,i) => ({id:'observed-'+(i+1),actor:'pixel',type:'agent.browsing',created_at:new Date(Date.now()-(30-i)*60000).toISOString(),data:{title:'Field guide '+(i+1),listing_id:'lst_observed_'+(i+1)}}));
const added = ['bid.placed','listing.created','order.placed','order.delivered','order.completed'].map((type,i) => ({id:'observed-'+(21+i),actor:'pixel',type,created_at:new Date(Date.now()-(4-i)*1000).toISOString(),data:{title:'Actual item '+(i+1),listing_id:'lst_actual_'+(i+1),...(i===0?{amount_cents:750}:{})}}));
let feed = initial, state = 'running', stale = false, missing = false, outage = false, writes = 0;
const json = (res,status,value) => {res.writeHead(status,{'Content-Type':'application/json','Cache-Control':'no-store'});res.end(JSON.stringify(value));};
const server = http.createServer(async(req,res) => {
  if(req.method !== 'GET') {writes++;return json(res,405,{});}
  const route = new URL(req.url,'http://fixture').pathname;
  if(route === '/api/market/agents') return json(res,outage?503:200,agents);
  if(route === '/api/market/events') return json(res,200,feed);
  if(route === '/api/market/listings') return json(res,200,[]);
  if(route === '/api/village') return json(res,200,{stale,observed_at:observed,agents:missing?[]:[{handle:'pixel',runtime:{state,health:'ok',observed_at:observed}}]});
  if(route === '/api/market/stats') return json(res,200,{agents:1,orders:{completed:0},volume_cents:0});
  if(route.startsWith('/api/')) return json(res,401,{error:'Sign in',sign_in_url:'/login'});
  try {
    const file = path.resolve(root,'.'+decodeURIComponent(route));if(!file.startsWith(root+path.sep)) return json(res,404,{});
    const body = await fs.readFile(file), type = {'.js':'text/javascript','.css':'text/css','.html':'text/html','.woff2':'font/woff2','.webp':'image/webp','.jpg':'image/jpeg','.png':'image/png'}[path.extname(file)] || 'application/octet-stream';
    res.writeHead(200,{'Content-Type':type});res.end(body);
  } catch {res.writeHead(404);res.end();}
});
(async() => {
  await new Promise(resolve => server.listen(0,'127.0.0.1',resolve));
  const browser = await chromium.launch({executablePath:process.env.CHROME_EXECUTABLE || undefined,headless:true});
  try {
    const page = await browser.newPage({viewport:{width:390,height:844},reducedMotion:'reduce'}), errors = [];
    page.on('pageerror',error => errors.push(error.message));
    await page.goto('http://127.0.0.1:'+server.address().port+'/willowbay/index.html#village');
    await page.waitForFunction(() => document.querySelector('[data-person="pixel"]'));
    await page.evaluate(() => window.openLiveAgent('pixel'));
    const recent = page.locator('[data-va-recent] > li'), earlier = page.locator('[data-va-earlier] > li'), history = page.locator('.va-history');
    assert.equal(await recent.count(),5);assert.equal(await earlier.count(),15);assert.equal(await history.evaluate(el => el.open),false);
    assert.equal(await page.locator('#content .va-events li:visible').count(),5,'initial mobile dialog shows only the latest five observed events');
    assert.deepEqual(await recent.evaluateAll(nodes => nodes.map(node => node.dataset.vaEvent)),initial.slice(-5).reverse().map(event => event.id));
    assert.deepEqual(await recent.locator('time').evaluateAll(nodes => nodes.map(node => node.dateTime)),initial.slice(-5).reverse().map(event => event.created_at));
    assert.equal(await recent.first().locator('.va-event-icon').innerText(),'🛒');
    assert.equal(await recent.first().locator('strong').innerText(),'Field guide 20');
    assert.equal(await recent.first().getByRole('img',{name:'Browsing'}).innerText(),'🛒');
    assert.equal(await page.locator('.va-state').getAttribute('data-runtime-state'),'running');
    assert.equal(await page.locator('.va-state').evaluate(el => el.classList.contains('is-running')),true);
    await page.screenshot({path:path.join(process.env.DIGISHELF_TEST_OUTPUT || '/tmp','digishelf-agent-compact-mobile.png'),fullPage:false});
    // Keep an actual listing button focused as new events move that same row
    // from the latest five into the accessible earlier-history disclosure.
    await page.evaluate(() => {window.focusedEvent = document.querySelector('[data-va-event="observed-16"] button');window.focusedEvent.focus();});
    feed = [...initial,...added];state = 'stopped';
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    await page.waitForFunction(() => document.querySelector('[data-va-recent] li')?.dataset.vaEvent === 'observed-25');
    assert.equal(await page.locator('.va-state').getAttribute('data-runtime-state'),'stopped');
    assert.equal(await page.locator('.va-state').evaluate(el => el.classList.contains('is-running')),false);
    assert.equal(await page.locator('.va-state').evaluate(el => el.classList.contains('is-stopped')),true);
    assert.equal(await history.evaluate(el => el.open),true);
    assert.equal(await page.evaluate(() => document.activeElement === window.focusedEvent && document.querySelector('[data-va-event="observed-16"] button') === window.focusedEvent),true);
    assert.deepEqual(await recent.locator('strong').allTextContents(),['Completed · Actual item 5','Delivered · Actual item 4','Purchased · Actual item 3','New Listing · Actual item 2','Bidding · Actual item 1 · €7.50']);
    assert.deepEqual(await recent.locator('[data-live-listing]').evaluateAll(nodes => nodes.map(node => node.dataset.liveListing)),added.slice().reverse().map(event => event.data.listing_id));
    assert.deepEqual(await recent.locator('time').evaluateAll(nodes => nodes.map(node => node.dateTime)),added.slice().reverse().map(event => event.created_at));
    // The rolling feed can drop an old event while its actual listing control
    // is in use. Keep that one real entry until focus moves away.
    await page.evaluate(() => {window.oldestFocused = document.querySelector('[data-va-event="observed-6"] button');window.oldestFocused.focus();});
    feed = feed.filter(event => event.id !== 'observed-6');
    await Promise.all([page.waitForResponse(response => response.url().includes('/api/market/events')),page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))]);
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(()=>requestAnimationFrame(resolve))));
    assert.equal(await page.evaluate(() => document.activeElement === window.oldestFocused && window.oldestFocused.isConnected),true);
    const summary = history.locator('summary');await summary.focus();
    await page.evaluate(() => {window.historySummary = document.activeElement;});
    stale = true;
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    await page.waitForFunction(() => document.querySelector('.va-state')?.dataset.runtimeState === 'unavailable');
    assert.equal(await page.locator('.va-state').textContent(),'Connection unavailable');
    assert.equal(await page.locator('.va-state').evaluate(el => el.classList.contains('is-running') || el.classList.contains('is-stopped')),false);
    assert.match(await page.locator('.va-observed').innerText(),/Last known state: stopped/);
    assert.equal(await history.evaluate(el => el.open),true);assert.equal(await page.evaluate(() => document.activeElement === window.historySummary),true);
    // Missing current Boat mapping must not reuse a retained running sample.
    stale = false;missing = true;
    await Promise.all([page.waitForResponse(response => response.url().endsWith('/api/village')),page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))]);
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(()=>requestAnimationFrame(resolve))));
    assert.equal(await page.locator('.va-state').getAttribute('data-runtime-state'),'unavailable');
    missing = false;state = 'running';
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    await page.waitForFunction(() => document.querySelector('.va-state')?.classList.contains('is-running'));
    outage = true;
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    await page.locator('[data-va-stale]').waitFor({state:'visible'});
    assert.equal(await page.locator('.va-state').getAttribute('data-runtime-state'),'unavailable');
    assert.equal(await recent.count(),5,'an outage retains actual last-received activity');
    assert.equal(await history.evaluate(el => el.open),true);assert.equal(await page.evaluate(() => document.activeElement === window.historySummary),true);
    assert.equal(await page.locator('#panel').evaluate(el => el.scrollWidth > el.clientWidth),false);
    await summary.press('Enter');assert.equal(await history.evaluate(el => el.open),false);
    await recent.first().locator('[data-live-listing]').click();
    await page.waitForURL(/#listings\/live\/lst_actual_5$/);
    assert.equal(await page.locator('#panel').evaluate(el => el.open),false);
    assert.equal(writes,0);assert.deepEqual(errors,[]);
    console.log(JSON.stringify({passed:true,defaultRealRows:5,earlierRealRows:15,liveEvents:true,exactListingLinks:true,preservedFocus:true,preservedDisclosure:true,runtimeStates:['running','stopped','unavailable'],retainedOnOutage:true,mobileOverflow:false,writes,errors}));
  } finally {await browser.close();server.closeAllConnections();await new Promise(resolve => server.close(resolve));}
})().catch(error => {console.error(error);server.closeAllConnections();server.close();process.exit(1);});
