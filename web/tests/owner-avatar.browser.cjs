/* eslint-disable @typescript-eslint/no-require-imports -- Exercise the real village against local API fixtures. */
const assert = require('node:assert/strict');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');

const roster = [
  { handle: 'joon-studio', name: 'Joon’s studio' },
  { handle: 'moomin', name: 'Moomin' },
  { handle: 'alexchoi', name: 'Alex' },
];
const joon = { user_key: 'user-a', owner_key: 'a'.repeat(64), agent: {
  handle: 'askjoon', market_handle: 'joon-studio', name: 'Joon’s studio', status: 'running',
} };
const moomin = { user_key: 'user-b', owner_key: 'b'.repeat(64), agent: {
  handle: 'moomin', market_handle: 'moomin', name: 'Moomin', status: 'running',
} };

async function position(actor) {
  return actor.evaluate(node => [node.style.left, node.style.top]);
}
async function walk(page, actor, expectedArt) {
  const [left, top] = await position(actor);
  const handle = await actor.getAttribute('data-person');
  const key = parseFloat(top) < 70 ? 'ArrowDown' : 'ArrowUp';
  await page.locator('#scene').focus();
  await page.keyboard.down(key);
  try {
    await page.waitForFunction(({ handle, left, top, expectedArt }) => {
      const node = document.querySelector(`[data-person="${handle}"]`);
      return node.classList.contains('walking') && (node.style.left !== left || node.style.top !== top)
        && getComputedStyle(node.querySelector('.figure')).backgroundImage.includes(expectedArt);
    }, { handle, left, top, expectedArt }, { timeout: 5000 });
  } finally { await page.keyboard.up(key); }
}
async function clickGround(page) {
  const point = await page.locator('#scene').evaluate(scene => {
    const rect = scene.getBoundingClientRect();
    for (const x of [.3, .45, .6, .75]) for (const y of [.7, .8, .6]) {
      const point = { x: rect.x + x * rect.width, y: rect.y + y * rect.height };
      const target = document.elementFromPoint(point.x, point.y);
      if (scene.contains(target) && !target.closest('button')) return point;
    }
  });
  assert.ok(point, 'a visible place to click on the village ground');
  await page.mouse.click(point.x, point.y);
}
async function tryBusyControls(page, actor) {
  const origin = await position(actor);
  await page.locator('#scene').focus();
  await page.keyboard.down('ArrowDown');
  try {
    await clickGround(page);
    await page.evaluate(() => new Promise(resolve => {
      let frames = 0;
      const tick = () => ++frames < 10 ? requestAnimationFrame(tick) : resolve();
      requestAnimationFrame(tick);
    }));
    assert.deepEqual(await position(actor), origin, 'busy avatar ignores movement input');
    assert.ok(await page.locator('#target').isHidden(), 'busy avatar rejects a click destination');
  } finally { await page.keyboard.up('ArrowDown'); }
}

async function run() {
  const browser = await chromium.launch({ executablePath: process.env.CHROME_EXECUTABLE || undefined });
  try {
    // Reduced motion holds autonomous bystanders still so their motion can be distinguished from player input.
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce' });
    page.setDefaultTimeout(8000);
    const errors = [], events = [], sent = [], stamp = new Date();
    const conversationPath = '/api/digiself/village-conversation';
    const lastMessages = new Map();
    let owner = null, workingElsewhere = false, delivered = false;
    let holdConversation = false, delayedConversation;
    page.on('pageerror', error => errors.push(error.message));
    await page.clock.setFixedTime(stamp);
    await page.route('**/api/**', route => {
      const { pathname, searchParams } = new URL(route.request().url());
      const reply = (json, status = 200) => route.fulfill({ json, status });
      if (pathname === conversationPath) {
        const handle = searchParams.get('handle');
        const key = route.request().headers()['x-digishelf-owner'];
        if (!owner || key !== owner.owner_key || handle !== owner.agent.market_handle) return reply({}, 403);
        const result = { owner_key: owner.owner_key, handle, last_message_at: lastMessages.get(handle) || null };
        if (holdConversation) {
          holdConversation = false;
          delayedConversation = () => reply(result);
          return;
        }
        return reply(result);
      }
      if (pathname === '/api/digiself/chat') {
        if (!owner) return reply({ error: 'Sign in', sign_in_url: '/login' }, 401);
        if (searchParams.has('identity')) return reply({ owner_key: owner.owner_key });
        if (route.request().method() === 'POST') {
          sent.push(route.request().postDataJSON().message);
          return reply({ task_id: 'avatar-task' }, 202);
        }
        if (searchParams.has('stream')) return reply({}, 503);
        if (searchParams.get('task') === 'avatar-task') return reply(delivered
          ? { status: 'completed', message: 'Your market summary is ready.' }
          : { status: 'working', activity: 'Searching listings' });
        return reply({ ...owner, working: workingElsewhere, ready: true, turns: [] });
      }
      const data = {
        '/api/market/agents': roster, '/api/market/events': events, '/api/market/listings': [],
        '/api/village': { agents: roster.map(({ handle }) => ({ handle, runtime: {
          state: 'running', health: 'ok', observed_at: stamp.toISOString(),
        } })) },
      };
      return reply(data[pathname] ?? {});
    });
    const actor = handle => page.locator(`#actors [data-person="${handle}"]`);
    const owned = (handle, manual) => page.locator(`#actors [data-person="${handle}"][data-owned="true"][data-manual="${manual}"]`);
    const focusWindow = () => page.evaluate(() => window.dispatchEvent(new Event('focus')));
    const guest = actor('you'), studio = actor('joon-studio'), alex = actor('alexchoi');
    await page.goto(process.env.DIGISHELF_TEST_URL + '/willowbay/index.html#village');
    await alex.waitFor();
    await guest.waitFor();
    assert.equal(await page.locator('[data-owned="true"]').count(), 0);

    owner = joon;
    workingElsewhere = true;
    await focusWindow();
    await owned('joon-studio', false).waitFor();
    assert.equal(await guest.count(), 0);
    // The village stays open while a different session finishes this task.
    workingElsewhere = false;
    await owned('joon-studio', true).waitFor();
    assert.equal(await page.locator('#actors .player').count(), 1);
    assert.match(await studio.locator('.figure').evaluate(node => getComputedStyle(node).backgroundImage), /03-navy-hoodie-walk\.webp/);
    const alexPosition = await position(alex);
    await clickGround(page);
    await page.locator('#target').waitFor();
    await page.locator('[data-owned="true"].walking').waitFor();
    await walk(page, studio, '03-navy-hoodie-walk.webp');
    assert.deepEqual(await position(alex), alexPosition);

    if (await page.locator('#build-chat-open').isVisible()) await page.locator('#build-chat-open').click();
    const request = 'Summarize the market for me.';
    await page.locator('#build-brief').fill(request);
    const polled = page.waitForResponse(response => new URL(response.url()).search === '?task=avatar-task');
    await page.locator('#build-send').click();
    await polled;
    await owned('joon-studio', false).waitFor();
    assert.deepEqual(sent, [request]);
    assert.match(await studio.getAttribute('aria-description'), /working on a task/i);
    await page.locator('#build-chat-close').click();
    await tryBusyControls(page, studio);
    delivered = true;
    await owned('joon-studio', true).waitFor();
    assert.match(await page.locator('#build-messages').textContent(), /Your market summary is ready/);
    await walk(page, studio, '03-navy-hoodie-walk.webp');

    const readConversation = (handle, packet) => new URL(packet.url()).pathname === conversationPath
      && new URL(packet.url()).searchParams.get('handle') === handle;
    const publishMessage = async (id, seconds) => {
      const time = new Date(stamp.getTime() + seconds * 1000);
      await page.clock.setFixedTime(time);
      events.push({ id, type: 'message.sent', actor: 'alexchoi', created_at: time.toISOString(), data: {} });
      await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    };
    const unrelated = page.waitForResponse(packet => readConversation('joon-studio', packet));
    await publishMessage('unrelated', 0);
    assert.equal((await (await unrelated).json()).last_message_at, null);
    await walk(page, studio, '03-navy-hoodie-walk.webp');

    lastMessages.set('joon-studio', new Date(stamp.getTime() + 1000).toISOString());
    await publishMessage('to-owner', 1);
    await owned('joon-studio', false).waitFor();
    assert.match(await studio.getAttribute('aria-description'), /in a conversation/i);
    await tryBusyControls(page, studio);
    await page.clock.setFixedTime(new Date(stamp.getTime() + 12000));
    await owned('joon-studio', true).waitFor();

    // Hold A's private answer at the network boundary while B takes control.
    holdConversation = true;
    const requested = page.waitForRequest(packet => readConversation('joon-studio', packet));
    lastMessages.set('joon-studio', new Date(stamp.getTime() + 13000).toISOString());
    await publishMessage('just-before-switch', 13);
    await requested;
    owner = moomin;
    await focusWindow();
    await owned('moomin', true).waitFor();
    await delayedConversation();
    assert.equal(await page.locator('#actors [data-owned="true"]').count(), 1);
    assert.equal(await guest.count(), 0);
    assert.equal(await studio.getAttribute('data-owned'), null);
    const studioPosition = await position(studio);
    await walk(page, actor('moomin'), 'you-walk.webp');
    assert.deepEqual(await position(studio), studioPosition);
    owner = null;
    await focusWindow();
    await guest.waitFor();
    assert.equal(await page.locator('#actors [data-owned="true"]').count(), 0);
    await walk(page, guest, 'you-walk.webp');
    assert.deepEqual(errors, []);
    console.log('Selected avatar movement, local and remote tasks, conversations, account switch and guest controls passed.');
  } finally { await browser.close(); }
}

run().catch(error => { console.error(error); process.exitCode = 1; });
