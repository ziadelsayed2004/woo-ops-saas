import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { SqliteStore } from '../dist/index.js';
import { FinanceV2LedgerRepository } from '../dist/finance-v2-ledger.js';

function fixture(t) {
  const store = new SqliteStore(':memory:');
  const db = store.db;
  t.after(() => db.close());
  const now = '2026-11-04T00:00:00.000Z';
  const date = now.slice(0, 10);
  const account = randomUUID();
  const other = randomUUID();
  const owner = randomUUID();
  db.prepare('INSERT INTO accounts(id,name,created_at,updated_at) VALUES (?,?,?,?)').run(
    account,
    'Local test',
    now,
    now,
  );
  db.prepare('INSERT INTO accounts(id,name,created_at,updated_at) VALUES (?,?,?,?)').run(
    other,
    'Other account',
    now,
    now,
  );
  db.prepare(
    'INSERT INTO users(id,email,password_hash,created_at,updated_at) VALUES (?,?,?,?,?)',
  ).run(owner, 'finance@example.test', 'fixture-hash', now, now);
  db.prepare(
    'INSERT INTO account_memberships(account_id,user_id,role,created_at) VALUES (?,?,?,?)',
  ).run(account, owner, 'owner', now);
  const saveLedger = db.prepare(
    'INSERT INTO finance_accounts(id,account_id,name,kind,currency,created_at) VALUES (?,?,?,?,?,?)',
  );
  saveLedger.run('company', account, 'Cash', 'cash', 'EGP', now);
  saveLedger.run('pending', account, 'Paymob', 'wallet', 'EGP', now);
  saveLedger.run('bank', account, 'Bank', 'bank', 'EGP', now);
  saveLedger.run('foreign', other, 'Foreign', 'bank', 'EGP', now);
  db.prepare('INSERT INTO finance_v2_sales_routes VALUES (?,?,?,?,?)').run(
    account,
    'EGP',
    'company',
    'pending',
    'bank',
  );

  const ledger = new FinanceV2LedgerRepository(db);
  const draft = (kind, ledgerId, fields = {}) =>
    ledger.createDraft(account, owner, {
      requestId: randomUUID(),
      kind,
      ledgerId,
      date,
      ...fields,
    });
  const post = (entry, overdraftReason) =>
    ledger.postDraft(account, owner, entry.id, { overdraftReason });
  const reverse = (entry) =>
    ledger.reverseEntry(account, owner, entry.id, { date, reason: 'Correction' });
  const balance = (id) => ledger.listAccounts(account).find((item) => item.id === id)?.balance;
  const totals = () => ledger.summary(account)[0];
  return { db, date, account, other, owner, ledger, draft, post, reverse, balance, totals };
}

test('post signed drafts once, confirm a negative balance, reverse with audit, and scope pages', (t) => {
  const { account, other, owner, ledger, draft, post, reverse, balance, totals } = fixture(t);
  const category = ledger.createCategory(account, owner, { name: 'Packing', kind: 'expense' });
  assert.throws(
    () => ledger.createCategory(other, owner, { name: 'Packing', kind: 'expense' }),
    /FINANCE_PERMISSION_DENIED/u,
  );
  const command = {
    requestId: randomUUID(),
    date: '2026-11-04',
    kind: 'expense',
    ledgerId: 'company',
    amountMinor: '100',
    categoryId: category.id,
  };
  const preview = ledger.previewDraft(account, owner, command);
  assert.equal(preview.negativeBalance, true);
  assert.deepEqual(preview.balances, [
    { ledgerId: 'company', beforeMinor: '0', changeMinor: '-100', afterMinor: '-100' },
  ]);
  const expense = ledger.createDraft(account, owner, command);
  assert.equal(ledger.createDraft(account, owner, command).id, expense.id);
  assert.throws(
    () => ledger.createDraft(account, owner, { ...command, amountMinor: '101' }),
    /FINANCE_REQUEST_CONFLICT/u,
  );
  assert.throws(() => post(expense), /FINANCE_NEGATIVE_BALANCE_CONFIRM_REQUIRED/u);
  assert.equal(balance('company'), '0');
  const receipt = Buffer.from('%PDF-1.7\nlocal-expense-reference');
  ledger.attach(account, owner, expense.id, 'application/pdf', receipt);
  ledger.attach(account, owner, expense.id, 'application/pdf', receipt);
  assert.equal(ledger.getEntry(account, expense.id).hasAttachment, true);
  assert.deepEqual(ledger.attachment(account, owner, expense.id).bytes, receipt);
  assert.throws(() => ledger.attachment(other, owner, expense.id), /FINANCE_PERMISSION_DENIED/u);
  assert.equal(post(expense, 'Approved overdraw').overdraftReason, 'Approved overdraw');
  assert.equal(post(expense).id, expense.id);
  assert.equal(balance('company'), '-100');

  const adjustment = draft('adjustment', 'company', {
    amountMinor: '10',
    lines: [
      { label: 'Cash in', kind: 'adjustment', amountMinor: '105' },
      { label: 'Cash out', kind: 'adjustment', amountMinor: '-10' },
    ],
  });
  assert.equal(post(adjustment).amountMinor, '105');
  assert.equal(balance('company'), '5');
  const correction = reverse(expense);
  assert.equal(reverse(expense).id, correction.id);
  assert.equal(correction.hasAttachment, true);
  assert.deepEqual(ledger.attachment(account, owner, correction.id).bytes, receipt);
  assert.equal(balance('company'), '105');
  assert.equal(totals().expensesMinor, '0');
  assert.equal(totals().adjustmentMinor, '105');

  assert.throws(
    () => draft('transfer', 'company', { amountMinor: '5', targetLedgerId: 'foreign' }),
    /FINANCE_ACCOUNT_NOT_FOUND/u,
  );
  assert.equal(ledger.listEntries(other).rows.length, 0);
  assert.throws(() => ledger.getEntry(other, expense.id), /FINANCE_ENTRY_NOT_FOUND/u);
  const transfer = draft('transfer', 'company', { amountMinor: '5', targetLedgerId: 'bank' });
  assert.equal(
    post(transfer).legs.reduce((net, leg) => net + BigInt(leg.amountMinor), 0n),
    0n,
  );
  assert.equal(totals().balanceMinor, '105');
  const breakdown = ledger.breakdown(account)[0];
  assert.equal(breakdown.daily[0].netMinor, '105');
  assert.equal(breakdown.daily[0].outMinor, '100');
  assert.equal(breakdown.categories[0].expensesMinor, '0');
  assert.equal(ledger.summary(account, { ledgerId: 'company' })[0].balanceMinor, '100');
  const firstPage = ledger.listEntries(account, { limit: 2 });
  const nextPage = ledger.listEntries(account, { limit: 2, cursor: firstPage.nextCursor });
  assert.equal(firstPage.rows.length, 2);
  assert.equal(nextPage.rows.length, 2);
  assert.equal(
    nextPage.rows.some((row) => firstPage.rows.some((first) => first.id === row.id)),
    false,
  );
});

test('paymob settlement, refund payout, and opening reclassification reconcile without inflating sales', (t) => {
  const { db, date, account, ledger, draft, post, reverse, balance, totals } = fixture(t);
  const oldDate = '2026-11-01';
  const saveSale = db.prepare(
    "INSERT INTO finance_v2_sales(account_id,order_id,order_number,origin,event_date,currency,payment_method,payment_route,ledger_id,gross_minor,booked_minor,opening,posted) VALUES(?,?,?,'woo',?,'EGP','paymob',?,?,?,?,?,1)",
  );
  saveSale.run(account, 'old', '100', oldDate, 'paymob-bank', 'bank', 1000, 900, 1);
  saveSale.run(account, 'new', '101', date, 'paymob-pending', 'pending', 800, 800, 0);
  db.prepare(
    "INSERT INTO finance_v2_refund_credits(account_id,order_id,refund_id,origin,event_date,amount_minor,baseline) VALUES(?,?,?,'woo',?,?,?)",
  ).run(account, 'old', 'old-credit', oldDate, 100, 1);
  db.prepare(
    "INSERT INTO finance_v2_refund_credits(account_id,order_id,refund_id,origin,event_date,amount_minor,baseline) VALUES(?,?,?,'woo',?,?,?)",
  ).run(account, 'new', 'new-credit', date, 100, 0);
  db.prepare(
    "INSERT INTO finance_v2_refund_credits(account_id,order_id,refund_id,origin,event_date,amount_minor,baseline) VALUES(?,?,?,'woo',?,?,?)",
  ).run(account, 'new', 'another-credit', date, 100, 0);

  const sale = { accountId: account, origin: 'woo', currency: 'EGP' };
  const openingSale = {
    ...sale,
    orderId: 'old',
    date: oldDate,
    account: 'bank',
    amountMinor: '900',
    grossMinor: '1000',
  };
  assert.equal(ledger.recordSystemSale(openingSale), ledger.recordSystemSale(openingSale));
  ledger.recordSystemSale({
    ...sale,
    orderId: 'new',
    date,
    account: 'pending',
    amountMinor: '800',
  });
  ledger.recordSystemRefund({
    ...sale,
    orderId: 'old',
    date: oldDate,
    refundId: 'old-credit',
    amountMinor: '100',
  });
  ledger.recordSystemRefund({
    ...sale,
    orderId: 'new',
    date,
    refundId: 'new-credit',
    amountMinor: '200',
  });

  assert.throws(
    () => post(draft('refund-payout', 'bank', { orderId: 'old', amountMinor: '1' })),
    /FINANCE_REFUND_PAYOUT_EXCEEDS_CREDIT/u,
  );
  const payout = post(
    draft('refund-payout', 'pending', {
      orderId: 'new',
      refundId: 'new-credit',
      amountMinor: '100',
    }),
  );
  assert.equal(payout.refundId, 'new-credit');
  assert.throws(
    () =>
      post(
        draft('refund-payout', 'bank', {
          orderId: 'new',
          refundId: 'new-credit',
          amountMinor: '1',
        }),
      ),
    /FINANCE_REFUND_PAYOUT_EXCEEDS_CREDIT/u,
  );
  assert.throws(
    () => post(draft('refund-payout', 'bank', { orderId: 'new', amountMinor: '101' })),
    /FINANCE_REFUND_PAYOUT_EXCEEDS_CREDIT/u,
  );
  const reclassification = post(
    draft('paymob-reclassification', 'bank', {
      orderId: 'old',
      amountMinor: '300',
      targetLedgerId: 'pending',
    }),
  );
  assert.equal(balance('pending'), '1000');
  const settlement = post(
    draft('settlement', 'pending', {
      reference: 'Processor payout',
      targetLedgerId: 'bank',
      allocations: [
        { orderId: 'old', amountMinor: '200' },
        { orderId: 'new', amountMinor: '500' },
      ],
      lines: [
        { label: 'Processor fee', kind: 'fee', amountMinor: '-10' },
        { label: 'Prior adjustment', kind: 'adjustment', amountMinor: '5' },
      ],
    }),
  );
  assert.throws(() => reverse(reclassification), /FINANCE_PAYMOB_EXCEEDS_PENDING/u);
  assert.equal(balance('bank'), '1295');
  assert.equal(balance('pending'), '300');
  assert.throws(
    () =>
      post(
        draft('settlement', 'pending', {
          reference: 'Next batch',
          targetLedgerId: 'bank',
          allocations: [{ orderId: 'new', amountMinor: '201' }],
        }),
      ),
    /FINANCE_PAYMOB_EXCEEDS_PENDING/u,
  );
  assert.equal(totals().wooSalesMinor, '1800');
  assert.equal(totals().netSalesMinor, '1500');
  assert.equal(totals().feesMinor, '10');
  assert.equal(totals().balanceMinor, '1595');
  assert.equal(totals().pendingPaymobMinor, '300');
  assert.equal(totals().availableBalanceMinor, '1295');
  assert.equal(totals().settledMinor, '695');
  assert.equal(totals().settledGrossMinor, '700');
  assert.throws(
    () => draft('transfer', 'pending', { targetLedgerId: 'bank', amountMinor: '50' }),
    /FINANCE_PAYMOB_ROUTE_INVALID/u,
  );
  reverse(settlement);
  assert.equal(balance('bank'), '600');
  assert.equal(totals().feesMinor, '0');
  reverse(reclassification);
  assert.equal(balance('bank'), '900');
});

test('payroll uses signed earning and deduction lines, preserves the audit and limits a pay period', (t) => {
  const { db, account, date, draft, post, reverse, balance, totals } = fixture(t);
  db.prepare(
    'INSERT INTO finance_employees (id,account_id,name,external_ref,created_at) VALUES(?,?,?,?,?)',
  ).run('employee', account, 'Employee', 'PAY-1', date);
  post(draft('owner-contribution', 'company', { amountMinor: '1000' }));
  const fields = {
    employeeId: 'employee',
    period: '2026-11',
    lines: [
      { label: 'Base pay', kind: 'earning', amountMinor: '500' },
      { label: 'Allowance', kind: 'earning', amountMinor: '100' },
      { label: 'Deduction', kind: 'deduction', amountMinor: '-50' },
    ],
  };
  const payroll = post(draft('payroll', 'company', fields));
  assert.equal(payroll.amountMinor, '550');
  assert.equal(balance('company'), '450');
  assert.equal(totals().ownerContributionsMinor, '1000');
  assert.equal(totals().payrollMinor, '550');
  const correction = draft('payroll', 'company', fields);
  assert.throws(() => post(correction), /FINANCE_PAYROLL_PERIOD_EXISTS/u);
  reverse(payroll);
  assert.equal(balance('company'), '1000');
  assert.equal(totals().payrollMinor, '0');
  assert.equal(post(correction).status, 'posted');
});
