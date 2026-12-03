import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { SqliteStore } from '../dist/index.js';

const directory = mkdtempSync(join(tmpdir(), 'woo-manual-orders-'));
const store = new SqliteStore(join(directory, 'manual.sqlite'));
const accountId = randomUUID();
const otherAccountId = randomUUID();
const actorId = randomUUID();
const assigneeId = randomUUID();
const otherActorId = randomUUID();
const now = new Date().toISOString();
for (const [id, name] of [
  [accountId, 'Manual account'],
  [otherAccountId, 'Other account'],
])
  store.db
    .prepare('INSERT INTO accounts (id, name, created_at, updated_at) VALUES (?, ?, ?, ?)')
    .run(id, name, now, now);
for (const [id, email, account] of [
  [actorId, 'manual@example.test', accountId],
  [assigneeId, 'operator@example.test', accountId],
  [otherActorId, 'other@example.test', otherAccountId],
]) {
  store.db
    .prepare(
      'INSERT INTO users (id, email, password_hash, created_at, updated_at) VALUES (?, ?, ?, ?, ?) ',
    )
    .run(id, email, 'test-hash', now, now);
  store.db
    .prepare(
      'INSERT INTO account_memberships (account_id, user_id, role, created_at) VALUES (?, ?, ?, ?)',
    )
    .run(account, id, id === actorId || id === otherActorId ? 'admin' : 'operator', now);
}
const context = { accountId, actorId, correlationId: randomUUID(), role: 'admin' };
const input = {
  currency: 'egp',
  customer: { first_name: 'عميل', last_name: 'تجريبي', email: 'customer@example.test' },
  billing: { address_1: 'Test street', city: 'Cairo' },
  shipping: { address_1: 'Delivery street', city: 'Giza' },
  payment: { method: 'cod', title: 'Cash on delivery' },
  shippingMethod: { methodId: 'flat_rate', title: 'Standard', collectedMinor: '1500' },
  lines: [
    {
      name: 'Test product',
      sku: 'SKU-1',
      quantity: 2,
      unitPriceMinor: '12500',
      discountMinor: '500',
      taxMinor: '250',
    },
  ],
  shippingCollectedMinor: '1500',
  taxMinor: '100',
  discountMinor: '300',
  feesMinor: '50',
  tags: ['manual', 'priority'],
  notes: 'Call before delivery',
  assigneeId,
};

test('manual orders use local invariants, sequence numbers, and common queries', () => {
  const order = store.createManualOrder(context, input);
  assert.equal(order.origin, 'manual');
  assert.equal(order.localStatus, 'confirmed');
  assert.equal(order.orderNumber, 'MAN-000001');
  assert.equal(order.syncPolicy, 'never');
  assert.equal(order.inventoryPolicy, 'ignore');
  assert.equal(order.connectionId, null);
  assert.equal(order.externalOrderId, null);
  assert.equal(order.currency, 'EGP');
  assert.equal(order.grandTotalMinor, '26100');
  assert.deepEqual(order.tags, ['manual', 'priority']);
  assert.equal(order.assigneeId, assigneeId);
  assert.equal(store.db.prepare('SELECT COUNT(*) AS count FROM connections').get().count, 0);
  const result = store.queryOrders(context, {
    filter: { field: 'origin', operator: 'equals', value: 'manual' },
  });
  assert.equal(result.items.length, 1);
  assert.equal(result.items[0].id, order.id);
});

test('manual updates remain local and mark an exported/documented order stale', () => {
  const before = store.getOrder(context, store.queryOrders(context).items[0].id);
  const orderId = before.id;
  store.db
    .prepare("UPDATE orders SET export_state = 'exported' WHERE account_id = ? AND id = ?")
    .run(accountId, orderId);
  const updated = store.updateManualOrder(context, orderId, {
    version: 1,
    localStatus: 'cancelled',
    notes: 'Customer confirmed address',
    tags: ['manual', 'packed'],
  });
  assert.equal(updated.localStatus, 'cancelled');
  assert.equal(updated.exportState, 'changed-after-export');
  assert.equal(updated.version, 2);
  assert.deepEqual(updated.amounts, before.amounts);
  assert.deepEqual(updated.lines, before.lines);
  assert.equal(typeof updated.staleExportAt, 'string');
  assert.equal(updated.syncPolicy, 'never');
  assert.equal(updated.inventoryPolicy, 'ignore');
  assert.equal(Array.isArray(updated.notesHistory), true);
  assert.equal(updated.notesHistory.length, 2);
  assert.throws(
    () => store.updateManualOrder(context, orderId, { version: 1, localStatus: 'confirmed' }),
    /MANUAL_ORDER_VERSION_CONFLICT/,
  );
  assert.throws(
    () => store.updateOrderLocalWorkflow(context, orderId, { version: 2, localStatus: 'packed' }),
    /STATUS_INVALID/,
  );
  assert.equal(store.getOrder(context, orderId).localStatus, 'cancelled');
});

test('payment proofs are immutable, account scoped, and manual-order only', () => {
  const orderId = store.queryOrders(context).items[0].id;
  const proof = store.createManualPaymentProof(context, {
    id: randomUUID(),
    orderId,
    relativePath: `${accountId}/${orderId}/proof.png`,
    filename: 'transfer.png',
    mimeType: 'image/png',
    byteSize: 42,
    checksum: 'a'.repeat(64),
  });
  assert.equal(proof.orderId, orderId);
  assert.equal(store.getManualPaymentProof(context, orderId)?.checksum, 'a'.repeat(64));
  assert.equal(
    store.getManualPaymentProof(
      {
        accountId: otherAccountId,
        actorId: otherActorId,
        correlationId: randomUUID(),
        role: 'admin',
      },
      orderId,
    ),
    null,
  );
  assert.throws(
    () => store.createManualPaymentProof(context, { ...proof, id: randomUUID() }),
    /UNIQUE/,
  );
});

test('manual order writes validate account membership and never cross account boundaries', () => {
  assert.equal(
    store.getOrder({ accountId: otherAccountId, actorId, correlationId: randomUUID() }, 'missing'),
    null,
  );
  assert.throws(
    () =>
      store.createManualOrder(context, {
        ...input,
        lines: [{ ...input.lines[0], discountMinor: '999999' }],
      }),
    /MANUAL_ORDER_DISCOUNT_INVALID/,
  );
  assert.throws(
    () => store.createManualOrder(context, { ...input, assigneeId: randomUUID() }),
    /MANUAL_ORDER_ASSIGNEE_INVALID/,
  );
});

test('a synchronized catalog pins manual order identity and source price', () => {
  const connectionId = randomUUID();
  store.db
    .prepare(
      'INSERT INTO connections (id, account_id, platform, store_url, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
    )
    .run(connectionId, accountId, 'woocommerce', 'https://manual.test', 'active', now, now);
  store.upsertCatalogPage(context, {
    connectionId,
    cursor: 'products:1',
    pages: 1,
    items: [
      {
        identity: 'product:50:variation:base',
        kind: 'product',
        externalId: '50',
        parentExternalId: null,
        name: 'Catalog product',
        sku: 'CAT-50',
        sourceJson: JSON.stringify({ source: { price: '125.00', stock_status: 'instock' } }),
      },
    ],
  });
  const catalogOrder = store.createManualOrder(context, {
    ...input,
    lines: [{ ...input.lines[0], productId: '50' }],
  });
  assert.equal(catalogOrder.syncPolicy, 'never');
  assert.throws(
    () =>
      store.createManualOrder(context, {
        ...input,
        lines: [{ ...input.lines[0], productId: '50', unitPriceMinor: '1' }],
      }),
    /MANUAL_ORDER_CATALOG_PRICE_CHANGED/,
  );
});

test('optional blank notes create successfully and can be cleared without erasing note history', () => {
  for (const notes of ['', '   ']) {
    const order = store.createManualOrder(context, {
      ...input,
      notes,
      lines: [{ ...input.lines[0], productId: '50' }],
    });
    assert.equal(order.notes, '');
    assert.equal(order.notesHistory.length, 0);
    const updated = store.updateManualOrder(context, order.id, { version: 1, notes: '' });
    assert.equal(updated.notes, '');
  }
  const existing = store.createManualOrder(context, {
    ...input,
    lines: [{ ...input.lines[0], productId: '50' }],
  });
  const cleared = store.updateManualOrder(context, existing.id, { version: 1, notes: '' });
  assert.equal(cleared.notes, '');
  assert.equal(cleared.notesHistory.length, 1);
  assert.throws(
    () =>
      store.createManualOrder(context, {
        ...input,
        notes: ' '.repeat(5001),
        lines: [{ ...input.lines[0], productId: '50' }],
      }),
    /NOTES_INVALID/,
  );
});

test('bulk workflow actions cannot assign a third status to a manual order', () => {
  const order = store.createManualOrder(context, {
    currency: 'EGP',
    lines: [{ name: 'Catalog product', productId: '50', quantity: 1, unitPriceMinor: '12500' }],
    localStatus: 'cancelled',
  });
  const selection = store.createSelection(context, { mode: 'explicit', orderIds: [order.id] });
  for (const [action, parameters] of [
    ['update-local-status', { status: 'packed' }],
    ['mark-export-ready', {}],
  ]) {
    const job = store.createBulkJob(context, {
      selectionId: selection.id,
      action,
      parameters,
      idempotencyKey: randomUUID(),
    });
    const item = store.claimNextBulkItem(context, job.id);
    assert.equal(item.orderId, order.id);
    assert.throws(
      () => store.applyBulkItem(context, job.id, item.orderId),
      /MANUAL_ORDER_STATUS_INVALID/,
    );
    const unchanged = store.getOrder(context, order.id);
    assert.equal(unchanged.localStatus, 'cancelled');
    assert.equal(unchanged.version, order.version);
  }
});

test('upgrading legacy manual statuses preserves cancellations, payment and Woo workflow', () => {
  const path = join(directory, 'legacy-status.sqlite');
  let database = new SqliteStore(path);
  const unaffectedContext = {
    accountId: otherAccountId,
    actorId: otherActorId,
    correlationId: randomUUID(),
    role: 'admin',
  };
  try {
    for (const [account, actor, email] of [
      [accountId, actorId, 'legacy-status@example.test'],
      [otherAccountId, otherActorId, 'current-status@example.test'],
    ]) {
      database.db
        .prepare('INSERT INTO accounts (id, name, created_at, updated_at) VALUES (?, ?, ?, ?)')
        .run(account, 'Status fixture', now, now);
      database.db
        .prepare(
          'INSERT INTO users (id, email, password_hash, created_at, updated_at) VALUES (?, ?, ?, ?, ?)',
        )
        .run(actor, email, 'fixture', now, now);
      database.db
        .prepare(
          'INSERT INTO account_memberships (account_id, user_id, role, created_at) VALUES (?, ?, ?, ?)',
        )
        .run(account, actor, 'admin', now);
    }
    database.db.prepare('DELETE FROM schema_migrations WHERE version = 30').run();
    const manualInput = {
      currency: 'EGP',
      payment: { methodId: 'bacs', status: 'pending' },
      lines: [{ name: 'Legacy fixture', quantity: 2, unitPriceMinor: '1700' }],
    };
    const statuses = [
      ['awaiting-payment-proof', 'confirmed'],
      ['new', 'confirmed'],
      ['canceled', 'cancelled'],
      ['wc-cancelled', 'cancelled'],
      ['cancelled', 'cancelled'],
    ];
    const orders = statuses.map(([legacyStatus, expectedStatus]) => {
      const order = database.createManualOrder(context, manualInput);
      database.db
        .prepare(
          "UPDATE orders SET local_status = ?, normalized_json = json_set(normalized_json, '$.localStatus', ?) WHERE account_id = ? AND id = ?",
        )
        .run(legacyStatus, legacyStatus, accountId, order.id);
      return { order, expectedStatus };
    });
    const unaffected = database.createManualOrder(unaffectedContext, manualInput);
    const connectionId = randomUUID();
    database.db
      .prepare(
        "INSERT INTO connections (id, account_id, platform, store_url, status, created_at, updated_at) VALUES (?, ?, 'woocommerce', 'https://legacy-status.example.test', 'active', ?, ?)",
      )
      .run(connectionId, accountId, now, now);
    const wooId = database.upsertRemoteOrder(context, connectionId, {
      externalOrderId: '101',
      orderNumber: 'W-101',
      remoteStatus: 'processing',
      currency: 'EGP',
      grandTotalMinor: '12500',
      createdAt: now,
      modifiedAt: now,
      customer: {},
      billing: {},
      shipping: {},
      lines: [],
      refunds: [],
      sourceJson: '{"id":101}',
      sourceHash: 'status-fixture-hash',
    });
    database.db
      .prepare(
        "UPDATE orders SET local_status = 'awaiting-payment-proof' WHERE account_id = ? AND id = ?",
      )
      .run(accountId, wooId);
    database.db.close();

    database = new SqliteStore(path);
    assert.equal(database.healthSnapshot().schemaVersion, 32);
    for (const { order, expectedStatus } of orders) {
      const migrated = database.getOrder(context, order.id);
      assert.equal(migrated.localStatus, expectedStatus);
      assert.equal(migrated.payment.status, 'pending');
      assert.equal(migrated.grandTotalMinor, order.grandTotalMinor);
      assert.equal(migrated.orderNumber, order.orderNumber);
    }
    assert.equal(database.getOrder(context, wooId).localStatus, 'awaiting-payment-proof');
    assert.equal(database.getOrder(context, wooId).remoteStatus, 'processing');
    assert.equal(database.getOrder(unaffectedContext, unaffected.id).localStatus, 'confirmed');
    const matching = database.queryOrders(context, {
      filter: {
        op: 'and',
        children: [
          { field: 'origin', operator: 'equals', value: 'manual' },
          { field: 'localStatus', operator: 'equals', value: 'confirmed' },
        ],
      },
    });
    assert.equal(matching.items.length, 2);
    const jobs = database.db
      .prepare("SELECT account_id, payload_json FROM jobs WHERE type = 'analytics.rebuild'")
      .all();
    assert.equal(jobs.length, 1);
    assert.equal(jobs[0].account_id, accountId);
    assert.equal(JSON.parse(jobs[0].payload_json).source, 'manual');
  } finally {
    database.db.close();
  }
});

test.after(() => {
  store.db.close();
  rmSync(directory, { recursive: true, force: true });
});
