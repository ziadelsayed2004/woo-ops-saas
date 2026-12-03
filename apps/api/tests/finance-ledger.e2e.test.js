import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomBytes, randomInt, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { after, before } from 'node:test';
import { fileURLToPath } from 'node:url';
import ExcelJS from 'exceljs';
import { SqliteStore } from '@woo-ops/persistence';
import { AuthService } from '../dist/auth.js';

const pin = String(randomInt(100000, 1000000));
const asOf = new Date().toISOString();
const today = asOf.slice(0, 10);
let temporaryDirectory;
let databasePath;
let child;
let baseUrl;
let owner;
let ownerHeaders;
let adminHeaders;
let otherHeaders;

before(async () => {
  temporaryDirectory = mkdtempSync(join(tmpdir(), 'woo-finance-ledger-'));
  databasePath = join(temporaryDirectory, 'finance.sqlite');
  const store = new SqliteStore(databasePath);
  try {
    const auth = new AuthService(store.db);
    const password = randomBytes(24).toString('hex');
    owner = auth.register('ledger-owner@example.test', password, 'Ledger');
    const admin = auth.register('ledger-admin@example.test', password, 'Admin');
    const other = auth.register('ledger-other@example.test', password, 'Other');
    store.db
      .prepare("UPDATE account_memberships SET account_id=?,role='admin' WHERE user_id=?")
      .run(owner.accountId, admin.id);
    const headers = (email) => {
      const session = auth.login(email, password);
      return {
        cookie: 'woo_ops_session=' + session.session + '; woo_ops_csrf=' + session.csrf,
        'x-csrf-token': session.csrf,
      };
    };
    ownerHeaders = headers(owner.email);
    adminHeaders = headers(admin.email);
    otherHeaders = headers(other.email);
  } finally {
    store.db.close();
  }
  const listener = createServer().listen(0, '127.0.0.1');
  await once(listener, 'listening');
  const { port } = listener.address();
  await new Promise((resolve) => listener.close(resolve));
  baseUrl = 'http://127.0.0.1:' + port;
  child = spawn(process.execPath, ['dist/index.js'], {
    cwd: fileURLToPath(new URL('..', import.meta.url)),
    env: {
      ...process.env,
      NODE_ENV: 'test',
      PORT: String(port),
      WEB_PUBLIC_URL: baseUrl,
      WOO_OPS_BIND_HOST: '127.0.0.1',
      WOO_OPS_DATA_DIR: temporaryDirectory,
      WOO_OPS_DATABASE: databasePath,
      WOO_OPS_FINANCE_PIN: pin,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let logs = '';
  child.stdout.on('data', (chunk) => (logs += String(chunk)));
  child.stderr.on('data', (chunk) => (logs += String(chunk)));
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline && child.exitCode === null) {
    if (
      await fetch(baseUrl + '/health')
        .then((result) => result.ok)
        .catch(() => false)
    ) {
      await request('unlock', { pin }, 200);
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  assert.fail('Finance test API did not start: ' + logs.slice(-1000));
});

after(async () => {
  if (child && child.exitCode === null && child.signalCode === null) {
    const exit = once(child, 'exit');
    child.kill();
    await exit;
  }
  if (temporaryDirectory)
    rmSync(temporaryDirectory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

async function request(
  path,
  body,
  expectedStatus = body === undefined ? 200 : 201,
  headers = ownerHeaders,
) {
  const write = body !== undefined;
  const response = await fetch(baseUrl + '/api/v1/finance/' + path, {
    method: write ? 'POST' : 'GET',
    headers: { ...headers, ...(write ? { 'content-type': 'application/json' } : {}) },
    ...(write ? { body: JSON.stringify(body) } : {}),
  });
  const text = await response.text();
  const payload = text ? JSON.parse(text) : null;
  assert.equal(response.status, expectedStatus, path + ': ' + JSON.stringify(payload));
  return payload;
}

async function makeLedger(name, kind, currency = 'EGP') {
  await request('accounts', { name, kind, currency });
  const { accounts } = await request('setup');
  return accounts.find((account) => account.name === name).id;
}

const movement = (ledgerId, kind, data = {}) => ({
  requestId: randomUUID(),
  ledgerId,
  kind,
  date: today,
  category: 'Test entry',
  ...data,
});
const transition = (id, action, options = {}, status = 204, headers = ownerHeaders) =>
  request('entries/' + id, { action, ...options }, status, headers);
const confirmMovement = async (body) => {
  const { id } = await request('entries', body);
  await transition(id, 'post');
  return id;
};
const balance = async (ledgerId, currency = 'EGP') =>
  (await request('summary?' + new URLSearchParams({ ledgerId, currency })))[0].balance;
const entry = async (id, query) =>
  (await request('entries?' + query)).rows.find((row) => row.id === id);

test('T0963 posts exact multi-currency balances and idempotent transfers for the owner', async () => {
  const bank = await makeLedger('Ledger test bank', 'bank');
  const wallet = await makeLedger('Ledger test wallet', 'wallet');
  const foreign = await makeLedger('Ledger test foreign cash', 'cash', 'USD');

  const opening = movement(bank, 'opening', { amount: '20000' });
  await request('entries', opening, 403, adminHeaders);
  const { id: openingId } = await request('entries', opening);
  assert.equal(await balance(bank), '0');
  await transition(openingId, 'post', {}, 403, adminHeaders);
  await transition(openingId, 'post');
  await transition(openingId, 'post');

  await confirmMovement(movement(bank, 'income', { amount: '5501' }));
  await confirmMovement(movement(bank, 'expense', { amount: '2125' }));
  await confirmMovement(movement(foreign, 'opening', { amount: '9099' }));
  await request(
    'entries',
    movement(bank, 'transfer', { targetLedgerId: foreign, amount: '102' }),
    400,
  );

  const transfer = movement(bank, 'transfer', { targetLedgerId: wallet, amount: '4103' });
  const transferId = await confirmMovement(transfer);
  assert.equal((await request('entries', transfer)).id, transferId);
  await transition(transferId, 'post');
  assert.deepEqual(await Promise.all([balance(bank), balance(wallet), balance(foreign, 'USD')]), [
    '19273',
    '4103',
    '9099',
  ]);
  await transition(transferId, 'reverse', { reason: 'Reversed transfer' }, 403, adminHeaders);
  await transition(transferId, 'reverse', { reason: 'Reversed transfer' });
  assert.deepEqual(await Promise.all([balance(bank), balance(wallet)]), ['23376', '0']);
});

function importOrder(
  number,
  total,
  { status = 'processing', refund = '0', currency = 'EGP' } = {},
) {
  const store = new SqliteStore(databasePath);
  try {
    const connectionId = 'finance-ledger-fixture';
    store.db
      .prepare(
        "INSERT OR IGNORE INTO connections (id,account_id,platform,store_url,status,created_at,updated_at) VALUES (?,?,'woocommerce','https://finance.example.test','active',?,?)",
      )
      .run(connectionId, owner.accountId, asOf, asOf);
    return store.upsertRemoteOrder(
      { accountId: owner.accountId, actorId: owner.id, role: 'owner', correlationId: randomUUID() },
      connectionId,
      {
        externalOrderId: number,
        orderNumber: number,
        remoteStatus: status,
        currency,
        grandTotalMinor: total,
        createdAt: asOf,
        modifiedAt: asOf,
        customer: {},
        billing: {},
        shipping: {},
        lines: [{ name: 'Test product', productId: '910', quantity: 1, unitPriceMinor: total }],
        refunds:
          refund === '0'
            ? []
            : [{ externalRefundId: 'refund-1', amountMinor: refund, reason: 'Fixture refund' }],
        sourceJson: JSON.stringify({ number, total, status, refund }),
        sourceHash: [number, total, status, refund].join(':'),
      },
    );
  } finally {
    store.db.close();
  }
}

async function orderCollection(id) {
  const { rows } = await request('orders?source=woo');
  const matches = rows.filter((order) => order.id === id);
  assert.equal(matches.length, 1, 'Exactly one finance row for each Woo order');
  const { collectionState, collected, outstanding, refund } = matches[0];
  return { collectionState, collected, outstanding, refund };
}

test('T0964 preserves approved receipts when synced Woo orders are refunded and replayed', async () => {
  const bank = await makeLedger('Read-only sales bank', 'bank');
  const orderId = importOrder('0964', '10000');
  assert.deepEqual(await orderCollection(orderId), {
    collectionState: 'open',
    collected: '0',
    outstanding: '10000',
    refund: '0',
  });
  assert.equal(await balance(bank), '0');

  const movementId = await confirmMovement(
    movement(bank, 'settlement', {
      reference: 'sales-refund-fixture',
      allocations: [{ orderId, amount: '3000' }],
    }),
  );
  assert.deepEqual(await orderCollection(orderId), {
    collectionState: 'partial',
    collected: '3000',
    outstanding: '7000',
    refund: '0',
  });
  for (let replay = 0; replay < 2; replay++) {
    assert.equal(importOrder('0964', '10000', { refund: '2500' }), orderId);
  }
  assert.deepEqual(await orderCollection(orderId), {
    collectionState: 'partial',
    collected: '3000',
    outstanding: '4500',
    refund: '2500',
  });
  assert.equal(importOrder('0964', '10000', { status: 'refunded', refund: '10000' }), orderId);
  assert.deepEqual(await orderCollection(orderId), {
    collectionState: 'refunded',
    collected: '3000',
    outstanding: '0',
    refund: '10000',
  });
  const settlement = await entry(movementId, 'kind=settlement');
  assert.equal(settlement.status, 'posted');
  assert.deepEqual(
    settlement.allocations.map(({ orderId, amount }) => ({ orderId, amount })),
    [{ orderId, amount: '3000' }],
  );
  assert.equal(await balance(bank), '3000');
});

test('T0964 lists manual orders and counts confirmed unpaid sales without crediting the bank', async () => {
  const ledgerId = await makeLedger('Manual orders bank', 'bank');
  const create = await fetch(baseUrl + '/api/v1/manual-orders', {
    method: 'POST',
    headers: { ...ownerHeaders, 'content-type': 'application/json' },
    body: JSON.stringify({
      currency: 'EGP',
      payment: { methodId: 'bacs', status: 'pending' },
      lines: [{ name: 'Unpaid item', quantity: 1, unitPriceMinor: '10000' }],
    }),
  });
  const payload = await create.json();
  assert.equal(create.status, 201, JSON.stringify(payload));
  const unpaid = payload.order;
  assert.equal(unpaid.localStatus, 'confirmed');
  assert.equal(unpaid.payment.status, 'pending');

  const store = new SqliteStore(databasePath);
  let confirmed;
  let cancelled;
  try {
    const context = {
      accountId: owner.accountId,
      actorId: owner.id,
      correlationId: 'manual-sales',
    };
    const createManual = (localStatus, unitPriceMinor) =>
      store.createManualOrder(context, {
        currency: 'EGP',
        localStatus,
        lines: [{ name: localStatus, quantity: 1, unitPriceMinor }],
      });
    confirmed = createManual('confirmed', '20000');
    cancelled = createManual('cancelled', '30000');
  } finally {
    store.db.close();
  }

  const rows = (await request('orders?source=manual')).rows;
  assert.equal(rows.length, 3);
  const projectedCancelled = rows.find((row) => row.id === cancelled.id);
  assert.equal(projectedCancelled.status, 'cancelled');
  assert.equal(projectedCancelled.collectionState, 'ineligible');
  assert.equal(projectedCancelled.outstanding, null);
  const projectedUnpaid = rows.find((row) => row.id === unpaid.id);
  assert.equal(projectedUnpaid.status, 'confirmed');
  assert.equal(projectedUnpaid.outstanding, '10000');
  const summary = (await request('summary?source=manual'))[0];
  assert.equal(summary.manualSales, '30000');
  assert.equal(summary.outstanding, '30000');
  assert.equal(await balance(ledgerId), '0');
  for (const metric of ['sales', 'outstanding']) {
    const filtered = (await request('orders?source=manual&orderMetric=' + metric)).rows;
    assert.deepEqual(filtered.map((row) => row.id).sort(), [confirmed.id, unpaid.id].sort());
  }
  await request(
    'entries',
    movement(ledgerId, 'settlement', {
      reference: 'cancelled-manual',
      allocations: [{ orderId: cancelled.id, amount: '1000' }],
    }),
    404,
  );
  const { id: settleId } = await request(
    'entries',
    movement(ledgerId, 'settlement', {
      reference: 'confirmed-manual',
      allocations: [{ orderId: confirmed.id, amount: '7000' }],
    }),
  );
  assert.equal((await request('summary?source=manual'))[0].outstanding, '30000');
  await transition(settleId, 'post');
  const afterPosting = (await request('summary?source=manual'))[0];
  assert.equal(afterPosting.outstanding, '23000');
  assert.equal(await balance(ledgerId), '7000');

  const file = await fetch(baseUrl + '/api/v1/finance/orders.xlsx?source=manual', {
    headers: ownerHeaders,
  });
  assert.equal(file.status, 200);
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(Buffer.from(await file.arrayBuffer()));
  const sheet = workbook.worksheets[0];
  assert.equal(sheet.rowCount, 4);
  const cancelledRow = [2, 3, 4].find(
    (row) => sheet.getCell('B' + row).value === cancelled.orderNumber,
  );
  assert.ok(cancelledRow);
  assert.equal(sheet.getCell('M' + cancelledRow).text, '');
});

test('T0965 prevents reusing one settlement reference across ledgers and closes a partial order', async () => {
  const bank = await makeLedger('Settlement bank', 'bank');
  const wallet = await makeLedger('Settlement wallet', 'wallet');
  const orderId = importOrder('0965', '8000');
  const first = movement(bank, 'settlement', {
    reference: 'BATCH-71',
    fee: '100',
    received: '2850',
    allocations: [{ orderId, amount: '3000' }],
  });
  const { id } = await request('entries', first);
  for (const ledgerId of [bank, wallet]) {
    await request(
      'entries',
      movement(ledgerId, 'settlement', {
        reference: '  batch-71  ',
        allocations: [{ orderId, amount: '2000' }],
      }),
      409,
    );
  }
  assert.equal(await balance(bank), '0');
  await transition(id, 'post');
  await transition(id, 'post');
  await request(
    'entries',
    movement(wallet, 'settlement', {
      reference: 'Batch-71',
      allocations: [{ orderId, amount: '2000' }],
    }),
    409,
  );
  assert.deepEqual(await orderCollection(orderId), {
    collectionState: 'partial',
    collected: '3000',
    outstanding: '5000',
    refund: '0',
  });
  const [bankTotals] = await request('summary?' + new URLSearchParams({ ledgerId: bank }));
  assert.deepEqual(
    [bankTotals.balance, bankTotals.collected, bankTotals.fees, bankTotals.variance],
    ['2850', '2850', '100', '-50'],
  );
  await confirmMovement(
    movement(wallet, 'settlement', {
      reference: 'BATCH-72',
      allocations: [{ orderId, amount: '5000' }],
    }),
  );
  assert.deepEqual(await orderCollection(orderId), {
    collectionState: 'settled',
    collected: '8000',
    outstanding: '0',
    refund: '0',
  });
  assert.equal(await balance(wallet), '5000');
});

test('T0966 guards payroll details and keeps exactly one audited reversal', async () => {
  const wallet = await makeLedger('Payroll wallet', 'wallet');
  await request('employees', { name: 'Finance fixture employee', externalRef: 'PAY-0966' });
  const { employees } = await request('setup');
  const employeeId = employees.find((employee) => employee.externalRef === 'PAY-0966').id;
  const lines = [
    { label: 'Base salary', kind: 'earning', amount: '6000' },
    { label: 'Allowance', kind: 'earning', amount: '1500' },
    { label: 'Advance', kind: 'deduction', amount: '900' },
  ];
  const draft = movement(wallet, 'payroll', { employeeId, period: today.slice(0, 7), lines });
  await request('entries', draft, 403, adminHeaders);
  const id = await confirmMovement(draft);
  await request('entries?kind=payroll', undefined, 403, adminHeaders);
  await request('unlock', { pin }, 200, otherHeaders);
  const foreign = await request('entries?kind=payroll', undefined, 200, otherHeaders);
  assert.equal(foreign.rows.length, 0);
  assert.equal(await balance(wallet), '-6600');
  await transition(id, 'reverse', { reason: 'Returned payout' }, 404, otherHeaders);
  await transition(id, 'reverse', { reason: 'Returned payout' }, 403, adminHeaders);
  await transition(id, 'reverse', { reason: 'Returned payout' });
  await transition(id, 'reverse', { reason: 'Duplicate retry' });
  assert.equal(await balance(wallet), '0');
  const saved = await entry(id, 'kind=payroll');
  assert.equal(saved.status, 'reversed');
  assert.equal(saved.reversalReason, 'Returned payout');
  assert.deepEqual(saved.lines, lines);
  const store = new SqliteStore(databasePath);
  try {
    const audits = store.db
      .prepare(
        "SELECT action,actor_id FROM audit_events WHERE account_id=? AND target_type='finance' AND target_id=? ORDER BY action",
      )
      .all(owner.accountId, id);
    assert.deepEqual(
      audits,
      ['created', 'posted', 'reversed'].map((event) => ({
        action: 'finance.entry.' + event,
        actor_id: owner.id,
      })),
    );
  } finally {
    store.db.close();
  }
});

test('T0971 includes sales in the dashboard and protects the separate gateway total', async () => {
  await request('lock', {}, 204, otherHeaders);
  const currency = 'CAD';
  const readBalance = async (headers = ownerHeaders) =>
    (await request('balances', undefined, 200, headers)).balances.find(
      (row) => row.currency === currency,
    );
  assert.equal(
    (await request('balances', undefined, 403, otherHeaders)).error.code,
    'FINANCE_LOCKED',
  );
  await request('unlock', { pin }, 200, otherHeaders);
  importOrder('0971', '12500', { currency, refund: '2500' });
  importOrder('0972', '7000', { currency, status: 'cancelled' });
  const create = await fetch(baseUrl + '/api/v1/manual-orders', {
    method: 'POST',
    headers: { ...ownerHeaders, 'content-type': 'application/json' },
    body: JSON.stringify({
      currency,
      lines: [{ name: 'Manual dashboard fixture', quantity: 1, unitPriceMinor: '3000' }],
    }),
  });
  assert.equal(create.status, 201, await create.text());
  const ledger = await makeLedger('Dashboard sales account', 'bank', currency);
  const expense = await confirmMovement(movement(ledger, 'expense', { amount: '1200' }));
  await confirmMovement(movement(ledger, 'adjustment', { amount: '400', direction: 'out' }));
  await request('entries', movement(ledger, 'expense', { amount: '5000' }));
  await confirmMovement(movement(ledger, 'income', { amount: '300' }));
  const initial = {
    currency,
    wooSales: '10000',
    manualSales: '3000',
    spent: '1600',
    balance: '11400',
    gatewayCollected: '0',
    gatewayRecorded: '0',
  };
  assert.deepEqual(await readBalance(), initial);
  assert.equal(await balance(ledger, currency), '-1300');
  assert.equal(await readBalance(otherHeaders), undefined);

  const update = { currency, amount: '10000' };
  await request('payment-gateway', update, 403, adminHeaders);
  await request('payment-gateway', update, 403, { cookie: ownerHeaders.cookie });
  await request('payment-gateway', { ...update, accountId: owner.accountId }, 400);
  await request('payment-gateway', { ...update, amount: '-1' }, 400);
  assert.equal(
    (await request('payment-gateway', update, 409, otherHeaders)).error.code,
    'FINANCE_GATEWAY_LIMIT',
  );
  assert.equal(
    (await request('payment-gateway', { ...update, amount: '10001' }, 409)).error.code,
    'FINANCE_GATEWAY_LIMIT',
  );
  const saved = { ...initial, gatewayCollected: '10000', gatewayRecorded: '10000' };
  const { balances } = await request('payment-gateway', update, 200);
  assert.deepEqual(
    balances.find((row) => row.currency === currency),
    saved,
  );
  assert.deepEqual(await readBalance(), saved);

  importOrder('0971', '12500', { currency, refund: '5000' });
  await transition(expense, 'reverse', { reason: 'Reverse fixture expense' });
  assert.deepEqual(await readBalance(), {
    ...saved,
    wooSales: '7500',
    spent: '400',
    balance: '10100',
    gatewayCollected: '7500',
  });
  await request('payment-gateway', { ...update, amount: '0' }, 200);
  assert.equal((await readBalance()).gatewayRecorded, '0');

  importOrder('0973', '1000000010000', { currency });
  const largeCollection = { ...update, amount: '1000000000001' };
  await request('payment-gateway', largeCollection, 200);
  assert.equal((await readBalance()).gatewayRecorded, largeCollection.amount);
});
