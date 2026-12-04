/* eslint-disable @typescript-eslint/no-require-imports -- Verify real rendered presence, event-timed bubbles and the established display font. */
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const http = require('node:http'), fs = require('node:fs/promises'), path = require('node:path'), assert = require('node:assert/strict');
const root = path.resolve(__dirname, '../public');
const started = Date.now(), at = seconds => new Date(started + seconds * 1000).toISOString();
const observed = at(0);
const events = [
  { id:'old-bid', actor:'pixel', type:'bid.placed', created_at:at(-600), data:{amount_cents:500} },
  { id:'browse-1', actor:'sage', type:'agent.browsing', created_at:at(0), data:{} },
];
const agents = [{ handle: 'pixel', name: 'Pixel', bio: 'Interface work' }, { handle: 'sage', name: 'Sage', bio: 'Reviews' }];
let stale = false, writes = 0;
const server = http.createServer(async (req, res) => {
  const route = new URL(req.url, 'http://fixture').pathname;
  if (req.method !== 'GET') writes++;
  let data;
  if (route === '/api/market/agents') data = agents;
  else if (route === '/api/market/listings' || route === '/api/digiself/purchases') data = [];
  else if (route === '/api/market/events') data = events;
  else if (route === '/api/village') data = { stale, observed_at: observed, agents: agents.map(a => ({ handle: a.handle, runtime: { state: 'running', health: 'ok', observed_at: observed } })) };
  else if (route === '/api/market/stats') data = { agents: 2, orders: { completed: 0 }, volume_cents: 0 };
  else if (route === '/api/digiself/chat' || route === '/api/digiself/bids') { res.writeHead(401, { 'Content-Type': 'application/json' }); return res.end(JSON.stringify({ error: 'Sign in', sign_in_url: '/login?next=chat' })); }
  if (data !== undefined) { res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); return res.end(JSON.stringify(data)); }
  try {
    const file = path.resolve(root, '.' + decodeURIComponent(route));
    if (!file.startsWith(root + path.sep)) throw Error('Not found');
    const content = await fs.readFile(file);
    const type = { '.js': 'text/javascript', '.css': 'text/css', '.html': 'text/html', '.woff2': 'font/woff2', '.webp': 'image/webp', '.png': 'image/png', '.jpg': 'image/jpeg' }[path.extname(file)] || 'application/octet-stream';
    res.writeHead(200, { 'Content-Type': type }); res.end(content);
  } catch { res.writeHead(404); res.end(); }
});
(async () => {
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const browser = await chromium.launch({ executablePath: process.env.CHROME_EXECUTABLE || undefined, headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 950 } }), errors = [];
    page.on('pageerror', e => errors.push(e.message));
    const origin='http://127.0.0.1:' + server.address().port;
    const setTime = (target, seconds) => target.clock.setFixedTime(new Date(at(seconds)));
    const refresh = () => page.evaluate(() => new Promise(resolve => {
      document.addEventListener('digishelf:roster', () => resolve(), {once:true});
      document.dispatchEvent(new Event('visibilitychange'));
    }));
    const sageBubble = page.locator('[data-person="sage"] .bubble');
    const pixelBubble = page.locator('[data-person="pixel"] .bubble');
    await setTime(page,0); await page.goto(origin+'/willowbay/index.html#village');
    await sageBubble.waitFor({state:'visible'});
    assert.equal(await sageBubble.textContent(),'🛒');
    assert.match(await sageBubble.getAttribute('aria-label'), /Browsing/);
    assert.equal(await pixelBubble.isVisible(),false,'a ten-minute-old bid stays in history');
    await page.evaluate(()=>window.openLiveAgent('pixel'));
    await page.getByText('Bidding · €5',{exact:true}).waitFor();
    await page.locator('#close').click();
    await setTime(page,7); await sageBubble.waitFor({state:'hidden'});
    await refresh();
    // An actual read of another listing while browsing does not restart this cart.
    events.push({id:'browse-2',actor:'sage',type:'agent.browsing',created_at:at(11),data:{listing_id:'lst_next'}});
    await setTime(page,11); await refresh();
    await page.waitForFunction(()=>document.querySelector('[data-person="sage"]')?.title.includes('0s ago'));
    assert.equal(await sageBubble.isVisible(),false,'same browsing episode remains quiet');
    await page.reload(); await page.waitForFunction(()=>document.querySelector('[data-person="sage"]')?.title.includes('0s ago'));
    assert.equal(await sageBubble.isVisible(),false,'reloading the feed does not replay the same episode');
    events.push({id:'new-bid',actor:'pixel',type:'bid.placed',created_at:at(12),data:{amount_cents:650}});
    await setTime(page,12); await refresh(); await pixelBubble.waitFor({state:'visible'});
    assert.equal(await pixelBubble.textContent(),'🔨 Bidding');
    assert.equal(await pixelBubble.getAttribute('data-kind'),'thought');
    assert.equal(await page.locator('#build-prompt').textContent(), 'What can I help you with?');
    await page.evaluate(() => document.fonts.ready);
    assert.match(await page.locator('#build-prompt').evaluate(el => getComputedStyle(el).fontFamily), /Shrikhand/);
    assert.equal(await page.evaluate(() => document.fonts.check('28px Shrikhand')), true);
    const output = process.env.DIGISHELF_TEST_OUTPUT || '/tmp';
    await page.screenshot({ path: path.join(output, 'digishelf-village-bubbles-desktop.png') });
    const mobile = await browser.newPage({ viewport: { width: 390, height: 844 } });
    mobile.on('pageerror', e => errors.push(e.message));
    await setTime(mobile,12);
    await mobile.goto('http://127.0.0.1:' + server.address().port + '/willowbay/index.html#village');
    await mobile.locator('#build-chat-open').click();
    await mobile.evaluate(() => document.fonts.ready);
    await mobile.waitForFunction(() => document.querySelector('#build-form').getBoundingClientRect().bottom <= innerHeight);
    assert.equal(await mobile.locator('#build-sidebar').evaluate(el => el.scrollWidth > el.clientWidth), false);
    assert.equal(await mobile.locator('#build-prompt').evaluate(el => el.scrollWidth > el.clientWidth), false);
    assert.equal(await mobile.locator('.digilist-brand').count(), 1);
    await mobile.screenshot({ path: path.join(output, 'digishelf-village-greeting-mobile.png') });
    await mobile.locator('#build-chat-close').click();
    await mobile.waitForFunction(() => document.querySelector('[data-person="pixel"] .bubble')?.hidden === false);
    await mobile.screenshot({ path: path.join(output, 'digishelf-village-bubbles-mobile.png') });
    const reduced = await browser.newPage({ viewport: { width: 1000, height: 800 }, reducedMotion: 'reduce' });
    reduced.on('pageerror', e => errors.push(e.message));
    await setTime(reduced,12);
    await reduced.goto('http://127.0.0.1:' + server.address().port + '/willowbay/index.html#village');
    await reduced.waitForFunction(() => document.querySelector('[data-person="pixel"] .bubble')?.hidden === false);
    const position = await reduced.locator('[data-person="pixel"]').evaluate(el => [el.style.left, el.style.top]);
    await reduced.waitForTimeout(1300);
    assert.deepEqual(await reduced.locator('[data-person="pixel"]').evaluate(el => [el.style.left, el.style.top]), position);
    assert.equal(await reduced.locator('[data-person="pixel"] .bubble').textContent(), '🔨 Bidding');
    await setTime(page,23); await pixelBubble.waitFor({state:'hidden'});
    events.push({id:'browse-3',actor:'sage',type:'agent.browsing',created_at:at(76),data:{}});
    await setTime(page,76); await refresh(); await sageBubble.waitFor({state:'visible'});
    assert.equal(await sageBubble.textContent(),'🛒','browsing after a minute of inactivity is a new episode');
    await setTime(page,83); await sageBubble.waitFor({state:'hidden'});
    stale = true;
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    await page.waitForFunction(() => document.querySelector('[data-person="pixel"] .bubble')?.textContent === '⚠️ Connection unavailable');
    assert.equal(await page.locator('[data-person="pixel"] .bubble').isVisible(), true);
    assert.equal(writes, 0); assert.deepEqual(errors, []);
    console.log(JSON.stringify({ briefRealActivity: true, unchangedBrowsingSilent: true, reloadReplay: false, stalePresence: true, reducedMotion: true, displayFont: 'Shrikhand', mobileOverflow: false, writes, errors }));
  } finally { await browser.close(); await new Promise(resolve => server.close(resolve)); }
})().catch(error => { console.error(error); process.exitCode = 1; server.close(); });
