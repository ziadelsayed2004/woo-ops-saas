import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { SqliteStore, ManualOrderImports } from '@woo-ops/persistence';
import { AuthService } from '../src/auth.js';
import { createApiJobRunner } from '../src/job-runner.js';

const fixture = () => {
  const store = new SqliteStore(':memory:');
  const auth = new AuthService(store.db);
  const user = auth.register(
    'import-owner@example.test',
    'correct horse battery staple',
    'Imports',
  );
  const context = {
    accountId: user.accountId,
    actorId: user.id,
    role: 'owner',
    correlationId: randomUUID(),
  };
  const connectionId = randomUUID();
  const now = new Date().toISOString();
  store.db
    .prepare(
      "INSERT INTO connections (id, account_id, platform, store_url, status, created_at, updated_at) VALUES (?, ?, 'woocommerce', 'https://import.example.test', 'active', ?, ?)",
    )
    .run(connectionId, user.accountId, now, now);
  store.upsertCatalogPage(context, {
    connectionId,
    cursor: 'done',
    pages: 1,
    items: ['00123', 'P-002'].map((sku, index) => ({
      identity: `product:${index + 10}`,
      kind: 'product',
      externalId: String(index + 10),
      name: `Product ${index}`,
      sku,
      parentExternalId: null,
      sourceJson: JSON.stringify({
        categories: ['Books'],
        source: {
          id: index + 10,
          name: `Product ${index}`,
          price: index === 0 ? '100.00' : '50.00',
          tax_status: 'taxable',
          tax_class: '',
        },
      }),
    })),
  });
  store.replaceWooShippingRates(context, connectionId, [
    {
      zoneId: '1',
      methodId: '5',
      title: 'Shipping',
      stateCode: 'EGC',
      amountMinor: '1000',
      currency: 'EGP',
      taxStatus: 'taxable',
    },
  ]);
  const policy = {
    version: 1,
    enabled: true,
    currency: 'EGP',
    pricesIncludeTax: false,
    roundAtSubtotal: false,
    basedOn: 'shipping',
    shippingTaxClass: 'inherit',
    taxClasses: [],
    base: { country: 'EG', state: 'C', city: '', postcode: '' },
    rates: [
      {
        id: '1',
        country: 'EG',
        state: '',
        postcodes: [],
        cities: [],
        rate: '14.0000',
        name: 'VAT',
        priority: 1,
        order: 0,
        compound: false,
        shipping: true,
        taxClass: '',
      },
    ],
  };
  store.replaceWooTaxPolicy(context, connectionId, policy);
  return { store, auth, context, connectionId, policy, imports: new ManualOrderImports(store) };
};
const row = (reference, overrides = {}) => ({
  row: 2,
  reference,
  name: 'أحمد محمد',
  phone: '01001234567',
  email: '',
  governorate: 'EGC',
  city: 'Cairo',
  address: 'Street 1',
  sku: '00123',
  quantity: '2',
  shipping: '',
  notes: '',
  ...overrides,
});

test('preview groups products, freezes exact store tax, resumes safely and never duplicates orders or changes catalog', async () => {
  const { store, imports, context } = fixture();
  try {
    const catalog = store.db.prepare('SELECT * FROM catalog_items').all();
    const result = imports.preview(context, [
      row('BATCH-001'),
      row('BATCH-001', {
        row: 3,
        name: '',
        phone: '',
        governorate: '',
        city: '',
        address: '',
        sku: 'P-002',
        quantity: '1',
      }),
      row('BATCH-002', { row: 4 }),
    ]);
    assert.deepEqual(result.issues, []);
    assert.equal(result.batch.orderCount, 2);
    assert.equal(result.batch.lineCount, 3);
    assert.equal(
      imports.preview(context, [
        row('BATCH-001'),
        row('BATCH-001', {
          row: 3,
          name: '',
          phone: '',
          governorate: '',
          city: '',
          address: '',
          sku: 'P-002',
          quantity: '1',
        }),
        row('BATCH-002', { row: 4 }),
      ]).batch.id,
      result.batch.id,
    );
    assert.equal(result.batch.orders[0].totalMinor, '29640');
    const queued = imports.commit(context, result.batch.id);
    assert.equal(queued.jobId, imports.commit(context, result.batch.id).jobId);
    assert.equal(store.db.prepare('SELECT COUNT(*) AS n FROM orders').get().n, 0);
    imports.processNext(context.accountId, queued.id, queued.jobId, 'simulate-before-crash');
    assert.equal(store.db.prepare('SELECT COUNT(*) AS n FROM orders').get().n, 1);

    // The pending reference was previewed by an older release.
    const snapshot = store.db
      .prepare('SELECT snapshot_json FROM manual_imports WHERE account_id = ? AND id = ?')
      .get(context.accountId, queued.id);
    const oldPreview = JSON.parse(snapshot.snapshot_json);
    oldPreview[1].input.localStatus = 'awaiting-payment-proof';
    store.db
      .prepare('UPDATE manual_imports SET snapshot_json = ? WHERE account_id = ? AND id = ?')
      .run(JSON.stringify(oldPreview), context.accountId, queued.id);
    const runner = createApiJobRunner(store, { concurrency: 1 });
    await runner.drain({ maxJobs: 2 });
    const completed = imports.status(context, queued.id);
    assert.equal(completed.status, 'completed');
    assert.equal(completed.completedCount, 2);
    assert.equal(store.db.prepare('SELECT COUNT(*) AS n FROM orders').get().n, 2);
    imports.processNext(context.accountId, queued.id, queued.jobId, 'replay');
    assert.equal(store.db.prepare('SELECT COUNT(*) AS n FROM orders').get().n, 2);
    assert.equal(
      imports.preview(context, [row('BATCH-001')]).issues[0].code,
      'MANUAL_IMPORT_REFERENCE_EXISTS',
    );
    const orders = store.db
      .prepare('SELECT origin, local_status, normalized_json FROM orders')
      .all();
    for (const order of orders) {
      assert.equal(order.origin, 'manual');
      assert.equal(order.local_status, 'confirmed');
      const saved = JSON.parse(order.normalized_json);
      assert.equal(saved.localStatus, 'confirmed');
      assert.equal(saved.payment.status, 'pending');
    }
    const normalized = JSON.parse(orders[0].normalized_json);
    assert.equal(normalized.syncPolicy, 'never');
    assert.equal(normalized.inventoryPolicy, 'ignore');
    assert.equal(normalized.amounts.taxMinor, '3640');
    assert.equal(normalized.billing.phone, '01001234567');
    assert.deepEqual(store.db.prepare('SELECT * FROM catalog_items').all(), catalog);
    assert.equal(
      store.getAnalyticsSummary(context, { source: 'manual' }).currencies[0].orderCount,
      2,
    );
    assert.equal(store.getAnalyticsSummary(context, { source: 'woo' }).currencies.length, 0);
    const category = store.getAnalyticsBreakdown(context, {
      source: 'manual',
      dimension: 'category',
    });
    assert.equal(category.items[0].key, 'Books');
    assert.equal(category.items[0].orderCount, 2);
    const manualJob = store.getAnalyticsSummary(context, { source: 'manual' }).freshness.jobId;
    const wooJob = store.enqueueJob(context, {
      id: randomUUID(),
      type: 'analytics.rebuild',
      idempotencyKey: 'woo-only-rebuild',
      payload: { source: 'woo' },
    });
    store.db
      .prepare('UPDATE jobs SET updated_at = ? WHERE id = ?')
      .run('2099-01-01T00:00:00.000Z', wooJob.id);
    assert.equal(
      store.getAnalyticsSummary(context, { source: 'manual' }).freshness.jobId,
      manualJob,
    );
    assert.equal(store.getAnalyticsSummary(context, { source: 'woo' }).freshness.jobId, wooJob.id);
    assert.ok(
      imports.status(context, queued.id).orders.every((order) => /^MAN-/u.test(order.orderNumber)),
    );
    store.resetAccountOperationalData(context);
    assert.equal(store.db.prepare('SELECT COUNT(*) AS n FROM manual_imports').get().n, 0);
  } finally {
    store.db.close();
  }
});

test('validation prevents wrong SKU, inconsistent groups, stale price/taxes, privilege or tenant bypass', () => {
  const { store, imports, context, auth, policy, connectionId } = fixture();
  try {
    assert.equal(
      imports.preview(context, [row('R', { sku: 'OTHER-ACCOUNT-SKU' })]).issues[0].code,
      'MANUAL_IMPORT_SKU_INVALID',
    );
    assert.equal(
      imports.preview(context, [row('R'), row('R', { row: 3, address: 'Different' })]).issues[0]
        .code,
      'MANUAL_IMPORT_GROUP_CONFLICT',
    );
    const preview = imports.preview(context, [row('R')]).batch;
    const other = auth.register(
      'other-import@example.test',
      'correct horse battery staple',
      'Other',
    );
    const otherContext = { ...context, accountId: other.accountId, actorId: other.id };
    assert.throws(() => imports.status(otherContext, preview.id), /NOT_FOUND/);
    assert.throws(() => imports.commit(otherContext, preview.id), /NOT_FOUND/);
    store.db
      .prepare(
        "UPDATE account_memberships SET permissions_json = '[\"orders:read\"]', role = 'admin' WHERE user_id = ?",
      )
      .run(context.actorId);
    assert.throws(() => imports.commit(context, preview.id), /PERMISSION_DENIED/);
    store.db
      .prepare(
        "UPDATE account_memberships SET permissions_json = NULL, role = 'owner' WHERE user_id = ?",
      )
      .run(context.actorId);
    store.db
      .prepare(
        "UPDATE catalog_items SET source_json = json_set(source_json, '$.source.price', '101.00') WHERE external_id = '10'",
      )
      .run();
    assert.throws(() => imports.commit(context, preview.id), /CATALOG_PRICE_CHANGED/);
    store.db
      .prepare(
        "UPDATE catalog_items SET source_json = json_set(source_json, '$.source.price', '100.00') WHERE external_id = '10'",
      )
      .run();
    store.db
      .prepare(
        "UPDATE catalog_items SET source_json = json_set(source_json, '$.source.tax_status', 'none') WHERE external_id = '10'",
      )
      .run();
    assert.throws(() => imports.commit(context, preview.id), /STORE_TAX_SETTINGS_CHANGED/);
    store.db
      .prepare(
        "UPDATE catalog_items SET source_json = json_set(source_json, '$.source.tax_status', 'taxable') WHERE external_id = '10'",
      )
      .run();
    store.replaceWooTaxPolicy(context, connectionId, { ...policy, pricesIncludeTax: true });
    assert.throws(() => imports.commit(context, preview.id), /STORE_TAX_SETTINGS_CHANGED/);
    assert.equal(store.db.prepare('SELECT COUNT(*) AS n FROM orders').get().n, 0);
    imports.cancel(context, preview.id);
    assert.throws(() => imports.commit(context, preview.id), /CANCELLED/);
  } finally {
    store.db.close();
  }
});

test('cancelling a partial import preserves saved orders, refreshes manual analytics and stops remaining work', async () => {
  const { store, imports, context } = fixture();
  try {
    const draft = imports.preview(context, [row('PART-1'), row('PART-2', { row: 3 })]).batch;
    imports.cancel(context, draft.id);
    assert.equal(
      imports.preview(context, [row('PART-1'), row('PART-2', { row: 3 })]).batch.status,
      'preview',
    );
    const queued = imports.commit(context, draft.id);
    imports.processNext(context.accountId, queued.id, queued.jobId, 'partial');
    const stopped = imports.cancel(context, draft.id);
    assert.equal(stopped.status, 'cancelled');
    assert.equal(stopped.completedCount, 1);
    assert.ok(stopped.orders[0].orderNumber.startsWith('MAN-'));
    assert.equal(stopped.orders[1].orderNumber, null);
    assert.throws(
      () => imports.processNext(context.accountId, queued.id, queued.jobId, 'cancelled'),
      /CANCELLED/,
    );
    await createApiJobRunner(store, { concurrency: 1 }).drain({ maxJobs: 3 });
    assert.equal(store.db.prepare('SELECT COUNT(*) AS n FROM orders').get().n, 1);
    assert.equal(
      store.getAnalyticsSummary(context, { source: 'manual' }).currencies[0].orderCount,
      1,
    );
    assert.equal(store.getAnalyticsSummary(context, { source: 'woo' }).currencies.length, 0);
  } finally {
    store.db.close();
  }
});

test('a variation SKU retains its parent product, fixed variation price and inherited tax and category', async () => {
  const { store, imports, context, connectionId } = fixture();
  try {
    store.upsertCatalogPage(context, {
      connectionId,
      cursor: 'variation',
      pages: 1,
      items: [
        {
          identity: 'variation:100',
          kind: 'variation',
          externalId: '100',
          parentExternalId: '10',
          name: 'Book variant',
          sku: 'VAR-001',
          sourceJson: JSON.stringify({ source: { id: 100, price: '25.00', tax_class: 'parent' } }),
        },
      ],
    });
    const draft = imports.preview(context, [
      row('VAR-ORDER', { sku: 'VAR-001', quantity: '3' }),
    ]).batch;
    assert.equal(draft.orders[0].totalMinor, '9690');
    imports.commit(context, draft.id);
    await createApiJobRunner(store, { concurrency: 1 }).drain({ maxJobs: 2 });
    assert.equal(imports.status(context, draft.id).status, 'completed');
    const order = JSON.parse(
      store.db.prepare('SELECT normalized_json FROM orders').get().normalized_json,
    );
    assert.equal(order.lines[0].productId, '10');
    assert.equal(order.lines[0].variationId, '100');
    assert.equal(order.lines[0].unitPriceMinor, '2500');
    assert.equal(
      store.getAnalyticsBreakdown(context, { source: 'manual', dimension: 'category' }).items[0]
        .key,
      'Books',
    );
  } finally {
    store.db.close();
  }
});
