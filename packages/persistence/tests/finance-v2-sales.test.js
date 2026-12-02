import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { FinanceV2LedgerRepository, FinanceV2SalesRepository, SqliteStore } from '../dist/index.js';

function fixture(t) {
  const { db } = new SqliteStore(':memory:');
  t.after(() => db.close());
  const now = '2026-11-04T00:00:00.000Z';
  const insertAccount = db.prepare(
    'INSERT INTO accounts(id,name,created_at,updated_at) VALUES(?,?,?,?)',
  );
  insertAccount.run('company', 'Company', now, now);
  insertAccount.run('other', 'Other account', now, now);
  db.prepare(
    'INSERT INTO users(id,email,password_hash,created_at,updated_at) VALUES(?,?,?,?,?)',
  ).run('owner', 'finance@example.test', 'fixture-hash', now, now);
  db.prepare(
    'INSERT INTO account_memberships(account_id,user_id,role,created_at) VALUES(?,?,?,?)',
  ).run('company', 'owner', 'owner', now);
  const insertLedger = db.prepare(
    'INSERT INTO finance_accounts(id,account_id,name,kind,currency,created_at) VALUES(?,?,?,?,?,?)',
  );
  for (const [id, kind] of [
    ['cash', 'cash'],
    ['courier', 'cash'],
    ['pending', 'wallet'],
    ['bank', 'bank'],
  ]) {
    insertLedger.run(id, 'company', id, kind, 'EGP', now);
  }
  insertLedger.run('foreign', 'other', 'foreign', 'cash', 'EGP', now);
  const insertOrder = db.prepare(`INSERT INTO orders
    (id,account_id,order_number,origin,local_status,remote_status,currency,grand_total_minor,
      created_at,updated_at,payment_method_id,payment_method_title,refund_minor)
    VALUES(?,'company',?,?,?,?,?,?,?,?,?,?,?)`);
  const order = (
    id,
    origin,
    status,
    total,
    method = '',
    refunded = '0',
    currency = 'EGP',
    title = '',
  ) =>
    insertOrder.run(
      id,
      id,
      origin,
      origin === 'manual' ? status : 'new',
      origin === 'woo' ? status : null,
      currency,
      total,
      now,
      now,
      method,
      title,
      refunded,
    );
  const insertRefund = db.prepare(`INSERT INTO order_refunds
    (id,account_id,order_id,external_refund_id,amount_minor,source_json,created_at)
    VALUES(?,'company',?,?,?,'{}',?)`);
  const sourceRefund = (id, orderId, total) => insertRefund.run(id, orderId, id, total, now);
  const context = {
    accountId: 'company',
    actorId: 'owner',
    role: 'owner',
    correlationId: 'sales-test',
  };
  const ledger = new FinanceV2LedgerRepository(db);
  const sales = new FinanceV2SalesRepository(db);
  const route = {
    currency: 'EGP',
    companyAccountId: 'cash',
    paymobPendingAccountId: 'pending',
    paymobBankAccountId: 'bank',
  };
  const save = (patch = {}) => sales.saveRouting(context, { routes: [{ ...route, ...patch }] });
  const balance = (id) =>
    ledger.listAccounts(context.accountId).find((account) => account.id === id)?.balance;
  return { context, db, ledger, sales, now, insertLedger, sourceRefund, order, save, balance };
}

test('opening freezes historical net sales by actual destination and resumes without repeating entries', (t) => {
  const { context, db, sales, sourceRefund, order, save, balance } = fixture(t);
  order('old-paymob', 'woo', 'completed', '20000', 'paymob-wallet', '2000');
  sourceRefund('woo-historical', 'old-paymob', '-2000');
  order('old-fully-refunded', 'woo', 'refunded', '1000', 'cash', '1000');
  sourceRefund('woo-full', 'old-fully-refunded', '-1000');
  order('old-manual', 'manual', 'awaiting-payment-proof', '3000', 'COD');
  order('old-cash', 'woo', 'processing', '1500', '', '0', 'EGP', 'Cash');
  order('old-failed', 'woo', 'failed', '7500');
  order('old-unverified-refund', 'woo', 'refunded', '7500');

  assert.equal(sales.preview(context).unroutedOrders, 4);
  assert.throws(() => sales.start(context), /FINANCE_V2_ROUTING_REQUIRED/u);
  assert.throws(
    () => save({ paymentMethods: [{ method: 'COD', accountId: 'foreign' }] }),
    /FINANCE_V2_ROUTING_INVALID/u,
  );
  save({
    paymentMethods: [
      { method: 'cod', accountId: 'courier' },
      { method: 'paymob-wallet', accountId: 'cash' },
    ],
  });
  const preview = sales.preview(context);
  assert.equal(preview.unroutedOrders, 0);
  assert.deepEqual(Object.fromEntries(preview.totals.map((row) => [row.ledgerId, row.netMinor])), {
    bank: '18000',
    cash: '1500',
    courier: '3000',
  });
  assert.equal(sales.start(context).state, 'opening');
  assert.equal(sales.start(context).total, 4);
  assert.deepEqual(sales.workAccounts(), ['company']);
  assert.throws(() => save(), /FINANCE_V2_OPENING_IN_PROGRESS/u);

  assert.deepEqual(sales.step('company', 1), { processed: 1, pending: true });
  order('live-manual', 'manual', 'awaiting-payment-proof', '2000');
  db.prepare("UPDATE orders SET payment_method_id=' CoD ' WHERE id='live-manual'").run();
  for (let i = 0; i < 6; i++) sales.step('company', 1);
  assert.equal(sales.setup(context).state, 'active');
  assert.deepEqual(sales.workAccounts(), []);
  assert.deepEqual(sales.preview(context).totals, preview.totals);
  assert.equal(sales.orders(context, { ledgerId: 'courier' }).items.length, 2);
  assert.equal(sales.orders(context, { paymentMethod: 'cod' }).items.length, 2);
  assert.equal(balance('bank'), '18000');
  assert.equal(balance('courier'), '5000');
  assert.deepEqual(
    sales.refunds(context).items.map((row) => row.outstandingMinor),
    ['0', '0'],
  );
  assert.equal(sales.start(context).processed, 4);
  assert.equal(balance('bank'), '18000');
});

test('recognizes successive Woo updates and new manual orders, defers unknown currencies, and scopes reports', (t) => {
  const { context, db, sales, now, insertLedger, order, save, balance } = fixture(t);
  save({ paymentMethods: [{ method: 'cod', accountId: 'courier' }] });
  assert.equal(sales.start(context).state, 'active');
  assert.equal(save().routes[0].paymentMethods.length, 1);
  assert.throws(
    () =>
      save({
        paymentMethods: [
          { method: 'cod', accountId: 'cash' },
          { method: 'COD', accountId: 'cash' },
        ],
      }),
    /FINANCE_V2_ROUTING_INVALID/u,
  );
  order('woo', 'woo', 'pending', '6000', 'paymob');
  order('manual', 'manual', 'cancelled', '1000', 'cod');
  order('foreign-currency', 'manual', 'confirmed', '7000', 'cash', '0', 'USD');
  db.prepare("UPDATE orders SET remote_status='processing' WHERE id='woo'").run();
  db.prepare(
    "UPDATE orders SET remote_status='cancelled',grand_total_minor='5000' WHERE id='woo'",
  ).run();
  assert.deepEqual(sales.step('company'), { processed: 3, pending: false });
  assert.equal(sales.setup(context).deferredOrders, 1);
  assert.equal(balance('courier'), '1000');
  assert.equal(balance('pending'), '6000');
  assert.equal(sales.orders(context, { pendingOnly: true, limit: 1 }).items[0].id, 'woo');
  const changes = sales.orders(context, { paymentRoute: 'paymob-pending', review: true }).items[0];
  assert.deepEqual(changes.reviewReasons, ['total-changed', 'order-cancelled']);

  for (const [id, kind] of [
    ['usd-cash', 'cash'],
    ['usd-pending', 'wallet'],
    ['usd-bank', 'bank'],
  ]) {
    insertLedger.run(id, 'company', id, kind, 'USD', now);
  }
  save({
    currency: 'USD',
    companyAccountId: 'usd-cash',
    paymobPendingAccountId: 'usd-pending',
    paymobBankAccountId: 'usd-bank',
  });
  assert.deepEqual(sales.workAccounts(), ['company']);
  sales.step('company');
  assert.equal(balance('usd-cash'), '7000');
  assert.equal(sales.setup(context).deferredOrders, 0);

  save({ paymentMethods: [] });
  order('new-default', 'manual', 'confirmed', '300', 'cod');
  sales.step('company');
  assert.equal(balance('cash'), '300');
  assert.equal(balance('courier'), '1000');
  const first = sales.orders(context, { limit: 2 });
  const second = sales.orders(context, { limit: 2, cursor: first.nextCursor });
  assert.equal(
    first.items.some((item) => second.items.some((next) => next.id === item.id)),
    false,
  );
  assert.throws(
    () => sales.orders({ ...context, accountId: 'other' }),
    /FINANCE_PERMISSION_DENIED/u,
  );
});

test('tracks refund evidence and signed payouts independently from order sale recognition', (t) => {
  const { context, db, ledger, sales, sourceRefund, order, save, balance } = fixture(t);
  save();
  sales.start(context);
  order('woo', 'woo', 'processing', '10000', 'paymob');
  order('manual', 'manual', 'confirmed', '2000');
  sales.step('company');
  sourceRefund('live-refund', 'woo', '-700');
  db.prepare("UPDATE orders SET refund_minor='700' WHERE id='woo'").run();
  sales.step('company');
  sales.step('company');
  assert.equal(sales.orders(context, { source: 'woo' }).items[0].refundOutstandingMinor, '700');
  assert.equal(balance('pending'), '10000');
  const create = {
    requestId: 'manual-credit',
    orderId: 'manual',
    date: '2026-11-05',
    amountMinor: '500',
    reason: 'Return',
  };
  assert.equal(sales.registerManualRefund(context, create).amountMinor, '500');
  assert.equal(sales.registerManualRefund(context, create).amountMinor, '500');
  assert.throws(
    () => sales.registerManualRefund(context, { ...create, amountMinor: '600' }),
    /FINANCE_CONFLICT/u,
  );
  assert.throws(
    () =>
      sales.registerManualRefund(context, {
        ...create,
        requestId: 'over-cap',
        amountMinor: '1501',
      }),
    /FINANCE_V2_REFUND_EXCEEDS_SALE/u,
  );
  const payout = ledger.createDraft(context.accountId, context.actorId, {
    requestId: randomUUID(),
    orderId: 'manual',
    refundId: 'manual-credit',
    kind: 'refund-payout',
    date: '2026-11-06',
    ledgerId: 'cash',
    amountMinor: '400',
    reference: 'R-1',
  });
  ledger.postDraft(context.accountId, context.actorId, payout.id);
  const refunded = sales.refunds(context, { source: 'manual' }).items[0];
  assert.equal(refunded.paidMinor, '400');
  assert.equal(refunded.outstandingMinor, '100');
  assert.equal(sales.registerManualRefund(context, create).outstandingMinor, '100');
  assert.equal(sales.orders(context, { source: 'manual' }).items[0].refundOutstandingMinor, '100');
  assert.equal(balance('cash'), '1600');
  ledger.reverseEntry(context.accountId, context.actorId, payout.id, {
    date: '2026-11-07',
    reason: 'Correction',
  });
  assert.equal(sales.refunds(context, { source: 'manual' }).items[0].outstandingMinor, '500');
  db.prepare("UPDATE order_refunds SET amount_minor='-800' WHERE id='live-refund'").run();
  sales.step('company');
  assert.ok(
    sales.orders(context, { review: true }).items[0].reviewReasons.includes('refund-changed'),
  );
  assert.equal(sales.refunds(context, { source: 'woo' }).items[0].amountMinor, '700');
});
