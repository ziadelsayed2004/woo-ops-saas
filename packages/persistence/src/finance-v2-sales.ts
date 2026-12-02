import { randomUUID } from 'node:crypto';
import type { AccountContext } from './index.js';
import { FinanceV2LedgerRepository } from './finance-v2-ledger.js';
import { financePaymentMethod, financePaymobCondition } from './finance-v2-sales-schema.js';
import type { SqliteDatabase } from './sqlite.js';

type Row = Record<string, unknown>;
type Source = 'woo' | 'manual';
type PaymentRoute = 'company' | 'paymob-pending' | 'paymob-bank';

export type FinanceV2Route = {
  currency: string;
  companyAccountId: string;
  paymobPendingAccountId: string;
  paymobBankAccountId: string;
  paymentMethods?: { method: string; accountId: string }[] | undefined;
};

export type FinanceV2SalesFilter = {
  from?: string | undefined;
  to?: string | undefined;
  currency?: string | undefined;
  ledgerId?: string | undefined;
  paymentMethod?: string | undefined;
  source?: Source | undefined;
  search?: string | undefined;
  cursor?: string | undefined;
  limit?: number | undefined;
  paymentRoute?: PaymentRoute | undefined;
  pendingOnly?: boolean | undefined;
  review?: boolean | undefined;
};

export type FinanceV2ManualRefund = {
  requestId: string;
  orderId: string;
  date: string;
  amountMinor: string;
  reason: string;
};

const DATE = /^\d{4}-\d{2}-\d{2}$/u;
const MAX_AMOUNT = 1_000_000_000_000n;
const string = (row: Row, field: string) => String(row[field] ?? '');
const origin = (row: Row): Source => (row.origin === 'manual' ? 'manual' : 'woo');
const isoDay = (value: string): boolean => {
  if (!DATE.test(value)) return false;
  const date = new Date(value + 'T00:00:00Z');
  return !Number.isNaN(date.valueOf()) && date.toISOString().slice(0, 10) === value;
};
const amount = (value: string): bigint | null => {
  if (!/^-?\d{1,13}$/u.test(value)) return null;
  const parsed = BigInt(value);
  return parsed < -MAX_AMOUNT || parsed > MAX_AMOUNT ? null : parsed;
};
const abs = (value: bigint) => (value < 0n ? -value : value);

const HISTORICAL_SALES = `(
  SELECT o.account_id,o.id AS order_id,o.order_number,o.origin,
    coalesce(date(substr(o.remote_created_at,1,10)),date(substr(o.created_at,1,10)),date('now')) AS event_date,
    o.currency,${financePaymentMethod('o')} AS payment_method,
    CASE WHEN o.origin='woo' AND ${financePaymobCondition('o')} THEN f.paymob_bank_account_id
         ELSE coalesce(p.ledger_id,f.company_account_id) END AS ledger_id,
    CASE WHEN o.origin='woo' AND ${financePaymobCondition('o')} THEN 'paymob-bank' ELSE 'company' END AS payment_route,
    CAST(o.grand_total_minor AS INTEGER) AS gross_minor,
    min(CAST(o.grand_total_minor AS INTEGER),max(abs(CAST(o.refund_minor AS INTEGER)),coalesce((
      SELECT sum(abs(CAST(r.amount_minor AS INTEGER))) FROM order_refunds r
      WHERE r.account_id=o.account_id AND r.order_id=o.id
    ),0))) AS refund_minor
  FROM orders o
  LEFT JOIN finance_v2_sales_routes f ON f.account_id=o.account_id AND f.currency=o.currency
  LEFT JOIN finance_v2_sales_payment_routes p ON p.account_id=o.account_id AND p.currency=o.currency
    AND p.method=${financePaymentMethod('o')}
  WHERE o.account_id=? AND o.remote_deleted_at IS NULL
    AND CAST(o.grand_total_minor AS INTEGER) BETWEEN 0 AND 1000000000000
    AND ((o.origin='manual' AND o.local_status NOT IN ('cancelled','canceled','deleted'))
      OR (o.origin='woo' AND (o.remote_status IN ('processing','completed')
        OR (o.remote_status='refunded' AND (CAST(o.refund_minor AS INTEGER)<>0 OR EXISTS (
          SELECT 1 FROM order_refunds r WHERE r.account_id=o.account_id AND r.order_id=o.id
            AND CAST(r.amount_minor AS INTEGER)<>0
        ))))))
)`;

const CREDITS = `coalesce((SELECT sum(r.amount_minor) FROM finance_v2_refund_credits r
  WHERE r.account_id=s.account_id AND r.order_id=s.order_id),0)`;
const LIVE_CREDITS = `coalesce((SELECT sum(r.amount_minor) FROM finance_v2_refund_credits r
  WHERE r.account_id=s.account_id AND r.order_id=s.order_id AND r.baseline=0),0)`;
const allocationSum = (kind: string, furtherConditions = '') => `coalesce((
  SELECT sum(a.amount_minor) FROM finance_v2_settlement_allocations a
  JOIN finance_v2_entries e ON e.account_id=a.account_id AND e.id=a.entry_id
  WHERE a.account_id=s.account_id AND a.order_id=s.order_id
    AND e.kind='${kind}' AND e.status IN ('posted','reversed') ${furtherConditions}
),0)`;

const REFUND_PAYOUT = `coalesce((
  SELECT sum(e.amount_minor) FROM finance_v2_entries e
  WHERE e.account_id=r.account_id AND e.order_id=r.order_id AND e.refund_id=r.refund_id
    AND e.kind='refund-payout' AND e.status IN ('posted','reversed')
),0)`;

const routeOutput = (row: Row): FinanceV2Route => ({
  currency: string(row, 'currency'),
  companyAccountId: string(row, 'company_account_id'),
  paymobPendingAccountId: string(row, 'paymob_pending_account_id'),
  paymobBankAccountId: string(row, 'paymob_bank_account_id'),
});

type Page = { conditions: string[]; params: (string | number)[]; limit: number };

const makePage = (context: AccountContext, filter: FinanceV2SalesFilter, refund: boolean): Page => {
  const conditions = ['s.account_id = ?', 's.posted = 1'];
  const params: Page['params'] = [context.accountId];
  const dateColumn = refund ? 'r.event_date' : 's.event_date';
  for (const [op, value] of [
    ['>=', filter.from],
    ['<=', filter.to],
  ] as const) {
    if (!value) continue;
    if (!isoDay(value)) throw new Error('FINANCE_V2_DATE_INVALID');
    conditions.push(dateColumn + ' ' + op + ' ?');
    params.push(value);
  }
  for (const [column, value] of [
    ['s.currency', filter.currency],
    ['s.ledger_id', filter.ledgerId],
    ['s.origin', filter.source],
    ['s.payment_route', filter.paymentRoute],
  ]) {
    if (!value) continue;
    conditions.push(column + ' = ?');
    params.push(value);
  }
  const paymentMethod = filter.paymentMethod?.trim().slice(0, 160);
  if (paymentMethod) {
    conditions.push('instr(lower(s.payment_method),lower(?))>0');
    params.push(paymentMethod);
  }
  if (typeof filter.review === 'boolean')
    conditions.push(filter.review ? "s.review_json <> '[]'" : "s.review_json = '[]'");
  const search = filter.search?.trim().slice(0, 160);
  if (search) {
    conditions.push(
      refund
        ? '(instr(lower(s.order_number),lower(?))>0 OR instr(lower(r.reason),lower(?))>0)'
        : '(instr(lower(s.order_number),lower(?))>0 OR instr(lower(s.payment_method),lower(?))>0)',
    );
    params.push(search, search);
  }
  if (filter.cursor) {
    let keys: unknown;
    try {
      if (filter.cursor.length > 2048) throw new Error('FINANCE_V2_CURSOR_INVALID');
      keys = JSON.parse(Buffer.from(filter.cursor, 'base64url').toString('utf8'));
    } catch {
      throw new Error('FINANCE_V2_CURSOR_INVALID');
    }
    if (
      !Array.isArray(keys) ||
      keys.length !== (refund ? 3 : 2) ||
      typeof keys[0] !== 'string' ||
      !isoDay(keys[0]) ||
      keys.some((key) => typeof key !== 'string' || !key || key.length > 500)
    )
      throw new Error('FINANCE_V2_CURSOR_INVALID');
    conditions.push(
      refund ? '(r.event_date,s.order_id,r.refund_id)<(?,?,?)' : '(s.event_date,s.order_id)<(?,?)',
    );
    params.push(...(keys as string[]));
  }
  return { conditions, params, limit: Math.min(100, Math.max(1, Math.trunc(filter.limit ?? 50))) };
};

const pageResult = <T>(rows: Row[], limit: number, map: (row: Row) => T, fields: string[]) => {
  const page = rows.slice(0, limit);
  const last = page.at(-1);
  const nextCursor =
    rows.length > limit && last
      ? Buffer.from(JSON.stringify(fields.map((field) => string(last, field)))).toString(
          'base64url',
        )
      : null;
  return { items: page.map(map), nextCursor };
};

const refundOutput = (row: Row) => ({
  id: string(row, 'refund_id'),
  orderId: string(row, 'order_id'),
  orderNumber: string(row, 'order_number'),
  source: origin(row),
  date: string(row, 'event_date'),
  currency: string(row, 'currency'),
  amountMinor: string(row, 'amount_minor'),
  paidMinor: String(row.paid_minor ?? '0'),
  outstandingMinor: row.baseline === 1 ? '0' : String(row.outstanding_minor ?? row.amount_minor),
  reason: string(row, 'reason'),
  baseline: row.baseline === 1,
});

export class FinanceV2SalesRepository {
  private readonly ledger: FinanceV2LedgerRepository;

  constructor(private readonly db: SqliteDatabase) {
    this.ledger = new FinanceV2LedgerRepository(db);
  }

  private owner(context: AccountContext): void {
    if (
      !this.db
        .prepare(
          "SELECT 1 FROM account_memberships WHERE account_id=? AND user_id=? AND role='owner' AND status='active'",
        )
        .get(context.accountId, context.actorId)
    )
      throw new Error('FINANCE_PERMISSION_DENIED');
  }

  private audit(
    context: AccountContext,
    action: string,
    targetId: string | null,
    summary: object,
  ): void {
    this.db
      .prepare(
        `INSERT INTO audit_events
      (id,account_id,actor_id,action,target_type,target_id,summary_json,correlation_id,created_at)
      VALUES(?,?,?,?,'finance',?,?,?,?)`,
      )
      .run(
        randomUUID(),
        context.accountId,
        context.actorId,
        action,
        targetId,
        JSON.stringify(summary),
        context.correlationId,
        new Date().toISOString(),
      );
  }

  private routes(accountId: string): FinanceV2Route[] {
    const overrides = this.db.prepare(
      'SELECT method,ledger_id FROM finance_v2_sales_payment_routes WHERE account_id=? AND currency=? ORDER BY method',
    );
    return this.db
      .prepare('SELECT * FROM finance_v2_sales_routes WHERE account_id=? ORDER BY currency')
      .all(accountId)
      .map((row) => ({
        ...routeOutput(row),
        paymentMethods: overrides.all(accountId, row.currency).map((override) => ({
          method: string(override, 'method'),
          accountId: string(override, 'ledger_id'),
        })),
      }));
  }

  private setupRow(accountId: string) {
    return this.db
      .prepare('SELECT * FROM finance_v2_sales_setup WHERE account_id=?')
      .get(accountId);
  }

  private setupOutput(accountId: string) {
    const row = this.setupRow(accountId);
    const deferred = this.db
      .prepare(
        'SELECT count(*) AS n FROM finance_v2_order_changes WHERE account_id=? AND deferred=1',
      )
      .get(accountId);
    return {
      state:
        row?.state === 'opening'
          ? ('opening' as const)
          : row
            ? ('active' as const)
            : ('inactive' as const),
      cutoff: row ? string(row, 'cutoff') : null,
      processed: Number(row?.processed ?? 0),
      total: Number(row?.total ?? 0),
      deferredOrders: Number(deferred?.n ?? 0),
      routes: this.routes(accountId),
    };
  }

  setup(context: AccountContext) {
    this.owner(context);
    return this.setupOutput(context.accountId);
  }

  saveRouting(context: AccountContext, input: { routes: FinanceV2Route[] }) {
    this.owner(context);
    return this.db.transaction(() => {
      const accountId = context.accountId;
      if (this.setupRow(accountId)?.state === 'opening')
        throw new Error('FINANCE_V2_OPENING_IN_PROGRESS');
      if (
        !input.routes.length ||
        input.routes.length > 100 ||
        new Set(input.routes.map((route) => route.currency)).size !== input.routes.length
      )
        throw new Error('FINANCE_V2_ROUTING_INVALID');
      const findAccount = this.db.prepare(
        'SELECT kind FROM finance_accounts WHERE account_id=? AND id=? AND currency=?',
      );
      const currentRoutes = new Map(this.routes(accountId).map((route) => [route.currency, route]));
      const removeOverrides = this.db.prepare(
        'DELETE FROM finance_v2_sales_payment_routes WHERE account_id=? AND currency=?',
      );
      const addOverride = this.db.prepare(
        'INSERT OR IGNORE INTO finance_v2_sales_payment_routes(account_id,currency,method,ledger_id) VALUES(?,?,?,?)',
      );
      const paymobSale = this.db.prepare(
        "SELECT 1 FROM finance_v2_sales WHERE account_id=? AND currency=? AND payment_route<>'company' LIMIT 1",
      );
      const save = this.db.prepare(`INSERT INTO finance_v2_sales_routes
        (account_id,currency,company_account_id,paymob_pending_account_id,paymob_bank_account_id)
        VALUES(?,?,?,?,?) ON CONFLICT(account_id,currency) DO UPDATE SET
        company_account_id=excluded.company_account_id,
        paymob_pending_account_id=excluded.paymob_pending_account_id,
        paymob_bank_account_id=excluded.paymob_bank_account_id`);
      for (const route of input.routes) {
        const { currency, companyAccountId, paymobPendingAccountId, paymobBankAccountId } = route;
        if (
          !/^[A-Z]{3}$/u.test(currency) ||
          new Set([companyAccountId, paymobPendingAccountId, paymobBankAccountId]).size !== 3 ||
          !findAccount.get(accountId, companyAccountId, currency) ||
          findAccount.get(accountId, paymobPendingAccountId, currency)?.kind !== 'wallet' ||
          findAccount.get(accountId, paymobBankAccountId, currency)?.kind !== 'bank'
        )
          throw new Error('FINANCE_V2_ROUTING_INVALID');
        const current = currentRoutes.get(currency);
        if (
          current &&
          (current.paymobPendingAccountId !== paymobPendingAccountId ||
            current.paymobBankAccountId !== paymobBankAccountId) &&
          paymobSale.get(accountId, currency)
        )
          throw new Error('FINANCE_V2_ROUTING_IN_USE');
        save.run(
          accountId,
          currency,
          companyAccountId,
          paymobPendingAccountId,
          paymobBankAccountId,
        );
        const paymentMethods = route.paymentMethods ?? current?.paymentMethods ?? [];
        if (paymentMethods.length > 100) throw new Error('FINANCE_V2_ROUTING_INVALID');
        removeOverrides.run(accountId, currency);
        for (const override of paymentMethods) {
          const method = override.method.trim();
          if (
            !method ||
            method.length > 160 ||
            override.accountId === paymobPendingAccountId ||
            !findAccount.get(accountId, override.accountId, currency) ||
            !addOverride.run(accountId, currency, method, override.accountId).changes
          )
            throw new Error('FINANCE_V2_ROUTING_INVALID');
        }
      }
      this.db
        .prepare('UPDATE finance_v2_order_changes SET deferred=0 WHERE account_id=? AND deferred=1')
        .run(accountId);
      this.audit(context, 'finance.v2.routing.updated', null, {
        currencies: input.routes.map((route) => route.currency),
      });
      return this.setupOutput(accountId);
    })();
  }

  private openingPreview(accountId: string) {
    const existing = this.setupRow(accountId);
    const source = existing
      ? `(SELECT currency,payment_route,ledger_id,gross_minor,gross_minor-booked_minor AS refund_minor
         FROM finance_v2_sales WHERE account_id=? AND opening=1)`
      : HISTORICAL_SALES;
    const groups = this.db
      .prepare(
        `SELECT s.currency,s.payment_route,s.ledger_id,count(*) AS n,
      CAST(sum(s.gross_minor) AS TEXT) AS gross,CAST(sum(s.refund_minor) AS TEXT) AS refund,
      CAST(sum(s.gross_minor-s.refund_minor) AS TEXT) AS net
      FROM ${source} s GROUP BY s.currency,s.payment_route,s.ledger_id ORDER BY s.currency,s.payment_route,s.ledger_id`,
      )
      .all(accountId);
    const routes = this.routes(accountId);
    return {
      eligibleOrders: groups.reduce((count, row) => count + Number(row.n), 0),
      unroutedOrders: groups.reduce((count, row) => count + (row.ledger_id ? 0 : Number(row.n)), 0),
      totals: groups.map((row) => ({
        currency: string(row, 'currency'),
        route:
          row.payment_route === 'paymob-bank' ? ('paymob-bank' as const) : ('company' as const),
        ledgerId: typeof row.ledger_id === 'string' ? row.ledger_id : null,
        grossMinor: string(row, 'gross'),
        refundMinor: string(row, 'refund'),
        netMinor: string(row, 'net'),
        count: Number(row.n),
      })),
      routes,
    };
  }

  preview(context: AccountContext) {
    this.owner(context);
    return this.openingPreview(context.accountId);
  }

  start(context: AccountContext) {
    this.owner(context);
    return this.db.transaction(() => {
      const accountId = context.accountId;
      if (this.setupRow(accountId)) return this.setupOutput(accountId);
      const preview = this.openingPreview(accountId);
      if (preview.unroutedOrders || !preview.routes.length)
        throw new Error('FINANCE_V2_ROUTING_REQUIRED');
      this.db
        .prepare(
          `INSERT INTO finance_v2_sales_setup (account_id,state,cutoff,total)
        VALUES(?,?,?,?)`,
        )
        .run(
          accountId,
          preview.eligibleOrders ? 'opening' : 'active',
          new Date().toISOString(),
          preview.eligibleOrders,
        );
      // Freeze the local source snapshot before the worker posts any opening entries.
      this.db
        .prepare(
          `INSERT INTO finance_v2_sales
        (account_id,order_id,order_number,origin,event_date,currency,payment_method,payment_route,
         ledger_id,gross_minor,booked_minor,opening)
        SELECT s.account_id,s.order_id,s.order_number,s.origin,s.event_date,s.currency,s.payment_method,
          s.payment_route,s.ledger_id,s.gross_minor,s.gross_minor-s.refund_minor,1
        FROM ${HISTORICAL_SALES} s`,
        )
        .run(accountId);
      this.db
        .prepare(
          `WITH candidates AS (
        SELECT s.account_id,s.order_id,s.event_date,s.gross_minor-s.booked_minor AS budget,r.external_refund_id,
          coalesce(r.reason,'') AS reason,
          abs(CAST(r.amount_minor AS INTEGER)) AS amount,
          coalesce(sum(abs(CAST(r.amount_minor AS INTEGER))) OVER (
            PARTITION BY s.order_id ORDER BY r.created_at,r.external_refund_id
            ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING
          ),0) AS previous
        FROM finance_v2_sales s JOIN order_refunds r ON r.account_id=s.account_id AND r.order_id=s.order_id
        WHERE s.account_id=? AND s.opening=1
      )
      INSERT INTO finance_v2_refund_credits
        (account_id,order_id,refund_id,origin,event_date,amount_minor,baseline,reason)
        SELECT account_id,order_id,'woo:' || external_refund_id,'woo',event_date,min(amount,budget-previous),1,reason
        FROM candidates WHERE amount>0 AND budget>previous`,
        )
        .run(accountId);
      this.db
        .prepare(
          `INSERT INTO finance_v2_refund_credits
        (account_id,order_id,refund_id,origin,event_date,amount_minor,baseline)
        SELECT s.account_id,s.order_id,'opening-adjustment',s.origin,s.event_date,
          s.gross_minor-s.booked_minor-${CREDITS},1
        FROM finance_v2_sales s WHERE s.account_id=? AND s.opening=1
          AND s.gross_minor-s.booked_minor>${CREDITS}`,
        )
        .run(accountId);
      this.audit(context, 'finance.v2.opening.started', null, { orders: preview.eligibleOrders });
      return this.setupOutput(accountId);
    })();
  }

  workAccounts(): string[] {
    return this.db
      .prepare(
        `SELECT f.account_id FROM finance_v2_sales_setup f
      WHERE f.state='opening' OR EXISTS(SELECT 1 FROM finance_v2_order_changes o
        WHERE o.account_id=f.account_id AND o.deferred=0)
      ORDER BY f.account_id`,
      )
      .all()
      .map((row) => string(row, 'account_id'));
  }

  step(accountId: string, limit = 50) {
    return this.db.transaction(() => {
      const setup = this.setupRow(accountId);
      if (!setup) return { processed: 0, pending: false };
      const batchSize = Math.min(100, Math.max(1, Math.trunc(limit)));
      if (setup.state === 'opening') {
        const rows = this.db
          .prepare(
            `SELECT * FROM finance_v2_sales
          WHERE account_id=? AND posted=0 ORDER BY order_id LIMIT ?`,
          )
          .all(accountId, batchSize);
        for (const row of rows) {
          this.bookSale(row);
          const credits = this.db
            .prepare(
              `SELECT * FROM finance_v2_refund_credits
            WHERE account_id=? AND order_id=?`,
            )
            .all(accountId, row.order_id);
          for (const credit of credits) this.bookRefund(row, credit);
        }
        this.db
          .prepare(
            `UPDATE finance_v2_sales_setup SET processed=processed+?,
          state=CASE WHEN processed+?>=total THEN 'active' ELSE state END
          WHERE account_id=?`,
          )
          .run(rows.length, rows.length, accountId);
        return { processed: rows.length, pending: this.hasWork(accountId) };
      }
      const changes = this.db
        .prepare(
          `SELECT o.*, q.recognition_json,
        ${financePaymobCondition('o')} AS paymob,${financePaymentMethod('o')} AS current_payment_method
        FROM finance_v2_order_changes q JOIN orders o ON o.id=q.order_id AND o.account_id=q.account_id
        WHERE q.account_id=? AND q.deferred=0 ORDER BY q.order_id LIMIT ?`,
        )
        .all(accountId, batchSize);
      const remove = this.db.prepare(
        'DELETE FROM finance_v2_order_changes WHERE account_id=? AND order_id=?',
      );
      const defer = this.db.prepare(
        'UPDATE finance_v2_order_changes SET deferred=1 WHERE account_id=? AND order_id=?',
      );
      for (const change of changes) {
        const handled = this.reconcile(change);
        (handled ? remove : defer).run(accountId, change.id);
      }
      return { processed: changes.length, pending: this.hasWork(accountId) };
    })();
  }

  private hasWork(accountId: string): boolean {
    return Boolean(
      this.db
        .prepare(
          `SELECT 1 FROM finance_v2_sales_setup f WHERE f.account_id=?
      AND (f.state='opening' OR EXISTS(SELECT 1 FROM finance_v2_order_changes o
        WHERE o.account_id=f.account_id AND o.deferred=0))`,
        )
        .get(accountId),
    );
  }

  private bookSale(row: Row): void {
    const accountId = string(row, 'account_id');
    const orderId = string(row, 'order_id');
    if (Number(row.gross_minor) > 0)
      this.ledger.recordSystemSale({
        accountId,
        orderId,
        origin: origin(row),
        account: string(row, 'ledger_id'),
        date: string(row, 'event_date'),
        currency: string(row, 'currency'),
        amountMinor: string(row, 'booked_minor'),
        grossMinor: string(row, 'gross_minor'),
        paymentMethod: string(row, 'payment_method'),
      });
    this.db
      .prepare('UPDATE finance_v2_sales SET posted=1 WHERE account_id=? AND order_id=?')
      .run(accountId, orderId);
  }

  private bookRefund(sale: Row, credit: Row): void {
    this.ledger.recordSystemRefund({
      accountId: string(sale, 'account_id'),
      orderId: string(sale, 'order_id'),
      origin: origin(sale),
      refundId: string(credit, 'refund_id'),
      date: string(credit, 'event_date'),
      currency: string(sale, 'currency'),
      amountMinor: string(credit, 'amount_minor'),
    });
  }

  private reconcile(source: Row): boolean {
    const accountId = string(source, 'account_id');
    const orderId = string(source, 'id');
    const getSale = this.db.prepare(
      'SELECT * FROM finance_v2_sales WHERE account_id=? AND order_id=?',
    );
    let sale = getSale.get(accountId, orderId);
    if (!sale) {
      if (!source.recognition_json) return true;
      const first = JSON.parse(string(source, 'recognition_json')) as Row;
      const currency = string(first, 'currency');
      const route = this.db
        .prepare('SELECT * FROM finance_v2_sales_routes WHERE account_id=? AND currency=?')
        .get(accountId, currency);
      const gross = amount(string(first, 'grandTotalMinor'));
      const date = String(source.remote_created_at ?? source.created_at).slice(0, 10);
      if (!route || gross === null || gross < 0n || !isoDay(date)) return false;
      const pending = source.origin === 'woo' && first.paymob === 1;
      const paymentMethod =
        source.origin === 'manual' && !first.paymentMethod
          ? string(source, 'current_payment_method')
          : string(first, 'paymentMethod');
      const override = pending
        ? undefined
        : this.db
            .prepare(
              'SELECT ledger_id FROM finance_v2_sales_payment_routes WHERE account_id=? AND currency=? AND method=?',
            )
            .get(accountId, currency, paymentMethod);
      this.db
        .prepare(
          `INSERT INTO finance_v2_sales
        (account_id,order_id,order_number,origin,event_date,currency,payment_method,payment_route,
         ledger_id,gross_minor,booked_minor,opening)
        VALUES(?,?,?,?,?,?,?,?,?,?,?,0)`,
        )
        .run(
          accountId,
          orderId,
          source.order_number,
          source.origin,
          date,
          currency,
          paymentMethod,
          pending ? 'paymob-pending' : 'company',
          pending
            ? route.paymob_pending_account_id
            : (override?.ledger_id ?? route.company_account_id),
          gross,
          gross,
        );
      sale = getSale.get(accountId, orderId) as Row;
      this.bookSale(sale);
    }

    const reasons: string[] = [];
    if (source.remote_deleted_at) reasons.push('order-deleted');
    if (source.currency !== sale.currency) reasons.push('currency-changed');
    if (amount(string(source, 'grand_total_minor')) !== amount(string(sale, 'gross_minor')))
      reasons.push('total-changed');
    if (
      string(source, 'current_payment_method') !== string(sale, 'payment_method') ||
      (source.origin === 'woo' && (source.paymob === 1) !== (sale.payment_route !== 'company'))
    )
      reasons.push('payment-method-changed');
    const status = String(source.remote_status ?? source.local_status);
    if (['cancelled', 'canceled', 'failed'].includes(status)) reasons.push('order-cancelled');
    else if (source.origin === 'woo' && !['processing', 'completed', 'refunded'].includes(status))
      reasons.push('order-status-changed');
    if (sale.origin === 'woo' && source.currency === sale.currency)
      this.reconcileWooRefunds(sale, source, reasons);
    this.db
      .prepare('UPDATE finance_v2_sales SET review_json=? WHERE account_id=? AND order_id=?')
      .run(JSON.stringify(reasons), accountId, orderId);
    return true;
  }

  private reconcileWooRefunds(sale: Row, source: Row, reasons: string[]): void {
    const accountId = string(sale, 'account_id');
    const orderId = string(sale, 'order_id');
    const existing = this.db
      .prepare(
        `SELECT * FROM finance_v2_refund_credits
      WHERE account_id=? AND order_id=?`,
      )
      .all(accountId, orderId);
    const credited = new Map(existing.map((row) => [string(row, 'refund_id'), row]));
    const gross = BigInt(string(sale, 'gross_minor'));
    const reported = amount(string(source, 'refund_minor'));
    const previousCredit = existing.reduce(
      (total, row) => total + BigInt(string(row, 'amount_minor')),
      0n,
    );
    let remaining = gross - previousCredit;
    let aggregateRemainder = (reported === null ? 0n : abs(reported)) - previousCredit;
    const rows = this.db
      .prepare(
        `SELECT * FROM order_refunds
      WHERE account_id=? AND order_id=? ORDER BY created_at,external_refund_id`,
      )
      .all(accountId, orderId);
    const refundIds = new Set<string>();
    let discrepancy = false;
    let excess = false;
    for (const row of rows) {
      const id = 'woo:' + string(row, 'external_refund_id');
      refundIds.add(id);
      const parsed = amount(string(row, 'amount_minor'));
      const value = parsed === null ? null : abs(parsed);
      const previous = credited.get(id);
      if (previous) {
        if (value !== BigInt(string(previous, 'amount_minor'))) discrepancy = true;
        continue;
      }
      if (value === null || value > remaining) {
        excess = true;
        continue;
      }
      if (value === 0n) continue;
      if (credited.has('opening-adjustment') && value > aggregateRemainder) {
        discrepancy = true;
        continue;
      }
      const date = String(row.created_at).slice(0, 10);
      this.addCredit(sale, {
        id,
        date: isoDay(date) ? date : string(sale, 'event_date'),
        amountMinor: value.toString(),
        reason: string(row, 'reason').slice(0, 500),
      });
      remaining -= value;
      aggregateRemainder -= value;
    }
    if (
      discrepancy ||
      (reported !== null && abs(reported) < gross - remaining) ||
      existing.some(
        (row) =>
          string(row, 'refund_id').startsWith('woo:') && !refundIds.has(string(row, 'refund_id')),
      )
    )
      reasons.push('refund-changed');
    if (excess) reasons.push('refund-exceeds-sale');
    if (reported !== null && abs(reported) > gross - remaining)
      reasons.push('refund-detail-missing');
  }

  private addCredit(
    sale: Row,
    credit: { id: string; date: string; amountMinor: string; reason: string },
  ) {
    const row: Row = {
      account_id: sale.account_id,
      order_id: sale.order_id,
      order_number: sale.order_number,
      origin: sale.origin,
      currency: sale.currency,
      refund_id: credit.id,
      event_date: credit.date,
      amount_minor: credit.amountMinor,
      baseline: 0,
      reason: credit.reason,
    };
    this.db
      .prepare(
        `INSERT INTO finance_v2_refund_credits
      (account_id,order_id,refund_id,origin,event_date,amount_minor,baseline,reason)
      VALUES(?,?,?,?,?,?,0,?)`,
      )
      .run(
        sale.account_id,
        sale.order_id,
        credit.id,
        sale.origin,
        credit.date,
        BigInt(credit.amountMinor),
        credit.reason,
      );
    this.bookRefund(sale, row);
    return refundOutput(row);
  }

  registerManualRefund(context: AccountContext, input: FinanceV2ManualRefund) {
    this.owner(context);
    return this.db.transaction(() => {
      const value = amount(input.amountMinor);
      const reason = input.reason?.trim();
      if (
        !value ||
        value < 0n ||
        !isoDay(input.date) ||
        !reason ||
        reason.length > 500 ||
        !input.requestId ||
        input.requestId.length > 150
      )
        throw new Error('FINANCE_V2_REFUND_INVALID');
      if (this.setupRow(context.accountId)?.state !== 'active')
        throw new Error('FINANCE_V2_NOT_ACTIVE');
      const existing = this.db
        .prepare(
          `SELECT r.*,s.currency,s.order_number,
          CAST(${REFUND_PAYOUT} AS TEXT) AS paid_minor,
          CAST(max(0,r.amount_minor-${REFUND_PAYOUT}) AS TEXT) AS outstanding_minor
        FROM finance_v2_refund_credits r JOIN finance_v2_sales s ON s.account_id=r.account_id AND s.order_id=r.order_id
        WHERE r.account_id=? AND r.refund_id=? AND r.origin='manual'`,
        )
        .get(context.accountId, input.requestId);
      if (existing) {
        if (
          input.orderId !== existing.order_id ||
          input.date !== existing.event_date ||
          value !== BigInt(string(existing, 'amount_minor')) ||
          reason !== existing.reason
        )
          throw new Error('FINANCE_CONFLICT');
        return refundOutput(existing);
      }
      const order = this.db
        .prepare(
          `SELECT s.*,CAST(${CREDITS} AS TEXT) AS credits_minor
        FROM finance_v2_sales s WHERE s.account_id=? AND s.order_id=? AND s.origin='manual' AND s.posted=1`,
        )
        .get(context.accountId, input.orderId);
      if (!order) throw new Error('FINANCE_V2_SALE_NOT_FOUND');
      if (input.date < string(order, 'event_date')) throw new Error('FINANCE_V2_DATE_INVALID');
      if (value + BigInt(string(order, 'credits_minor')) > BigInt(string(order, 'gross_minor')))
        throw new Error('FINANCE_V2_REFUND_EXCEEDS_SALE');
      const credit = this.addCredit(order, {
        id: input.requestId,
        date: input.date,
        amountMinor: value.toString(),
        reason,
      });
      this.audit(context, 'finance.v2.manual-refund.recorded', input.orderId, {
        refundId: credit.id,
      });
      return credit;
    })();
  }

  registerManualRefundAndPayout(
    context: AccountContext,
    input: FinanceV2ManualRefund,
    payout: { ledgerId: string; overdraftReason?: string | undefined },
  ) {
    return this.db.transaction(() => {
      const credit = this.registerManualRefund(context, input);
      const actorId = context.actorId;
      if (!actorId) throw new Error('FINANCE_PERMISSION_DENIED');
      const entry = this.ledger.createDraft(context.accountId, actorId, {
        requestId: input.requestId,
        kind: 'refund-payout',
        date: input.date,
        ledgerId: payout.ledgerId,
        orderId: credit.orderId,
        refundId: credit.id,
        amountMinor: credit.amountMinor,
        notes: input.reason,
      });
      this.ledger.postDraft(context.accountId, actorId, entry.id, payout);
      return { ...credit, paidMinor: credit.amountMinor, outstandingMinor: '0' };
    })();
  }

  orders(context: AccountContext, filter: FinanceV2SalesFilter = {}) {
    this.owner(context);
    const page = makePage(context, filter, false);
    const settled = allocationSum('settlement');
    const reclassified = allocationSum('paymob-reclassification');
    const paid = allocationSum('refund-payout');
    const pendingRefunds = allocationSum(
      'refund-payout',
      `AND e.ledger_id=CASE
      WHEN s.payment_route='paymob-pending' THEN s.ledger_id ELSE f.paymob_pending_account_id END`,
    );
    const pending = `max(0,CASE WHEN s.payment_route='paymob-pending' THEN s.booked_minor ELSE 0 END
      + ${reclassified} - ${settled} - ${pendingRefunds})`;
    if (filter.pendingOnly) page.conditions.push(pending + '>0');
    const rows = this.db
      .prepare(
        `SELECT s.*,
      coalesce(o.remote_status,o.local_status,'') AS order_status,
      CAST(${CREDITS} AS TEXT) AS refund_minor,
      CAST(max(0,${LIVE_CREDITS}-${paid}) AS TEXT) AS refund_outstanding_minor,
      CAST(${pending} AS TEXT) AS pending_minor
      FROM finance_v2_sales s LEFT JOIN orders o ON o.account_id=s.account_id AND o.id=s.order_id
      LEFT JOIN finance_v2_sales_routes f ON f.account_id=s.account_id AND f.currency=s.currency
      WHERE ${page.conditions.join(' AND ')} ORDER BY s.event_date DESC,s.order_id DESC LIMIT ?`,
      )
      .all(...page.params, page.limit + 1);
    return pageResult(
      rows,
      page.limit,
      (row) => ({
        id: string(row, 'order_id'),
        orderNumber: string(row, 'order_number'),
        source: origin(row),
        date: string(row, 'event_date'),
        status: string(row, 'order_status'),
        paymentMethod: string(row, 'payment_method'),
        paymentRoute: string(row, 'payment_route') as PaymentRoute,
        ledgerId: string(row, 'ledger_id'),
        currency: string(row, 'currency'),
        grossMinor: string(row, 'gross_minor'),
        bookedMinor: string(row, 'booked_minor'),
        refundMinor: string(row, 'refund_minor'),
        refundOutstandingMinor: string(row, 'refund_outstanding_minor'),
        pendingMinor: string(row, 'pending_minor'),
        opening: row.opening === 1,
        reviewReasons: JSON.parse(string(row, 'review_json')) as string[],
      }),
      ['event_date', 'order_id'],
    );
  }

  refunds(context: AccountContext, filter: FinanceV2SalesFilter = {}) {
    this.owner(context);
    const page = makePage(context, filter, true);
    const rows = this.db
      .prepare(
        `SELECT r.*,s.order_number,s.currency,
          CAST(${REFUND_PAYOUT} AS TEXT) AS paid_minor,
          CAST(max(0,r.amount_minor-${REFUND_PAYOUT}) AS TEXT) AS outstanding_minor
      FROM finance_v2_refund_credits r JOIN finance_v2_sales s ON s.account_id=r.account_id AND s.order_id=r.order_id
      WHERE ${page.conditions.join(' AND ')} ORDER BY r.event_date DESC,s.order_id DESC,r.refund_id DESC LIMIT ?`,
      )
      .all(...page.params, page.limit + 1);
    return pageResult(rows, page.limit, refundOutput, ['event_date', 'order_id', 'refund_id']);
  }
}
