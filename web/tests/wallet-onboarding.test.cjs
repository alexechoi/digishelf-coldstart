/* eslint-disable @typescript-eslint/no-require-imports -- Exercise the real server actions with a private auth fixture. */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ts = require('typescript');

function actions(file, supabase) {
  const moduleBox = { exports: {} };
  const source = fs.readFileSync(path.join(__dirname, '../src/app', file), 'utf8');
  const code = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText;
  vm.runInNewContext(code, {
    module: moduleBox, exports: moduleBox.exports,
    require(name) {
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
      signInWithPassword: async () => ({ data: { user }, error: null }),
    },
    from(table) { assert.equal(table, 'digiselves'); return query; },
  };
}

test('sign-in sends fresh owners and owners with a saved draft to Wallet first', async () => {
  const form = new FormData();
  form.set('email', 'wallet@example.com');
  form.set('password', 'sandbox-password');
  form.set('next', '/agent');
  for (const profile of [null, { status: 'draft' }]) {
    const { signIn } = actions('login/actions.ts', ownerFixture(profile));
    await assert.rejects(signIn({}, form), { message: '/wallet' });
  }
  const { signIn } = actions('login/actions.ts', ownerFixture({ status: 'live' }));
  await assert.rejects(signIn({}, form), { message: '/agent' });
});

test('continuing from Wallet opens Sessions without overwriting a saved profile', async () => {
  const fresh = ownerFixture(null);
  const destination = { message: '/agent?setup=1#sessions' };
  await assert.rejects(actions('wallet/actions.ts', fresh).continueToSessions(), destination);
  assert.equal(fresh.writes.length, 1);
  assert.equal(fresh.writes[0].display_name, 'My DigiSelf');
  assert.match(fresh.writes[0].handle, /^digi-[a-f0-9]{20}$/);

  const draft = ownerFixture({ status: 'draft' });
  await assert.rejects(actions('wallet/actions.ts', draft).continueToSessions(), destination);
  assert.equal(draft.writes.length, 0);
});
