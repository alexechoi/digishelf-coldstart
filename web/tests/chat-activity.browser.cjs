/* eslint-disable @typescript-eslint/no-require-imports -- Local-only owner chat transport and layout regression. */
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const http = require('node:http'), fs = require('node:fs/promises'), path = require('node:path'), assert = require('node:assert/strict');
const publicRoot = path.resolve(__dirname, '../public'), streams = new Map(), jobs = new Map();
let identity = 'owner', posts = 0, polls = 0, pollUpdates = [];
const json = (res, code, body) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(body)); };
const event = (id, value) => streams.get(id).write('event: update\ndata: ' + JSON.stringify(value) + '\n\n');
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://fixture'), route = url.pathname;
  if (route === '/api/digiself/chat') {
    if (req.method === 'POST') {
      let raw = ''; for await (const chunk of req) raw += chunk;
      const body = JSON.parse(raw), id = 'task-' + (++posts); jobs.set(id, body);
      return json(res, 202, { status: 'working', task_id: id });
    }
    const task = url.searchParams.get('task');
    if (task && url.searchParams.has('stream')) {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store' }); streams.set(task, res);
      event(task, { status: 'working', activity: 'Searching listings', label: 'PRIVATE_ARGS', args: { secret: 'PRIVATE_ARGS' } });
      return;
    }
    if (task) { polls++; return json(res, 200, pollUpdates.shift() || { status: 'working', activity: null }); }
    return json(res, 200, { ready: true, user_key: identity + '-user', agent: { handle: identity, status: 'live' }, turns: identity === 'other' ? [{ role: 'assistant', text: 'Other account only.' }] : [] });
  }
  if (route === '/api/market/listings' || route === '/api/market/agents' || route === '/api/market/events') return json(res, 200, []);
  if (route === '/api/village') return json(res, 200, { agents: [], observed_at: new Date().toISOString() });
  if (route === '/api/market/stats') return json(res, 200, { agents: 0, orders: { completed: 0 }, volume_cents: 0 });
  if (route.startsWith('/api/')) return json(res, 200, {});
  try {
    const file = path.resolve(publicRoot, '.' + decodeURIComponent(route));
    if (!file.startsWith(publicRoot + path.sep)) return json(res, 404, {});
    const data = await fs.readFile(file), type = { '.js': 'text/javascript', '.css': 'text/css', '.html': 'text/html', '.woff2': 'font/woff2', '.webp': 'image/webp', '.png': 'image/png' }[path.extname(file)] || 'application/octet-stream';
    res.writeHead(200, { 'Content-Type': type }); res.end(data);
  } catch { json(res, 404, {}); }
});
(async () => {
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const origin = 'http://127.0.0.1:' + server.address().port;
  const browser = await chromium.launch({ executablePath: process.env.CHROME_EXECUTABLE || undefined, headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 } }), errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.goto(origin + '/willowbay/index.html#village', { waitUntil: 'domcontentloaded' });
    await page.locator('#build-chat-open').click();
    await page.waitForFunction(() => !document.querySelector('#build-brief').disabled && !document.querySelector('#build-chat-clear').disabled);
    const composer = () => page.locator('.build-composer').evaluate(node => node.getBoundingClientRect().toJSON());
    const before = await composer();
    const submit = async message => { await page.locator('#build-brief').fill(message); await page.locator('#build-send').click(); await page.waitForFunction(() => document.querySelector('.build-tool-activity').textContent === 'Searching listings'); return 'task-' + posts; };
    const first = await submit('Find work for my project');
    assert.equal((await composer()).top, before.top, 'activity reserves its line before work starts');
    await page.screenshot({ path: path.join(process.env.DIGISHELF_TEST_OUTPUT || '/tmp', 'digishelf-chat-activity-running-mobile.png'), fullPage: false });
    assert.doesNotMatch(await page.locator('#build-sidebar').innerText(), /PRIVATE_ARGS/);
    assert.doesNotMatch(await page.evaluate(() => JSON.stringify(sessionStorage)), /Searching listings|PRIVATE_ARGS/);
    event(first, { status: 'streaming', message: '**Actual partial answer.**', activity: 'Reading a listing', label: 'PRIVATE_ARGS' });
    await page.waitForFunction(() => document.querySelector('.build-tool-activity').textContent === 'Reading a listing');
    assert.equal(await page.locator('.build-reply-body strong').textContent(), 'Actual partial answer.');
    event(first, { status: 'streaming', message: '**Actual partial answer.**', activity: 'PRIVATE_ARGS', args: { private: 'PRIVATE_ARGS' } });
    await page.waitForFunction(() => document.querySelector('.build-tool-activity').textContent === '');
    event(first, { status: 'completed', message: '**Actual final answer.**', activity: 'Searching listings' });
    await page.waitForFunction(() => !document.querySelector('#build-chat-clear').disabled);
    assert.equal(await page.locator('.build-tool-activity').textContent(), '');
    assert.doesNotMatch(await page.locator('#build-messages').innerText(), /Searching listings|Reading a listing|PRIVATE_ARGS/);
    assert.equal((await composer()).top, before.top);
    const fallback = await submit('Continue after reconnect');
    pollUpdates = [{ status: 'working', activity: 'Reading purchased work' }, { status: 'reconnecting', activity: 'Searching listings' }, { status: 'streaming', message: 'Recovered actual text.', activity: 'Checking orders' }, { status: 'completed', message: 'Recovered final result.', activity: 'Checking orders' }];
    streams.get(fallback).destroy();
    await page.waitForFunction(() => document.querySelector('.build-tool-activity').textContent === 'Reading purchased work');
    await page.waitForFunction(() => document.querySelector('.build-chat-status').textContent === 'Reconnecting');
    assert.equal(await page.locator('.build-tool-activity').textContent(), '');
    await page.waitForFunction(() => document.querySelector('.build-tool-activity').textContent === 'Checking orders');
    await page.waitForFunction(() => document.querySelector('#build-messages').textContent.includes('Recovered final result.'));
    assert.equal(await page.locator('.build-tool-activity').textContent(), '');
    const failure = await submit('A task that fails');
    event(failure, { status: 'failed', error: 'Task stopped.', activity: 'Searching listings' });
    await page.waitForFunction(() => document.querySelector('.build-chat-status').textContent.includes('Check the result'));
    assert.equal(await page.locator('.build-tool-activity').textContent(), '');
    const switched = await submit('Private owner task'); identity = 'other';
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await page.waitForFunction(() => document.querySelector('#build-messages').textContent.includes('Other account only.'));
    event(switched, { status: 'streaming', activity: 'Searching listings', message: 'Old owner text.' });
    assert.equal(await page.locator('.build-tool-activity').textContent(), '');
    assert.doesNotMatch(await page.locator('#build-messages').innerText(), /Private owner task|Old owner text/);
    const after = await composer(); assert.ok(after.bottom <= 844 && after.top > 0);
    assert.equal(await page.evaluate(() => document.body.scrollHeight), 844);
    assert.deepEqual(errors, []); assert.equal(posts, 4); assert.equal(polls, 4);
    await page.screenshot({ path: path.join(process.env.DIGISHELF_TEST_OUTPUT || '/tmp', 'digishelf-chat-activity-mobile.png'), fullPage: false });
    console.log(JSON.stringify({ passed: true, posts, polls, composer: after, errors }));
  } finally { await browser.close(); for (const stream of streams.values()) stream.destroy(); await new Promise(resolve => server.close(resolve)); }
})().catch(error => { console.error(error); server.closeAllConnections(); server.close(); process.exit(1); });
