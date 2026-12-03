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
