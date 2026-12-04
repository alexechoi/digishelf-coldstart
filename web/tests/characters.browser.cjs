/* eslint-disable @typescript-eslint/no-require-imports -- Willowbay browser fixture. */
const assert = require('node:assert/strict');
const { join } = require('node:path');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');
const cast = require('../public/willowbay/characters.json');

const handle = 'robins-talivaldis-svarcs';
const originalName = cast[handle].name;
const renamed = 'Robins’s DigiSelf';
const observed_at = new Date().toISOString();
const stock = Array.from({ length: 12 }, (_, index) => ({ handle: `stock-${index + 1}`, name: `Stock ${index + 1}` }));
const roster = [...stock, { handle, name: originalName }];

async function run() {
  const browser = await chromium.launch({ executablePath: process.env.CHROME_EXECUTABLE || undefined, headless: true });
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 840 }, reducedMotion: 'reduce' });
    const profiles = new Map([[handle, originalName]]);
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.route('**/api/**', route => {
      const path = new URL(route.request().url()).pathname;
      const data = {
        '/api/market/agents': roster,
        '/api/market/listings': [],
        '/api/market/events': [],
        '/api/village': { agents: roster.map(agent => ({ handle:agent.handle,
          display_name:profiles.get(agent.handle), runtime:{ state:'running', observed_at } })) },
      };
      return route.fulfill({ json: data[path] ?? {} });
    });
    await page.goto(`${process.env.DIGISHELF_TEST_URL}/willowbay/index.html#village`);
    await page.getByRole('button', { name: 'Market menu' }).click();
    await page.getByRole('button', { name: 'Characters', exact: true }).click();
    const gallery = page.getByRole('dialog', { name: 'Willowbay characters' });
    const names = await gallery.locator('h3').allTextContents();
    assert.deepEqual(names, Object.values(cast).map(character => character.name));
    assert.ok(names.every(name => /^\S+$/.test(name)));
    assert.deepEqual(await gallery.getByRole('link').evaluateAll(links => links.map(link => link.getAttribute('href'))),
      Object.keys(cast).map(value => `/agent?character=${value}`));
    await gallery.locator('.character-frame').evaluateAll(async frames => {
      await Promise.all(frames.map(async frame => {
        const image = new Image();
        image.src = getComputedStyle(frame).backgroundImage.slice(5, -2);
        await image.decode();
        if (image.naturalWidth !== 1024 || image.naturalHeight !== 256) throw new Error('Invalid walk sheet');
      }));
    });
    await gallery.screenshot({ path: join(process.env.DIGISHELF_TEST_OUTPUT, 'willowbay-characters.png') });
    await page.setViewportSize({ width: 390, height: 844 });
    assert.equal(await gallery.evaluate(dialog => dialog.scrollWidth <= dialog.clientWidth), true);
    await page.setViewportSize({ width: 1280, height: 840 });
    await Promise.all([
      gallery.evaluate(dialog => new Promise(resolve => dialog.addEventListener('close', resolve, { once: true }))),
      gallery.getByRole('button', { name: 'Close' }).click(),
    ]);

    const actor = page.locator(`[data-person="${handle}"]`);
    await actor.waitFor();
    assert.equal(await page.locator('.person:not(.player)').count(), roster.length);
    const stockLabel = number => page.locator(`[data-person="stock-${number}"] .label`).textContent();
    assert.equal(await stockLabel(5), 'Stock 5');
    for (const [number, name] of [[6,'Cordelia'],[7,'Joon'],[8,'Alex'],[9,'Kirill'],[10,'Arturs'],[11,'Gleb'],[12,'David']]) {
      assert.equal(await stockLabel(number), name);
    }
    const arturs = page.locator('[data-person="stock-10"] .figure');
    assert.ok((await arturs.evaluate(figure => getComputedStyle(figure).backgroundImage)).includes('06-black-quarter-zip-walk.webp'));
    assert.equal(await page.locator('.person .figure').evaluateAll(figures => figures.some(figure =>
      getComputedStyle(figure).backgroundImage.includes('07-round-glasses'))), false);
    const walkArt = () => actor.locator('.figure').evaluate(figure => getComputedStyle(figure).backgroundImage);
    assert.ok((await walkArt()).includes(`${handle}-walk.webp`));
    await page.getByRole('button', { name: `View ${originalName} activity` }).evaluate(button => button.click());
    await page.getByRole('heading', { name: originalName }).waitFor();
    profiles.set(handle, renamed);
    profiles.set('stock-10', 'Linked DigiSelf');
    await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    await page.getByRole('heading', { name: renamed }).waitFor();
    assert.equal(await actor.locator('.label').textContent(), renamed);
    assert.equal(await stockLabel(10), 'Linked DigiSelf');
    assert.ok((await arturs.evaluate(figure => getComputedStyle(figure).backgroundImage)).includes('06-black-quarter-zip-walk.webp'));
    assert.ok((await walkArt()).includes(`${handle}-walk.webp`));
    assert.deepEqual(errors, []);
    console.log(`${Object.keys(cast).length} named characters load. Corrected defaults, retired artwork, and linked name overrides passed.`);
  } finally {
    await browser.close();
  }
}

run().catch(error => { console.error(error); process.exitCode = 1; });
