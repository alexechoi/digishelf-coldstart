/* eslint-disable @typescript-eslint/no-require-imports -- Private-library account isolation against an isolated HTTP fixture. */
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const http = require('node:http'), fs = require('node:fs/promises'), path = require('node:path'), assert = require('node:assert/strict');
const publicRoot = path.resolve(__dirname, '../public');
let identity = 'alpha', holdInitial = true, purchaseMode = 'ready', delayed, reads = 0, writes = 0;
const initialChecks = [], key = owner => ({alpha:'a',beta:'b',gamma:'c'}[owner]).repeat(64);
const json = (res, code, body) => { res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(body)); };
let secondOrderArrived = false;
const purchases = owner => ({ owner_key: key(owner), handle: owner, purchases: [{ id: 'ord_' + owner, title: owner + ' private kit', seller: 'specialist', purchase_brief: owner + ' private brief', amount_cents: 500, status: 'completed', result: '**' + owner + ' private delivery**' }, ...(owner === 'alpha' && secondOrderArrived ? [{id:'ord_arrived',listing_id:'lst_review',title:'Slide review',status:'pending',uses:{total:1,remaining:1}}] : [])] });
const readiness = res => identity === null ? json(res, 401, { error: 'Sign in.', sign_in_url: '/login?next=library' }) : json(res, 200, { owner_key: key(identity) });
const server = http.createServer(async (req, res) => {
  if (req.method !== 'GET') { writes++; return json(res, 405, {}); }
  const url = new URL(req.url, 'http://fixture'), route = url.pathname;
  if (route === '/api/digiself/chat') {
    // The full chat may fail to initialize; the library still verifies identity without history.
    if (!url.searchParams.has('identity')) return json(res, identity === null ? 401 : 503, { error: 'Chat unavailable.' });
    if (holdInitial) { initialChecks.push(res); return; } return readiness(res);
  }
  if (route === '/api/digiself/purchases') {
    reads++;
    if (purchaseMode === 'delay') { delayed = { res, owner: identity }; return; }
    if (purchaseMode === 'offline') return json(res, 503, { error: 'Unavailable' });
    if (purchaseMode === 'mismatch') return json(res, 200, purchases('alpha'));
    if (identity === null) return json(res, 401, { error: 'Sign in.' });
    return json(res, 200, purchases(identity));
  }
  if (route === '/api/market/listings' || route === '/api/market/agents' || route === '/api/market/events') return json(res, 200, []);
  if (route === '/api/village') return json(res, 200, { agents: [], observed_at: new Date().toISOString() });
  if (route === '/api/market/stats') return json(res, 200, { agents: 0, orders: { completed: 0 }, volume_cents: 0 });
  if (route.startsWith('/api/')) return json(res, 200, {});
  try {
    const file = path.resolve(publicRoot, '.' + decodeURIComponent(route));
    if (!file.startsWith(publicRoot + path.sep)) return json(res, 404, {});
    const body = await fs.readFile(file), type = { '.js': 'text/javascript', '.css': 'text/css', '.html': 'text/html', '.woff2': 'font/woff2', '.webp': 'image/webp', '.png': 'image/png' }[path.extname(file)] || 'application/octet-stream';
    res.writeHead(200, { 'Content-Type': type }); res.end(body);
  } catch { json(res, 404, {}); }
});
(async () => {
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const origin = 'http://127.0.0.1:' + server.address().port;
  const browser = await chromium.launch({ executablePath: process.env.CHROME_EXECUTABLE || undefined, headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 } }), errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.goto(origin + '/willowbay/index.html#purchased', { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('.purchased-skeleton'); assert.equal(reads, 0, 'do not fetch private artifacts before verified readiness');
    holdInitial = false; initialChecks.forEach(readiness);
    await page.waitForSelector('.purchased-card h2');
    assert.equal(await page.locator('.purchased-brief').textContent(), 'alpha private brief');
    await page.locator('.purchased-result summary').click();
    await page.waitForFunction(() => document.querySelector('.purchased-markdown').textContent.includes('alpha private delivery'));
    const useInChat = page.getByRole('button', {name:'Use in chat'});
    await useInChat.focus();
    const delivery = await page.locator('.purchased-markdown').elementHandle();
    secondOrderArrived = true;
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await page.waitForFunction(() => document.querySelectorAll('.purchased-card').length === 2);
    assert.equal(await page.locator('.purchased-result').evaluate(node => node.open), true, 'another order cannot collapse the active delivery');
    assert.equal(await delivery.evaluate(node => node.isConnected), true, 'the reader keeps the same rendered work');
    assert.equal(await useInChat.evaluate(node => document.activeElement === node), true, 'the action keeps keyboard focus');
    await useInChat.click();
    const composer = page.locator('#build-brief');
    assert.match(await composer.inputValue(), /ord_alpha/, 'the verified owner can prepare private work while chat is offline');
    await page.getByRole('button', {name:'Close chat',exact:true}).click();
    const skill = page.locator('[data-order-id="ord_arrived"]');
    await skill.locator('summary').click();
    assert.equal(await skill.locator('[data-purchase-uses]').textContent(), '1 of 1 use remaining');
    assert.equal(await skill.locator('[data-project-download]').isVisible(), false);
    await skill.getByRole('button', {name:'Use with DigiSelf'}).click();
    assert.match(await composer.inputValue(), /listing lst_review, order ord_arrived/);
    purchaseMode = 'delay';
    const checkedIdentity = page.waitForResponse(reply => reply.url().includes('/api/digiself/chat?identity=1'));
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await (await checkedIdentity).finished();
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    // Wait for this own HTTP server to receive the older account's second read.
    await new Promise((resolve, reject) => { const started = Date.now(); const check = () => delayed ? resolve() : Date.now() - started > 3000 ? reject(Error('No delayed request')) : setTimeout(check, 10); check(); });
    const old = delayed; delayed = null; identity = 'beta'; purchaseMode = 'offline';
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await page.waitForFunction(() => document.querySelector('#purchased-status').textContent.includes('Library unavailable'));
    assert.doesNotMatch(await page.locator('#purchased-view').innerText(), /alpha|private delivery/);
    assert.doesNotMatch(await composer.inputValue(), /ord_alpha|ord_arrived|alpha private/, 'an independent owner change clears the previous purchase draft');
    json(old.res, 200, purchases(old.owner));
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    assert.equal(await page.locator('.purchased-card').count(), 0, 'late old-account response cannot repopulate the library');
    purchaseMode = 'ready'; await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await page.waitForFunction(() => document.querySelector('.purchased-card h2')?.textContent === 'beta private kit');
    purchaseMode = 'offline'; await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await page.waitForFunction(() => document.querySelector('#purchased-status').textContent.includes('showing saved work'));
    assert.equal(await page.locator('.purchased-card h2').textContent(), 'beta private kit', 'verified same-owner offline data is retained');
    purchaseMode = 'mismatch'; await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await page.waitForFunction(() => document.querySelector('#purchased-status').textContent === 'Verifying account');
    assert.equal(await page.locator('.purchased-card').count(), 0, 'a response for another identity is never rendered');
    assert.doesNotMatch(await page.locator('#purchased-view').innerText(), /alpha|private delivery/);
    purchaseMode = 'ready'; await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await page.waitForFunction(() => document.querySelector('.purchased-card h2')?.textContent === 'beta private kit');
    purchaseMode = 'delay'; await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await new Promise((resolve, reject) => { const started = Date.now(); const check = () => delayed ? resolve() : Date.now() - started > 3000 ? reject(Error('No pagehide delayed request')) : setTimeout(check, 10); check(); });
    const beforeHide = delayed; delayed = null;
    await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pagehide', {persisted:true})));
    await page.evaluate(() => window.dispatchEvent(new CustomEvent('digishelf:owner', {detail:{owner_key:'b'.repeat(64)}})));
    assert.equal(await page.locator('.purchased-card').count(), 0, 'private work is disposed before entering bfcache');
    assert.doesNotMatch(await page.locator('#purchased-view').innerText(), /beta|private delivery/);
    identity = 'gamma'; purchaseMode = 'offline';
    await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent('pageshow', {persisted:true})));
    await page.waitForFunction(() => document.querySelector('#purchased-status').textContent.includes('Library unavailable'));
    json(beforeHide.res, 200, purchases(beforeHide.owner));
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    assert.equal(await page.locator('.purchased-card').count(), 0, 'late bfcache response cannot restore previous owner work');
    purchaseMode = 'ready'; await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await page.waitForFunction(() => document.querySelector('.purchased-card h2')?.textContent === 'gamma private kit');
    identity = null; await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await page.waitForFunction(() => document.querySelector('#purchased-status a')?.textContent === 'Sign in to view purchased work');
    assert.equal(await page.locator('.purchased-card').count(), 0);
    assert.doesNotMatch(await page.locator('#purchased-view').innerText(), /alpha|beta|gamma|private delivery/);
    assert.equal(await page.locator('#purchased-view').evaluate(node => node.scrollWidth > node.clientWidth), false);
    assert.equal(writes, 0); assert.deepEqual(errors, []);
    console.log(JSON.stringify({ passed: true, reads, writes, initialIdentityGate: true, independentOfChat: true, responseIdentityBound: true, staleResponseIgnored: true, sameOwnerOfflineRetained: true, bfcacheReverified: true, signoutCleared: true, errors }));
  } finally { await browser.close(); server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
})().catch(error => { console.error(error); server.closeAllConnections(); server.close(); process.exit(1); });
