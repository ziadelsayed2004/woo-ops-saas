import { createHash, randomUUID } from 'node:crypto';
import type {
  FinanceAccount,
  FinanceContribution,
  FinanceContributionMetric,
  FinanceAllocation,
  FinanceEmployee,
  FinanceEntry,
  FinanceKind,
  FinanceLine,
  FinanceOrder,
  FinanceOrderMetric,
  FinanceSalesBalance,
  FinanceSummary,
} from '@woo-ops/domain';
import type { AccountContext } from './index.js';
import type { SqliteDatabase } from './sqlite.js';

type Owner = AccountContext & { actorId: string };
type Filter = {
  from?: string | undefined;
  to?: string | undefined;
  currency?: string | undefined;
  source?: 'woo' | 'manual' | undefined;
  orderMetric?: FinanceOrderMetric | undefined;
  ledgerId?: string | undefined;
  kind?: FinanceKind | undefined;
  cursor?: string | undefined;
  category?: string | undefined;
};
type Draft = {
  requestId: string;
  kind: FinanceKind;
  date: string;
  ledgerId: string;
  targetLedgerId?: string | undefined;
  amount?: string | undefined;
  fee?: string | undefined;
  received?: string | undefined;
  direction?: 'in' | 'out' | undefined;
  category: string;
  reference: string;
  notes: string;
  paymentMethod: string;
  allocations?: FinanceAllocation[] | undefined;
  employeeId?: string | undefined;
  period?: string | undefined;
  lines?: FinanceLine[] | undefined;
};
type Action = { action: 'post' | 'discard' } | { action: 'reverse'; reason: string };
type Row = Record<string, unknown>;
type Query = { conditions: string[]; params: string[] };
const MAX_AMOUNT = 1_000_000_000_000n;
const SALE_DATE = 'substr(COALESCE(o.remote_created_at,o.created_at),1,10)';
const SALE_ELIGIBILITY =
  "((o.origin='woo' AND o.remote_status IN ('processing','completed','on-hold','refunded')) OR (o.origin='manual' AND o.local_status='confirmed'))";
const VISIBLE_ORDERS =
  "o.remote_deleted_at IS NULL AND (o.origin='manual' OR " + SALE_ELIGIBILITY + ')';
const SALES = 'o.remote_deleted_at IS NULL AND ' + SALE_ELIGIBILITY;
const ORDER_NET =
  'MAX(0, CAST(o.grand_total_minor AS INTEGER)-ABS(CAST(o.refund_minor AS INTEGER)))';
const ALLOCATED =
  "(SELECT COALESCE(SUM(a.amount),0) FROM finance_allocations a JOIN finance_entries e ON e.account_id=a.account_id AND e.id=a.entry_id WHERE a.account_id=o.account_id AND a.order_id=o.id AND e.status='posted')";
const outstandingAmount = (allocated: string) => 'MAX(0,' + ORDER_NET + '-' + allocated + ')';
const OUTSTANDING = outstandingAmount(ALLOCATED);
const ORDER_SELECT =
  "o.id,o.order_number,o.origin,COALESCE(NULLIF(o.remote_status,''),o.local_status) AS status, " +
  SALE_DATE +
  ' AS date,o.currency,o.grand_total_minor,o.refund_minor,o.shipping_collected_minor,o.tax_minor,o.discount_minor,CAST(' +
  ALLOCATED +
  ' AS TEXT) AS collected,CAST(CASE WHEN ' +
  SALE_ELIGIBILITY +
  ' THEN ' +
  OUTSTANDING +
  ' END AS TEXT) AS outstanding';
const ENTRY_SELECT =
  'id,kind,status,event_date,ledger_id,target_ledger_id,currency,CAST(amount AS TEXT) amount,CAST(fee AS TEXT) fee,CAST(received AS TEXT) received,direction,category,reference,notes,payment_method,employee_id,period,lines_json,reversed_at,reversal_reason,EXISTS (SELECT 1 FROM finance_attachments a WHERE a.account_id=finance_entries.account_id AND a.entry_id=finance_entries.id) AS attached';
const INCOMING =
  "kind IN ('opening','income','settlement') OR (kind='adjustment' AND direction='in')";
const ENTRY_DELTA =
  "CASE WHEN kind='settlement' THEN received WHEN " + INCOMING + ' THEN amount ELSE -amount END';
const MOVEMENTS =
  'WITH base AS (SELECT id,account_id,kind,status,event_date,ledger_id,target_ledger_id,currency,' +
  'amount,fee,received,category,reference,reversed_at,' +
  ENTRY_DELTA +
  " AS delta FROM finance_entries WHERE account_id=? AND status IN ('posted','reversed'))," +
  ' movements AS (SELECT base.*,ledger_id AS movement_account,event_date AS movement_date,delta AS movement_amount,1 AS sign FROM base' +
  " UNION ALL SELECT base.*,target_ledger_id,event_date,amount,1 FROM base WHERE kind='transfer'" +
  " UNION ALL SELECT base.*,ledger_id,substr(reversed_at,1,10),-delta,-1 FROM base WHERE status='reversed'" +
  " UNION ALL SELECT base.*,target_ledger_id,substr(reversed_at,1,10),-amount,-1 FROM base WHERE kind='transfer' AND status='reversed') ";
const contributionMetric = {
  balance: { kind: null, amount: 'movement_amount' },
  income: { kind: 'income', amount: 'sign*amount' },
  expenses: { kind: 'expense', amount: 'sign*amount' },
  fees: { kind: 'settlement', amount: 'sign*fee' },
  collected: { kind: 'settlement', amount: 'sign*received' },
  payroll: { kind: 'payroll', amount: 'sign*amount' },
  variance: { kind: 'settlement', amount: 'sign*(received-amount+fee)' },
} as const satisfies Record<
  FinanceContributionMetric,
  { kind: FinanceKind | null; amount: string }
>;
const cashTotals = Object.entries(contributionMetric)
  .filter(([key]) => key !== 'balance')
  .map(
    ([key, metric]) =>
      "CAST(SUM(CASE WHEN kind='" +
      metric.kind +
      "' THEN " +
      metric.amount +
      ' ELSE 0 END) AS TEXT) AS ' +
      key,
  )
  .join(',');
const positive = (input: string | undefined) => {
  if (input === undefined || !/^\d{1,13}$/u.test(input)) throw new Error('FINANCE_AMOUNT_INVALID');
  const value = BigInt(input);
  if (value < 1n || value > MAX_AMOUNT) throw new Error('FINANCE_AMOUNT_INVALID');
  return value;
};
const dateFilter = (
  accountId: string,
  filter: Filter,
  account: string,
  date: string,
  currency: string,
): Query => {
  const query = { conditions: [account + '=?'], params: [accountId] };
  if (filter.from) {
    query.conditions.push(date + '>=?');
    query.params.push(filter.from);
  }
  if (filter.to) {
    query.conditions.push(date + '<=?');
    query.params.push(filter.to);
  }
  if (filter.currency) {
    query.conditions.push(currency + '=?');
    query.params.push(filter.currency);
  }
  return query;
};
const pageFilter = (query: Query, filter: Filter, date: string, id: string) => {
  if (!filter.cursor) return;
  let parts: unknown;
  try {
    parts = JSON.parse(Buffer.from(filter.cursor, 'base64url').toString('utf8'));
  } catch {
    throw new Error('FINANCE_CURSOR_INVALID');
  }
  if (
    !Array.isArray(parts) ||
    parts.length !== 2 ||
    typeof parts[0] !== 'string' ||
    !/^\d{4}-\d{2}-\d{2}$/u.test(parts[0]) ||
    typeof parts[1] !== 'string' ||
    parts[1].length > 500
  )
    throw new Error('FINANCE_CURSOR_INVALID');
  query.conditions.push('(' + date + ',' + id + ') < (?,?)');
  query.params.push(parts[0], parts[1]);
};
const pageResult = <T extends { date: string; id: string }>(items: T[], limit: number) => {
  const rows = items.slice(0, limit);
  const last = rows.at(-1);
  return {
    rows,
    nextCursor:
      items.length > limit && last
        ? Buffer.from(JSON.stringify([last.date, last.id])).toString('base64url')
        : null,
  };
};
const field = (row: Row, key: string) => String(row[key] ?? '');
const order = (row: Row): FinanceOrder => {
  const collected = field(row, 'collected');
  const outstanding = typeof row.outstanding === 'string' ? row.outstanding : null;
  const refund = BigInt(field(row, 'refund_minor') || '0');
  const refundAmount = refund < 0n ? -refund : refund;
  const fullyRefunded =
    refundAmount > 0n && refundAmount >= BigInt(field(row, 'grand_total_minor'));
  return {
    id: field(row, 'id'),
    orderNumber: field(row, 'order_number'),
    source: row.origin === 'manual' ? 'manual' : 'woo',
    status: field(row, 'status'),
    date: field(row, 'date'),
    currency: field(row, 'currency'),
    total: field(row, 'grand_total_minor'),
    refund: field(row, 'refund_minor'),
    shipping: field(row, 'shipping_collected_minor'),
    tax: field(row, 'tax_minor'),
    discount: field(row, 'discount_minor'),
    collected,
    outstanding,
    collectionState:
      outstanding === null
        ? 'ineligible'
        : fullyRefunded
          ? 'refunded'
          : outstanding === '0'
            ? 'settled'
            : collected === '0'
              ? 'open'
              : 'partial',
  };
};

export function verifySectionPin(
  db: SqliteDatabase,
  context: Owner,
  verify: () => boolean,
  now: number,
): void {
  const failure = db.transaction(() => {
    const current = db
      .prepare(
        'SELECT attempts,locked_until FROM finance_pin_attempts WHERE account_id=? AND user_id=?',
      )
      .get(context.accountId, context.actorId);
    const lockedUntil = Number(current?.locked_until ?? 0);
    if (lockedUntil > now) return 'FINANCE_PIN_THROTTLED';
    if (verify()) {
      db.prepare('DELETE FROM finance_pin_attempts WHERE account_id=? AND user_id=?').run(
        context.accountId,
        context.actorId,
      );
      return '';
    }
    const attempts = (lockedUntil ? 0 : Number(current?.attempts ?? 0)) + 1;
    db.prepare(
      'INSERT INTO finance_pin_attempts VALUES(?,?,?,?) ON CONFLICT(account_id,user_id) DO UPDATE SET attempts=excluded.attempts,locked_until=excluded.locked_until',
    ).run(context.accountId, context.actorId, attempts, attempts >= 5 ? now + 15 * 60_000 : 0);
    return attempts >= 5 ? 'FINANCE_PIN_THROTTLED' : 'FINANCE_PIN_INVALID';
  })();
  if (failure) throw new Error(failure);
}

export class FinanceRepository {
  constructor(private readonly db: SqliteDatabase) {}

  private owner(context: Owner): void {
    if (
      !this.db
        .prepare(
          "SELECT 1 FROM account_memberships WHERE account_id=? AND user_id=? AND role='owner' AND status='active'",
        )
        .get(context.accountId, context.actorId)
    )
      throw new Error('FINANCE_PERMISSION_DENIED');
  }

  private audit(context: Owner, action: string, id: string): void {
    this.db
      .prepare(
        "INSERT INTO audit_events (id,account_id,actor_id,action,target_type,target_id,summary_json,correlation_id,created_at) VALUES (?,?,?,?,'finance',?,'{}',?,?)",
      )
      .run(
        randomUUID(),
        context.accountId,
        context.actorId,
        action,
        id,
        context.correlationId,
        new Date().toISOString(),
      );
  }

  unlock(context: Owner, verify: () => boolean, now: number): void {
    this.owner(context);
    verifySectionPin(this.db, context, verify, now);
  }

  accounts(context: Owner): FinanceAccount[] {
    this.owner(context);
    return this.db
      .prepare(
        // A reversed entry and its inverse cancel in an all-time balance.
        'WITH posted_movements AS (SELECT ledger_id, ' +
          ENTRY_DELTA +
          " AS amount FROM finance_entries WHERE account_id=? AND status='posted'" +
          ' UNION ALL SELECT target_ledger_id,amount FROM finance_entries' +
          " WHERE account_id=? AND status='posted' AND kind='transfer')," +
          ' balances AS (SELECT ledger_id,SUM(amount) AS amount FROM posted_movements GROUP BY ledger_id)' +
          ' SELECT a.id,a.name,a.kind,a.currency,CAST(COALESCE(b.amount,0) AS TEXT) AS balance' +
          ' FROM finance_accounts a LEFT JOIN balances b ON b.ledger_id=a.id' +
          ' WHERE a.account_id=? ORDER BY a.name,a.id',
      )
      .all(context.accountId, context.accountId, context.accountId)
      .map((row) => ({
        id: field(row, 'id'),
        name: field(row, 'name'),
        currency: field(row, 'currency'),
        balance: field(row, 'balance'),
        kind: row.kind as FinanceAccount['kind'],
      }));
  }

  private salesBalances(accountId: string): FinanceSalesBalance[] {
    return this.db
      .prepare(
        `WITH sales AS (
          SELECT o.currency,
            SUM(CASE WHEN o.origin='woo' THEN ${ORDER_NET} ELSE 0 END) AS woo,
            SUM(CASE WHEN o.origin='manual' THEN ${ORDER_NET} ELSE 0 END) AS manual
          FROM orders o INDEXED BY finance_orders_date
          WHERE o.account_id=$accountId AND ${SALES}
          GROUP BY o.currency
        ), spending AS (
          SELECT currency, SUM(CASE WHEN kind='settlement' THEN fee ELSE amount END) AS spent
          FROM finance_entries
          WHERE account_id=$accountId AND status='posted'
            AND (kind IN ('expense','payroll','settlement') OR (kind='adjustment' AND direction='out'))
          GROUP BY currency
        ), gateway AS (
          SELECT currency, amount FROM finance_gateway_collections WHERE account_id=$accountId
        ), currencies AS (
          SELECT currency FROM sales
          UNION SELECT currency FROM spending
          UNION SELECT currency FROM gateway
          UNION SELECT currency FROM finance_accounts WHERE account_id=$accountId
        )
        SELECT c.currency, CAST(COALESCE(s.woo,0) AS TEXT) AS wooSales,
          CAST(COALESCE(s.manual,0) AS TEXT) AS manualSales,
          CAST(COALESCE(e.spent,0) AS TEXT) AS spent,
          CAST(COALESCE(s.woo,0)+COALESCE(s.manual,0)-COALESCE(e.spent,0) AS TEXT) AS balance,
          CAST(MIN(COALESCE(g.amount,0),COALESCE(s.woo,0)) AS TEXT) AS gatewayCollected,
          CAST(COALESCE(g.amount,0) AS TEXT) AS gatewayRecorded
        FROM currencies c
        LEFT JOIN sales s USING (currency)
        LEFT JOIN spending e USING (currency)
        LEFT JOIN gateway g USING (currency)
        ORDER BY c.currency`,
      )
      .all({ accountId })
      .map((row) => ({
        currency: field(row, 'currency'),
        wooSales: field(row, 'wooSales'),
        manualSales: field(row, 'manualSales'),
        spent: field(row, 'spent'),
        balance: field(row, 'balance'),
        gatewayCollected: field(row, 'gatewayCollected'),
        gatewayRecorded: field(row, 'gatewayRecorded'),
      }));
  }

  balances(context: Owner): FinanceSalesBalance[] {
    this.owner(context);
    return this.salesBalances(context.accountId);
  }

  setPaymentGateway(
    context: Owner,
    input: { currency: string; amount: string },
  ): FinanceSalesBalance[] {
    this.owner(context);
    const { currency } = input;
    if (!/^[A-Z]{3}$/u.test(currency)) throw new Error('FINANCE_CURRENCY_INVALID');
    if (!/^\d{1,19}$/u.test(input.amount)) throw new Error('FINANCE_AMOUNT_INVALID');
    const amount = BigInt(input.amount);
    return this.db.transaction(() => {
      const balances = this.salesBalances(context.accountId);
      const current = balances.find((row) => row.currency === currency);
      if (amount > BigInt(current?.wooSales ?? '0')) throw new Error('FINANCE_GATEWAY_LIMIT');
      if (!current || current.gatewayRecorded === String(amount)) return balances;
      this.db
        .prepare(
          `INSERT INTO finance_gateway_collections (account_id,currency,amount,updated_at)
          VALUES (?,?,?,?) ON CONFLICT(account_id,currency) DO UPDATE
          SET amount=excluded.amount, updated_at=excluded.updated_at`,
        )
        .run(context.accountId, currency, amount, new Date().toISOString());
      this.audit(context, 'finance.gateway-collection.updated', currency);
      current.gatewayRecorded = String(amount);
      current.gatewayCollected = String(amount);
      return balances;
    })();
  }

  createAccount(context: Owner, input: Pick<FinanceAccount, 'name' | 'kind' | 'currency'>): void {
    this.owner(context);
    this.db.transaction(() => {
      const id = randomUUID();
      if (
        Number(
          this.db
            .prepare('SELECT COUNT(*) AS count FROM finance_accounts WHERE account_id=?')
            .get(context.accountId)?.count,
        ) >= 100
      )
        throw new Error('FINANCE_LIMIT');
      const saved = this.db
        .prepare(
          'INSERT INTO finance_accounts VALUES (?,?,?,?,?,?) ON CONFLICT(account_id,name,currency) DO NOTHING',
        )
        .run(
          id,
          context.accountId,
          input.name,
          input.kind,
          input.currency,
          new Date().toISOString(),
        );
      if (!saved.changes) throw new Error('FINANCE_CONFLICT');
      this.audit(context, 'finance.account.created', id);
    })();
  }

  employees(context: Owner): FinanceEmployee[] {
    this.owner(context);
    return this.db
      .prepare(
        'SELECT id,name,external_ref FROM finance_employees WHERE account_id=? ORDER BY name,id',
      )
      .all(context.accountId)
      .map((row) => ({
        id: field(row, 'id'),
        name: field(row, 'name'),
        externalRef: field(row, 'external_ref'),
      }));
  }

  createEmployee(context: Owner, input: Omit<FinanceEmployee, 'id'>): void {
    this.owner(context);
    this.db.transaction(() => {
      const id = randomUUID();
      if (
        Number(
          this.db
            .prepare('SELECT COUNT(*) AS count FROM finance_employees WHERE account_id=?')
            .get(context.accountId)?.count,
        ) >= 500
      )
        throw new Error('FINANCE_LIMIT');
      const saved = this.db
        .prepare(
          'INSERT INTO finance_employees VALUES(?,?,?,?,?) ON CONFLICT(account_id,external_ref) DO NOTHING',
        )
        .run(id, context.accountId, input.name, input.externalRef, new Date().toISOString());
      if (!saved.changes) throw new Error('FINANCE_CONFLICT');
      this.audit(context, 'finance.employee.created', id);
    })();
  }

  private allocations(context: Owner, ledgerCurrency: string, items: FinanceAllocation[]) {
    return items.map((item) => {
      const row = this.db
        .prepare(
          'SELECT ' + ORDER_SELECT + ' FROM orders o WHERE o.account_id=? AND o.id=? AND ' + SALES,
        )
        .get(context.accountId, item.orderId);
      if (!row) throw new Error('FINANCE_ORDER_NOT_FOUND');
      const selected = order(row);
      if (
        selected.currency !== ledgerCurrency ||
        selected.outstanding === null ||
        positive(item.amount) > BigInt(selected.outstanding)
      )
        throw new Error('FINANCE_ALLOCATION_CONFLICT');
      return { ...item, orderNumber: selected.orderNumber, source: selected.source };
    });
  }

  private requireUniqueSettlementReference(context: Owner, reference: string, entryId = '') {
    const existing = this.db
      .prepare(
        `SELECT 1 FROM finance_entries
        WHERE account_id=? AND kind='settlement' AND status IN ('draft','posted')
          AND trim(reference)=? COLLATE NOCASE AND id<>? LIMIT 1`,
      )
      .get(context.accountId, reference.trim(), entryId);
    if (existing) throw new Error('FINANCE_CONFLICT');
  }

  createEntry(context: Owner, input: Draft): { id: string } {
    this.owner(context);
    return this.db.transaction(() => {
      const hash = createHash('sha256').update(JSON.stringify(input)).digest('hex');
      const existing = this.db
        .prepare('SELECT id,request_hash FROM finance_entries WHERE account_id=? AND request_id=?')
        .get(context.accountId, input.requestId);
      if (existing) {
        if (existing.request_hash !== hash) throw new Error('FINANCE_CONFLICT');
        return { id: field(existing, 'id') };
      }
      const ledger = this.db
        .prepare('SELECT currency FROM finance_accounts WHERE account_id=? AND id=?')
        .get(context.accountId, input.ledgerId);
      if (!ledger) throw new Error('FINANCE_ACCOUNT_NOT_FOUND');
      const currency = field(ledger, 'currency');
      const fee = input.fee === undefined || /^0+$/u.test(input.fee) ? 0n : positive(input.fee);
      const lines = input.lines ?? [];
      const allocations = input.allocations ?? [];
      let amount: bigint;
      if (input.kind === 'settlement') {
        if (
          !input.reference ||
          !allocations.length ||
          new Set(allocations.map((item) => item.orderId)).size !== allocations.length
        )
          throw new Error('FINANCE_SETTLEMENT_INVALID');
        this.requireUniqueSettlementReference(context, input.reference);
        amount = allocations.reduce((sum, item) => sum + positive(item.amount), 0n);
      } else if (input.kind === 'payroll') {
        if (!input.employeeId || !input.period || !lines.length)
          throw new Error('FINANCE_PAYROLL_INVALID');
        const employee = this.db
          .prepare('SELECT 1 FROM finance_employees WHERE account_id=? AND id=?')
          .get(context.accountId, input.employeeId);
        if (!employee) throw new Error('FINANCE_EMPLOYEE_NOT_FOUND');
        amount = lines.reduce(
          (sum, line) => sum + (line.kind === 'earning' ? 1n : -1n) * positive(line.amount),
          0n,
        );
      } else {
        amount = positive(input.amount);
      }
      if (
        amount <= 0n ||
        amount > MAX_AMOUNT ||
        fee > amount ||
        (fee > 0n && input.kind !== 'settlement')
      )
        throw new Error('FINANCE_AMOUNT_INVALID');
      const received =
        input.kind === 'settlement'
          ? input.received === undefined
            ? amount - fee
            : BigInt(input.received)
          : null;
      if (received !== null && (received < 0n || received > MAX_AMOUNT))
        throw new Error('FINANCE_AMOUNT_INVALID');
      if (input.kind === 'transfer') {
        const target = this.db
          .prepare('SELECT currency FROM finance_accounts WHERE account_id=? AND id=?')
          .get(context.accountId, input.targetLedgerId);
        if (!target || input.ledgerId === input.targetLedgerId || target.currency !== currency)
          throw new Error('FINANCE_TRANSFER_INVALID');
      }
      if (input.kind === 'adjustment' && !input.direction)
        throw new Error('FINANCE_ADJUSTMENT_INVALID');
      const id = randomUUID();
      const verified =
        input.kind === 'settlement' ? this.allocations(context, currency, allocations) : [];
      const saved = this.db
        .prepare(
          "INSERT INTO finance_entries (id,account_id,request_id,request_hash,kind,status,event_date,ledger_id,target_ledger_id,currency,amount,fee,received,direction,category,reference,notes,payment_method,employee_id,period,lines_json,created_at) VALUES(?,?,?,?,?,'draft',?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT DO NOTHING",
        )
        .run(
          id,
          context.accountId,
          input.requestId,
          hash,
          input.kind,
          input.date,
          input.ledgerId,
          input.kind === 'transfer' ? input.targetLedgerId : null,
          currency,
          amount,
          fee,
          received,
          input.kind === 'adjustment' ? input.direction : null,
          input.category,
          input.reference,
          input.notes,
          input.paymentMethod,
          input.kind === 'payroll' ? input.employeeId : null,
          input.kind === 'payroll' ? input.period : null,
          JSON.stringify(input.kind === 'payroll' ? lines : []),
          new Date().toISOString(),
        );
      if (!saved.changes) throw new Error('FINANCE_CONFLICT');
      const insert = this.db.prepare('INSERT INTO finance_allocations VALUES (?,?,?,?,?,?)');
      for (const item of verified)
        insert.run(
          context.accountId,
          id,
          item.orderId,
          item.orderNumber,
          item.source,
          positive(item.amount),
        );
      this.audit(context, 'finance.entry.created', id);
      return { id };
    })();
  }

  private allocationsFor(context: Owner, id: string): FinanceAllocation[] {
    return this.db
      .prepare(
        'SELECT order_id,order_number,source,CAST(amount AS TEXT) AS amount FROM finance_allocations WHERE account_id=? AND entry_id=? ORDER BY order_number,order_id',
      )
      .all(context.accountId, id)
      .map((row) => ({
        orderId: field(row, 'order_id'),
        orderNumber: field(row, 'order_number'),
        source: field(row, 'source'),
        amount: field(row, 'amount'),
      }));
  }

  attach(context: Owner, id: string, mime: string, bytes: Buffer): void {
    this.owner(context);
    this.db.transaction(() => {
      const entry = this.db
        .prepare('SELECT status FROM finance_entries WHERE account_id=? AND id=?')
        .get(context.accountId, id);
      if (!entry) throw new Error('FINANCE_ENTRY_NOT_FOUND');
      const checksum = createHash('sha256').update(bytes).digest('hex');
      const existing = this.db
        .prepare('SELECT checksum,mime FROM finance_attachments WHERE account_id=? AND entry_id=?')
        .get(context.accountId, id);
      if (existing?.checksum === checksum && existing.mime === mime) return;
      if (existing || entry.status !== 'draft') throw new Error('FINANCE_CONFLICT');
      const usage = this.db
        .prepare(
          'SELECT COALESCE(SUM(length(bytes)),0) AS bytes FROM finance_attachments WHERE account_id=?',
        )
        .get(context.accountId);
      if (Number(usage?.bytes) + bytes.length > 200 * 1024 * 1024)
        throw new Error('FINANCE_ATTACHMENT_LIMIT');
      this.db
        .prepare('INSERT INTO finance_attachments VALUES (?,?,?,?,?)')
        .run(context.accountId, id, mime, checksum, bytes);
      this.audit(context, 'finance.entry.attached', id);
    })();
  }

  attachment(context: Owner, id: string) {
    this.owner(context);
    const row = this.db
      .prepare('SELECT mime,bytes FROM finance_attachments WHERE account_id=? AND entry_id=?')
      .get(context.accountId, id);
    if (!row || !(row.bytes instanceof Uint8Array)) throw new Error('FINANCE_ATTACHMENT_NOT_FOUND');
    return { mime: field(row, 'mime'), bytes: Buffer.from(row.bytes) };
  }

  transition(context: Owner, id: string, input: Action): void {
    this.owner(context);
    this.db.transaction(() => {
      const entry = this.db
        .prepare(
          'SELECT kind,status,currency,event_date,reference FROM finance_entries WHERE account_id=? AND id=?',
        )
        .get(context.accountId, id);
      if (!entry) throw new Error('FINANCE_ENTRY_NOT_FOUND');
      const now = new Date().toISOString();
      const next =
        input.action === 'post' ? 'posted' : input.action === 'discard' ? 'discarded' : 'reversed';
      if (entry.status === next) return;
      if (entry.status !== (input.action === 'reverse' ? 'posted' : 'draft'))
        throw new Error('FINANCE_CONFLICT');
      if (input.action === 'post') {
        if (field(entry, 'event_date') > now.slice(0, 10)) throw new Error('FINANCE_DATE_INVALID');
        if (entry.kind === 'settlement') {
          this.requireUniqueSettlementReference(context, field(entry, 'reference'), id);
          this.allocations(context, field(entry, 'currency'), this.allocationsFor(context, id));
        }
      }
      this.db
        .prepare(
          'UPDATE finance_entries SET status=?,posted_at=COALESCE(?,posted_at),reversed_at=?,reversal_reason=? WHERE account_id=? AND id=?',
        )
        .run(
          next,
          input.action === 'post' ? now : null,
          input.action === 'reverse' ? now : null,
          input.action === 'reverse' ? input.reason : null,
          context.accountId,
          id,
        );
      this.audit(context, 'finance.entry.' + next, id);
    })();
  }

  entries(context: Owner, filter: Filter, limit = 50) {
    this.owner(context);
    const query = dateFilter(context.accountId, filter, 'account_id', 'event_date', 'currency');
    if (filter.ledgerId) {
      query.conditions.push('(ledger_id=? OR target_ledger_id=?)');
      query.params.push(filter.ledgerId, filter.ledgerId);
    }
    if (filter.kind) {
      query.conditions.push('kind=?');
      query.params.push(filter.kind);
    }
    if (filter.category) {
      query.conditions.push('category=?');
      query.params.push(filter.category);
    }
    pageFilter(query, filter, 'event_date', 'id');
    return pageResult(
      this.db
        .prepare(
          'SELECT ' +
            ENTRY_SELECT +
            ' FROM finance_entries WHERE ' +
            query.conditions.join(' AND ') +
            ' ORDER BY event_date DESC,id DESC LIMIT ?',
        )
        .all(...query.params, limit + 1)
        .map((row) => this.mapEntry(context, row)),
      limit,
    );
  }

  entry(context: Owner, id: string): FinanceEntry {
    this.owner(context);
    const row = this.db
      .prepare('SELECT ' + ENTRY_SELECT + ' FROM finance_entries WHERE account_id=? AND id=?')
      .get(context.accountId, id);
    if (!row) throw new Error('FINANCE_ENTRY_NOT_FOUND');
    return this.mapEntry(context, row);
  }

  private mapEntry(context: Owner, row: Row): FinanceEntry {
    return {
      id: field(row, 'id'),
      kind: row.kind as FinanceKind,
      status: row.status as FinanceEntry['status'],
      date: field(row, 'event_date'),
      accountId: field(row, 'ledger_id'),
      currency: field(row, 'currency'),
      amount: field(row, 'amount'),
      fee: field(row, 'fee'),
      category: field(row, 'category'),
      reference: field(row, 'reference'),
      notes: field(row, 'notes'),
      paymentMethod: field(row, 'payment_method'),
      hasAttachment: row.attached === 1,
      ...(row.received !== null ? { received: field(row, 'received') } : {}),
      ...(row.target_ledger_id ? { targetAccountId: field(row, 'target_ledger_id') } : {}),
      ...(row.direction ? { direction: row.direction as 'in' | 'out' } : {}),
      ...(row.employee_id
        ? { employeeId: field(row, 'employee_id'), period: field(row, 'period') }
        : {}),
      ...(row.reversed_at
        ? {
            reversedAt: field(row, 'reversed_at'),
            reversalReason: field(row, 'reversal_reason'),
          }
        : {}),
      allocations: row.kind === 'settlement' ? this.allocationsFor(context, field(row, 'id')) : [],
      lines: JSON.parse(field(row, 'lines_json')) as FinanceLine[],
    };
  }

  private orderQuery(context: Owner, filter: Filter, eligibleOnly: boolean): Query {
    const query = dateFilter(context.accountId, filter, 'o.account_id', SALE_DATE, 'o.currency');
    query.conditions.push(eligibleOnly ? SALES : VISIBLE_ORDERS);
    if (filter.source) {
      query.conditions.push('o.origin=?');
      query.params.push(filter.source);
    }
    return query;
  }

  orders(context: Owner, filter: Filter, limit = 50) {
    this.owner(context);
    const query = this.orderQuery(context, filter, filter.orderMetric !== undefined);
    if (filter.orderMetric === 'refunds')
      query.conditions.push('CAST(o.refund_minor AS INTEGER)<>0');
    if (filter.orderMetric === 'outstanding') query.conditions.push(OUTSTANDING + '>0');
    pageFilter(query, filter, SALE_DATE, 'o.id');
    return pageResult(
      this.db
        .prepare(
          'SELECT ' +
            ORDER_SELECT +
            ' FROM orders o WHERE ' +
            query.conditions.join(' AND ') +
            ' ORDER BY date DESC,o.id DESC LIMIT ?',
        )
        .all(...query.params, limit + 1)
        .map(order),
      limit,
    );
  }

  contributions(
    context: Owner,
    filter: Filter & { metric: FinanceContributionMetric },
    limit = 50,
  ) {
    this.owner(context);
    const metric = contributionMetric[filter.metric];
    const scope = filter.metric === 'balance' ? { currency: filter.currency } : filter;
    const query = dateFilter(context.accountId, scope, 'account_id', 'movement_date', 'currency');
    if (filter.ledgerId) {
      query.conditions.push('movement_account=?');
      query.params.push(filter.ledgerId);
    }
    if (filter.category) {
      query.conditions.push('category=?');
      query.params.push(filter.category);
    }
    if (metric.kind) {
      query.conditions.push('kind=?');
      query.params.push(metric.kind);
    }
    query.conditions.push('(' + metric.amount + ')<>0');
    const contributionId = "(id||':'||movement_account||':'||sign)";
    pageFilter(query, filter, 'movement_date', contributionId);
    const rows = this.db
      .prepare(
        MOVEMENTS +
          'SELECT ' +
          contributionId +
          ' AS contribution_id,id,movement_date,kind,movement_account,currency,category,reference,sign,CAST(' +
          metric.amount +
          ' AS TEXT) AS contribution_amount FROM movements WHERE ' +
          query.conditions.join(' AND ') +
          ' ORDER BY movement_date DESC,contribution_id DESC LIMIT ?',
      )
      .all(context.accountId, ...query.params, limit + 1)
      .map((row): FinanceContribution => ({
        id: field(row, 'contribution_id'),
        entryId: field(row, 'id'),
        date: field(row, 'movement_date'),
        kind: row.kind as FinanceKind,
        accountId: field(row, 'movement_account'),
        currency: field(row, 'currency'),
        category: field(row, 'category'),
        reference: field(row, 'reference'),
        amount: field(row, 'contribution_amount'),
        reversal: row.sign === -1,
      }));
    return pageResult(rows, limit);
  }

  summary(context: Owner, filter: Filter): FinanceSummary[] {
    this.owner(context);
    const sales = this.orderQuery(context, filter, true);
    const filters = dateFilter(
      context.accountId,
      filter,
      'account_id',
      'movement_date',
      'currency',
    );
    if (filter.ledgerId) {
      filters.conditions.push('movement_account=?');
      filters.params.push(filter.ledgerId);
    }
    const salesTotals = this.db
      .prepare(
        // Aggregate each posted allocation once and read sales from the covering finance index.
        'WITH posted_allocations AS (SELECT a.order_id,SUM(a.amount) AS amount' +
          ' FROM finance_allocations a JOIN finance_entries e ON e.account_id=a.account_id AND e.id=a.entry_id' +
          " WHERE a.account_id=? AND e.status='posted' GROUP BY a.order_id)" +
          " SELECT o.currency,CAST(SUM(CASE WHEN o.origin='woo' THEN " +
          ORDER_NET +
          ' ELSE 0 END) AS TEXT) AS wooSales,' +
          "CAST(SUM(CASE WHEN o.origin='manual' THEN " +
          ORDER_NET +
          ' ELSE 0 END) AS TEXT) AS manualSales,' +
          'CAST(SUM(ABS(CAST(o.refund_minor AS INTEGER))) AS TEXT) AS refunds,CAST(SUM(' +
          outstandingAmount('COALESCE(p.amount,0)') +
          ') AS TEXT) AS outstanding FROM orders o INDEXED BY finance_orders_date' +
          ' LEFT JOIN posted_allocations p ON p.order_id=o.id WHERE ' +
          sales.conditions.join(' AND ') +
          ' GROUP BY o.currency',
      )
      .all(context.accountId, ...sales.params);
    const cash = this.db
      .prepare(
        MOVEMENTS +
          'SELECT currency,' +
          cashTotals +
          ' FROM movements WHERE ' +
          filters.conditions.join(' AND ') +
          ' GROUP BY currency',
      )
      .all(context.accountId, ...filters.params);
    const balances = new Map<string, bigint>();
    for (const account of this.accounts(context)) {
      if (
        (filter.ledgerId && account.id !== filter.ledgerId) ||
        (filter.currency && account.currency !== filter.currency)
      )
        continue;
      balances.set(
        account.currency,
        (balances.get(account.currency) ?? 0n) + BigInt(account.balance),
      );
    }
    return [
      ...new Set([
        ...balances.keys(),
        ...cash.map((row) => field(row, 'currency')),
        ...salesTotals.map((row) => field(row, 'currency')),
      ]),
    ]
      .sort()
      .map((currency) => {
        const financial = cash.find((row) => row.currency === currency) ?? {};
        const orders = salesTotals.find((row) => row.currency === currency) ?? {};
        return {
          currency,
          balance: String(balances.get(currency) ?? 0n),
          income: field(financial, 'income') || '0',
          expenses: field(financial, 'expenses') || '0',
          fees: field(financial, 'fees') || '0',
          collected: field(financial, 'collected') || '0',
          payroll: field(financial, 'payroll') || '0',
          wooSales: field(orders, 'wooSales') || '0',
          manualSales: field(orders, 'manualSales') || '0',
          refunds: field(orders, 'refunds') || '0',
          outstanding: field(orders, 'outstanding') || '0',
          variance: field(financial, 'variance') || '0',
        };
      });
  }

  categories(context: Owner, filter: Filter) {
    this.owner(context);
    const query = dateFilter(context.accountId, filter, 'account_id', 'movement_date', 'currency');
    if (filter.ledgerId) {
      query.conditions.push('movement_account=?');
      query.params.push(filter.ledgerId);
    }
    query.conditions.push("kind IN ('income','expense')");
    return this.db
      .prepare(
        MOVEMENTS +
          'SELECT category,currency,kind,CAST(SUM(sign*amount) AS TEXT) AS amount FROM movements WHERE ' +
          query.conditions.join(' AND ') +
          ' GROUP BY category,currency,kind ORDER BY currency,kind,category LIMIT 100',
      )
      .all(context.accountId, ...query.params)
      .map((row) => ({
        category: field(row, 'category'),
        currency: field(row, 'currency'),
        kind: row.kind as 'income' | 'expense',
        amount: field(row, 'amount'),
      }));
  }
}
