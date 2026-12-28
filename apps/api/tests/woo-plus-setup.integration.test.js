import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { BridgeError } from '../src/plus-bridge.ts';
import { plusFixture, pin, storeUrl } from './woo-plus-fixture.js';

const makeToken = () => randomBytes(32).toString('hex');
const health = {
  version: '1.0.1',
  wooVersion: '10',
  wordpressVersion: '6',
  storeUrl,
  authorSource: '',
  brandSource: '',
  stockReady: true,
  paymobAvailable: true,
  warnings: [],
};
async function fixture(t, request) {
  const token = makeToken();
  const pairing = {
    inventoryToken: makeToken(),
    encryptionKey: randomBytes(32).toString('base64'),
    connect: (accountId, url, key) => ({
      accountId,
      storeUrl: url,
      request: (path) => request(path, key, accountId),
    }),
  };
  const f = await plusFixture(t, undefined, storeUrl, pairing);
  const input = { connectionId: f.owner.connectionId, token };
  const saved = () =>
    f.db
      .prepare('SELECT encrypted_plus_token AS secret FROM connections WHERE id=?')
      .get(f.owner.connectionId).secret;
  return { ...f, input, saved, pairing };
}

test('Setup requires a live owner grant, CSRF and an existing store. No request to an arbitrary URL', async (t) => {
  const { call, unlock, admin, other, owner, input, pairing, saved } = await fixture(t, () =>
    assert.fail('Unexpected network'),
  );
  assert.equal((await call('access')).body.setup, undefined);
  assert.equal((await call('setup')).status, 403);
  assert.equal((await call('setup', input)).status, 403);
  assert.equal((await call('setup', input, admin)).status, 403);
  const { body } = await unlock();
  assert.equal(body.setup.source, 'none');
  assert.deepEqual(body.setup.connections, [{ id: owner.connectionId, storeUrl }]);
  assert.equal((await call('setup', input, owner, 'no')).status, 403);
  for (const [patch, code] of [
    [{ storeUrl: 'https://other.example.test/' }, 'PLUS_INVALID'],
    [{ connectionId: other.connectionId }, 'PLUS_STORE_MISMATCH'],
    [{ token: pin }, 'PLUS_INVALID_TOKEN'],
    [{ token: pairing.inventoryToken }, 'PLUS_TOKEN_REUSED'],
  ])
    assert.equal((await call('setup', { ...input, ...patch })).body.error.code, code);
  pairing.encryptionKey = '';
  assert.equal((await call('setup', input)).body.error.code, 'PLUS_KEY_UNAVAILABLE');
  assert.equal(saved(), null);
});

test('Verified key is encrypted and scoped across sessions, including Paymob. Failed replacement retains prior key', async (t) => {
  const { call, unlock, owner, other, input, db, store, ctx, saved, pairing } = await fixture(
    t,
    (path, key, accountId) => {
      if (key !== input.token) throw new BridgeError(502, 'PLUS_UNAUTHORIZED');
      assert.equal(accountId, owner.accountId);
      if (path === '/paymob/status')
        return {
          installed: true,
          active: true,
          mode: 'test',
          lastCallbackAt: null,
          inquiryAvailable: false,
          callbackAvailable: true,
          gateways: [],
        };
      assert.equal(path, '/health');
      return health;
    },
  );
  await unlock();
  const result = await call('setup', input);
  assert.equal(result.status, 200);
  assert.deepEqual(result.body, {
    source: 'saved',
    connectionId: owner.connectionId,
    connections: [{ id: owner.connectionId, storeUrl }],
  });
  const encrypted = saved();
  assert.ok(encrypted);
  const publicState = JSON.stringify([
    store.listConnections(ctx),
    (await call('access')).body,
    (await call('setup')).body,
    db.prepare('SELECT summary_json FROM audit_events').all(),
  ]);
  assert.ok(
    !publicState.includes(encrypted) &&
      !publicState.includes(input.token) &&
      !encrypted.includes(input.token),
  );
  await call('lock', {});
  assert.equal((await unlock()).body.setup.source, 'saved');
  assert.equal((await call('paymob/status')).body.mode, 'test');
  assert.equal(
    (await call('setup', { ...input, token: makeToken() })).body.error.code,
    'PLUS_UNAUTHORIZED',
  );
  assert.equal(saved(), encrypted);
  assert.equal((await call('health')).body.version, health.version);
  await call('unlock', { pin }, other);
  assert.equal((await call('setup', undefined, other)).body.source, 'none');
  assert.equal((await call('health', undefined, other)).body.error.code, 'PLUS_NOT_CONFIGURED');
  pairing.encryptionKey = randomBytes(32).toString('base64');
  assert.equal((await call('setup')).body.issue, 'PLUS_KEY_UNAVAILABLE');
  assert.equal((await call('health')).body.error.code, 'PLUS_KEY_UNAVAILABLE');
  store.disableConnection(ctx, owner.connectionId);
  assert.equal(saved(), null);
  assert.equal((await call('setup')).body.issue, 'PLUS_NO_CONNECTION');
});

test('Mismatched site, revoked grant and invalid health never persist a token', async (t) => {
  let response = { ...health, storeUrl: 'https://other.example.test/' };
  const { call, unlock, input, saved } = await fixture(t, async () => {
    if (response === health) await call('lock', {});
    return response;
  });
  await unlock();
  assert.equal((await call('setup', input)).body.error.code, 'PLUS_STORE_MISMATCH');
  response = {};
  assert.equal((await call('setup', input)).body.error.code, 'PLUS_UNAVAILABLE');
  response = health;
  assert.equal((await call('setup', input)).body.error.code, 'PLUS_LOCKED');
  assert.equal(saved(), null);
});

test('A slower simultaneous setup cannot overwrite a newly verified token', async (t) => {
  const pending = Promise.withResolvers();
  const started = Promise.withResolvers();
  const { call, unlock, input, saved } = await fixture(t, async (_path, key) => {
    if (key === input.token) {
      started.resolve();
      await pending.promise;
    }
    return health;
  });
  await unlock();
  const earlier = call('setup', input);
  await started.promise;
  assert.equal((await call('setup', { ...input, token: makeToken() })).status, 200);
  const encrypted = saved();
  pending.resolve();
  assert.equal((await earlier).body.error.code, 'PLUS_LOCKED');
  assert.equal(saved(), encrypted);
});

test('Operator-managed environment remains authoritative', async (t) => {
  const { call, unlock, owner } = await plusFixture(t, async () => health);
  assert.equal((await unlock()).body.setup.source, 'environment');
  assert.equal(
    (await call('setup', { connectionId: owner.connectionId, token: makeToken() })).body.error.code,
    'PLUS_ENV_CONFIGURED',
  );
  assert.equal((await call('health')).body.version, health.version);
});
