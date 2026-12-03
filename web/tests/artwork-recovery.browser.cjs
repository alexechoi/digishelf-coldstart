/* eslint-disable @typescript-eslint/no-require-imports -- Optional browser regression using real download failures and decode events. */
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const http = require('node:http'), fs = require('node:fs/promises'), path = require('node:path'), assert = require('node:assert/strict');
const root = path.resolve(__dirname, '../public/willowbay');
let recoverRequests = 0, failedRequests = 0, removedRequests = 0, permitManual = false;
const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="640" height="480"><rect width="640" height="480" fill="#d5e0bb"/></svg>';
const server = http.createServer(async (req, res) => {
  const route = new URL(req.url, 'http://fixture').pathname;
  if (route === '/artwork.js' || route === '/live-listings.css') {
    res.writeHead(200, { 'Content-Type': route.endsWith('.js') ? 'text/javascript' : 'text/css' });
    return res.end(await fs.readFile(path.join(root, route.slice(1))));
  }
  if (route.startsWith('/image/')) {
    const kind = route.split('/').at(-1);
    if (kind === 'old') { res.writeHead(502, { 'Cache-Control': 'no-store' }); return setTimeout(() => res.end('late failure'), 500); }
    const success = kind === 'new' || (kind === 'recover' ? ++recoverRequests >= 3 : kind === 'manual' ? (++failedRequests, permitManual) : (++removedRequests, false));
    res.writeHead(success ? 200 : 502, { 'Content-Type': success ? 'image/svg+xml' : 'text/plain', 'Cache-Control': 'no-store' });
    return res.end(success ? svg : 'Temporary deployment outage');
  }
  res.writeHead(200, { 'Content-Type': 'text/html' });
  res.end('<!doctype html><link rel="stylesheet" href="/live-listings.css"><style>.sample{width:240px;height:180px;display:inline-block}</style><div class="sample" id="recover"></div><div class="sample" id="manual"></div><div class="sample" id="removed"></div><div class="sample" id="replacement"></div><button class="sample" id="card"></button><script>window.DigiMarketData={imageUrl:value=>value}</script><script src="/artwork.js"></script>');
});
(async () => {
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const browser = await chromium.launch({ executablePath: process.env.CHROME_EXECUTABLE || undefined, headless: true });
  try {
    const page = await browser.newPage(), errors = [];
    page.on('pageerror', e => errors.push(e.message));
    await page.goto('http://127.0.0.1:' + server.address().port);
    await page.evaluate(() => {
      for (const id of ['recover', 'manual', 'removed', 'card']) document.getElementById(id).innerHTML = DigiArtwork.markup({ title: 'API review', image_url: '/image/' + (id === 'card' ? 'manual' : id), image_status: 'ready' }, true);
      document.getElementById('replacement').innerHTML = DigiArtwork.markup({ title: 'Old image', image_url: '/image/old' }, true);
    });
    await page.waitForFunction(() => document.querySelectorAll('.artwork-skeleton').length === 5);
    assert.equal(await page.locator('#recover img').evaluate(img => getComputedStyle(img).opacity), '0');
    await page.locator('#removed').evaluate(node => node.remove());
    await page.locator('#replacement').evaluate(node => { node.innerHTML = DigiArtwork.markup({ title: 'New image', image_url: '/image/new' }, true); });
    await page.waitForFunction(() => document.querySelector('#recover .listing-artwork')?.dataset.imageState === 'ready', { timeout: 10000 });
    assert.equal(recoverRequests, 3);
    assert.equal(await page.locator('#recover .artwork-skeleton').count(), 0);
    assert.equal(await page.locator('#recover img').evaluate(img => img.naturalWidth), 640);
    assert.equal(await page.locator('#replacement .listing-artwork').getAttribute('data-image-state'), 'ready');
    assert.equal(await page.locator('#replacement img').getAttribute('src'), '/image/new');
    await page.waitForSelector('#manual .artwork-retry', { timeout: 20000 });
    assert.equal(await page.locator('#manual .listing-artwork').getAttribute('data-image-state'), 'failed');
    assert.equal(await page.locator('#card button').count(), 0, 'card never nests an interactive button');
    assert.equal(removedRequests, 1, 'detached cards never retry');
    const stoppedAt = failedRequests;
    await page.waitForTimeout(1200);
    assert.equal(failedRequests, stoppedAt, 'retry budget stops requests');
    permitManual = true;
    await page.locator('#manual .artwork-retry').click();
    await page.waitForFunction(() => document.querySelector('#manual .listing-artwork')?.dataset.imageState === 'ready');
    assert.equal(await page.locator('#manual .artwork-skeleton').count(), 0);
    assert.deepEqual(errors, []);
    console.log(JSON.stringify({ recoveredAfterFailures: 2, automaticRetryLimit: 3, manualRetry: 'decoded', detachedRetry: false, replacement: 'preserved', nestedButtons: false, errors }));
  } finally { await browser.close(); await new Promise(resolve => server.close(resolve)); }
})().catch(error => { console.error(error); process.exitCode = 1; server.close(); });
