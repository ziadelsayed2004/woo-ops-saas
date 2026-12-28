import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { schemaVersion, SqliteStore } from '../dist/index.js';

const directory = mkdtempSync(join(tmpdir(), 'woo-analytics-facts-'));
const store = new SqliteStore(join(directory, 'analytics.sqlite'));
const accountId = randomUUID();
const otherAccountId = randomUUID();
const actorId = randomUUID();
const otherActorId = randomUUID();
const now = new Date().toISOString();
for (const [id, name] of [
  [accountId, 'Analytics account'],
  [otherAccountId, 'Other analytics account'],
])
  store.db
    .prepare('INSERT INTO accounts (id, name, created_at, updated_at) VALUES (?, ?, ?, ?)')
    .run(id, name, now, now);
for (const [id, email, account] of [
  [actorId, 'analytics@example.test', accountId],
  [otherActorId, 'other-analytics@example.test', otherAccountId],
]) {
  store.db
    .prepare(
      'INSERT INTO users (id, email, password_hash, created_at, updated_at) VALUES (?, ?, ?, ?, ?)',
    )
    .run(id, email, 'test-hash', now, now);
  store.db
    .prepare(
      'INSERT INTO account_memberships (account_id, user_id, role, created_at) VALUES (?, ?, ?, ?)',
    )
    .run(account, id, 'admin', now);
}
const context = { accountId, actorId, role: 'admin', correlationId: randomUUID() };
const otherContext = {
  accountId: otherAccountId,
  actorId: otherActorId,
  role: 'admin',
  correlationId: randomUUID(),
};

test('cost rules are effective-dated and analytics facts rebuild deterministically', () => {
  assert.equal(schemaVersion, 37);
  store.createCostRule(context, {
    scope: 'product',
    key: 'p1',
    currency: 'EGP',
    amountMinor: '500',
    source: 'supplier-a',
    effectiveFrom: '2026-01-01T00:00:00.000Z',
    effectiveTo: '2026-07-01T00:00:00.000Z',
  });
  const currentRule = store.createCostRule(context, {
    scope: 'product',
    key: 'p1',
    currency: 'EGP',
    amountMinor: '700',
    source: 'supplier-b',
    effectiveFrom: '2026-07-01T00:00:00.000Z',
  });
  store.createCostRule(context, {
    scope: 'shipping',
    key: 'courier',
    currency: 'EGP',
    amountMinor: '150',
    source: 'carrier',
    effectiveFrom: '2026-01-01T00:00:00.000Z',
  });
  store.createCostRule(context, {
    scope: 'payment',
    key: 'cod',
    currency: 'EGP',
    amountMinor: '40',
    source: 'gateway',
    effectiveFrom: '2026-01-01T00:00:00.000Z',
  });
  assert.equal(currentRule.version, 2);
  assert.throws(
    () =>
      store.createCostRule(context, {
        scope: 'product',
        key: 'p1',
        currency: 'EGP',
        amountMinor: '900',
        source: 'overlap',
        effectiveFrom: '2026-08-01T00:00:00.000Z',
      }),
    /COST_RULE_DATE_OVERLAP/,
  );
  assert.equal(store.listCostRules(otherContext).length, 0);

  const order = store.createManualOrder(context, {
    currency: 'EGP',
    customer: { name: 'Customer One', email: 'customer@example.com' },
    shipping: { state: 'Cairo' },
    payment: { methodId: 'cod' },
    shippingMethod: { methodId: 'courier' },
    lines: [{ productId: 'p1', name: 'Tracked product', quantity: 2, unitPriceMinor: '1500' }],
    shippingCollectedMinor: '300',
    discountMinor: '100',
    taxMinor: '250',
  });
  const first = store.rebuildAnalyticsFacts(context, { source: 'manual' });
  assert.equal(first.ordersIncluded, 1);
  assert.equal(first.factsWritten, 1);
  assert.equal(first.snapshotsWritten, 1);
  const snapshots = store.listOrderCostSnapshots(context, String(order.id));
  assert.equal(snapshots.length, 1);
  assert.equal(snapshots[0].ruleId, currentRule.id);
  assert.equal(snapshots[0].unitCostMinor, '700');
  const summary = store.getAnalyticsSummary(context, { source: 'manual' });
  assert.equal(summary.currencies.length, 1);
  assert.equal(summary.currencies[0].currency, 'EGP');
  assert.equal(summary.currencies[0].totals.cogsMinor, '1400');
  assert.equal(summary.currencies[0].totals.contributionProfitMinor, '1610');
  assert.equal(
    store.getAnalyticsSummary(context, { shippingMethod: 'courier' }).currencies.length,
    1,
  );
  assert.equal(store.getAnalyticsSummary(context, { product: 'p1' }).currencies.length, 1);
  assert.equal(store.getAnalyticsSummary(context, { status: 'confirmed' }).currencies.length, 1);
  assert.equal(store.getAnalyticsBreakdown(context, { dimension: 'product' }).items[0].key, 'p1');
  assert.equal(
    store.getAnalyticsBreakdown(context, { dimension: 'localStatus' }).items[0].key,
    'confirmed',
  );
  assert.equal(
    store.getAnalyticsBreakdown(context, { dimension: 'exportState' }).items[0].key,
    'never-exported',
  );
  assert.equal(
    store.getAnalyticsBreakdown(context, { dimension: 'governorate' }).items[0].key,
    'Cairo',
  );
  assert.equal(
    store.getAnalyticsBreakdown(context, { dimension: 'customer' }).items[0].key,
    'customer@example.com',
  );
  assert.equal(store.getAnalyticsTimeseries(context, { source: 'manual' }).items.length, 1);
  const firstOverride = store.createCostOverride(context, order.id, {
    lineId: 'manual-line-1',
    currency: 'EGP',
    unitCostMinor: '800',
    reason: 'Supplier correction',
  });
  const secondOverride = store.createCostOverride(context, order.id, {
    lineId: 'manual-line-1',
    currency: 'EGP',
    unitCostMinor: '900',
    reason: 'Final invoice received',
  });
  assert.notEqual(firstOverride.id, secondOverride.id);
  assert.equal(store.listCostOverrides(context, order.id).length, 2);
  assert.throws(
    () =>
      store.db
        .prepare(
          'INSERT INTO order_cost_overrides (id, account_id, order_id, line_id, currency, unit_cost_minor, reason, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
        )
        .run(
          randomUUID(),
          accountId,
          order.id,
          'manual-line-1',
          'EGP',
          '1x',
          'invalid fixture',
          actorId,
          now,
        ),
    /CHECK constraint failed/,
  );
  store.rebuildAnalyticsFacts(context, { source: 'manual' });
  assert.equal(
    store.getAnalyticsSummary(context, { source: 'manual' }).currencies[0].totals.cogsMinor,
    '1800',
  );
  assert.throws(() => store.listCostOverrides(otherContext, order.id), /ORDER_NOT_FOUND/);
  assert.equal(
    store.getAnalyticsBreakdown(context, { source: 'manual', dimension: 'source' }).items[0].key,
    'manual',
  );
  const beforeSecond = store
    .listAnalyticsFacts(context, { source: 'manual' })
    .map(({ rebuiltAt, ...fact }) => fact);
  const second = store.rebuildAnalyticsFacts(context, { source: 'manual' });
  assert.equal(second.snapshotsWritten, 0);
  assert.deepEqual(
    beforeSecond,
    store.listAnalyticsFacts(context, { source: 'manual' }).map(({ rebuiltAt, ...fact }) => fact),
  );
  store.createManualOrder(context, {
    currency: 'USD',
    lines: [{ productId: 'p1', name: 'USD product', quantity: 1, unitPriceMinor: '2000' }],
  });
  store.rebuildAnalyticsFacts(context);
  const combined = store.getAnalyticsSummary(context);
  assert.deepEqual(
    combined.currencies.map(({ currency }) => currency),
    ['EGP', 'USD'],
  );
  assert.equal(store.getAnalyticsBreakdown(context, { dimension: 'source' }).items.length, 2);
  assert.equal(store.listAnalyticsFacts(otherContext).length, 0);
});

test('product breakdown counts line sales rather than repeating whole order totals', () => {
  store.createManualOrder(context, {
    currency: 'EGP',
    lines: [
      { productId: 'book-a', name: 'Book A', quantity: 2, unitPriceMinor: '1000' },
      { productId: 'book-b', name: 'Book B', quantity: 1, unitPriceMinor: '500' },
    ],
    shippingCollectedMinor: '300',
  });
  store.createManualOrder(context, {
    currency: 'EGP',
    lines: [{ productId: 'book-a', name: 'Book A', quantity: 1, unitPriceMinor: '1000' }],
  });
  store.rebuildAnalyticsFacts(context, { source: 'manual' });
  const byProduct = store.getAnalyticsBreakdown(context, {
    source: 'manual',
    dimension: 'product',
  });
  const bookA = byProduct.items.find((item) => item.key === 'book-a');
  const bookB = byProduct.items.find((item) => item.key === 'book-b');
  assert.equal(bookA?.totals.grossSalesMinor, '3000');
  assert.equal(bookA?.lineCount, 3);
  assert.equal(bookA?.orderCount, 2);
  assert.equal(bookA?.label, 'Book A');
  assert.equal(bookB?.totals.grossSalesMinor, '500');
  assert.equal(bookB?.lineCount, 1);
  assert.equal(bookA?.totals.shippingCollectedMinor, '0');
  assert.equal(bookB?.totals.shippingCollectedMinor, '0');
  assert.equal(store.getAnalyticsBreakdown(otherContext, { dimension: 'product' }).items.length, 0);
});

test('daily book sales isolate lines, dates, currency, order source and account', () => {
  const connectionId = randomUUID();
  store.db
    .prepare(
      "INSERT INTO connections (id,account_id,platform,store_url,status,created_at,updated_at) VALUES (?,?,'woocommerce','https://books.example.test','active',?,?)",
    )
    .run(connectionId, accountId, now, now);
  const book = {
    productId: 15,
    name: 'Biology',
    sku: 'BIO',
    quantity: 2,
    subtotalMinor: '3000',
    totalMinor: '2900',
    taxMinor: '45',
  };
  const add = (id, day, lines, remoteStatus = 'processing', currency = 'EGP') =>
    store.upsertRemoteOrder(context, connectionId, {
      externalOrderId: String(id),
      orderNumber: String(id),
      createdAt: `2026-08-${day}T10:00:00.000Z`,
      modifiedAt: now,
      currency,
      remoteStatus,
      grandTotalMinor: '99999',
      customer: {},
      billing: {},
      shipping: {},
      lines,
      refunds: [],
      sourceJson: JSON.stringify({ id }),
      sourceHash: `hash-${id}`,
    });
  add(1, '20', [book, book, { ...book, sku: 'BIO2', productId: 150 }]);
  add(2, '20', [book]);
  add(3, '21', [book]);
  add(4, '22', [book], 'cancelled');
  add(5, '20', [book], 'completed', 'USD');
  store.createManualOrder(context, {
    currency: 'EGP',
    lines: [
      {
        productId: '15',
        name: 'Biology',
        sku: 'BIO',
        quantity: 1,
        unitPriceMinor: '1300',
        taxMinor: '50',
        discountMinor: '100',
      },
    ],
  });
  store.rebuildAnalyticsFacts(context);
  const query = { dimension: 'product', dailyProductKey: '15', currency: 'EGP', source: 'woo' };
  const daily = store.getAnalyticsBreakdown(context, query).items;
  assert.deepEqual(
    daily.map(({ date, sku, orderCount, lineCount, totals }) => [
      date,
      sku,
      orderCount,
      lineCount,
      totals.netMerchandiseMinor,
      totals.discountMinor,
    ]),
    [
      ['2026-08-20', 'BIO', 2, 6, '8700', '300'],
      ['2026-08-21', 'BIO', 1, 2, '2900', '100'],
    ],
  );
  const filtered = store.getAnalyticsBreakdown(context, {
    ...query,
    from: '2026-08-21',
    to: '2026-08-21',
  });
  assert.deepEqual(filtered.items, [daily[1]]);
  assert.equal(
    store.getAnalyticsBreakdown(context, { ...query, source: 'manual' }).items[0].totals
      .netMerchandiseMinor,
    '1200',
  );
  assert.equal(
    store.getAnalyticsBreakdown(context, { ...query, dailyProductKey: '1' }).items.length,
    0,
  );
  assert.equal(store.getAnalyticsBreakdown(otherContext, query).items.length, 0);
});

test('upgrading queues one full book refresh per populated account and preserves old facts', () => {
  const path = join(directory, 'before-books.sqlite');
  const legacy = new SqliteStore(path);
  try {
    for (const id of [accountId, otherAccountId]) {
      legacy.db
        .prepare('INSERT INTO accounts (id, name, created_at, updated_at) VALUES (?, ?, ?, ?)')
        .run(id, 'Fixture', now, now);
    }
    legacy.db
      .prepare(
        'INSERT INTO users (id, email, password_hash, created_at, updated_at) VALUES (?, ?, ?, ?, ?)',
      )
      .run(actorId, 'reader@example.test', 'fixture', now, now);
    legacy.db
      .prepare(
        "INSERT INTO account_memberships (account_id, user_id, role, created_at) VALUES (?, ?, 'admin', ?)",
      )
      .run(accountId, actorId, now);
    for (const name of ['Book one', 'Book two']) {
      legacy.createManualOrder(context, {
        currency: 'EGP',
        lines: [{ name, quantity: 1, unitPriceMinor: '100' }],
      });
    }
    legacy.rebuildAnalyticsFacts(context);
    legacy.db.exec('DELETE FROM schema_migrations WHERE version = 37');
  } finally {
    legacy.db.close();
  }
  for (let pass = 0; pass < 2; pass++) {
    const upgraded = new SqliteStore(path);
    try {
      const jobs = upgraded.db
        .prepare(
          "SELECT account_id, payload_json, status FROM jobs WHERE type='analytics.rebuild' AND idempotency_key='book-sales-37'",
        )
        .all();
      assert.equal(jobs.length, 1);
      assert.equal(jobs[0].account_id, accountId);
      assert.equal(jobs[0].status, 'queued');
      assert.deepEqual(JSON.parse(jobs[0].payload_json), {});
      assert.equal(upgraded.listAnalyticsFacts(context).length, 2);
      if (!pass) upgraded.db.exec('DELETE FROM schema_migrations WHERE version = 37');
    } finally {
      upgraded.db.close();
    }
  }
});

test.after(() => {
  store.db.close();
  rmSync(directory, { recursive: true, force: true });
});
