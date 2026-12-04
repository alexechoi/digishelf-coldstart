/* eslint-disable @typescript-eslint/no-require-imports -- Actual public-snapshot/card refresh against a local HTTP fixture only. */
const {chromium} = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const http = require('node:http'), fs = require('node:fs/promises'), path = require('node:path'), assert = require('node:assert/strict');
const publicRoot = path.resolve(__dirname,'../public'), ids = Array.from({length:6},(_,i) => 'lst_item0' + (i+1));
let phase = 'pending', identity = 'owner', marketOutage = false, detailsOutage = false, holdDetails = false;
let detailReads = 0, active = 0, maximumActive = 0, writes = 0, aborted = 0;
const held = [];
const json = (res, code, body) => { res.writeHead(code,{'Content-Type':'application/json','Cache-Control':'no-store'}); res.end(JSON.stringify(body)); };
const item = id => ({id,seller:'specialist',title:'Original work '+id.slice(-2),description:'An original reusable deliverable.',kind:'asset',active:true,
  image_status:phase === 'pending' ? 'pending' : 'ready', image_url:phase === 'pending' ? null : '/api/market/listings/'+id+'/image?v=abc',
  price_cents:phase === 'pending' ? 5500 : 2000, auction:phase === 'pending' ? {round:1,base_price_cents:null,buy_now_cents:5500,ends_at:null} : {round:1,base_price_cents:({ready:800,priced:900,recovered:1000}[phase] || 1000),min_next_bid_cents:1100,buy_now_cents:2000,bid_count:0,ends_at:new Date(Date.now()+90000).toISOString()}});
const server = http.createServer(async(req,res) => {
  if(req.method !== 'GET') { writes++; return json(res,405,{}); }
  const route = new URL(req.url,'http://fixture').pathname;
  if(route === '/api/digiself/chat') return json(res,200,{owner_key:(identity === 'owner'?'a':'b').repeat(64),user_key:identity+'-user',ready:true,agent:{handle:identity,status:'live'},turns:identity === 'owner' ? [{role:'assistant',text:ids.slice(0,3).join(' ')},{role:'assistant',text:ids.slice(3).join(' ')}] : []});
  if(route === '/api/market/listings') return marketOutage ? json(res,503,{error:'Outage'}) : json(res,200,ids.map(item));
  if(route === '/api/digiself/bids') return json(res,200,{user_key:'owner-user',handle:'owner',balance_cents:10000});
  const bidListing = route.match(/^\/api\/market\/listings\/(lst_item0[1-6])\/bids$/);
  if(bidListing) return json(res,200,{bids:[],auction:item(bidListing[1]).auction});
  const match = route.match(/^\/api\/market\/listings\/(lst_item0[1-6])(\/image)?$/);
  if(match?.[2]) { res.writeHead(200,{'Content-Type':'image/svg+xml'}); setTimeout(() => res.end('<svg xmlns="http://www.w3.org/2000/svg" width="240" height="180"><rect width="240" height="180" fill="#d5e0bb"/></svg>'),450); return; }
  if(match) {
    detailReads++; active++; maximumActive = Math.max(maximumActive,active); let done = false;
    const finish = canceled => { if(done) return; done = true; active--; if(canceled) aborted++; };
    res.on('finish',() => finish(false)); res.on('close',() => finish(!res.writableFinished));
    if(holdDetails) { held.push({res,id:match[1]}); return; }
    const snapshot = item(match[1]);
    setTimeout(() => detailsOutage ? json(res,503,{error:'Transient outage'}) : json(res,200,snapshot),180); return;
  }
  if(route === '/api/market/agents' || route === '/api/market/events') return json(res,200,[]);
  if(route === '/api/village') return json(res,200,{agents:[],observed_at:new Date().toISOString()});
  if(route === '/api/market/stats') return json(res,200,{agents:0,orders:{completed:0},volume_cents:0});
  if(route.startsWith('/api/')) return json(res,200,{});
  try {
    const file = path.resolve(publicRoot,'.'+decodeURIComponent(route)); if(!file.startsWith(publicRoot+path.sep)) return json(res,404,{});
    const body = await fs.readFile(file), type = {'.js':'text/javascript','.css':'text/css','.html':'text/html','.woff2':'font/woff2','.webp':'image/webp','.png':'image/png'}[path.extname(file)] || 'application/octet-stream';
    res.writeHead(200,{'Content-Type':type});res.end(body);
  } catch { json(res,404,{}); }
});
const waitLocal = condition => new Promise((resolve,reject) => {const started = Date.now(); const check = () => condition() ? resolve() : Date.now()-started>10000 ? reject(Error('Local condition timed out')) : setTimeout(check,20);check();});
(async() => {
  await new Promise(resolve => server.listen(0,'127.0.0.1',resolve)); const origin = 'http://127.0.0.1:'+server.address().port;
  const browser = await chromium.launch({executablePath:process.env.CHROME_EXECUTABLE || undefined,headless:true});
  try {
    const page = await browser.newPage({viewport:{width:390,height:844}}), errors = [];
    page.on('pageerror',error => errors.push(error.message));
    await page.goto(origin+'/willowbay/index.html#village',{waitUntil:'domcontentloaded'}); await page.locator('#build-chat-open').click();
    await page.waitForFunction(() => document.querySelectorAll('.build-listing-body').length === 6);
    await waitLocal(() => detailReads === 6 && active === 0);
    assert.equal(detailReads,6); assert.ok(maximumActive <= 3,'initial history metadata requests share a bounded queue');
    const first = page.locator('.build-listing-card').first();
    assert.equal(await first.locator('.build-listing-price').textContent(),'Awaiting price'); assert.equal(await first.locator('.listing-artwork.is-pending').count(),1);
    await first.click(); await page.waitForSelector('#panel[open][data-view="live-listing"]');
    assert.equal(await page.locator('[data-buy]').textContent(),'Pricing pending');
    assert.equal(await page.locator('[data-buy]').isDisabled(),true);
    assert.doesNotMatch(await page.locator('.la-auction-summary,.la-buy').allTextContents().then(values => values.join(' ')),/55/,'pending proposed ask is not quoted as a real price');
    phase = 'ready';
    await page.waitForFunction(() => document.querySelector('.build-listing-price')?.textContent === '€8');
    assert.equal(await first.locator('.listing-artwork.is-pending').count(),1,'new image keeps a skeleton until its real response decodes');
    await page.waitForFunction(() => document.querySelector('[data-buy]')?.textContent === 'Ask agent to buy · €20');
    assert.equal(await page.locator('[data-buy]').isDisabled(),false); await page.locator('#close').click();
    await page.waitForFunction(() => document.querySelector('.build-listing-card img')?.naturalWidth > 0 && document.querySelector('.build-listing-card [data-image-state="ready"]'));
    await page.evaluate(() => {window.__savedCardImage = document.querySelector('.build-listing-card img');});
    phase = 'priced'; await page.waitForFunction(() => document.querySelector('.build-listing-price')?.textContent === '€9');
    assert.equal(detailReads,6,'fresh shared market snapshots avoid duplicate per-card GETs');
    assert.equal(await page.evaluate(() => window.__savedCardImage === document.querySelector('.build-listing-card img')),true,'unchanged decoded image node survives price updates');
    marketOutage = true; detailsOutage = true;
    await page.locator('#build-chat-close').click(); const beforeHidden = detailReads;
    await page.evaluate(() => {const now = Date.now; Date.now = () => now()+60000;});
    await new Promise(resolve => setTimeout(resolve,5300));
    assert.equal(detailReads,beforeHidden,'closed chat does not poll stale recommendation cards');
    await page.locator('#build-chat-open').click();
    await page.waitForFunction(() => !document.querySelector('[data-card-status]').hidden);
    assert.equal(await first.locator('.build-listing-price').textContent(),'€9','transient fetch failure retains the last real price');
    assert.equal(await first.locator('[data-card-status]').textContent(),'Reconnecting');
    phase = 'recovered'; detailsOutage = false;
    await page.evaluate(() => {const now = Date.now; Date.now = () => now()+60000;});
    await page.waitForFunction(() => document.querySelector('.build-listing-price')?.textContent === '€10');
    assert.equal(await page.evaluate(() => window.__savedCardImage === document.querySelector('.build-listing-card img')),true);
    holdDetails = true; await page.evaluate(() => {const now = Date.now; Date.now = () => now()+60000;});
    await waitLocal(() => held.length > 0);
    await page.locator('.build-message[data-role="assistant"]').first().evaluate(node => node.remove());
    await waitLocal(() => aborted > 0);
    identity = 'other'; await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await page.waitForFunction(() => document.querySelectorAll('.build-listing-card').length === 0);
    await waitLocal(() => active === 0);
    for(const entry of held) json(entry.res,200,item(entry.id));
    const stoppedAt = detailReads;
    await new Promise(resolve => setTimeout(resolve,5300));
    assert.equal(detailReads,stoppedAt,'detached and owner-cleared cards stop metadata refreshes');
    assert.equal(await page.locator('.build-listing-card').count(),0);
    assert.ok(maximumActive <= 3);assert.equal(writes,0);assert.deepEqual(errors,[]);
    assert.equal(await page.locator('#build-sidebar').evaluate(node => node.scrollWidth>node.clientWidth),false);
    console.log(JSON.stringify({passed:true,detailReads,maximumActive,aborted,writes,pendingArtworkUpdated:true,livePriceUpdated:true,decodedNodePreserved:true,cacheExpired:true,hiddenPaused:true,transientPreserved:true,detachedStopped:true,errors}));
  } finally {await browser.close();server.closeAllConnections();await new Promise(resolve => server.close(resolve));}
})().catch(error => {console.error(error);server.closeAllConnections();server.close();process.exit(1);});
