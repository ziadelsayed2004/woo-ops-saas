import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomInt, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import ExcelJS from 'exceljs';
import { SqliteStore } from '@woo-ops/persistence';
import { AuthService } from '../dist/auth.js';

test('finance is locked per owner session and posts, reconciles, reverses and exports local results', async (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'woo-finance-'));
  const databasePath = join(directory, 'finance.sqlite');
  const listener = createServer().listen(0, '127.0.0.1');
  await once(listener, 'listening');
  const { port } = listener.address();
  await new Promise((resolve) => listener.close(resolve));
  const pin = String(randomInt(100000, 999999));
  const baseUrl = 'http://127.0.0.1:' + port + '/api/v1/';
  const store = new SqliteStore(databasePath);
  const auth = new AuthService(store.db);
  const password = 'correct horse battery staple';
  const owner = auth.register('finance-owner@example.test', password, 'Finance');
  const other = auth.register('other-finance@example.test', password, 'Other');
  const admin = auth.register('finance-admin@example.test', password, 'Admin');
  store.db.prepare("UPDATE account_memberships SET role='admin' WHERE user_id=?").run(admin.id);
  const cookies = (email) => {
    const login = auth.login(email, password);
    return {
      cookie: 'woo_ops_session=' + login.session + '; woo_ops_csrf=' + login.csrf,
      'x-csrf-token': login.csrf,
    };
  };
  const main = cookies(owner.email);
  const secondary = cookies(owner.email);
  const alternate = cookies(owner.email);
  const otherHeaders = cookies(other.email);
  const adminHeaders = cookies(admin.email);
  const now = new Date().toISOString();
  const day = now.slice(0, 10);
  const previousDay = new Date(Date.parse(now) - 24 * 60 * 60_000).toISOString().slice(0, 10);
  const seed = store.db.prepare(
    "INSERT INTO orders (id,account_id,origin,order_number,remote_status,local_status,currency,grand_total_minor,refund_minor,created_at,updated_at) VALUES (?,?,?,?,?,?, 'EGP',?,?,?,?)",
  );
  seed.run('woo-a', owner.accountId, 'woo', 'W1', 'processing', 'new', '100000', '10000', now, now);
  seed.run(
    'manual-a',
    owner.accountId,
    'manual',
    'MAN1',
    null,
    'confirmed',
    '40000',
    '0',
    now,
    now,
  );
  seed.run(
    'manual-unconfirmed',
    owner.accountId,
    'manual',
    'MAN2',
    null,
    'awaiting-payment-proof',
    '40000',
    '0',
    now,
    now,
  );
  seed.run(
    'cross-account',
    other.accountId,
    'woo',
    'W2',
    'completed',
    'new',
    '10000',
    '0',
    now,
    now,
  );
  store.db.close();
  const child = spawn(process.execPath, ['dist/index.js'], {
    cwd: fileURLToPath(new URL('..', import.meta.url)),
    env: {
      ...process.env,
      NODE_ENV: 'test',
      PORT: String(port),
      WOO_OPS_BIND_HOST: '127.0.0.1',
      WOO_OPS_DATA_DIR: directory,
      WOO_OPS_DATABASE: databasePath,
      WOO_OPS_FINANCE_PIN: pin,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  child.stdout.on('data', (chunk) => {
    output += chunk;
  });
  child.stderr.on('data', (chunk) => {
    output += chunk;
  });
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) {
      const exited = once(child, 'exit');
      child.kill();
      await exited;
    }
    rmSync(directory, { recursive: true, force: true });
  });
  for (let retry = 0; retry < 100 && !output.includes('listening'); retry++) {
    if (
      await fetch('http://127.0.0.1:' + port + '/health')
        .then((r) => r.ok)
        .catch(() => false)
    )
      break;
    if (child.exitCode !== null) break;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  const call = (path, body, headers = main) =>
    fetch(baseUrl + 'finance/' + path, {
      headers: {
        ...headers,
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      ...(body === undefined ? {} : { method: 'POST', body: JSON.stringify(body) }),
    });
  const ok = async (path, body, headers = main, code = body ? 201 : 200) => {
    const response = await call(path, body, headers);
    assert.equal(response.status, code, response.ok ? path : path + ': ' + (await response.text()));
    return response;
  };
  const data = async (path, body, headers = main, code = body ? 201 : 200) =>
    (await ok(path, body, headers, code)).json();
  assert.equal((await call('summary', undefined, {})).status, 401);
  assert.equal((await call('unlock', { pin }, adminHeaders)).status, 403);
  assert.equal((await call('unlock', { pin }, { cookie: main.cookie })).status, 403);
  assert.equal((await call('summary')).status, 403);
  assert.equal((await call('report.xlsx')).status, 403);
  assert.equal((await call('contributions?metric=fees')).status, 403);
  assert.equal((await call('contributions?metric=fees', undefined, adminHeaders)).status, 403);
  await ok('unlock', { pin }, main, 200);
  assert.equal((await call('summary', undefined, secondary)).status, 403);
  const listedOrders = (await data('orders')).rows;
  assert.deepEqual(listedOrders.map((row) => row.id).sort(), [
    'manual-a',
    'manual-unconfirmed',
    'woo-a',
  ]);
  assert.equal(listedOrders.find((row) => row.id === 'manual-unconfirmed').outstanding, null);
  assert.equal((await data('summary'))[0].balance, '0');
  assert.ok(
    (await data('orders?orderMetric=sales')).rows.every((row) => row.collectionState === 'open'),
  );
  await ok('accounts', { name: 'Bank', kind: 'bank', currency: 'EGP' });
  await ok('accounts', { name: 'Cash', kind: 'cash', currency: 'EGP' });
  await ok('employees', { name: 'Operator', externalRef: 'E1' });
  const setup = await data('setup');
  const bank = setup.accounts.find((item) => item.name === 'Bank').id;
  const cash = setup.accounts.find((item) => item.name === 'Cash').id;
  const base = { date: day, ledgerId: bank, category: 'Bank movement' };
  const movement = (kind, extra) => ({ requestId: randomUUID(), kind, ...base, ...extra });
  const post = (id) => ok('entries/' + id, { action: 'post' }, main, 204);
  const settlement = movement('settlement', {
    date: previousDay,
    reference: 'B001',
    fee: '2000',
    received: '47000',
    allocations: [
      { orderId: 'woo-a', amount: '30000' },
      { orderId: 'manual-a', amount: '20000' },
    ],
  });
  const { id: settleId } = await data('entries', settlement);
  const attachmentUrl = baseUrl + 'finance/entries/' + settleId + '/attachment';
  const upload = (body, headers = main) =>
    fetch(attachmentUrl, {
      method: 'POST',
      headers: { ...headers, 'content-type': 'application/pdf' },
      body,
    });
  assert.equal((await upload('%PDF-1.5\nexample', secondary)).status, 403);
  assert.equal((await upload('plain text')).status, 400);
  assert.equal((await upload('%PDF-1.5\nexample')).status, 204);
  assert.equal((await upload('%PDF-1.5\nexample')).status, 204);
  const attachment = await fetch(attachmentUrl, { headers: main });
  assert.ok(attachment.headers.get('content-disposition')?.startsWith('attachment'));
  assert.equal(await attachment.text(), '%PDF-1.5\nexample');
  assert.equal((await data('entries')).rows[0].hasAttachment, true);
  assert.equal((await data('entries', settlement)).id, settleId);
  assert.equal((await call('entries', movement('income', { amount: 'bad' }))).status, 400);
  assert.equal((await data('summary'))[0].balance, '0');
  await post(settleId);
  await post(settleId);
  const competing = movement('settlement', {
    reference: 'B002',
    allocations: [{ orderId: 'woo-a', amount: '60001' }],
  });
  assert.equal((await call('entries', competing)).status, 409);
  const transfer = await data(
    'entries',
    movement('transfer', { targetLedgerId: cash, amount: '10000' }),
  );
  await post(transfer.id);
  const payrollBody = movement('payroll', {
    employeeId: setup.employees[0].id,
    period: day.slice(0, 7),
    lines: [
      { label: 'Gross', kind: 'earning', amount: '6000' },
      { label: 'Discount', kind: 'deduction', amount: '1000' },
    ],
  });
  const payroll = await data('entries', payrollBody);
  await post(payroll.id);
  assert.equal((await call('entries', { ...payrollBody, requestId: randomUUID() })).status, 409);
  const overview = (await data('summary'))[0];
  assert.deepEqual(
    {
      balance: overview.balance,
      woo: overview.wooSales,
      manual: overview.manualSales,
      outstanding: overview.outstanding,
      fees: overview.fees,
      variance: overview.variance,
      payroll: overview.payroll,
      collected: overview.collected,
    },
    {
      balance: '42000',
      woo: '90000',
      manual: '40000',
      outstanding: '80000',
      fees: '2000',
      variance: '-1000',
      payroll: '5000',
      collected: '47000',
    },
  );
  assert.deepEqual(
    (await data('setup')).accounts.map((item) => item.balance),
    ['32000', '10000'],
  );
  for (const [resource, expected] of [
    ['report.xlsx', 4],
    ['orders.xlsx', 4],
  ]) {
    const file = await ok(resource);
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(Buffer.from(await file.arrayBuffer()));
    assert.equal(workbook.worksheets[0].rowCount, expected);
    if (resource === 'orders.xlsx')
      assert.equal(typeof workbook.worksheets[0].getCell('F2').value, 'number');
  }
  for (const metric of ['balance', 'collected', 'fees', 'payroll', 'variance']) {
    const response = await ok('contributions?metric=' + metric + '&currency=EGP');
    assert.match(response.headers.get('cache-control'), /no-store/);
    const { rows } = await response.json();
    assert.equal(String(rows.reduce((sum, row) => sum + BigInt(row.amount), 0n)), overview[metric]);
  }
  const refundFile = await ok('orders.xlsx?orderMetric=refunds');
  const refundWorkbook = new ExcelJS.Workbook();
  await refundWorkbook.xlsx.load(Buffer.from(await refundFile.arrayBuffer()));
  assert.equal(refundWorkbook.worksheets[0].rowCount, 2);
  assert.deepEqual(
    (await data('orders?orderMetric=refunds')).rows.map((row) => row.id),
    ['woo-a'],
  );

  await ok('entries/' + settleId, { action: 'reverse', reason: 'Bank returned funds' }, main, 204);
  const reversed = await data('entries/' + settleId);
  const reversalDate = reversed.reversedAt.slice(0, 10);
  const reversalOnly = 'from=' + reversalDate + '&to=' + reversalDate + '&ledgerId=' + bank;
  const { rows: reversedFees } = await data('contributions?metric=fees&' + reversalOnly);
  assert.deepEqual(
    reversedFees.map(({ entryId, date, amount, reversal }) => ({
      entryId,
      date,
      amount,
      reversal,
    })),
    [{ entryId: settleId, date: reversalDate, amount: '-2000', reversal: true }],
  );
  assert.equal((await data('summary?' + reversalOnly))[0].fees, '-2000');
  assert.equal(reversed.date, previousDay);
  assert.equal((await data('summary'))[0].balance, '-5000');
  assert.equal((await data('summary'))[0].outstanding, '130000');
  await ok('unlock', { pin }, otherHeaders, 200);
  assert.equal((await call('entries/' + settleId, undefined, otherHeaders)).status, 404);
  assert.deepEqual((await data('contributions?metric=fees', undefined, otherHeaders)).rows, []);
  assert.equal(
    (
      await call(
        'entries/' + payroll.id,
        { action: 'reverse', reason: 'Cross-account' },
        otherHeaders,
      )
    ).status,
    404,
  );
  assert.equal((await data('setup', undefined, otherHeaders)).accounts.length, 0);
  await ok('lock', {}, main, 204);
  assert.equal((await call('orders.xlsx')).status, 403);
  const wrong = pin === '111111' ? '222222' : '111111';
  const reopened = new SqliteStore(databasePath);
  try {
    assert.equal(
      reopened.db.prepare('SELECT grand_total_minor FROM orders WHERE id=?').get('woo-a')
        .grand_total_minor,
      '100000',
    );
    assert.equal(
      reopened.db
        .prepare(
          "SELECT COUNT(*) AS n FROM audit_events WHERE target_type='finance' AND action='finance.entry.posted'",
        )
        .get().n,
      3,
    );
  } finally {
    reopened.db.close();
  }

  const apiPost = (path, body, headers) =>
    fetch(baseUrl + path, {
      method: 'POST',
      headers: { ...headers, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
  await ok('unlock', { pin }, main, 200);
  await ok('unlock', { pin }, secondary, 200);
  const reset = await apiPost(
    'account/reset',
    { confirmation: 'RESET', preserveConnections: true, currentPassword: password },
    main,
  );
  assert.equal(reset.status, 200, await reset.text());
  assert.equal((await call('summary')).status, 403);
  assert.equal((await call('report.xlsx', undefined, secondary)).status, 403);
  assert.equal((await call('summary', undefined, otherHeaders)).status, 200);
  await ok('unlock', { pin }, main, 200);
  assert.equal((await data('setup')).accounts.length, 2);
  await ok('unlock', { pin }, secondary, 200);
  assert.equal((await apiPost('auth/logout', {}, secondary)).status, 204);
  assert.equal((await call('summary', undefined, secondary)).status, 401);
  await ok('unlock', { pin }, otherHeaders, 200);
  const revoked = await apiPost('sessions/revoke-all', { targetUserId: other.id }, otherHeaders);
  assert.equal(revoked.status, 200, await revoked.text());
  assert.equal((await call('report.xlsx', undefined, otherHeaders)).status, 401);
  await ok('lock', {}, main, 204);
  for (let i = 0; i < 4; i++)
    assert.equal((await call('unlock', { pin: wrong }, i % 2 ? alternate : main)).status, 400);
  assert.equal((await call('unlock', { pin: wrong }, alternate)).status, 429);
  assert.equal((await call('unlock', { pin }, main)).status, 429);
});
