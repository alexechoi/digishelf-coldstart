/* eslint-disable @typescript-eslint/no-require-imports -- Safety wrapper selected by the browser runner's PLAYWRIGHT_MODULE. */
const { chromium: installedChromium } = require('playwright');

function isFixtureUrl(value) {
  try {
    const url = new URL(value);
    return url.protocol === 'http:' && ['127.0.0.1','localhost','[::1]'].includes(url.hostname)
      && Boolean(url.port) && !url.username && !url.password;
  } catch { return false; }
}
function browserResource(value) {
  return isFixtureUrl(value) || /^(?:about:blank$|data:|blob:http:\/\/(?:127\.0\.0\.1|localhost|\[::1\]):\d+\/)/.test(value);
}
async function launch(options = {}) {
  const {fixtureCacheProxy, ...launchOptions} = options;
  if (fixtureCacheProxy && !isFixtureUrl(fixtureCacheProxy)) throw new Error('Cache fixture proxy must be a local HTTP deny proxy.');
  const browser = await installedChromium.launch({...launchOptions,headless:true,
    ...(fixtureCacheProxy ? {proxy:{server:fixtureCacheProxy,bypass:'127.0.0.1,localhost,[::1]'}} : {})});
  const protectedContexts = new WeakSet(), blocked = [];
  async function protect(context) {
    if (protectedContexts.has(context)) return; protectedContexts.add(context);
    if (fixtureCacheProxy) context.on('request', request => {
      // Cache-mode traffic has no interception (which disables HTTP cache).
      // Every non-loopback request is forced through the test's local deny proxy.
      if (!browserResource(request.url())) blocked.push(request.url());
    });
    else await context.route('**/*', route => {
      const url = route.request().url();
      if (browserResource(url)) return route.continue();
      blocked.push(url); return route.abort('blockedbyclient');
    });
    for (const method of ['fetch','get','post','put','patch','delete','head']) {
      const original = context.request[method].bind(context.request);
      context.request[method] = (url, ...args) => {
        const value = typeof url === 'string' ? url : url.url();
        if (!isFixtureUrl(value)) { blocked.push(value); throw new Error('Browser fixture HTTP must stay on local fixture servers.'); }
        return original(url,...args);
      };
    }
  }
  const newContext = browser.newContext.bind(browser), newPage = browser.newPage.bind(browser), close = browser.close.bind(browser);
  browser.newContext = async options => { const context = await newContext({...options,serviceWorkers:'block'}); await protect(context); return context; };
  browser.newPage = async options => { const page = await newPage({...options,serviceWorkers:'block'}); await protect(page.context()); return page; };
  browser.close = async (...args) => {
    await close(...args);
    if (blocked.length) throw new Error('Non-local fixture requests were blocked: ' + [...new Set(blocked)].join(', '));
  };
  return browser;
}
module.exports = {chromium:{launch},isFixtureUrl,browserResource};
