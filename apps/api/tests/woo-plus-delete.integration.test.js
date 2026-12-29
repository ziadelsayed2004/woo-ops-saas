import { randomUUID } from 'node:crypto';
import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeCatalogRecord, toCatalogItems } from '@woo-ops/connectors';
import { BridgeError } from '../src/plus-bridge.ts';
import { command, health, pin, plusFixture, product, term } from './woo-plus-fixture.js';

const resources = ['products', 'media', 'categories', 'authors', 'brands'];
const deletion = { id: 12, version: 'v1', action: 'delete' };
const receipt = { id: 12, deleted: true };
const detail = (resource) => ({
  id: 12,
  version: 'v1',
  ...(resource === 'media'
    ? { title: 'Cover', alt: '', url: 'https://example.test/cover.jpg', thumbnail: '' }
    : resource === 'products'
      ? {
          ...product,
          stockStatus: 'instock',
          stockQuantity: null,
          images: [],
          categories: [],
          authors: [],
          brands: [],
        }
      : { ...term, count: 0, image: null }),
});

function catalogPage(connectionId) {
  const categories = [
    { id: 12, name: 'Books' },
    { id: 13, name: 'Keep' },
  ];
  const items = (kind, rows) =>
    toCatalogItems({
      kind,
      page: 1,
      totalPages: 1,
      items: rows.map((row) => normalizeCatalogRecord(kind, row)),
    });
  return {
    connectionId,
    cursor: 'products:5',
    pages: 1,
    items: [
      ...items('categories', categories),
      ...items(
        'products',
        [12, 22].map((id) => ({
          id,
          name: 'Book ' + id,
          type: 'variable',
          status: 'publish',
          price: '9.00',
          categories,
          variations: [id + 1, id + 2],
        })),
      ),
    ],
  };
}

test('Plus requires the owner grant, CSRF, matching account and an exact versioned delete', async (t) => {
  const { call, unlock, owner, admin, other, run } = await plusFixture(t, () =>
    assert.fail('Unexpected bridge request'),
  );
  const input = command(deletion);
  assert.equal((await call('products', input)).status, 403);
  await unlock();
  assert.equal((await call('products', input, admin)).status, 403);
  assert.equal((await call('products', input, owner, 'no')).status, 403);
  assert.equal((await call('unlock', { pin }, other)).status, 200);
  assert.equal((await call('products', input, other)).status, 409);
  for (const resource of resources) {
    for (const invalid of [
      { id: 0 },
      { id: '12' },
      { id: -1 },
      { version: undefined },
      { version: ' ' },
      { action: 'trash' },
      { force: true },
      { accountId: other.accountId },
      resource === 'media' ? { alt: '' } : resource === 'products' ? product : term,
    ]) {
      assert.equal((await call(resource, command({ ...deletion, ...invalid }))).status, 400);
    }
  }
  assert.equal(await run(), false);
});

test('five delete commands use scoped POSTs, exact receipts, durable history and a redacted audit', async (t) => {
  const calls = [];
  const { call, unlock, run, db, owner } = await plusFixture(t, (route, body) => {
    calls.push([route, body]);
    return body ? receipt : detail(route.split('/')[1]);
  });
  await unlock();
  for (const resource of resources) {
    const input = command(deletion);
    const pending = await call(resource, input);
    assert.equal(pending.status, 202);
    assert.equal(pending.body.action, 'delete');
    assert.equal(pending.body.summary, '#12');
    assert.equal((await call(resource, { ...input, data: { ...deletion, id: 13 } })).status, 409);
    await run();
    const op = (await call('operations/' + input.operationId)).body;
    assert.equal(op.status, 'succeeded', JSON.stringify(op));
    assert.equal(op.action, 'delete');
    assert.equal(op.id, 12);
    assert.equal(op.summary, '#12 ' + (detail(resource).name ?? detail(resource).title));
    assert.deepEqual((await call(resource, input)).body, op);
    assert.equal(await run(), false);
    assert.deepEqual(calls.splice(0), [
      ['/' + resource + '/12', undefined],
      ['/' + resource, input],
    ]);
    const audit = db
      .prepare(
        "SELECT actor_id,summary_json FROM audit_events WHERE action='woo-plus.succeeded' AND account_id=? AND target_id=?",
      )
      .get(owner.accountId, input.operationId);
    assert.equal(audit.actor_id, owner.id);
    const summary = JSON.parse(audit.summary_json);
    assert.equal(summary.action, 'delete');
    assert.equal(summary.resource, resource);
    assert.equal(summary.targetId, 12);
    assert.equal(summary.connectionId, owner.connectionId);
    assert.doesNotMatch(audit.summary_json, /version|Cover|Book|https/);
  }
  assert.equal(
    (await call('operations')).body.items.filter((op) => op.action === 'delete').length,
    5,
  );
  assert.equal(
    db.prepare('SELECT count(*) n FROM plus_operations WHERE request_data IS NOT NULL').get().n,
    0,
  );
});

test('only the paired mirror retires the product, children and category, preserving historical orders and snapshots', async (t) => {
  const { store, ctx, owner, other, db, unlock, call, run } = await plusFixture(
    t,
    (route, body) => {
      if (route.includes('?')) throw new BridgeError(503, 'PRODUCTS_UNAVAILABLE');
      return body ? receipt : detail(route.split('/')[1]);
    },
  );
  const connectionId = owner.connectionId;
  const page = catalogPage(connectionId);
  store.upsertCatalogPage(ctx, page);
  const order = store.createManualOrder(ctx, {
    currency: 'EGP',
    customer: { first_name: 'Test' },
    notes: 'Preserve',
    tags: ['priority'],
    lines: [{ productId: '12', name: 'Book 12', quantity: 1, unitPriceMinor: '900' }],
  });
  db.prepare("UPDATE orders SET export_state='exported' WHERE id=?").run(order.id);
  const snapshot = () => db.prepare('SELECT * FROM orders WHERE id=?').get(order.id);
  const before = snapshot();
  const second = randomUUID();
  db.prepare(
    "INSERT INTO connections (id,account_id,platform,store_url,status,created_at,updated_at) VALUES (?,?,'woocommerce','https://second.example.test','active','now','now')",
  ).run(second, owner.accountId);
  store.upsertCatalogPage(ctx, catalogPage(second));
  const otherCtx = { ...ctx, accountId: other.accountId, actorId: other.id };
  store.upsertCatalogPage(otherCtx, catalogPage(other.connectionId));
  await unlock();
  for (const resource of ['products', 'categories']) {
    await call(resource, command(deletion));
    await run();
  }
  assert.deepEqual(snapshot(), before);
  assert.equal(store.listCatalog(ctx, { connectionId }).totalCount, 4);
  assert.equal(store.listCatalog(ctx, { connectionId, categoryIds: ['12'] }).totalCount, 0);
  assert.equal(store.listCatalog(ctx, { connectionId, category: 'Books' }).totalCount, 0);
  for (const row of store.listCatalog(ctx, { connectionId, categoryIds: ['13'] }).items)
    assert.deepEqual(row.categories, [{ id: '13', name: 'Keep' }]);
  assert.equal(store.listCatalog(ctx, { connectionId: second, categoryIds: ['12'] }).totalCount, 6);
  assert.equal(store.listCatalog(otherCtx).totalCount, 8);
  const fallback = (await call('products')).body;
  assert.equal(fallback.snapshot, true);
  assert.deepEqual(
    fallback.items.map((row) => row.id),
    [22],
  );
  assert.deepEqual(fallback.items[0].categories, [{ id: 13, name: 'Keep' }]);
  const state = db
    .prepare('SELECT catalog_cursor,catalog_deleted_count FROM connections WHERE id=?')
    .get(connectionId);
  assert.deepEqual(state, { catalog_cursor: page.cursor, catalog_deleted_count: 4 });
  for (const item of page.items)
    assert.equal(
      db
        .prepare('SELECT source_json FROM catalog_items WHERE id=?')
        .get(owner.accountId + ':' + connectionId + ':' + item.identity).source_json,
      item.sourceJson,
    );
  store.upsertCatalogPage(ctx, { ...page, fetchedAfter: '2000-01-01T00:00:00.000Z' });
  assert.equal(store.listCatalog(ctx, { connectionId }).totalCount, 4);
});

test('deletion before first sync suppresses stale pages and allows a later Woo restoration', async (t) => {
  const { store, ctx, owner, unlock, call, run } = await plusFixture(t, (_, body) =>
    body ? receipt : detail('products'),
  );
  await unlock();
  await call('products', command(deletion));
  await run();
  const page = catalogPage(owner.connectionId);
  store.upsertCatalogPage(ctx, { ...page, fetchedAfter: '2000-01-01T00:00:00.000Z' });
  assert.equal(store.listCatalog(ctx).totalCount, 5);
  assert.throws(
    () => store.createManualOrder(ctx, { lines: [{ productId: '12' }] }),
    /MANUAL_ORDER_CATALOG_ITEM_INVALID/,
  );
  store.upsertCatalogPage(ctx, { ...page, fetchedAfter: new Date().toISOString() });
  assert.equal(store.listCatalog(ctx).totalCount, 8);
});

test('failed preconditions, protected records and unrelated receipts leave the local catalog untouched', async (t) => {
  let response;
  let posts = 0;
  const { store, ctx, owner, unlock, call, run } = await plusFixture(t, (route, body) => {
    if (!body) return detail(route.split('/')[1]);
    posts++;
    if (response instanceof Error) throw response;
    return response;
  });
  store.upsertCatalogPage(ctx, catalogPage(owner.connectionId));
  await unlock();
  const reject = async (resource, data, code, retryable = false) => {
    const input = command(data);
    await call(resource, input);
    await run();
    const op = (await call('operations/' + input.operationId)).body;
    assert.equal(op.action, 'delete');
    assert.equal(op.error, code);
    assert.equal(op.status, 'failed');
    assert.equal(op.retryable, retryable);
    assert.equal(op.id, null);
    assert.equal(store.listCatalog(ctx).totalCount, 8);
  };
  await reject('products', { ...deletion, version: 'old' }, 'STALE_VERSION');
  assert.equal(posts, 0);
  for (const [resource, code] of [
    ['products', 'STALE_VERSION'],
    ['products', 'TRASH_DISABLED'],
    ['media', 'MEDIA_IN_USE'],
    ['categories', 'DEFAULT_TERM'],
    ['brands', 'TERM_IN_USE'],
    ['authors', 'DELETE_REJECTED'],
  ]) {
    response = new BridgeError(409, code);
    await reject(resource, deletion, code);
  }
  for (response of [{ id: 12 }, { id: 12, deleted: false }, { id: 13, deleted: true }])
    await reject('products', deletion, 'PLUS_INVALID_RESPONSE', true);
});

test('delete rejection only recommends an upgrade for a verified old version on this store', async (t) => {
  let reply;
  const calls = [];
  const { unlock, call, run } = await plusFixture(t, (route, body) => {
    calls.push([route, !!body]);
    if (route === '/health') {
      if (reply instanceof Error) throw reply;
      return reply;
    }
    if (body) throw new BridgeError(422, 'INVALID_PAYLOAD');
    return detail('media');
  });
  await unlock();
  for (const [response, expected] of [
    [{ ...health, version: '1.0.2' }, 'PLUS_PLUGIN_OUTDATED'],
    [{ ...health, version: '1.0.3' }, 'PLUS_DELETE_INVALID'],
    [{ ...health, version: '1.0.10' }, 'PLUS_DELETE_INVALID'],
    [{ ...health, storeUrl: 'https://other.example.test/' }, 'PLUS_DELETE_UNVERIFIED'],
    [{ ...health, version: 'unknown' }, 'PLUS_DELETE_UNVERIFIED'],
    [{ version: '1.0.2' }, 'PLUS_DELETE_UNVERIFIED'],
    [new BridgeError(503, 'PLUS_UNAVAILABLE'), 'PLUS_DELETE_UNVERIFIED'],
  ]) {
    reply = response;
    calls.length = 0;
    const input = command(deletion);
    await call('media', input);
    await run();
    const op = (await call('operations/' + input.operationId)).body;
    assert.equal(op.status, 'failed');
    assert.equal(op.error, expected);
    assert.equal(
      op.pluginVersion,
      expected === 'PLUS_DELETE_UNVERIFIED' ? undefined : response.version,
    );
    assert.equal(op.retryable, false);
    const history = (await call('operations')).body.items;
    const recorded = history.find((row) => row.operationId === input.operationId);
    assert.equal(recorded.pluginVersion, op.pluginVersion);
    assert.equal(recorded.error, expected);
    assert.deepEqual(calls, [
      ['/media/12', false],
      ['/media', true],
      ['/health', false],
    ]);
  }
});

test('after lost delivery an interrupted delete recovers with the same command and no second detail fetch', async (t) => {
  const calls = [];
  const { db, store, ctx, owner, unlock, call, run } = await plusFixture(t, (route, body) => {
    calls.push([route, body]);
    if (calls.length === 1) return detail('products');
    if (calls.length === 2) throw new BridgeError(503, 'PLUS_UNAVAILABLE');
    return receipt;
  });
  store.upsertCatalogPage(ctx, catalogPage(owner.connectionId));
  await unlock();
  const input = command(deletion);
  const path = 'operations/' + input.operationId;
  await call('products', input);
  await run();
  db.prepare("UPDATE jobs SET status='dead-lettered' WHERE type='woo-plus.save'").run();
  assert.equal((await call(path)).body.error, 'PLUS_INTERRUPTED');
  await call('lock', {});
  assert.equal((await call(path + '/retry', {})).status, 403);
  await unlock();
  assert.equal((await call(path + '/retry', {})).status, 202);
  await run();
  assert.equal((await call(path)).body.status, 'succeeded');
  assert.deepEqual(calls, [
    ['/products/12', undefined],
    ['/products', input],
    ['/products', input],
  ]);
  assert.equal(store.listCatalog(ctx).totalCount, 5);
});

test('relocking blocks an unsent delete but preserves an in-flight confirmed receipt', async (t) => {
  const calls = [];
  const { store, ctx, owner, unlock, call, run } = await plusFixture(t, async (route, body) => {
    calls.push(route);
    await call('lock', {});
    return body ? receipt : detail('products');
  });
  store.upsertCatalogPage(ctx, catalogPage(owner.connectionId));
  await unlock();
  const input = command(deletion);
  const path = 'operations/' + input.operationId;
  await call('products', input);
  await run();
  assert.deepEqual(calls, ['/products/12']);
  assert.equal(store.listCatalog(ctx).totalCount, 8);
  await unlock();
  assert.equal((await call(path)).body.error, 'PLUS_LOCKED');
  assert.equal((await call(path + '/retry', {})).status, 202);
  await run();
  assert.equal((await call(path)).status, 403);
  await unlock();
  assert.equal((await call(path)).body.status, 'succeeded');
  assert.equal((await call(path + '/retry', {})).status, 409);
  assert.deepEqual(calls, ['/products/12', '/products']);
  assert.equal(store.listCatalog(ctx).totalCount, 5);
});
