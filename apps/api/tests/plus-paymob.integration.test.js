import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import express from 'express';
import ExcelJS from 'exceljs';
import { SqliteStore, migratePlusPaymob, PaymobRepository } from '@woo-ops/persistence';
import { registerPlusPaymob } from '../src/plus-paymob.ts';

const time = '2026-01-01T23:59:59Z';
const context = { accountId: 'a', actorId: 'u', role: 'owner', correlationId: 'cid' };
const status = {
  installed: true,
  active: true,
  mode: 'test',
  lastCallbackAt: time,
  callbackAvailable: true,
  inquiryAvailable: true,
  gateways: [{ id: 'paymob-card', title: 'Card', enabled: true, key: 'not-for-ui' }],
  secret: 'not-for-ui',
};
const fact = (id, fields = {}) => ({
  transactionId: String(id),
  amountMinor: '10055',
  refundMinor: '0',
  status: 'paid',
  currency: 'EGP',
  createdAt: time,
  verifiedAt: time,
  method: 'card',
  ...fields,
});
const fixture = async (t, path = ':memory:') => {
  const db = new SqliteStore(path).db.native;
  migratePlusPaymob(db);
  db.exec(`INSERT INTO accounts(id,name,created_at,updated_at) VALUES ('a','Store','now','now'),('b','Other','now','now');
 INSERT INTO users(id,email,password_hash,created_at,updated_at) VALUES ('u','owner@example.invalid','x','now','now');
 INSERT INTO account_memberships(account_id,user_id,role,created_at) VALUES ('a','u','owner','now');
 INSERT INTO connections(id,account_id,platform,store_url,status,created_at,updated_at) VALUES
 ('c','a','woocommerce','https://store.invalid','active','now','now'),('d','a','woocommerce','https://second.invalid','active','now','now'),('e','b','woocommerce','https://other.invalid','active','now','now');`);
  const insert =
    db.prepare(`INSERT INTO orders(id,account_id,connection_id,origin,order_number,remote_status,currency,grand_total_minor,refund_minor,created_at,updated_at,remote_payload_json,paid_at,payment_method_id,payment_method_title)
 VALUES (?,?,?,?,?,?,'EGP','10055',?,?,'now',?,?,?,?)`);
  const order = (
    id,
    txn,
    {
      account = 'a',
      connection = 'c',
      origin = 'woo',
      method = 'Paymob-card',
      state = 'processing',
      paid = time,
      refund = '0',
    } = {},
  ) =>
    insert.run(
      id,
      account,
      connection,
      origin,
      id,
      state,
      refund,
      time,
      JSON.stringify({ transaction_id: txn, billing: { email: 'private@example.invalid' } }),
      paid,
      method,
      method,
    );
  const app = express();
  app.use(express.json());
  let locked = false;
  const api = {
    db,
    guard(req, res) {
      if (locked || (req.method === 'POST' && req.headers['x-csrf-token'] !== 'csrf')) {
        res.sendStatus(403);
        return null;
      }
      return { context, connectionId: 'c' };
    },
    error: (res, status, code) => res.status(status).json({ code }),
    bridge: async (path) => {
      assert.equal(path, '/paymob/status');
      return status;
    },
  };
  registerPlusPaymob(app, api);
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => {
    server.close();
    if (db.isOpen) db.close();
  });
  const call = (path, body, csrf = 'csrf') =>
    fetch(
      'http://127.0.0.1:' + server.address().port + '/api/v1/woo-plus/paymob' + path,
      body === undefined
        ? {}
        : {
            method: 'POST',
            headers: { 'x-csrf-token': csrf, 'content-type': 'application/json' },
            body: JSON.stringify(body),
          },
    );
  const get = async (path) => {
    const res = await call(path);
    assert.equal(res.status, 200);
    return res.json();
  };
  return {
    db,
    order,
    api,
    get,
    call,
    repo: new PaymobRepository(db),
    lock: () => {
      locked = true;
    },
  };
};
test('Paymob exposes only scoped Woo transactions and safe diagnostics', async (t) => {
  const { order, get, repo, db, call } = await fixture(t);
  order('one', '15');
  order('two', null, { paid: null });
  order('three', 'non-numeric', { paid: null, state: 'failed' });
  order('manual', '16', { origin: 'manual' });
  order('cod', '17', { method: 'cod' });
  order('other', '18', { account: 'b', connection: 'e' });
  order('second', '19', { connection: 'd' });
  const health = await get('/status');
  assert.equal(health.lastPaidAt, time);
  assert.equal(health.lastVerifiedPaidAt, null);
  assert.equal(health.enabled, true);
  assert.doesNotMatch(JSON.stringify(health), /not-for-ui/);
  const page = await get('/transactions?from=2026-01-01&to=2026-01-01');
  assert.equal(page.items.length, 3);
  assert.ok(page.items.every((r) => r.source === 'woo' && r.match === 'unverified'));
  assert.equal(page.items.find((r) => r.orderId === 'two').status, 'unknown');
  assert.equal(page.items.find((r) => r.orderId === 'three').transactionId, null);
  assert.doesNotMatch(JSON.stringify(page), /private@|non-numeric/);
  assert.throws(() => repo.list(context, 'e', {}), /PERMISSION/);
  assert.throws(() => repo.latest({ ...context, role: 'admin' }, 'c'), /PERMISSION/);
  db.exec("UPDATE account_memberships SET role='viewer'");
  assert.equal((await call('/transactions')).status, 403);
});
test('verified callbacks reconcile order differences, preserve stronger facts and advance the cursor', async (t) => {
  const { api, call, order, get, db } = await fixture(t);
  for (let id = 1; id <= 6; id++) order('order-' + id, id);
  order('copy', 6);
  const before = db.prepare('SELECT * FROM orders ORDER BY id').all();
  const facts = [
    fact(1),
    fact(2, { currency: 'USD' }),
    fact(3, { amountMinor: '10500' }),
    fact(4, { status: 'failed' }),
    fact(5, { status: 'refunded', refundMinor: '375' }),
    fact(6),
    fact(7, { status: 'pending' }),
  ];
  api.bridge = async (path, { since }) => {
    assert.equal(path, '/paymob/events');
    assert.equal(since, 0);
    return { items: facts.map((fact, i) => ({ seq: i + 1, fact })), more: true };
  };
  const result = await call('/sync', {});
  assert.equal(result.status, 200);
  assert.deepEqual(await result.json(), {
    count: 7,
    more: true,
    latest: { lastVerifiedAt: time, lastVerifiedPaidAt: time },
  });
  api.bridge = async (path, { since }) => {
    assert.equal(since, 7);
    return { items: [{ seq: 8, fact: fact(5) }], more: false };
  };
  assert.equal((await call('/sync', {})).status, 200);
  assert.equal(db.prepare('SELECT max(event_seq) AS seq FROM plus_paymob').get().seq, 8);
  const page = await get('/transactions');
  assert.deepEqual(page.items.map((r) => r.match).sort(), [
    'amount',
    'currency',
    'duplicate',
    'duplicate',
    'matched',
    'status',
    'status',
    'unlinked',
  ]);
  assert.equal(page.totals.length, 2);
  assert.equal(
    (await get('/transactions?transactionId=2&currency=usd&method=paymob&source=callback')).items
      .length,
    1,
  );
  assert.equal((await get('/transactions?transactionId=2&source=woo')).items.length, 0);
  assert.equal(page.totals[0].refunds, '375');
  assert.equal(page.totals[0].paid, '30610');
  assert.equal((await get('/transactions?match=issues')).items.length, 7);
  assert.equal((await get('/transactions?status=refunded&search=order-5')).items.length, 1);
  assert.deepEqual(db.prepare('SELECT * FROM orders ORDER BY id').all(), before);
  api.bridge = async () => status;
  assert.equal((await get('/status')).lastVerifiedPaidAt, time);
});
test('Paymob rejects malformed, unauthorized, revoked and inconsistent inquiry results', async (t) => {
  const { api, call, db, lock } = await fixture(t);
  for (const path of [
    '/transactions?from=invalid',
    '/transactions?to=2026-01-01&from=2026-01-02',
    '/transactions?cursor=bad',
    '/transactions?status=invalid',
    '/transactions?mode=invalid',
    '/export?extra=1',
  ])
    assert.equal((await call(path)).status, 400);
  assert.equal((await call('/inquire', { transactionId: 'abc' })).status, 400);
  assert.equal((await call('/inquire', { transactionId: '5' }, 'invalid')).status, 403);
  api.bridge = async () => fact(2);
  assert.equal((await call('/inquire', { transactionId: '5' })).status, 502);
  api.bridge = async () => {
    throw new Error('PAYMOB_NOT_CONFIGURED');
  };
  assert.equal((await call('/inquire', { transactionId: '5' })).status, 503);
  api.bridge = async () => {
    lock();
    return fact(5);
  };
  assert.equal((await call('/inquire', { transactionId: '5' })).status, 403);
  assert.equal(db.prepare('SELECT count(*) AS n FROM plus_paymob').get().n, 0);
});
test('direct inquiry, keyset pages and filtered Excel export are read only and audited', async (t) => {
  const { api, order, get, call, db } = await fixture(t);
  for (let id = 100; id < 145; id++) order('order-' + id, id);
  const first = await get('/transactions');
  const next = await get('/transactions?cursor=' + first.cursor);
  assert.equal(first.items.length, 40);
  assert.equal(next.items.length, 5);
  assert.equal(next.cursor, null);
  assert.equal(new Set([...first.items, ...next.items].map((r) => r.key)).size, 45);
  api.bridge = async (path, { transactionId }) => {
    assert.equal(path, '/paymob/inquire');
    return fact(transactionId, {
      secret: 'hidden',
      mode: 'live',
      settlement: 'settled',
      settlementMinor: '9700',
    });
  };
  const res = await call('/inquire', { transactionId: '140' });
  assert.equal(res.status, 200);
  assert.doesNotMatch(await res.text(), /hidden/);
  const excel = await call('/export?match=matched');
  assert.equal(excel.status, 200);
  assert.match(excel.headers.get('cache-control'), /no-store/);
  const book = new ExcelJS.Workbook();
  await book.xlsx.load(await excel.arrayBuffer());
  const sheet = book.getWorksheet('Paymob');
  assert.equal(sheet.rowCount, 2);
  assert.equal(sheet.getCell('B2').value, '140');
  assert.equal(sheet.getCell('F2').value, '100.55');
  assert.equal(sheet.getCell('P2').value, 'live');
  assert.equal(sheet.getCell('Q2').value, '100.55');
  assert.equal(sheet.getCell('R2').value, 'settled');
  assert.equal(sheet.getCell('S2').value, '97.00');
  assert.deepEqual(
    db
      .prepare('SELECT action FROM audit_events ORDER BY rowid')
      .all()
      .map((r) => r.action),
    ['plus.paymob.inquiry', 'plus.paymob.export'],
  );
});

test('live Paymob receipts and settlements stay separate by currency, refund status and source', async (t) => {
  const { order, api, call, get } = await fixture(t);
  for (let id = 1; id < 15; id++) order('order-' + id, id);
  order('duplicate', 8);
  const payments = [
    { mode: 'live', settlement: 'settled', settlementMinor: '8900' },
    { mode: 'live', status: 'refunded', refundMinor: '55', settlement: 'unsettled' },
    { mode: 'live', status: 'refunded', refundMinor: null, settlement: 'settled' },
    { mode: 'live', currency: 'USD', amountMinor: '9007199254740993' },
    { mode: 'test' },
    { mode: 'live', status: 'pending' },
    { mode: 'live', status: 'failed' },
    { mode: 'live' },
    { mode: 'live', status: 'voided' },
    { mode: 'live', status: 'refunded', refundMinor: '10055' },
    {},
  ];
  api.bridge = async (path, { transactionId }) =>
    fact(transactionId, payments[Number(transactionId) - 1]);
  for (let i = 1; i <= payments.length; i++)
    assert.equal((await call('/inquire', { transactionId: String(i) })).status, 200);
  api.bridge = async () => ({
    more: false,
    items: [
      { seq: 1, fact: fact(12, { mode: 'live', settlement: 'settled', settlementMinor: '123' }) },
      { seq: 2, fact: fact(1, { verifiedAt: '2026-01-02T00:00:00Z' }) },
    ],
  });
  assert.equal((await call('/sync', {})).status, 200);
  const {
    items,
    totals: [egp, usd],
  } = await get('/transactions');
  assert.equal(egp.confirmedCount, 3);
  assert.equal(egp.received, '20055');
  assert.equal(egp.settled, '8900');
  assert.equal(egp.settledCount, 2);
  assert.equal(egp.unknownLiveRefunds, 1);
  assert.equal(egp.unknownSettlements, 1);
  assert.equal(egp.unknownModeCount, 2);
  assert.equal(egp.testCount, 1);
  assert.equal(usd.received, '9007199254740993');
  assert.equal(usd.settled, null);
  const tx = (id) => items.find((row) => row.transactionId === String(id));
  assert.equal(tx(1).settlementMinor, '8900');
  assert.equal(tx(2).receivedMinor, '10000');
  assert.equal(tx(2).settlement, 'unsettled');
  assert.equal(tx(10).receivedMinor, '0');
  assert.equal(tx(12).mode, null);
  assert.equal(tx(12).settlement, null);
  for (const id of [3, 5, 6, 7, 8, 9, 11, 12, 13, 14]) assert.equal(tx(id).receivedMinor, null);
  assert.equal((await get('/transactions?mode=unknown')).totals[0].received, null);
  assert.equal((await get('/transactions?mode=test')).totals[0].received, null);
  assert.equal(
    (await get('/transactions?mode=live&currency=egp&status=refunded')).totals[0].received,
    '10000',
  );
});
test('inconsistent settlement and payment values fail closed', async (t) => {
  const { api, call, get } = await fixture(t);
  for (const fields of [
    { mode: 'test', settlement: 'settled' },
    { mode: 'live', settlement: 'unsettled', settlementMinor: '123' },
    { mode: 'live', settlement: 'settled', settlementMinor: '10056' },
    { mode: 'live', status: 'failed', settlement: 'settled' },
    { mode: 'live', status: 'paid', refundMinor: '200' },
  ]) {
    api.bridge = async () => fact(1, fields);
    assert.equal((await call('/inquire', { transactionId: '1' })).status, 502);
  }
  assert.deepEqual((await get('/transactions')).items, []);
});

test('schema 35 keeps old Paymob observations without assuming live mode or bank settlement', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'woo-plus-receipts-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const path = join(dir, 'legacy.sqlite');
  const { db, repo } = await fixture(t, path);
  repo.observe(context, 'c', [{ seq: 0, fact: fact(1) }], 'inquiry');
  db.exec(`ALTER TABLE plus_paymob DROP COLUMN mode;
 ALTER TABLE plus_paymob DROP COLUMN settlement;
 ALTER TABLE plus_paymob DROP COLUMN settlement_minor;
 DELETE FROM schema_migrations WHERE version >= 36;`);
  db.close();
  const upgraded = new SqliteStore(path);
  try {
    assert.equal(upgraded.healthSnapshot().schemaVersion, 38);
    const { items, totals } = new PaymobRepository(upgraded.db.native).list(context, 'c', {});
    assert.equal(items[0].transactionId, '1');
    assert.equal(items[0].mode, null);
    assert.equal(items[0].settlement, null);
    assert.equal(items[0].receivedMinor, null);
    assert.equal(totals[0].received, null);
  } finally {
    upgraded.db.close();
  }
});
