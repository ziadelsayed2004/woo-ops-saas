import assert from 'node:assert/strict';
import test from 'node:test';
import { FinanceRepository, SqliteStore } from '../dist/index.js';

test('finance pagination and balance totals preserve scope with indexed sales and grouped allocations', () => {
  const store = new SqliteStore(':memory:');
  const date = '2026-09-01';
  const now = date + 'T12:00:00.000Z';
  const finance = new FinanceRepository(store.db);
  const owner = {
    accountId: 'owner-account',
    actorId: 'owner-user',
    correlationId: 'finance-test',
  };
  const other = {
    accountId: 'other-account',
    actorId: 'other-user',
    correlationId: 'finance-test',
  };

  try {
    const accountInsert = store.db.prepare(
      'INSERT INTO accounts (id,name,created_at,updated_at) VALUES (?,?,?,?)',
    );
    const userInsert = store.db.prepare(
      'INSERT INTO users (id,email,password_hash,created_at,updated_at) VALUES (?,?,?,?,?)',
    );
    const membershipInsert = store.db.prepare(
      "INSERT INTO account_memberships (account_id,user_id,role,created_at) VALUES (?,?,'owner',?)",
    );
    const ledgerInsert = store.db.prepare(
      "INSERT INTO finance_accounts VALUES ('cash',?,'Cash','cash','EGP',?)",
    );
    for (const context of [owner, other]) {
      accountInsert.run(context.accountId, context.accountId, now, now);
      userInsert.run(context.actorId, context.actorId + '@example.test', 'fixture', now, now);
      membershipInsert.run(context.accountId, context.actorId, now);
      ledgerInsert.run(context.accountId, now);
    }
    const orderInsert = store.db.prepare(
      "INSERT INTO orders (id,account_id,origin,order_number,remote_status,local_status,currency,grand_total_minor,refund_minor,created_at,remote_created_at,updated_at,remote_deleted_at) VALUES (?,?,?,?,?,?,'EGP',?,?,?,?,?,?)",
    );
    orderInsert.run(
      'a',
      owner.accountId,
      'manual',
      'MAN-1',
      null,
      'confirmed',
      '2000',
      '0',
      now,
      null,
      now,
      null,
    );
    orderInsert.run(
      'b',
      owner.accountId,
      'woo',
      '2',
      'completed',
      'new',
      '3000',
      '500',
      '2026-09-02T00:00:00.000Z',
      now,
      now,
      null,
    );
    orderInsert.run(
      'c',
      owner.accountId,
      'manual',
      'MAN-3',
      null,
      'cancelled',
      '4000',
      '0',
      now,
      null,
      now,
      null,
    );
    orderInsert.run(
      'd',
      owner.accountId,
      'woo',
      '4',
      'completed',
      'new',
      '8000',
      '0',
      now,
      now,
      now,
      now,
    );

    const allocationInsert = store.db.prepare(
      "INSERT INTO finance_allocations VALUES (?,?,'a','MAN-1','manual',?)",
    );
    const settle = store.db.prepare(
      "INSERT INTO finance_entries (id,account_id,request_id,request_hash,kind,status,event_date,ledger_id,currency,amount,fee,received,category,reference,notes,created_at,reversed_at) VALUES (?,?,?,'fixture','settlement',?,?,'cash','EGP',?,0,?,'Payment',?,'',?,?)",
    );
    for (const [accountId, id, status, amount] of [
      [owner.accountId, 'posted', 'posted', 900],
      [owner.accountId, 'reversed', 'reversed', 500],
      [owner.accountId, 'draft', 'draft', 300],
      [other.accountId, 'posted', 'posted', 2000],
    ]) {
      settle.run(
        id,
        accountId,
        id,
        status,
        date,
        amount,
        amount,
        id,
        now,
        status === 'reversed' ? now : null,
      );
      allocationInsert.run(accountId, id, amount);
    }

    const filter = { from: date, to: date };
    const first = finance.orders(owner, filter, 2);
    assert.deepEqual(
      first.rows.map((row) => [row.id, row.date]),
      [
        ['c', date],
        ['b', date],
      ],
    );
    assert.ok(first.nextCursor);
    const second = finance.orders(owner, { ...filter, cursor: first.nextCursor }, 2);
    assert.deepEqual(
      second.rows.map((row) => [row.id, row.collected]),
      [['a', '900']],
    );
    assert.equal(second.nextCursor, null);

    const [summary] = finance.summary(owner, filter);
    assert.deepEqual(
      [
        summary.wooSales,
        summary.manualSales,
        summary.refunds,
        summary.outstanding,
        summary.balance,
        summary.collected,
      ],
      ['2500', '2000', '500', '3600', '900', '900'],
    );
    assert.equal(finance.accounts(other)[0].balance, '2000');
    assert.equal(finance.orders(other, filter).rows.length, 0);
  } finally {
    store.db.close();
  }
});

test('current sales balance counts net eligible sales and spent amounts once and caps gateway collections by account and currency', () => {
  const store = new SqliteStore(':memory:');
  const finance = new FinanceRepository(store.db);
  const now = '2026-09-01T12:00:00.000Z';
  const owner = { accountId: 'owner', actorId: 'owner', correlationId: 'finance-test' };
  const other = { ...owner, accountId: 'other', actorId: 'other' };
  try {
    for (const { accountId, actorId } of [owner, other]) {
      store.db
        .prepare('INSERT INTO accounts (id,name,created_at,updated_at) VALUES (?,?,?,?)')
        .run(accountId, accountId, now, now);
      store.db
        .prepare(
          'INSERT INTO users (id,email,password_hash,created_at,updated_at) VALUES (?,?,?,?,?)',
        )
        .run(actorId, actorId + '@example.test', 'fixture', now, now);
      store.db
        .prepare(
          "INSERT INTO account_memberships (account_id,user_id,role,created_at) VALUES (?,?,'owner',?)",
        )
        .run(accountId, actorId, now);
      finance.createAccount(
        { ...owner, accountId, actorId },
        { name: 'Cash', kind: 'cash', currency: 'EGP' },
      );
    }
    finance.createAccount(owner, { name: 'Bank', kind: 'bank', currency: 'EGP' });
    finance.createAccount(owner, { name: 'USD cash', kind: 'cash', currency: 'USD' });
    const ledgers = finance.accounts(owner);
    const bank = ledgers.find((account) => account.name === 'Bank').id;
    const cash = ledgers.find((account) => account.name === 'Cash').id;
    const usd = ledgers.find((account) => account.name === 'USD cash').id;

    store.db
      .prepare(
        `INSERT INTO orders
      (id,account_id,origin,order_number,remote_status,local_status,currency,grand_total_minor,refund_minor,created_at,updated_at,remote_deleted_at)
      VALUES ('woo','owner','woo','1','completed','new','EGP','3000','-500',?,?,NULL),
        ('manual','owner','manual','MAN-1',NULL,'confirmed','EGP','2000','0',?,?,NULL),
        ('failed','owner','woo','2','failed','new','EGP','7000','0',?,?,NULL),
        ('cancelled','owner','manual','MAN-2',NULL,'cancelled','EGP','7000','0',?,?,NULL),
        ('deleted','owner','woo','3','processing','new','EGP','7000','0',?,?,?),
        ('other-woo','other','woo','1','processing','new','EGP','20000','0',?,?,NULL),
        ('usd-woo','owner','woo','4','processing','new','USD','500','0',?,?,NULL)`,
      )
      .run(...Array(15).fill(now));

    const event = store.db.prepare(`INSERT INTO finance_entries
      (id,account_id,request_id,request_hash,kind,status,event_date,ledger_id,target_ledger_id,currency,amount,fee,received,direction,category,reference,notes,created_at)
      VALUES (?,'owner',?,'fixture',?,?,'2026-09-01',?,?,?,?,?,?,?,'Test',?,'',?)`);
    for (const [id, kind, status, ledger, target, currency, amount, fee, received, direction] of [
      ['opening', 'opening', 'posted', cash, null, 'EGP', 500, 0, null, null],
      ['expense', 'expense', 'posted', cash, null, 'EGP', 150, 0, null, null],
      ['payroll', 'payroll', 'posted', cash, null, 'EGP', 300, 0, null, null],
      ['out', 'adjustment', 'posted', cash, null, 'EGP', 90, 0, null, 'out'],
      ['in', 'adjustment', 'posted', cash, null, 'EGP', 25, 0, null, 'in'],
      ['income', 'income', 'posted', cash, null, 'EGP', 400, 0, null, null],
      ['settlement', 'settlement', 'posted', cash, null, 'EGP', 900, 50, 820, null],
      ['transfer', 'transfer', 'posted', cash, bank, 'EGP', 100, 0, null, null],
      ['reversed', 'expense', 'reversed', cash, null, 'EGP', 900, 0, null, null],
      ['draft', 'expense', 'draft', cash, null, 'EGP', 1000, 0, null, null],
      ['usd-expense', 'expense', 'posted', usd, null, 'USD', 600, 0, null, null],
    ]) {
      event.run(
        id,
        id,
        kind,
        status,
        ledger,
        target,
        currency,
        amount,
        fee,
        received,
        direction,
        id,
        now,
      );
    }

    const egp = {
      currency: 'EGP',
      wooSales: '2500',
      manualSales: '2000',
      spent: '590',
      balance: '3910',
      gatewayCollected: '0',
      gatewayRecorded: '0',
    };
    assert.deepEqual(finance.balances(owner), [
      egp,
      {
        currency: 'USD',
        wooSales: '500',
        manualSales: '0',
        spent: '600',
        balance: '-100',
        gatewayCollected: '0',
        gatewayRecorded: '0',
      },
    ]);
    const update = (currency, amount) => finance.setPaymentGateway(owner, { currency, amount });
    assert.throws(() => update('EGP', '2501'), /FINANCE_GATEWAY_LIMIT/);
    assert.throws(() => update('USD', '501'), /FINANCE_GATEWAY_LIMIT/);
    assert.throws(() => update('EGP', '-1'), /FINANCE_AMOUNT_INVALID/);
    assert.throws(() => update('egp', '1'), /FINANCE_CURRENCY_INVALID/);
    const outsider = { ...owner, actorId: other.actorId };
    assert.throws(() => finance.balances(outsider), /FINANCE_PERMISSION_DENIED/);
    assert.throws(
      () => finance.setPaymentGateway(outsider, { currency: 'EGP', amount: '1' }),
      /FINANCE_PERMISSION_DENIED/,
    );
    const ledgersBefore = finance.accounts(owner);
    assert.deepEqual(update('EGP', '2500')[0], {
      ...egp,
      gatewayCollected: '2500',
      gatewayRecorded: '2500',
    });
    assert.equal(update('EGP', '2000')[0].gatewayRecorded, '2000');
    assert.deepEqual(finance.accounts(owner), ledgersBefore);
    assert.equal(finance.balances(other)[0].gatewayRecorded, '0');
    finance.setPaymentGateway(other, { currency: 'EGP', amount: '4000' });

    store.db.prepare("UPDATE orders SET refund_minor='1750' WHERE id='woo'").run();
    const [refunded] = finance.balances(owner);
    assert.deepEqual(refunded, {
      ...egp,
      wooSales: '1250',
      balance: '2660',
      gatewayCollected: '1250',
      gatewayRecorded: '2000',
    });
    assert.throws(() => update('EGP', '1251'), /FINANCE_GATEWAY_LIMIT/);
    assert.equal(update('EGP', '0')[0].gatewayRecorded, '0');
    update('EGP', '1250');
    update('EGP', '1250');
    const eventCount = store.db
      .prepare(
        "SELECT COUNT(*) AS count FROM audit_events WHERE account_id='owner' AND action='finance.gateway-collection.updated'",
      )
      .get();
    assert.equal(eventCount.count, 4);
    store.resetAccountOperationalData(owner);
    assert.equal(finance.balances(owner)[0].gatewayRecorded, '0');
    assert.equal(finance.balances(other)[0].gatewayRecorded, '4000');
  } finally {
    store.db.close();
  }
});
