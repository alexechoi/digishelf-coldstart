/* eslint-disable @typescript-eslint/no-require-imports -- Render the navigation and profile tabs against a local router fixture. */
const assert = require('node:assert/strict');
const path = require('node:path');
const esbuild = require('esbuild');
const { chromium } = require(process.env.PLAYWRIGHT_MODULE || 'playwright');

async function run() {
  const bundle = await esbuild.build({
    bundle: true, write: false, jsx: 'automatic',
    stdin: { loader: 'tsx', resolveDir: path.resolve(__dirname, '..'), contents: `
      import {createRoot} from 'react-dom/client';
      import {StepTabs} from './src/app/agent/tabs';
      import {MainNavigation} from './src/app/main-navigation';
      import {navigationItems} from './src/app/navigation';
      const root = createRoot(document.getElementById('root'));
      window.renderPage = () => {
        const query = new URLSearchParams(location.search);
        const initial = query.has('setup') ? 'sessions' : query.has('checkout_id') ? 'earnings' : 'profile';
        const tabs = ['profile', 'sessions', 'earnings'].map((id, i) => ({
          id, n: i + 1, label: id, done: false,
          content: id === 'profile' ? <input aria-label="Profile draft"/> : id,
        }));
        root.render(<><MainNavigation items={navigationItems(true)}/><a href="#sessions">Open Sessions</a>
          <StepTabs tabs={tabs} initial={initial} terminalUploaded={false} watchForTerminal={false}/></>);
      };
      window.renderPage();` },
    plugins: [{ name: 'local-router', setup(build) {
      build.onResolve({ filter: /^next\/(navigation|link)$|\.module\.css$/ }, ({ path }) => ({ path, namespace: 'fixture' }));
      build.onLoad({ filter: /.*/, namespace: 'fixture' }, ({ path }) => {
        if (path === 'next/navigation') return { contents: `
          export const useRouter = () => ({});
          export const usePathname = () => location.pathname;
          export const useSearchParams = () => new URLSearchParams(location.search);` };
        if (path === 'next/link') return { loader: 'jsx', resolveDir: __dirname, contents: `
          export default function Link({href, ...props}) {
            return <a {...props} href={href} onClick={event => {
              event.preventDefault(); history.pushState(null, '', href); window.renderPage();
            }}/>;
          }` };
        return { contents: 'export default {};' };
      });
    } }],
  });
  const browser = await chromium.launch({ executablePath: process.env.CHROME_EXECUTABLE || undefined });
  try {
    const page = await browser.newPage();
    const origin = process.env.DIGISHELF_TEST_URL;
    await page.route(origin + '/bundle.js', route => route.fulfill({ contentType: 'text/javascript', body: bundle.outputFiles[0].text }));
    await page.route(origin + '/agent*', route => route.fulfill({ contentType: 'text/html', body: '<div id="root"></div><script src="/bundle.js"></script><script src="/willowbay/site-navigation.js"></script>' }));
    const nav = page.getByRole('navigation', {name:'Main navigation'});
    const trigger = name => nav.getByText(name, {exact:true});
    const home = page.getByRole('link', { name: 'Your DigiSelf' });
    const panel = id => page.locator('#panel-' + id);
    await page.goto(origin + '/agent');
    const draft = page.getByRole('textbox', { name: 'Profile draft' });
    await draft.fill('An unsaved introduction');
    await page.locator('#tab-earnings').click();
    await panel('earnings').waitFor();
    await trigger('Me').click();
    await home.click();
    await panel('profile').waitFor();
    assert.equal(await draft.inputValue(), 'An unsaved introduction');
    assert.equal(new URL(page.url()).hash, '#profile');
    await page.getByRole('link', { name: 'Open Sessions' }).click();
    await panel('sessions').waitFor();
    await page.goBack();
    await panel('profile').waitFor();

    for (const [query, expected] of [['?checkout_id=example', 'earnings'], ['?setup=1#sessions', 'sessions']]) {
      await page.goto(origin + '/agent' + query);
      await panel(expected).waitFor();
      await trigger('Me').click();
      assert.equal(await home.getAttribute('href'), '/agent');
      await home.click();
      await panel('profile').waitFor();
      assert.equal(page.url(), origin + '/agent');
    }
    const original = page.url();
    await trigger('Agents').click();
    await nav.getByRole('link',{name:'All agents'}).waitFor();
    assert.equal(page.url(),original,'opening a group keeps the current page');
    await trigger('DigiListings').click();
    assert.equal(await nav.locator('details[open]').count(),1);
    assert.deepEqual(await nav.getByRole('group',{name:'DigiListings'}).getByRole('link').allTextContents(),['Marketplace','Specialists','Software & templates']);
    await page.keyboard.press('Escape');
    assert.equal(await nav.locator('details[open]').count(),0);
    assert.equal(await page.evaluate(()=>document.activeElement.textContent),'DigiListings');
    for (const [section,destination,url] of [['Agents','Fleet','/fleet'],['Me','Account settings','/account']]) {
      await trigger(section).click();
      await nav.getByRole('link',{name:destination}).click();
      assert.equal(new URL(page.url()).pathname,url);
      assert.equal(await nav.locator('details[open]').count(),0);
      assert.equal(await nav.locator('a[aria-current="page"]').textContent(),destination);
    }
    console.log('In-pill destinations, disclosure keyboard behavior and DigiSelf profile navigation passed.');
  } finally { await browser.close(); }
}
run().catch(error => { console.error(error); process.exitCode = 1; });
