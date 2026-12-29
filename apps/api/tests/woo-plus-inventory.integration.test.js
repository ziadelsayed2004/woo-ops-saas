import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { InventoryRepository } from '@woo-ops/persistence';
import { registerFinanceRoutes } from '../src/finance.ts';
import { registerInventoryRoutes } from '../src/inventory.ts';
import { pin, plusFixture, storeUrl } from './woo-plus-fixture.js';

const alternateUrl = 'https://other-store.example.test/';

async function fixture(t, inventoryUrl = storeUrl) {
  const f = await plusFixture(t, () => assert.fail('No stock request should use Plus credentials'));
  const repo = new InventoryRepository(f.db);
  const requests = [];
  registerFinanceRoutes(f.app, { ...f.deps, repo: f.attempts, active: () => true });
  registerInventoryRoutes(f.app, {
    ...f.deps,
    repo,
    plusGuard: f.access.guard,
    bridge: {
      storeUrl: inventoryUrl,
      async request(route, movement) {
        requests.push(route);
        if (route === '/health') return { status: 200, body: { ready: true } };
        return {
          status: 200,
          body: {
            movementId: movement.movementId,
            items: [
              {
                productId: 41,
                stockOwnerId: 41,
                quantityBefore: 20,
                quantityAfter: 24,
                stockStatus: 'instock',
                stockOwnerStatus: 'instock',
              },
            ],
          },
        };
      },
    },
  });
  const second = randomUUID();
  const now = new Date().toISOString();
  f.db
    .prepare(
      "INSERT INTO connections(id,account_id,platform,store_url,status,created_at,updated_at) VALUES(?,?,'woocommerce',?,'active',?,?)",
    )
    .run(second, f.owner.accountId, alternateUrl, now, now);
  function receipt(connection) {
    const catalogItemId = randomUUID();
    f.db
      .prepare(
        "INSERT INTO catalog_items (id, account_id, connection_id, kind, external_id, name, sku, source_json, source_hash, created_at, updated_at) VALUES (?, ?, ?, 'product', '41', 'Book', 'B41', ?, 'fixture', ?, ?)",
      )
      .run(
        catalogItemId,
        f.owner.accountId,
        connection,
        JSON.stringify({ source: { stock_quantity: 20 } }),
        now,
        now,
      );
    return { movementId: randomUUID(), kind: 'receipt', lines: [{ catalogItemId, quantity: 4 }] };
  }
  const bundled = (path, body, actor, csrf) =>
    f.api('inventory/' + path, body, actor, csrf, { 'X-Inventory-Scope': 'woo-plus' });
  return { ...f, bundled, requests, repo, second, receipt };
}

test('Plus grants stock operations without unlocking standalone inventory or finance and never inherits their grants', async (t) => {
  const { api, call, unlock, bundled, owner, other, admin, requests, receipt } = await fixture(t);
  const movement = receipt(owner.connectionId);
  const detail = 'movements/' + movement.movementId;
  assert.equal((await bundled('status')).status, 403);
  assert.equal((await unlock()).status, 200);
  assert.equal((await api('inventory/access')).body.unlocked, false);
  assert.equal((await api('finance/status')).body.unlocked, false);
  assert.equal((await api('inventory/movements', movement)).status, 403);
  assert.equal((await bundled('movements', movement, owner, 'no')).status, 403);
  for (const actor of [other, admin, { ...owner, binding: other.binding }]) {
    assert.equal((await bundled('status', undefined, actor)).status, 403);
  }
  assert.deepEqual(requests, []);
  assert.deepEqual((await bundled('status')).body, {
    ready: true,
    connectionId: owner.connectionId,
  });
  const applied = await bundled('movements', movement);
  assert.equal(applied.status, 200);
  assert.equal(applied.body.movement.status, 'applied');
  assert.deepEqual((await bundled('movements', movement)).body, applied.body);
  assert.deepEqual((await bundled(detail)).body, applied.body);
  assert.deepEqual((await bundled('movements?kind=receipt')).body.items, [applied.body.movement]);
  assert.equal((await api('inventory/unlock', { pin })).status, 200);
  assert.equal((await call('lock', {})).status, 204);
  for (const [path, body] of [['status'], ['movements'], [detail], ['movements', movement]]) {
    const result = await bundled(path, body);
    assert.equal(result.status, 403);
    assert.equal(result.body.error.code, 'PLUS_LOCKED');
  }
  assert.deepEqual((await api('inventory/' + detail)).body, applied.body);
  assert.deepEqual(requests, ['/health', '/movements']);
});

test('expired Plus grants and revoked owner sessions cannot use bundled stock', async (t) => {
  const { unlock, bundled, db, owner, requests } = await fixture(t);
  const {
    body: { expiresAt },
  } = await unlock();
  const clock = t.mock.method(Date, 'now', () => expiresAt);
  assert.equal((await bundled('status')).status, 403);
  clock.mock.restore();
  assert.equal((await unlock()).status, 200);
  db.prepare('UPDATE sessions SET revoked_at=? WHERE account_id=? AND user_id=?').run(
    new Date().toISOString(),
    owner.accountId,
    owner.id,
  );
  assert.equal((await bundled('status')).status, 403);
  assert.deepEqual(requests, []);
});

test('Plus history, cursor, detail, and movement replay stay bound to the current Woo store', async (t) => {
  const { bundled, unlock, repo, ctx, second, requests, receipt } = await fixture(t);
  const old = receipt(second);
  repo.reserve(ctx, old, second);
  await unlock();
  assert.deepEqual((await bundled('movements')).body.items, []);
  assert.equal((await bundled('movements?cursor=' + old.movementId)).status, 400);
  assert.equal((await bundled('movements/' + old.movementId)).status, 404);
  assert.equal((await bundled('movements', old)).status, 409);
  assert.equal((await bundled('movements', { ...old, movementId: randomUUID() })).status, 400);
  assert.deepEqual(requests, []);
});

test('a valid inventory bridge targeting another active store cannot be used through Plus', async (t) => {
  const { bundled, unlock, second, requests, receipt, repo, ctx } = await fixture(t, alternateUrl);
  await unlock();
  assert.deepEqual((await bundled('status')).body, { ready: false, reason: 'store_url_mismatch' });
  const wrong = receipt(second);
  const denied = await bundled('movements', wrong);
  assert.equal(denied.status, 409);
  assert.equal(denied.body.error.code, 'INVENTORY_NOT_CONFIGURED');
  assert.equal(repo.get(ctx, wrong.movementId), undefined);
  assert.deepEqual(requests, []);
});
