import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { FinanceRepository, InventoryRepository, SqliteStore } from '@woo-ops/persistence';
import express from 'express';
import { registerFinanceRoutes } from '../src/finance.ts';
import { registerInventoryRoutes } from '../src/inventory.ts';

const storeUrl = 'https://inventory.example.test/';
const initialTime = '2026-11-01T12:00:00.000Z';
const fixturePin = '791528';

function seed(store, role, url = storeUrl) {
  const user = { accountId: randomUUID(), id: randomUUID(), role };
  const connection = randomUUID();
  const product = randomUUID();
  store.db
    .prepare(`INSERT INTO accounts (id, name, created_at, updated_at) VALUES (?, ?, ?, ?)`)
    .run(user.accountId, 'Fixture', initialTime, initialTime);
  store.db
    .prepare(
      `INSERT INTO users (id, email, password_hash, created_at, updated_at)
    VALUES (?, ?, 'fixture', ?, ?)`,
    )
    .run(user.id, `${user.id}@example.test`, initialTime, initialTime);
  store.db
    .prepare(
      `INSERT INTO account_memberships (account_id, user_id, role, display_name, created_at)
    VALUES (?, ?, ?, 'Stock owner', ?)`,
    )
    .run(user.accountId, user.id, role, initialTime);
  store.db
    .prepare(
      `INSERT INTO connections (id, account_id, platform, store_url, status, created_at, updated_at)
    VALUES (?, ?, 'woocommerce', ?, 'active', ?, ?)`,
    )
    .run(connection, user.accountId, url, initialTime, initialTime);
  store.db
    .prepare(
      `INSERT INTO catalog_items (id, account_id, connection_id, kind, external_id,
    name, sku, source_json, source_hash, created_at, updated_at)
    VALUES (?, ?, ?, 'product', '41', 'Arabic workbook', 'B41', ?, 'fixture', ?, ?)`,
    )
    .run(
      product,
      user.accountId,
      connection,
      JSON.stringify({ source: { stock_status: 'instock', stock_quantity: 20 } }),
      initialTime,
      initialTime,
    );
  return { user, product, connection };
}

test('owner records and replays scoped native inventory movements over the API', async (context) => {
  const store = new SqliteStore(':memory:');
  const owner = seed(store, 'owner');
  const admin = seed(store, 'admin');
  const otherOwner = seed(store, 'owner', 'https://unconfigured.example.test/');
  const variation = randomUUID();
  store.db
    .prepare(
      `INSERT INTO catalog_items (id, account_id, connection_id, kind, external_id,
    parent_external_id, name, sku, source_json, source_hash, created_at, updated_at)
    VALUES (?, ?, ?, 'variation', '42', '41', 'Variation', 'B42', ?, 'fixture', ?, ?)`,
    )
    .run(
      variation,
      owner.user.accountId,
      owner.connection,
      JSON.stringify({ source: { stock_status: 'outofstock', stock_quantity: null } }),
      initialTime,
      initialTime,
    );
  const repo = new InventoryRepository(store.db);
  const app = express();
  app.use(express.json());

  const pinAttempts = new FinanceRepository(store.db);
  const accessDeps = {
    verifyPin: (pin) => pin === fixturePin,
    binding: (request) => request.header('x-test-session'),
    user: (request) =>
      [owner, admin, otherOwner].find(({ user }) => user.id === request.header('x-actor'))?.user,
    context: (user) => ({
      accountId: user.accountId,
      actorId: user.id,
      role: user.role,
      correlationId: randomUUID(),
    }),
    csrf: (request) => request.header('x-test-csrf') === 'valid',
    error: (response, status, code) => response.status(status).json({ error: { code } }),
  };
  registerFinanceRoutes(app, { ...accessDeps, repo: pinAttempts, active: () => true });

  const requests = [];
  let bridgeCalls = 0;
  let health = { status: 200, body: { ready: true } };
  let remoteStock = 20;
  const results = new Map();
  const inventoryAccess = registerInventoryRoutes(app, {
    ...accessDeps,
    repo,
    pinAttempts,
    store,
    bridge: {
      storeUrl,
      async request(route, movement) {
        bridgeCalls++;
        if (route === '/health') return health;
        requests.push(movement.movementId);
        const replay = results.get(movement.movementId);
        if (replay) return replay;
        const quantity = movement.lines.reduce((total, line) => total + line.quantity, 0);
        if (movement.kind === 'withdrawal' && remoteStock < quantity) {
          return {
            status: 409,
            body: { code: 'INVENTORY_INSUFFICIENT_STOCK', data: { productId: 41 } },
          };
        }
        const quantityBefore = remoteStock;
        remoteStock += movement.kind === 'receipt' ? quantity : -quantity;
        results.set(movement.movementId, {
          status: 200,
          body: {
            movementId: movement.movementId,
            items: movement.lines.map(({ productId }) => ({
              productId,
              stockOwnerId: 41,
              quantityBefore,
              quantityAfter: remoteStock,
              stockStatus:
                productId === 42 ? 'onbackorder' : remoteStock ? 'instock' : 'outofstock',
              stockOwnerStatus: remoteStock ? 'instock' : 'outofstock',
            })),
          },
        });
        if (movement.reason === 'simulate timeout') throw new Error('response lost after commit');
        return results.get(movement.movementId);
      },
    },
  });
  const server = await new Promise((resolve) => {
    const listening = app.listen(0, '127.0.0.1', () => resolve(listening));
  });
  context.after(async () => {
    await new Promise((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve())),
    );
    store.db.close();
  });
  const baseUrl = `http://127.0.0.1:${server.address().port}/api/v1`;
  const call = async (path, options = {}) => {
    const { actor = owner, body, csrf = true, session = 'primary', area = 'inventory' } = options;
    const response = await fetch(`${baseUrl}/${area}${path}`, {
      method: body ? 'POST' : 'GET',
      headers: {
        'x-actor': actor.user.id,
        ...(session ? { 'x-test-session': session } : {}),
        'x-test-csrf': csrf ? 'valid' : 'invalid',
        ...(body ? { 'content-type': 'application/json' } : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    if (area === 'inventory') assert.equal(response.headers.get('cache-control'), 'no-store');
    return {
      status: response.status,
      body: response.status === 204 ? null : await response.json(),
    };
  };
  const movementId = randomUUID();
  const movement = {
    movementId,
    kind: 'receipt',
    lines: [{ catalogItemId: owner.product, quantity: 4 }],
    reason: 'simulate timeout',
  };

  const locked = { status: 403, body: { error: { code: 'INVENTORY_LOCKED' } } };
  assert.deepEqual(await call('/access'), {
    status: 200,
    body: { unlocked: false, configured: true, expiresAt: null },
  });
  assert.deepEqual(await call('/status'), locked);
  assert.deepEqual(await call('/movements?kind=receipt'), locked);
  assert.deepEqual(await call(`/movements/${movementId}`), locked);
  assert.deepEqual(await call('/movements', { body: movement }), locked);
  assert.equal(bridgeCalls, 0);
  assert.equal(repo.get(accessDeps.context(owner.user), movementId), undefined);
  assert.equal((await call('/access', { session: null })).status, 403);
  assert.equal((await call('/access', { actor: admin })).status, 403);
  assert.equal((await call('/unlock', { actor: admin, body: { pin: fixturePin } })).status, 403);
  assert.equal((await call('/unlock', { body: { pin: fixturePin }, csrf: false })).status, 403);
  assert.equal(
    (await call('/unlock', { body: { pin: '12' } })).body.error.code,
    'INVENTORY_PIN_INVALID',
  );

  const unlocked = await call('/unlock', { body: { pin: fixturePin } });
  assert.equal(unlocked.status, 200);
  assert.equal(unlocked.body.unlocked, true);
  assert.ok(unlocked.body.expiresAt > Date.now());
  assert.ok(unlocked.body.expiresAt <= Date.now() + 15 * 60_000);
  assert.deepEqual(await call('/access'), {
    status: 200,
    body: { unlocked: true, configured: true, expiresAt: unlocked.body.expiresAt },
  });
  assert.equal((await call('/status', { area: 'finance' })).body.unlocked, false);
  assert.deepEqual(await call('/status', { session: 'secondary' }), locked);
  assert.deepEqual(await call('/status', { actor: otherOwner }), locked);

  assert.equal(
    (await call('/unlock', { area: 'finance', session: 'secondary', body: { pin: fixturePin } }))
      .status,
    200,
  );
  assert.deepEqual(await call('/movements', { session: 'secondary' }), locked);
  assert.equal(
    (await call('/unlock', { actor: otherOwner, body: { pin: fixturePin } })).status,
    200,
  );

  assert.equal((await call('/status', { actor: admin })).status, 403);
  assert.deepEqual(await call('/status', { actor: otherOwner }), {
    status: 200,
    body: { ready: false, reason: 'store_url_mismatch' },
  });
  assert.equal(bridgeCalls, 0);
  assert.deepEqual(await call('/status'), {
    status: 200,
    body: { ready: true, connectionId: owner.connection },
  });
  assert.equal((await call('/movements', { body: movement, csrf: false })).status, 403);
  assert.equal(
    (
      await call('/movements', {
        body: { ...movement, lines: [{ catalogItemId: otherOwner.product, quantity: 4 }] },
      })
    ).status,
    400,
  );
  assert.equal(bridgeCalls, 1);

  const uncertain = await call('/movements', { body: movement });
  assert.equal(uncertain.status, 202);
  assert.equal(uncertain.body.movement.status, 'pending');
  assert.equal(uncertain.body.movement.actor, 'Stock owner');
  assert.equal(uncertain.body.movement.error, 'INVENTORY_REMOTE_UNAVAILABLE');
  assert.equal(remoteStock, 24);
  const applied = await call('/movements', { body: movement });
  assert.equal(applied.status, 200);
  assert.equal(applied.body.movement.status, 'applied');
  assert.equal(applied.body.movement.items[0].quantityAfter, 24);
  assert.equal(
    store.listCatalog({ accountId: owner.user.accountId, correlationId: 'fixture' }).items[0]
      .stockQuantity,
    24,
  );
  assert.equal((await call('/movements', { body: movement })).status, 200);
  assert.equal(
    (await call('/movements', { body: { ...movement, reason: 'different' } })).status,
    409,
  );
  assert.deepEqual(requests, [movementId, movementId]);
  assert.equal(remoteStock, 24);

  const rejected = await call('/movements', {
    body: {
      movementId: randomUUID(),
      kind: 'withdrawal',
      lines: [{ catalogItemId: owner.product, quantity: 25 }],
    },
  });
  assert.equal(rejected.status, 409);
  assert.equal(rejected.body.movement.status, 'rejected');
  assert.equal(rejected.body.movement.errorProductId, 41);
  const shared = await call('/movements', {
    body: {
      movementId: randomUUID(),
      kind: 'withdrawal',
      lines: [
        { catalogItemId: variation, quantity: 4 },
        { catalogItemId: owner.product, quantity: 3 },
      ],
    },
  });
  assert.equal(shared.status, 200);
  assert.deepEqual(
    shared.body.movement.items.map((item) => item.stockOwnerId),
    [41, 41],
  );
  assert.equal(remoteStock, 17);
  const catalog = store.listCatalog({
    accountId: owner.user.accountId,
    correlationId: 'fixture',
  }).items;
  assert.equal(catalog.find(({ id }) => id === owner.product).stockQuantity, 17);
  assert.equal(catalog.find(({ id }) => id === variation).stockStatus, 'onbackorder');
  assert.equal(catalog.find(({ id }) => id === variation).stockQuantity, null);
  assert.equal((await call(`/movements/${movementId}`, { actor: otherOwner })).status, 404);
  assert.deepEqual((await call('/movements', { actor: otherOwner })).body, {
    items: [],
    nextCursor: null,
  });
  assert.equal((await call('/movements')).body.items.length, 3);
  assert.deepEqual(
    (await call('/movements?kind=receipt')).body.items.map((item) => item.movementId),
    [movementId],
  );
  assert.deepEqual(
    (await call('/movements?kind=withdrawal')).body.items.map((item) => item.kind),
    ['withdrawal', 'withdrawal'],
  );
  assert.equal((await call('/movements?kind=invalid')).status, 400);
  assert.deepEqual((await call('/movements?kind=receipt', { actor: otherOwner })).body.items, []);
  const receiptCursor = '/movements?kind=receipt&cursor=' + movementId;
  assert.deepEqual((await call(receiptCursor)).body.items, []);
  assert.equal((await call(receiptCursor, { actor: otherOwner })).status, 400);

  health = { status: 401, body: { code: 'INVENTORY_UNAUTHORIZED', message: 'remote text' } };
  assert.deepEqual((await call('/status')).body, { ready: false, reason: 'unauthorized' });
  health = {
    status: 503,
    body: { code: 'INVENTORY_NOT_READY', data: { reason: 'stock_management_disabled' } },
  };
  assert.deepEqual((await call('/status')).body, {
    ready: false,
    reason: 'store_not_ready',
    detail: 'stock_management_disabled',
  });
  health = { status: 503, body: { code: 'INVENTORY_NOT_READY', data: { reason: 'remote text' } } };
  assert.deepEqual((await call('/status')).body, { ready: false, reason: 'store_not_ready' });
  health = { status: 404, body: { code: 'rest_no_route' } };
  assert.deepEqual((await call('/status')).body, { ready: false, reason: 'plugin_missing' });
  health = { status: 403, body: null };
  assert.deepEqual((await call('/status')).body, { ready: false, reason: 'request_blocked' });
  assert.equal(
    store.db
      .prepare(`SELECT COUNT(*) AS count FROM audit_events WHERE action LIKE 'inventory.%'`)
      .get().count,
    3,
  );

  assert.equal((await call('/lock', { body: {}, csrf: false })).status, 403);
  assert.equal((await call('/access')).body.unlocked, true);
  assert.equal((await call('/lock', { body: {} })).status, 204);
  assert.deepEqual(await call('/movements'), locked);
  assert.equal(
    (await call('/status', { area: 'finance', session: 'secondary' })).body.unlocked,
    true,
  );
  assert.equal((await call('/access', { actor: otherOwner })).body.unlocked, true);

  const renewed = await call('/unlock', { body: { pin: fixturePin } });
  assert.equal(renewed.status, 200);
  const expiry = context.mock.method(Date, 'now', () => renewed.body.expiresAt);
  try {
    assert.deepEqual(await call('/movements'), locked);
    assert.equal((await call('/access')).body.expiresAt, null);
  } finally {
    expiry.mock.restore();
  }

  for (const area of ['inventory', 'finance', 'inventory', 'finance']) {
    const failed = await call('/unlock', { area, body: { pin: '111112' } });
    assert.equal(failed.status, 400);
    assert.equal(failed.body.error.code, area.toUpperCase() + '_PIN_INVALID');
  }
  assert.equal(
    (await call('/unlock', { body: { pin: '111112' } })).body.error.code,
    'INVENTORY_PIN_THROTTLED',
  );
  const sharedThrottle = await call('/unlock', { area: 'finance', body: { pin: fixturePin } });
  assert.equal(sharedThrottle.status, 429);
  assert.equal(sharedThrottle.body.error.code, 'FINANCE_PIN_THROTTLED');

  inventoryAccess.lockAccount(otherOwner.user.accountId);
  assert.equal((await call('/access', { actor: otherOwner })).body.expiresAt, null);
});
