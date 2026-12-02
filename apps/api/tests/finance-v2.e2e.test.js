import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomBytes, randomInt, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { setTimeout as wait } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import ExcelJS from 'exceljs';
import { FinanceRepository, SqliteStore } from '@woo-ops/persistence';
import { AuthService } from '../dist/auth.js';

async function until(read, complete, label) {
  const deadline = Date.now() + 20_000;
  let result;
  while (Date.now() < deadline) {
    result = await read();
    if (complete(result)) return result;
    await wait(150);
  }
  assert.fail(label + ': ' + JSON.stringify(result));
}

async function fixture(t) {
  const directory = mkdtempSync(join(tmpdir(), 'woo-finance-v2-http-'));
  const databasePath = join(directory, 'finance.sqlite');
  const pin = String(randomInt(100_000, 1_000_000));
  const now = new Date().toISOString();
  const date = now.slice(0, 10);
  const password = randomBytes(24).toString('hex');
  const store = new SqliteStore(databasePath);
  let credentials;
  let account;
  const listener = createServer().listen(0, '127.0.0.1');
  await once(listener, 'listening');
  const { port } = listener.address();
  await new Promise((resolve) => listener.close(resolve));
  const baseUrl = 'http://127.0.0.1:' + port;
  let server;
  t.after(async () => {
    if (server && server.exitCode === null && server.signalCode === null) {
      const stopped = once(server, 'exit');
      server.kill();
      await stopped;
    }
    rmSync(directory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  });

  try {
    const auth = new AuthService(store.db);
    const owner = auth.register('finance-v2-owner@example.test', password, 'V2 owner');
    const other = auth.register('finance-v2-other@example.test', password, 'Other workspace');
    const admin = auth.register('finance-v2-admin@example.test', password, 'V2 admin');
    account = owner.accountId;
    store.db
      .prepare("UPDATE account_memberships SET account_id=?,role='admin' WHERE user_id=?")
      .run(account, admin.id);
    const loginHeaders = (email) => {
      const login = auth.login(email, password);
      return {
        cookie: 'woo_ops_session=' + login.session + '; woo_ops_csrf=' + login.csrf,
        'x-csrf-token': login.csrf,
      };
    };
    credentials = {
      owner: loginHeaders(owner.email),
      second: loginHeaders(owner.email),
      other: loginHeaders(other.email),
      admin: loginHeaders(admin.email),
    };
    const seed = store.db.prepare(
      "INSERT INTO orders (id,account_id,origin,order_number,remote_status,local_status,currency,grand_total_minor,refund_minor,payment_method_id,created_at,updated_at) VALUES (?,?,?,?,?,?,'EGP',?,?,?,?,?)",
    );
    seed.run(
      'woo-history',
      account,
      'woo',
      'W1',
      'processing',
      'new',
      '1000',
      '100',
      'paymob',
      now,
      now,
    );
    seed.run(
      'manual-history',
      account,
      'manual',
      'M1',
      null,
      'confirmed',
      '500',
      '0',
      'cash',
      now,
      now,
    );
    seed.run(
      'foreign-woo',
      other.accountId,
      'woo',
      'X1',
      'completed',
      'new',
      '999000',
      '0',
      'paymob',
      now,
      now,
    );

    const legacyFinance = new FinanceRepository(store.db);
    const context = { accountId: account, actorId: owner.id, correlationId: randomUUID() };
    legacyFinance.createAccount(context, { name: 'Company cash', kind: 'cash', currency: 'EGP' });
    legacyFinance.createAccount(context, {
      name: 'Pending processor',
      kind: 'wallet',
      currency: 'EGP',
    });
    legacyFinance.createAccount(context, { name: 'Bank', kind: 'bank', currency: 'EGP' });
    const historicalLedger = legacyFinance.accounts(context).find((item) => item.name === 'Bank');
    const opening = legacyFinance.createEntry(context, {
      requestId: randomUUID(),
      kind: 'opening',
      date,
      ledgerId: historicalLedger.id,
      amount: '990000',
      category: 'Archived cash',
      reference: '',
      notes: '',
      paymentMethod: '',
    });
    legacyFinance.transition(context, opening.id, { action: 'post' });
  } finally {
    store.db.close();
  }

  server = spawn(process.execPath, ['dist/index.js'], {
    cwd: fileURLToPath(new URL('..', import.meta.url)),
    env: {
      ...process.env,
      NODE_ENV: 'test',
      PORT: String(port),
      WEB_PUBLIC_URL: baseUrl,
      WOO_OPS_BIND_HOST: '127.0.0.1',
      WOO_OPS_DATA_DIR: directory,
      WOO_OPS_DATABASE: databasePath,
      WOO_OPS_FINANCE_PIN: pin,
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let log = '';
  server.stdout.on('data', (chunk) => (log += String(chunk)));
  server.stderr.on('data', (chunk) => (log += String(chunk)));
  await until(
    async () => {
      if (server.exitCode !== null) assert.fail('Finance API stopped: ' + log.slice(-1200));
      return fetch(baseUrl + '/health')
        .then((response) => response.ok)
        .catch(() => false);
    },
    Boolean,
    'Finance API did not start',
  );

  const finance = (path, body, headers = credentials.owner) =>
    fetch(baseUrl + '/api/v1/finance/' + path, {
      method: body === undefined ? 'GET' : 'POST',
      headers: {
        ...headers,
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  const read = async (path, body, headers, expected) => {
    const response = await finance(path, body, headers);
    const content = await response.text();
    if (expected === undefined) assert.ok(response.ok, path + ': ' + content);
    else assert.equal(response.status, expected, path + ': ' + content);
    return content ? JSON.parse(content) : null;
  };
  const v2 = (path, body, headers, expected) => read('v2/' + path, body, headers, expected);
  return { baseUrl, date, pin, finance, read, v2, ...credentials };
}

test('Finance V2 activates from local orders, validates signed movements and isolates private reports', async (t) => {
  const { baseUrl, date, pin, finance, read, v2, owner, second, other, admin } = await fixture(t);
  await v2('setup', undefined, {}, 401);
  await v2('setup', undefined, owner, 403);
  await read('unlock', { pin }, admin, 403);
  await read('unlock', { pin }, { cookie: owner.cookie }, 403);
  await read('unlock', { pin }, owner, 200);
  await v2('setup', undefined, second, 403);
  await v2('setup', undefined, admin, 403);

  const initial = await v2('setup');
  assert.equal(initial.routing.state, 'inactive');
  const companyAccountId = initial.accounts.find((item) => item.name === 'Company cash').id;
  const paymobPendingAccountId = initial.accounts.find(
    (item) => item.name === 'Pending processor',
  ).id;
  const paymobBankAccountId = initial.accounts.find((item) => item.name === 'Bank').id;
  assert.equal(initial.accounts.find((item) => item.id === paymobBankAccountId).balance, '0');
  const routes = [
    { currency: 'EGP', companyAccountId, paymobPendingAccountId, paymobBankAccountId },
  ];
  await v2('routing', { routes, accountId: 'invalid-scope' }, owner, 400);
  await v2('routing', { routes });
  const preview = await v2('opening/preview', {});
  assert.equal(preview.eligibleOrders, 2);
  assert.equal(preview.unroutedOrders, 0);
  assert.equal(preview.totals.find((item) => item.route === 'paymob-bank').netMinor, '900');

  await v2('opening/start', {});
  const active = await until(
    () => v2('setup'),
    (setup) => setup.routing.state === 'active',
    'Finance opening task did not complete',
  );
  assert.equal(active.routing.processed, 2);
  assert.equal(active.accounts.find((item) => item.id === companyAccountId).balance, '500');
  assert.equal(active.accounts.find((item) => item.id === paymobBankAccountId).balance, '900');
  await v2('opening/start', {});
  assert.equal((await v2('summary'))[0].balanceMinor, '1400');
  const archive = await read('entries');
  assert.ok(archive.rows.some((item) => item.kind === 'opening' && item.amount === '990000'));
  const forbiddenArchiveWrite = await finance('entries', {
    requestId: randomUUID(),
    kind: 'income',
    date,
    ledgerId: companyAccountId,
    category: 'Archive',
    amount: '90000',
  });
  assert.equal(forbiddenArchiveWrite.status, 409);
  assert.match(await forbiddenArchiveWrite.text(), /FINANCE_ARCHIVE_READ_ONLY_CONFLICT/u);

  const category = await v2('categories', { name: 'Finance fixture expense', kind: 'expense' });
  const reference = 'Finance V2 local report marker';
  const draft = {
    requestId: randomUUID(),
    kind: 'expense',
    date,
    ledgerId: companyAccountId,
    categoryId: category.id,
    amountMinor: '900',
    reference,
  };
  await v2('entries/preview', { ...draft, amountMinor: 900 }, owner, 400);
  await v2('entries', { ...draft, ledgerId: { id: companyAccountId } }, owner, 400);
  const impact = await v2('entries/preview', draft);
  assert.equal(impact.negativeBalance, true);
  assert.deepEqual(impact.balances, [
    { ledgerId: companyAccountId, beforeMinor: '500', changeMinor: '-900', afterMinor: '-400' },
  ]);
  await v2('entries', draft, second, 403);
  const entry = await v2('entries', draft);
  assert.equal((await v2('entries', draft)).id, entry.id);
  const actionPath = 'entries/' + entry.id;
  const unconfirmed = await finance('v2/' + actionPath, { action: 'post' });
  assert.ok(!unconfirmed.ok, 'A negative balance posted without an explicit reason');
  assert.match(await unconfirmed.text(), /FINANCE_NEGATIVE_BALANCE_CONFIRM_REQUIRED/u);
  const post = { action: 'post', overdraftReason: 'Approved local cash draw' };
  await v2(actionPath, post);
  await v2(actionPath, post);
  const selected = 'summary?' + new URLSearchParams({ ledgerId: companyAccountId });
  assert.equal((await v2(selected))[0].balanceMinor, '-400');
  await v2(actionPath, { action: 'reverse', date, reason: 'Reverse local fixture expense' });
  assert.equal((await v2(selected))[0].balanceMinor, '500');

  const report = await v2('reports', {
    requestId: randomUUID(),
    resource: 'entries',
    filter: { ledgerId: companyAccountId },
    locale: 'en',
  });
  assert.equal(typeof report.id, 'string');
  const reportPath = 'reports/' + report.id;
  await v2(reportPath, undefined, second, 403);
  assert.equal((await finance('v2/' + reportPath + '.xlsx', undefined, second)).status, 403);
  await read('unlock', { pin }, other, 200);
  await v2(reportPath, undefined, other, 404);
  assert.equal((await finance('v2/' + reportPath + '.xlsx', undefined, other)).status, 404);
  await until(
    () => v2(reportPath),
    (result) => {
      assert.ok(!['failed', 'dead-lettered'].includes(result.status), JSON.stringify(result));
      return ['ready', 'completed', 'succeeded'].includes(result.status);
    },
    'Private export did not reach a downloadable status',
  );
  const file = await finance('v2/' + reportPath + '.xlsx');
  if (!file.ok) assert.fail('Could not download finance report: ' + (await file.text()));
  assert.match(file.headers.get('cache-control') ?? '', /no-store/u);
  assert.match(file.headers.get('content-disposition') ?? '', /^attachment/u);
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(Buffer.from(await file.arrayBuffer()));
  assert.ok(
    workbook.worksheets.some((sheet) =>
      sheet
        .getRows(1, sheet.rowCount)
        ?.some(
          (row) =>
            Array.isArray(row.values) && row.values.some((value) => String(value) === reference),
        ),
    ),
  );
  const created = await fetch(baseUrl + '/api/v1/manual-orders', {
    method: 'POST',
    headers: { ...owner, 'content-type': 'application/json' },
    body: JSON.stringify({
      currency: 'EGP',
      lines: [{ name: 'Example product', quantity: 1, unitPriceMinor: '150' }],
    }),
  });
  assert.equal(created.status, 201, await created.clone().text());
  const { order } = await created.json();
  const projected = await until(
    () => v2('sales?source=manual'),
    (sales) => sales.items.some((sale) => sale.id === order.id),
    'New manual order did not enter finance',
  );
  const sale = projected.items.find((item) => item.id === order.id);
  assert.equal(sale.status, 'awaiting-payment-proof');
  assert.equal(sale.bookedMinor, '150');
  assert.equal((await v2(selected))[0].balanceMinor, '650');
  const refund = {
    requestId: randomUUID(),
    orderId: order.id,
    date,
    amountMinor: '25',
    reason: 'Confirmed return',
    payout: { ledgerId: companyAccountId },
  };
  assert.equal((await v2('refunds', refund)).paidMinor, '25');
  assert.equal((await v2('refunds', refund)).outstandingMinor, '0');
  assert.equal((await v2(selected))[0].balanceMinor, '625');
  await read('lock', {}, owner, 204);
  await v2(reportPath, undefined, owner, 403);
});
