import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { encryptCredentialEnvelope } from '@woo-ops/connectors';
import { SqliteStore } from '@woo-ops/persistence';
import { createApiJobRunner } from '../src/job-runner.js';
import { createWooSyncEffect, healthCheckWooConnection } from '../src/woo-sync.js';

const directory = mkdtempSync(join(tmpdir(), 'woo-sync-integration-'));
const store = new SqliteStore(join(directory, 'sync.sqlite'));
const accountId = randomUUID();
const actorId = randomUUID();
const connectionId = randomUUID();
const now = '2026-08-31T10:00:00.000Z';
const encryptionKey = Buffer.alloc(32, 13).toString('base64');
const context = { accountId, actorId, role: 'admin', correlationId: randomUUID() };
const worker = { accountId, correlationId: randomUUID() };

store.db
  .prepare('INSERT INTO accounts (id, name, created_at, updated_at) VALUES (?, ?, ?, ?)')
  .run(accountId, 'Sync account', now, now);
store.db
  .prepare(
    'INSERT INTO users (id, email, password_hash, created_at, updated_at) VALUES (?, ?, ?, ?, ?)',
  )
  .run(actorId, 'sync-owner@example.test', 'fixture', now, now);
store.db
  .prepare(
    'INSERT INTO account_memberships (account_id, user_id, role, created_at) VALUES (?, ?, ?, ?)',
  )
  .run(accountId, actorId, 'admin', now);
store.db
  .prepare(
    `INSERT INTO connections (id, account_id, platform, store_url, status, encrypted_credentials, created_at, updated_at)
     VALUES (?, ?, 'woocommerce', ?, 'active', ?, ?, ?)`,
  )
  .run(
    connectionId,
    accountId,
    'https://sync-shop.example.test',
    JSON.stringify(
      encryptCredentialEnvelope({ key: 'ck_sync_read', secret: 'cs_sync_secret' }, encryptionKey),
    ),
    now,
    now,
  );

const order = (id) => ({
  id,
  number: `SYNC-${id}`,
  status: 'processing',
  currency: 'EGP',
  total: id === 1 ? '125.00' : '225.00',
  date_created_gmt: '2026-08-30T08:00:00.000Z',
  date_modified_gmt: `2026-08-30T08:0${id}:00.000Z`,
  billing: { email: `sync-${id}@example.test` },
  shipping: { city: 'Cairo' },
  line_items: [
    {
      id,
      product_id: 100 + id,
      variation_id: 0,
      name: `Sync product ${id}`,
      sku: `SYNC-${id}`,
      quantity: 1,
      subtotal: id === 1 ? '125.00' : '225.00',
      total: id === 1 ? '125.00' : '225.00',
      total_tax: '0.00',
    },
  ],
  refunds: [],
});

const response = (body, totalPages = 1) =>
  new Response(JSON.stringify(body), { headers: { 'x-wp-totalpages': String(totalPages) } });

test('Woo sync health, resumable checkpoints, retry classification, and reconciliation are durable', async () => {
  let failSecondOrderPage = true;
  let reconcileMode = false;
  const calls = [];
  const request = async (url, init) => {
    const parsed = new URL(String(url));
    calls.push({ url: parsed, init });
    assert.equal(init.method, 'GET');
    if (parsed.pathname.endsWith('/system_status'))
      return response({ version: '9.8.0', environment: { wp_version: '6.7.2' } });
    if (parsed.pathname.endsWith('/settings/general'))
      return response([
        { id: 'woocommerce_calc_taxes', value: 'no' },
        { id: 'woocommerce_currency', value: 'EGP' },
        { id: 'woocommerce_price_num_decimals', value: '2' },
        { id: 'woocommerce_default_country', value: 'EG:C' },
      ]);
    if (parsed.pathname.endsWith('/products'))
      return response([
        {
          id: 101,
          name: 'Sync product',
          type: 'simple',
          variations: [],
          categories: [{ id: 7, name: 'Clothing' }],
        },
      ]);
    if (parsed.pathname.endsWith('/categories')) return response([{ id: 7, name: 'Clothing' }]);
    if (parsed.pathname.endsWith('/tags')) return response([{ id: 8, name: 'Featured' }]);
    if (parsed.pathname.endsWith('/shipping_classes'))
      return response([{ id: 9, name: 'Standard' }]);
    if (parsed.pathname.endsWith('/woo-ops/export-status'))
      return response({
        version: 1,
        bridgeVersion: '1.8.0',
        items: String(parsed.searchParams.get('ids'))
          .split(',')
          .map((id) => ({
            id: Number(id),
            key: 'woe_order_exported',
            status: reconcileMode && id === '1' ? 'exported' : 'not_exported',
            source: 'algolplus_order_meta',
          })),
      });
    if (parsed.pathname.endsWith('/orders')) {
      const page = Number(parsed.searchParams.get('page'));
      if (reconcileMode) return response([order(1)]);
      if (page === 1) return response([order(1)], 2);
      if (page === 2 && failSecondOrderPage) {
        failSecondOrderPage = false;
        throw new Error('fetch failed');
      }
      return response([order(2)], 2);
    }
    throw new Error(`unexpected endpoint ${parsed.pathname}`);
  };
  const options = {
    encryptionKey,
    request,
    resolveHost: async () => [{ address: '93.184.216.34' }],
    overlapSeconds: 300,
  };
  const execution = {
    accountId,
    correlationId: randomUUID(),
    signal: new AbortController().signal,
    isCancellationRequested: () => false,
    reportProgress: () => undefined,
  };

  const healthy = await healthCheckWooConnection(store, context, connectionId, options);
  assert.equal(healthy.healthStatus, 'healthy');
  assert.equal(healthy.platformVersion, '9.8.0');
  assert.equal(healthy.wordpressVersion, '6.7.2');
  assert.equal(healthy.syncStatus, 'idle');

  const initialJob = store.enqueueJob(worker, {
    id: randomUUID(),
    type: 'sync.initial',
    idempotencyKey: 'sync-resume-initial',
    payload: { connectionId },
    maxAttempts: 3,
  });
  const effect = createWooSyncEffect(store, options);
  await assert.rejects(effect(initialJob, execution), /fetch failed/);
  const failedRun = store.getSyncRun(worker, initialJob.id);
  assert.equal(failedRun.status, 'failed');
  assert.equal(failedRun.errorCategory, 'network');
  assert.match(failedRun.cursor, /"phase":"orders"/u);
  assert.match(failedRun.cursor, /"page":2/u);
  assert.equal(failedRun.items, 5);
  assert.equal(store.getConnection(context, connectionId).syncStatus, 'failed');

  await effect(initialJob, execution);
  const completedRun = store.getSyncRun(worker, initialJob.id);
  assert.equal(completedRun.status, 'succeeded');
  assert.equal(completedRun.items, 6);
  assert.match(completedRun.cursor, /"phase":"complete"/u);
  assert.equal(store.getConnection(context, connectionId).syncStatus, 'succeeded');
  assert.equal(store.getWooTaxPolicy(context).policy.enabled, false);
  assert.equal(store.getWooTaxPolicy(context).error, null);
  assert.equal(
    store.db
      .prepare('SELECT COUNT(*) AS count FROM catalog_items WHERE account_id = ?')
      .get(accountId).count,
    4,
  );
  assert.equal(
    store.db.prepare('SELECT COUNT(*) AS count FROM orders WHERE account_id = ?').get(accountId)
      .count,
    2,
  );
  assert.deepEqual(
    store
      .queryOrders(worker, { includeFacets: true })
      .facets.find((facet) => facet.field === 'category')?.values,
    [{ value: 'Clothing', count: 1 }],
  );

  const orderOnlyCallStart = calls.length;
  const orderOnlyJob = store.enqueueJob(worker, {
    id: randomUUID(),
    type: 'sync.incremental',
    idempotencyKey: 'sync-orders-only-60s',
    payload: { connectionId, scope: 'orders' },
    maxAttempts: 2,
  });
  await effect(orderOnlyJob, execution);
  const orderOnlyPaths = calls.slice(orderOnlyCallStart).map(({ url }) => url.pathname);
  assert.ok(orderOnlyPaths.some((path) => path.endsWith('/orders')));
  assert.equal(
    orderOnlyPaths.some(
      (path) =>
        path.endsWith('/products') ||
        path.endsWith('/categories') ||
        path.endsWith('/tags') ||
        path.endsWith('/shipping_classes') ||
        path.includes('/shipping/zones'),
    ),
    false,
  );
  assert.equal(
    orderOnlyPaths.some((path) => path.includes('/settings/') || path.includes('/taxes')),
    false,
  );
  assert.equal(
    store.db
      .prepare('SELECT COUNT(*) AS count FROM jobs WHERE account_id = ? AND id = ?')
      .get(accountId, `analytics-${orderOnlyJob.id}`).count,
    0,
  );
  store.db
    .prepare("UPDATE jobs SET status = 'succeeded', progress = 100 WHERE account_id = ? AND id = ?")
    .run(accountId, orderOnlyJob.id);

  reconcileMode = true;
  const reconcileJob = store.enqueueJob(worker, {
    id: randomUUID(),
    type: 'sync.reconcile',
    idempotencyKey: 'sync-reconcile-1',
    payload: { connectionId },
    maxAttempts: 2,
  });
  await effect(reconcileJob, execution);
  assert.equal(store.getSyncRun(worker, reconcileJob.id).status, 'succeeded');
  const reconciledOrder = store.db
    .prepare('SELECT normalized_json FROM orders WHERE external_order_id = ?')
    .get('1');
  assert.equal(JSON.parse(reconciledOrder.normalized_json).remoteExportStatus, 'exported');
  assert.equal(
    JSON.parse(reconciledOrder.normalized_json).remoteExportStatusSource,
    'algolplus_order_meta',
  );
  assert.equal(
    store.db.prepare('SELECT remote_deleted_at FROM orders WHERE external_order_id = ?').get('2')
      .remote_deleted_at !== null,
    true,
  );
  assert.equal(store.getConnection(context, connectionId).syncDeletedCount, 1);
  assert.ok(calls.every(({ init }) => init.redirect === 'manual'));
  store.db
    .prepare(
      "UPDATE jobs SET status = 'succeeded', progress = 100 WHERE account_id = ? AND id IN (?, ?)",
    )
    .run(accountId, initialJob.id, reconcileJob.id);
  store.db
    .prepare(
      "UPDATE jobs SET status = 'succeeded', progress = 100 WHERE account_id = ? AND type = 'analytics.rebuild'",
    )
    .run(accountId);
});

test('API runner wires sync jobs to the durable effect and keeps failures observable', async () => {
  const job = store.enqueueJob(worker, {
    id: randomUUID(),
    type: 'sync.incremental',
    idempotencyKey: 'sync-incremental-runner',
    payload: { connectionId },
    maxAttempts: 1,
  });
  const runner = createApiJobRunner(store, {
    concurrency: 1,
    pollIntervalMs: 10,
    effects: {
      sync: createWooSyncEffect(store, {
        encryptionKey,
        request: async (url, init) => {
          assert.equal(init.method, 'GET');
          const parsed = new URL(String(url));
          if (parsed.pathname.endsWith('/orders')) return response([]);
          if (
            parsed.pathname.endsWith('/products') ||
            parsed.pathname.endsWith('/products/categories') ||
            parsed.pathname.endsWith('/products/tags') ||
            parsed.pathname.endsWith('/products/shipping_classes')
          )
            return response([]);
          throw new Error('WOO_UNEXPECTED_INCREMENTAL_ENDPOINT');
        },
        resolveHost: async () => [{ address: '93.184.216.34' }],
      }),
    },
  });
  await runner.drain({ maxJobs: 1 });
  assert.equal(store.getJob(context, job.id).status, 'succeeded');
  assert.equal(store.getSyncRun(worker, job.id).status, 'succeeded');
});

test('automatic order polls recover from legacy failed cursors and zero page hints without losing orders', async () => {
  const failedId = randomUUID();
  store.beginSyncRun(worker, { id: failedId, connectionId, type: 'incremental' });
  store.updateSyncRun(worker, failedId, {
    cursor: JSON.stringify({
      phase: 'orders',
      page: 77,
      modifiedAfter: '2099-01-01T00:00:00.000Z',
      lastModifiedAt: '2099-02-01T00:00:00.000Z',
    }),
    pages: 76,
  });
  store.failSyncRun(worker, failedId, {
    errorCode: 'WOO_SCHEMA_INVALID:pagination',
    errorCategory: 'schema',
  });
  // Remote updates must not replace local operator workflow/export history.
  store.db
    .prepare(
      "UPDATE orders SET local_status = 'confirmed', export_state = 'exported' WHERE account_id = ? AND external_order_id = '1'",
    )
    .run(accountId);
  const calls = [];
  let empty = true;
  const items = Array.from({ length: 101 }, (_, index) => ({
    ...order(index === 0 ? 1 : 3),
    id: index === 0 ? 1 : 1000 + index,
    number: `RECOVER-${index}`,
    date_modified_gmt: '2026-08-31T08:03:00.000Z',
  }));
  const effect = createWooSyncEffect(store, {
    encryptionKey,
    request: async (url, init) => {
      assert.equal(init.method, 'GET');
      const parsed = new URL(String(url));
      if (parsed.pathname.endsWith('/woo-ops/export-status'))
        return new Response('{}', { status: 404 });
      assert.ok(parsed.pathname.endsWith('/orders'));
      assert.notEqual(parsed.searchParams.get('modified_after'), '2099-01-01T00:00:00.000Z');
      calls.push(Number(parsed.searchParams.get('page')));
      const offset = (Number(parsed.searchParams.get('page')) - 1) * 100;
      return response(empty ? [] : items.slice(offset, offset + 100), 0);
    },
    resolveHost: async () => [{ address: '93.184.216.34' }],
  });
  const execution = {
    accountId,
    correlationId: randomUUID(),
    signal: new AbortController().signal,
    isCancellationRequested: () => false,
    reportProgress: () => undefined,
  };
  for (let cycle = 0; cycle < 2; cycle += 1) {
    const job = store.enqueueJob(worker, {
      id: randomUUID(),
      type: 'sync.incremental',
      idempotencyKey: `recovery-poll-${cycle}`,
      payload: { connectionId, scope: 'orders' },
      maxAttempts: 5,
    });
    await effect(job, execution);
    assert.equal(store.getSyncRun(worker, job.id).status, 'succeeded');
    assert.equal(store.getSyncRun(worker, job.id).items, empty ? 0 : 101);
    const beforeReplay = calls.length;
    await effect(job, execution);
    assert.equal(calls.length, beforeReplay);
    empty = false;
  }
  assert.deepEqual(calls, [1, 1, 2]);
  assert.equal(store.getSyncRun(worker, failedId).status, 'failed');
  const local = store.db
    .prepare(
      "SELECT local_status, export_state FROM orders WHERE account_id = ? AND external_order_id = '1'",
    )
    .get(accountId);
  assert.equal(local.local_status, 'confirmed');
  assert.equal(local.export_state, 'exported');
  assert.equal(store.getConnection(context, connectionId).syncStatus, 'succeeded');
});

test('invalid retry cursors are recorded as sync failures instead of leaving a running sync run', async () => {
  const id = randomUUID();
  store.beginSyncRun(worker, { id, connectionId, type: 'incremental' });
  store.updateSyncRun(worker, id, { cursor: '{' });
  const effect = createWooSyncEffect(store, { encryptionKey });
  await assert.rejects(
    effect(
      {
        id,
        accountId,
        type: 'sync.incremental',
        payload: { connectionId, scope: 'orders' },
      },
      { correlationId: randomUUID() },
    ),
    /SYNC_CURSOR_INVALID/,
  );
  const run = store.getSyncRun(worker, id);
  assert.equal(run.status, 'failed');
  assert.equal(run.errorCode, 'SYNC_CURSOR_INVALID');
});

test('catalog cleanup waits for a complete authoritative product sweep and keeps distinct SKUs', async () => {
  const seed = (externalId, sku, kind = 'product', parentExternalId = null) => ({
    identity: `${kind}:${externalId}`,
    kind,
    externalId,
    parentExternalId,
    name: 'Shared name',
    sku,
    sourceJson: JSON.stringify({ price: '300.00' }),
  });
  store.upsertCatalogPage(worker, {
    connectionId,
    cursor: 'legacy-catalog',
    pages: 1,
    items: [
      seed('20001', null),
      seed('20002', 'B-1'),
      seed('20003', 'B-2'),
      seed('20004', null, 'variation', '20001'),
    ],
  });
  store.db
    .prepare('UPDATE catalog_items SET updated_at = ? WHERE connection_id = ?')
    .run(now, connectionId);
  let mode = 'repeated';
  const productPages = [];
  const effect = createWooSyncEffect(store, {
    encryptionKey,
    resolveHost: async () => [{ address: '93.184.216.34' }],
    request: async (url, init) => {
      assert.equal(init.method, 'GET');
      const { pathname, searchParams } = new URL(String(url));
      if (!pathname.endsWith('/products')) return response([], 0);
      const page = Number(searchParams.get('page'));
      productPages.push(page);
      if (page === 2 && mode === 'interrupted') throw new Error('fetch failed');
      const id = page === 1 || mode === 'repeated' ? 20002 : 20003;
      return response(
        [
          {
            id,
            name: 'Shared name',
            sku: id === 20002 ? 'B-1' : 'B-2',
            type: 'simple',
            price: '300.00',
          },
        ],
        2,
      );
    },
  });
  const execution = {
    accountId,
    correlationId: randomUUID(),
    signal: new AbortController().signal,
    isCancellationRequested: () => false,
    reportProgress: () => undefined,
  };
  const newJob = () =>
    store.enqueueJob(worker, {
      id: randomUUID(),
      type: 'sync.initial',
      idempotencyKey: randomUUID(),
      payload: { connectionId },
    });
  const visible = () =>
    store
      .listCatalog(worker, { search: 'Shared name' })
      .items.map((item) => item.externalId)
      .sort();
  await effect(newJob(), execution);
  assert.deepEqual(visible(), ['20001', '20002', '20003', '20004']);
  mode = 'interrupted';
  const job = newJob();
  await assert.rejects(effect(job, execution), /fetch failed/u);
  assert.deepEqual(visible(), ['20001', '20002', '20003', '20004']);
  mode = 'complete';
  await effect(job, execution);
  assert.deepEqual(visible(), ['20002', '20003']);
  assert.deepEqual(productPages, [1, 2, 1, 2, 2]);
  assert.deepEqual(
    store.listCatalog(worker, { search: 'Shared name' }).items.map((item) => item.sku),
    ['B-1', 'B-2'],
  );
  assert.equal(
    store.db
      .prepare('SELECT COUNT(*) AS count FROM catalog_items WHERE connection_id = ? AND name = ?')
      .get(connectionId, 'Shared name').count,
    4,
  );
});

test.after(() => {
  if (store.db.open) store.db.close();
  rmSync(directory, { recursive: true, force: true });
});
