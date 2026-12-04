/* eslint-disable @typescript-eslint/no-require-imports -- Exercise the real server actions with a private auth fixture. */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');
const { Suspense } = require('react');

function appModule(file, supabase, modules = {}) {
  const moduleBox = { exports: {} };
  const source = fs.readFileSync(path.join(__dirname, '../src/app', file), 'utf8');
  const code = ts.transpileModule(source, { compilerOptions: {
    module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true,
  } }).outputText;
  vm.runInNewContext(code, {
    AbortSignal,
    fetch: async () => ({ ok: true, json: async () => [] }),
    module: moduleBox, exports: moduleBox.exports,
    require(name) {
      if (Object.hasOwn(modules, name)) return modules[name];
      if (name === 'next/navigation') return { redirect: target => { throw new Error(target); } };
      if (name === '@/lib/supabase/server') return { createClient: async () => supabase };
      return require(name);
    },
  });
  return moduleBox.exports;
}

function ownerFixture(profile) {
  const user = { id: '11111111-1111-4111-8111-111111111111' };
  const writes = [];
  const query = {
    select() { return this; },
    eq(field, id) { assert.equal(field, 'user_id'); assert.equal(id, user.id); return this; },
    async maybeSingle() { return { data: profile, error: null }; },
    async insert(row) { writes.push(row); return { error: null }; },
  };
  return {
    writes,
    auth: {
      getUser: async () => ({ data: { user } }),
      getSession: async () => ({ data: { session: { access_token: 'fixture-session' } } }),
      signInWithPassword: async () => ({ data: { user }, error: null }),
    },
    from(table) {
      if (table === 'session_uploads') return { select: () => ({ eq: async () => ({ data: [] }) }) };
      assert.equal(table, 'digiselves');
      return query;
    },
  };
}

function findElement(node, match) {
  if (Array.isArray(node)) {
    for (const child of node) {
      const found = findElement(child, match);
      if (found) return found;
    }
  } else if (node?.props) {
    if (match(node)) return node;
    return findElement(node.props.children, match);
  }
}

async function renderPage(file, fixture, searchParams = {}) {
  const marketStats = { balance_cents: 0, creem_funded_cents: 0, wallet_mode: 'live' };
  const { default: Page } = appModule(file, fixture, {
    '@/components/skeleton': { Skeleton: 'test-skeleton' },
    '@/lib/market': {
      agentStats: async () => marketStats,
      getAccountWallet: async () => ({ ...marketStats, handle: 'test-owner' }),
      marketUrl: () => 'http://fixture',
    },
    '@/lib/origin': { publicOrigin: () => 'http://fixture' },
    'next/headers': { headers: async () => new Headers() },
    'next/link': 'a',
    '../account/upload-command': { UploadCommand: 'test-upload-command' },
    '../specialists/specialists-data': { parseLiveSpecialists: () => [] },
    '../../../public/willowbay/characters.json': {},
    '../willowbay.module.css': {},
    './actions': {},
    './agent.module.css': {},
    './browser-upload': { BrowserUpload: 'test-browser-upload' },
    './digiself-skills-panel': { DigiSelfSkillsPanel: 'test-skills' },
    './launch': { LaunchPanel: 'test-launch', StatusBadge: 'test-status' },
    './payment-controls': { PaymentControls: 'test-payments' },
    './profile-form': { ProfileForm: 'test-profile' },
    './tabs': { StepTabs: 'test-tabs' },
    './topup': { TopUp: 'test-top-up' },
    '../agent/topup': { TopUp: 'test-top-up' },
    './uploads': { UploadedSessions: 'test-uploads' },
  });
  const page = Page({ searchParams: Promise.resolve(searchParams) });
  const { props: { children: content } } = findElement(page, node => node.type === Suspense);
  return content.type(content.props);
}

test('ordinary sign-in sends fresh owners and owners with a saved draft to Wallet first', async () => {
  const form = new FormData();
  form.set('email', 'wallet@example.com');
  form.set('password', 'sandbox-password');
  for (const profile of [null, { status: 'draft' }]) {
    const { signIn } = appModule('login/actions.ts', ownerFixture(profile));
    await assert.rejects(signIn({}, form), { message: '/wallet' });
  }
  const { signIn } = appModule('login/actions.ts', ownerFixture({ status: 'live' }));
  await assert.rejects(signIn({}, form), { message: '/agent' });
});

test('returning to Your DigiSelf after sign-in honors the requested profile or character', async () => {
  const form = new FormData();
  form.set('email', 'wallet@example.com');
  form.set('password', 'sandbox-password');
  for (const profile of [null, { status: 'draft' }, { status: 'live' }]) {
    const { signIn } = appModule('login/actions.ts', ownerFixture(profile));
    for (const next of ['/agent', '/agent?character=moomin', '/agent#profile', '/templates']) {
      form.set('next', next);
      await assert.rejects(signIn({}, form), { message: next });
    }
  }
});

test('continuing from Wallet opens Sessions without overwriting a saved profile', async () => {
  const fresh = ownerFixture(null);
  const destination = { message: '/agent?setup=1#sessions' };
  await assert.rejects(appModule('wallet/actions.ts', fresh).continueToSessions(), destination);
  assert.equal(fresh.writes.length, 1);
  assert.equal(fresh.writes[0].display_name, 'My DigiSelf');
  assert.match(fresh.writes[0].handle, /^digi-[a-f0-9]{20}$/);

  const draft = ownerFixture({ status: 'draft' });
  await assert.rejects(appModule('wallet/actions.ts', draft).continueToSessions(), destination);
  assert.equal(draft.writes.length, 0);
});

test('Your DigiSelf opens Profile for signed-in owners with an empty wallet', async () => {
  for (const status of [null, 'draft', 'live']) {
    const profile = status ? { status, handle: 'test-owner', display_name: 'Test owner' } : null;
    const page = await renderPage('agent/page.tsx', ownerFixture(profile));
    const tabs = findElement(page, node => node.type === 'test-tabs').props;
    assert.equal(tabs.initial, 'profile');
    assert.equal(tabs.tabs.find(tab => tab.id === 'profile').content.props.children[0].props.profile?.handle,
      profile?.handle);
  }
});

test('Wallet offers a saved draft edit link and keeps Continue to sessions', async () => {
  const draft = ownerFixture({ status: 'draft' });
  const wallet = await renderPage('wallet/page.tsx', draft);
  const edit = findElement(wallet, node => node.type === 'a' && node.props.href === '/agent');
  assert.equal(edit.props.children, 'Edit profile');
  assert.ok(findElement(wallet, node => node.type === 'button' && node.props.children === 'Continue to sessions'));
  const setup = await renderPage('agent/page.tsx', draft, { setup: '1' });
  assert.equal(findElement(setup, node => node.type === 'test-tabs').props.initial, 'sessions');
});

test('agent checkout returns still open Budget', async () => {
  const live = ownerFixture({ status: 'live', handle: 'test-owner' });
  for (const param of ['topup', 'checkout_id', 'topup_id', 'payment_setup']) {
    const page = await renderPage('agent/page.tsx', live, { [param]: 'return' });
    assert.equal(findElement(page, node => node.type === 'test-tabs').props.initial, 'earnings');
  }
});
