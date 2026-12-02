import { createHash, randomUUID } from 'node:crypto';
import {
  FINANCE_V2_DRAFT_KINDS,
  FINANCE_V2_LINE_KINDS,
  type FinanceAccount,
  type FinanceV2Allocation,
  type FinanceV2Category,
  type FinanceV2Breakdown,
  type FinanceV2Preview,
  type FinanceV2Draft,
  type FinanceV2Entry,
  type FinanceV2Filter,
  type FinanceV2Kind,
  type FinanceV2Leg,
  type FinanceV2Line,
  type FinanceV2Source,
  type FinanceV2Status,
  type FinanceV2Summary,
} from '@woo-ops/domain';
import type { SqliteDatabase } from './sqlite.js';

type Row = Record<string, unknown>;
type Posting = { ledgerId: string; amount: bigint };
type CategoryInput = Pick<FinanceV2Category, 'name' | 'kind'>;
type SystemMovement = {
  accountId: string;
  date: string;
  currency: string;
  amountMinor: string;
};
type SystemSale = SystemMovement & {
  orderId: string;
  origin: FinanceV2Source;
  account?: string | undefined;
  grossMinor?: string | undefined;
  paymentMethod?: string | undefined;
};
type SystemRefund = Omit<SystemSale, 'account'> & { refundId: string };
type SystemOpening = SystemMovement & { account: string };
type Movement = {
  data: FinanceV2Draft;
  currency: string;
  amount: bigint;
  categoryName?: string | undefined;
  source?: FinanceV2Source | undefined;
  legs: Posting[];
};
type Query = { conditions: string[]; parameters: string[] };
const MAX_MINOR = 1_000_000_000_000n;
const TOTALS = [
  'periodMovementMinor',
  'cashInMinor',
  'cashOutMinor',
  'incomeMinor',
  'expensesMinor',
  'wooSalesMinor',
  'manualSalesMinor',
  'wooNetSalesMinor',
  'manualNetSalesMinor',
  'refundsMinor',
  'refundPayoutsMinor',
  'feesMinor',
  'payrollMinor',
  'settledMinor',
  'settledGrossMinor',
  'ownerContributionsMinor',
  'ownerWithdrawalsMinor',
  'adjustmentMinor',
] as const;
type Total = (typeof TOTALS)[number];

const value = (row: Row, key: string): string => String(row[key] ?? '');
const optional = (row: Row, key: string): string | undefined =>
  typeof row[key] === 'string' ? row[key] : undefined;
const now = () => new Date().toISOString();
const hash = (input: unknown) => createHash('sha256').update(JSON.stringify(input)).digest('hex');
const fail = (message: string): never => {
  throw new Error(message);
};
const text = (input: string | undefined, max: number): string => {
  const result = (input ?? '').trim();
  if (result.length > max) fail('FINANCE_FIELD_INVALID');
  return result;
};
const boundedMoney = (amount: bigint): bigint => {
  if (amount > MAX_MINOR || amount < -MAX_MINOR) fail('FINANCE_AMOUNT_INVALID');
  return amount;
};
const money = (input: string | undefined): bigint => {
  if (input === undefined || !/^-?\d{1,13}$/u.test(input)) return fail('FINANCE_AMOUNT_INVALID');
  return boundedMoney(BigInt(input));
};
const positive = (input: string | undefined): bigint => {
  const result = money(input);
  if (result <= 0n) fail('FINANCE_AMOUNT_INVALID');
  return result;
};
const list = <T>(row: Row, key: string): T[] => JSON.parse(value(row, key)) as T[];
const isDate = (date: string): boolean => {
  if (!/^\d{4}-\d{2}-\d{2}$/u.test(date)) return false;
  const parsed = new Date(date + 'T00:00:00.000Z');
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === date;
};
const assertDate = (date: string): void => {
  if (!isDate(date)) fail('FINANCE_DATE_INVALID');
};
const direction = (kind: FinanceV2Kind): 'income' | 'expense' | undefined => {
  if (kind === 'income') return 'income';
  if (kind === 'expense') return 'expense';
  return undefined;
};
const rowCategory = (row: Row): FinanceV2Category => ({
  id: value(row, 'id'),
  name: value(row, 'name'),
  kind: row.kind as FinanceV2Category['kind'],
  active: Boolean(row.active),
});
const rowEntry = (row: Row, legs: FinanceV2Leg[] = []): FinanceV2Entry => ({
  id: value(row, 'id'),
  kind: row.kind as FinanceV2Kind,
  status: row.status as FinanceV2Status,
  date: value(row, 'event_date'),
  ledgerId: optional(row, 'ledger_id'),
  targetLedgerId: optional(row, 'target_ledger_id'),
  currency: value(row, 'currency'),
  amountMinor: value(row, 'amount_minor_text'),
  inputAmountMinor: optional(row, 'input_amount_minor'),
  categoryId: optional(row, 'category_id'),
  categoryName: optional(row, 'category_name'),
  reference: value(row, 'reference'),
  notes: value(row, 'notes'),
  paymentMethod: value(row, 'payment_method'),
  source: (row.source as FinanceV2Source | null) ?? undefined,
  orderId: optional(row, 'order_id'),
  refundId: optional(row, 'refund_id'),
  allocations: list<FinanceV2Allocation>(row, 'allocations_json'),
  employeeId: optional(row, 'employee_id'),
  period: optional(row, 'period'),
  lines: list<FinanceV2Line>(row, 'lines_json'),
  legs,
  hasAttachment: Boolean(row.attached),
  createdAt: value(row, 'created_at'),
  postedAt: optional(row, 'posted_at'),
  reversedAt: optional(row, 'reversed_at'),
  reversesId: optional(row, 'reverses_id'),
  reversalReason: optional(row, 'reversal_reason'),
  overdraftReason: optional(row, 'overdraft_reason'),
});

const ledgerFilter = (accountId: string, filters: FinanceV2Filter, report = false): Query => {
  const conditions = ['e.account_id=?'];
  const parameters = [accountId];
  const match = (clause: string, input: string | undefined) => {
    if (input !== undefined && input !== '') {
      conditions.push(clause);
      parameters.push(input);
    }
  };
  if (filters.from) assertDate(filters.from);
  if (filters.to) assertDate(filters.to);
  if (filters.from && filters.to && filters.from > filters.to) fail('FINANCE_DATE_INVALID');
  match('e.event_date>=?', filters.from);
  match('e.event_date<=?', filters.to);
  match('e.currency=?', filters.currency);
  match('e.kind=?', filters.kind);
  if (report) {
    conditions.push("e.status IN ('posted','reversed')");
  } else {
    match('e.status=?', filters.status);
  }
  match('e.category_id=?', filters.categoryId);
  match('e.source=?', filters.source);
  match('e.payment_method=? COLLATE NOCASE', filters.paymentMethod);
  if (filters.ledgerId) {
    conditions.push('(e.ledger_id=? OR e.target_ledger_id=?)');
    parameters.push(filters.ledgerId, filters.ledgerId);
  }
  if (filters.direction) {
    const operator = filters.direction === 'in' ? '>0' : '<0';
    conditions.push(
      "EXISTS (SELECT 1 FROM finance_v2_legs l WHERE l.account_id=e.account_id AND l.entry_id=e.id AND (?='' OR l.ledger_id=?) AND l.amount_minor" +
        operator +
        ')',
    );
    parameters.push(filters.ledgerId ?? '', filters.ledgerId ?? '');
  }
  if (filters.orderId) {
    conditions.push(
      "(e.order_id=? OR EXISTS (SELECT 1 FROM json_each(e.allocations_json) a WHERE json_extract(a.value,'$.orderId')=?))",
    );
    parameters.push(filters.orderId, filters.orderId);
  }
  if (filters.search?.trim()) {
    const needle = text(filters.search, 140);
    conditions.push(
      "instr(lower(e.reference || char(10) || e.notes || char(10) || COALESCE(e.category_name,'') || char(10) || COALESCE(e.order_id,'')),lower(?))>0",
    );
    parameters.push(needle);
  }
  return { conditions, parameters };
};

function addCursor({ conditions, parameters }: Query, cursor: string | undefined) {
  if (!cursor) return;
  if (cursor.length > 1000) fail('FINANCE_CURSOR_INVALID');
  let parts: unknown;
  try {
    parts = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
  } catch {
    fail('FINANCE_CURSOR_INVALID');
  }
  if (
    !Array.isArray(parts) ||
    parts.length !== 2 ||
    typeof parts[0] !== 'string' ||
    !isDate(parts[0]) ||
    typeof parts[1] !== 'string' ||
    parts[1].length < 1 ||
    parts[1].length > 500
  )
    return fail('FINANCE_CURSOR_INVALID');
  conditions.push('(e.event_date,e.id)<(?,?)');
  parameters.push(parts[0], parts[1]);
}

export class FinanceV2LedgerRepository {
  constructor(private readonly db: SqliteDatabase) {}

  private owner(accountId: string, actorUserId: string): void {
    if (
      !this.db
        .prepare(
          "SELECT 1 FROM account_memberships WHERE account_id=? AND user_id=? AND role='owner' AND status='active'",
        )
        .get(accountId, actorUserId)
    )
      fail('FINANCE_PERMISSION_DENIED');
  }

  private audit(accountId: string, actorUserId: string, action: string, id: string): void {
    this.db
      .prepare(
        "INSERT INTO audit_events (id,account_id,actor_id,action,target_type,target_id,summary_json,correlation_id,created_at) VALUES(?,?,?,?,'finance',?,'{}',?,?)",
      )
      .run(randomUUID(), accountId, actorUserId, action, id, randomUUID(), now());
  }

  private balance(accountId: string, ledgerId: string, through?: string): bigint {
    const row = through
      ? this.db
          .prepare(
            'SELECT CAST(COALESCE(SUM(l.amount_minor),0) AS TEXT) amount FROM finance_v2_legs l JOIN finance_v2_entries e ON e.account_id=l.account_id AND e.id=l.entry_id WHERE l.account_id=? AND l.ledger_id=? AND e.event_date<=?',
          )
          .get(accountId, ledgerId, through)
      : this.db
          .prepare(
            'SELECT CAST(COALESCE(SUM(amount_minor),0) AS TEXT) amount FROM finance_v2_legs WHERE account_id=? AND ledger_id=?',
          )
          .get(accountId, ledgerId);
    return BigInt(String(row?.amount ?? '0'));
  }

  listAccounts(accountId: string): FinanceAccount[] {
    return this.db
      .prepare(
        'SELECT id,name,kind,currency FROM finance_accounts WHERE account_id=? ORDER BY name,id',
      )
      .all(accountId)
      .map((row) => {
        const id = value(row, 'id');
        return {
          id,
          name: value(row, 'name'),
          kind: row.kind as FinanceAccount['kind'],
          currency: value(row, 'currency'),
          balance: this.balance(accountId, id).toString(),
        };
      });
  }

  listCategories(accountId: string, { includeInactive = false } = {}): FinanceV2Category[] {
    return this.db
      .prepare(
        'SELECT id,name,kind,active FROM finance_v2_categories WHERE account_id=? AND (?=1 OR active=1) ORDER BY name,id',
      )
      .all(accountId, Number(includeInactive))
      .map(rowCategory);
  }

  createCategory(accountId: string, actorUserId: string, input: CategoryInput): FinanceV2Category {
    return this.db.transaction(() => {
      this.owner(accountId, actorUserId);
      const name = text(input.name, 100);
      if (!name || !['income', 'expense', 'both'].includes(input.kind)) {
        fail('FINANCE_CATEGORY_INVALID');
      }
      const count = this.db
        .prepare('SELECT COUNT(*) count FROM finance_v2_categories WHERE account_id=?')
        .get(accountId);
      if (Number(count?.count) >= 500) fail('FINANCE_LIMIT');
      const category = { id: randomUUID(), name, kind: input.kind, active: true };
      const saved = this.db
        .prepare(
          'INSERT INTO finance_v2_categories (account_id,id,name,kind) VALUES(?,?,?,?) ON CONFLICT(account_id,name) DO NOTHING',
        )
        .run(accountId, category.id, name, category.kind);
      if (!saved.changes) fail('FINANCE_CONFLICT');
      this.audit(accountId, actorUserId, 'finance-v2.category.created', category.id);
      return category;
    })();
  }

  updateCategory(
    accountId: string,
    actorUserId: string,
    id: string,
    input: Partial<CategoryInput & { active: boolean }>,
  ): FinanceV2Category {
    return this.db.transaction(() => {
      this.owner(accountId, actorUserId);
      const current = this.db
        .prepare(
          'SELECT id,name,kind,active FROM finance_v2_categories WHERE account_id=? AND id=?',
        )
        .get(accountId, id);
      if (!current) return fail('FINANCE_CATEGORY_NOT_FOUND');
      const previous = rowCategory(current);
      const name = text(input.name ?? previous.name, 100);
      const kind = input.kind ?? previous.kind;
      const active = input.active ?? previous.active;
      if (!name || !['income', 'expense', 'both'].includes(kind)) fail('FINANCE_CATEGORY_INVALID');
      if (
        this.db
          .prepare(
            'SELECT 1 FROM finance_v2_categories WHERE account_id=? AND name=? COLLATE NOCASE AND id<>?',
          )
          .get(accountId, name, id)
      )
        fail('FINANCE_CONFLICT');
      this.db
        .prepare(
          'UPDATE finance_v2_categories SET name=?,kind=?,active=? WHERE account_id=? AND id=?',
        )
        .run(name, kind, Number(active), accountId, id);
      this.audit(accountId, actorUserId, 'finance-v2.category.updated', id);
      return { id, name, kind, active };
    })();
  }

  attach(accountId: string, actorUserId: string, id: string, mime: string, bytes: Buffer): void {
    this.db.transaction(() => {
      this.owner(accountId, actorUserId);
      if (
        !['application/pdf', 'image/jpeg', 'image/png'].includes(mime) ||
        bytes.length < 1 ||
        bytes.length > 2 * 1024 * 1024
      )
        fail('FINANCE_ATTACHMENT_INVALID');
      const entry = this.getEntry(accountId, id);
      const checksum = createHash('sha256').update(bytes).digest('hex');
      const previous = this.db
        .prepare(
          'SELECT checksum,mime FROM finance_v2_attachments WHERE account_id=? AND entry_id=?',
        )
        .get(accountId, id);
      if (previous?.checksum === checksum && previous.mime === mime) return;
      if (previous || entry.status !== 'draft') fail('FINANCE_CONFLICT');
      const usage = this.db
        .prepare(
          'SELECT COALESCE(SUM(length(bytes)),0) bytes FROM finance_v2_attachments WHERE account_id=?',
        )
        .get(accountId);
      if (Number(usage?.bytes) + bytes.length > 200 * 1024 * 1024) fail('FINANCE_ATTACHMENT_LIMIT');
      this.db
        .prepare(
          'INSERT INTO finance_v2_attachments (account_id,entry_id,mime,checksum,bytes) VALUES(?,?,?,?,?)',
        )
        .run(accountId, id, mime, checksum, bytes);
      this.audit(accountId, actorUserId, 'finance-v2.entry.attached', id);
    })();
  }

  attachment(accountId: string, actorUserId: string, id: string): { mime: string; bytes: Buffer } {
    this.owner(accountId, actorUserId);
    const row = this.db
      .prepare(
        'SELECT a.mime,a.bytes FROM finance_v2_entries e JOIN finance_v2_attachments a ON a.account_id=e.account_id AND a.entry_id=COALESCE(e.reverses_id,e.id) WHERE e.account_id=? AND e.id=?',
      )
      .get(accountId, id);
    if (!row || !(row.bytes instanceof Uint8Array)) return fail('FINANCE_ATTACHMENT_NOT_FOUND');
    return { mime: value(row, 'mime'), bytes: Buffer.from(row.bytes) };
  }

  private ledgerCurrency(accountId: string, ledgerId: string): string {
    const row = this.db
      .prepare('SELECT currency FROM finance_accounts WHERE account_id=? AND id=?')
      .get(accountId, ledgerId);
    return row ? value(row, 'currency') : fail('FINANCE_ACCOUNT_NOT_FOUND');
  }

  getEntry(accountId: string, id: string): FinanceV2Entry {
    const row = this.db
      .prepare(
        'SELECT e.*,CAST(e.amount_minor AS TEXT) amount_minor_text,EXISTS (SELECT 1 FROM finance_v2_attachments a WHERE a.account_id=e.account_id AND a.entry_id=COALESCE(e.reverses_id,e.id)) AS attached FROM finance_v2_entries e WHERE e.account_id=? AND e.id=?',
      )
      .get(accountId, id);
    if (!row) return fail('FINANCE_ENTRY_NOT_FOUND');
    const legs = this.db
      .prepare(
        'SELECT ledger_id,CAST(amount_minor AS TEXT) amount_minor FROM finance_v2_legs WHERE account_id=? AND entry_id=? ORDER BY ledger_id',
      )
      .all(accountId, id);
    return rowEntry(
      row,
      legs.map((leg) => ({
        ledgerId: value(leg, 'ledger_id'),
        amountMinor: value(leg, 'amount_minor'),
      })),
    );
  }

  listEntries(accountId: string, filters: FinanceV2Filter = {}) {
    const query = ledgerFilter(accountId, filters);
    addCursor(query, filters.cursor);
    const limit = Math.max(1, Math.min(100, Math.trunc(filters.limit ?? 50)));
    const rows = this.db
      .prepare(
        'SELECT e.*,CAST(e.amount_minor AS TEXT) amount_minor_text,EXISTS (SELECT 1 FROM finance_v2_attachments a WHERE a.account_id=e.account_id AND a.entry_id=COALESCE(e.reverses_id,e.id)) AS attached FROM finance_v2_entries e WHERE ' +
          query.conditions.join(' AND ') +
          ' ORDER BY e.event_date DESC,e.id DESC LIMIT ?',
      )
      .all(...query.parameters, limit + 1);
    const page = rows.slice(0, limit);
    const legsByEntry = new Map<string, FinanceV2Leg[]>();
    if (page.length) {
      const legs = this.db
        .prepare(
          'SELECT entry_id,ledger_id,CAST(amount_minor AS TEXT) amount_minor FROM finance_v2_legs WHERE account_id=? AND entry_id IN (' +
            page.map(() => '?').join(',') +
            ') ORDER BY ledger_id',
        )
        .all(accountId, ...page.map((row) => value(row, 'id')));
      for (const leg of legs) {
        const id = value(leg, 'entry_id');
        const group = legsByEntry.get(id) ?? [];
        group.push({ ledgerId: value(leg, 'ledger_id'), amountMinor: value(leg, 'amount_minor') });
        legsByEntry.set(id, group);
      }
    }
    const items = page.map((row) => rowEntry(row, legsByEntry.get(value(row, 'id'))));
    const last = items.at(-1);
    return {
      rows: items,
      nextCursor:
        rows.length > limit && last
          ? Buffer.from(JSON.stringify([last.date, last.id])).toString('base64url')
          : null,
    };
  }

  private prepareMovement(accountId: string, input: FinanceV2Draft): Movement {
    if (!FINANCE_V2_DRAFT_KINDS.includes(input.kind) || !input.requestId.trim()) {
      fail('FINANCE_ENTRY_INVALID');
    }
    assertDate(input.date);
    const kind = input.kind;
    const currency = this.ledgerCurrency(accountId, input.ledgerId);
    const targetLedgerId = input.targetLedgerId || undefined;
    if (!['settlement', 'refund-payout', 'paymob-reclassification'].includes(kind)) {
      const route = this.db
        .prepare(
          'SELECT paymob_pending_account_id FROM finance_v2_sales_routes WHERE account_id=? AND currency=?',
        )
        .get(accountId, currency);
      const pendingLedgerId = optional(route ?? {}, 'paymob_pending_account_id');
      if (
        pendingLedgerId &&
        (pendingLedgerId === input.ledgerId || pendingLedgerId === targetLedgerId)
      ) {
        fail('FINANCE_PAYMOB_ROUTE_INVALID');
      }
    }
    const paired =
      kind === 'transfer' || kind === 'settlement' || kind === 'paymob-reclassification';
    if (paired !== Boolean(targetLedgerId) || targetLedgerId === input.ledgerId) {
      fail('FINANCE_TARGET_ACCOUNT_INVALID');
    }
    if (targetLedgerId && this.ledgerCurrency(accountId, targetLedgerId) !== currency) {
      fail('FINANCE_CURRENCY_MISMATCH');
    }
    const categoryId = input.categoryId || undefined;
    const categoryKind = direction(kind);
    let categoryName: string | undefined;
    if (categoryId) {
      const category = this.db
        .prepare('SELECT name,kind,active FROM finance_v2_categories WHERE account_id=? AND id=?')
        .get(accountId, categoryId);
      if (
        !category ||
        !category.active ||
        (categoryKind && category.kind !== categoryKind && category.kind !== 'both')
      ) {
        return fail('FINANCE_CATEGORY_INVALID');
      }
      categoryName = value(category, 'name');
    }
    if (categoryKind && !categoryId) fail('FINANCE_CATEGORY_REQUIRED');

    const lines = this.normalizeLines(kind, input.lines ?? []);
    const lineTotal = lines.reduce((sum, line) => sum + BigInt(line.amountMinor), 0n);
    const allocations = input.allocations ?? [];
    if (allocations.length > 500 || (kind !== 'settlement' && allocations.length > 0)) {
      fail('FINANCE_SETTLEMENT_INVALID');
    }
    const orderIds = new Set<string>();
    let gross = 0n;
    for (const item of allocations) {
      if (!item.orderId || orderIds.has(item.orderId)) fail('FINANCE_SETTLEMENT_INVALID');
      orderIds.add(item.orderId);
      gross += positive(item.amountMinor);
    }
    let amount: bigint;
    if (kind === 'payroll') {
      if (!input.employeeId || !input.period || !/^\d{4}-(0[1-9]|1[0-2])$/u.test(input.period)) {
        fail('FINANCE_PAYROLL_INVALID');
      }
      if (
        !this.db
          .prepare('SELECT 1 FROM finance_employees WHERE account_id=? AND id=?')
          .get(accountId, input.employeeId)
      )
        fail('FINANCE_EMPLOYEE_NOT_FOUND');
      amount = positive(lineTotal.toString());
    } else if (kind === 'settlement') {
      if (!allocations.length || !input.reference?.trim()) fail('FINANCE_SETTLEMENT_INVALID');
      amount = boundedMoney(gross);
      if (input.amountMinor !== undefined && positive(input.amountMinor) !== amount) {
        fail('FINANCE_SETTLEMENT_INVALID');
      }
    } else if (kind === 'adjustment') {
      amount = boundedMoney(
        (input.amountMinor === undefined ? 0n : money(input.amountMinor)) + lineTotal,
      );
      if (amount === 0n) fail('FINANCE_AMOUNT_INVALID');
    } else {
      amount = positive(input.amountMinor);
    }
    if (kind !== 'payroll' && (input.employeeId || input.period)) fail('FINANCE_ENTRY_INVALID');
    if ((kind === 'refund-payout' || kind === 'paymob-reclassification') && !input.orderId) {
      fail('FINANCE_ORDER_REQUIRED');
    }
    if (kind === 'settlement' && input.orderId) fail('FINANCE_SETTLEMENT_INVALID');
    const refundId = text(input.refundId, 500) || undefined;
    if (refundId && kind !== 'refund-payout') fail('FINANCE_REFUND_PAYOUT_INVALID');
    let source: FinanceV2Source | undefined;
    if (input.orderId) {
      const sale = this.db
        .prepare('SELECT origin,currency FROM finance_v2_sales WHERE account_id=? AND order_id=?')
        .get(accountId, input.orderId);
      if (!sale) return fail('FINANCE_ORDER_NOT_FOUND');
      if (sale.currency !== currency) fail('FINANCE_CURRENCY_MISMATCH');
      source = sale.origin as FinanceV2Source;
    } else if (kind === 'settlement') {
      source = 'woo';
    }

    const sign = ['expense', 'owner-withdrawal', 'payroll', 'refund-payout'].includes(kind)
      ? -1n
      : 1n;
    const legs: Posting[] = [
      { ledgerId: input.ledgerId, amount: paired ? -amount : sign * amount },
    ];
    if (targetLedgerId) {
      const received = kind === 'settlement' ? boundedMoney(amount + lineTotal) : amount;
      if (received !== 0n) legs.push({ ledgerId: targetLedgerId, amount: received });
    }
    const base = input.amountMinor === undefined ? undefined : money(input.amountMinor).toString();
    const data: FinanceV2Draft = {
      requestId: text(input.requestId, 500),
      kind,
      date: input.date,
      ledgerId: input.ledgerId,
      targetLedgerId,
      amountMinor: base,
      categoryId,
      reference: text(input.reference, 140),
      notes: text(input.notes, 1000),
      paymentMethod: text(input.paymentMethod, 80),
      orderId: input.orderId || undefined,
      refundId,
      allocations: allocations.map((item) => ({
        orderId: item.orderId,
        amountMinor: positive(item.amountMinor).toString(),
      })),
      lines,
      employeeId: input.employeeId || undefined,
      period: input.period || undefined,
    };
    return { data, currency, amount, categoryName, source, legs };
  }

  private normalizeLines(kind: FinanceV2Kind, lines: FinanceV2Line[]): FinanceV2Line[] {
    if (
      lines.length > 50 ||
      (lines.length && !['settlement', 'payroll', 'adjustment'].includes(kind))
    ) {
      fail('FINANCE_LINE_INVALID');
    }
    return lines.map((line) => {
      const label = text(line.label, 100);
      const amount = money(line.amountMinor);
      const payroll = line.kind === 'earning' || line.kind === 'deduction';
      if (!label || amount === 0n || !FINANCE_V2_LINE_KINDS.includes(line.kind)) {
        fail('FINANCE_LINE_INVALID');
      }
      if (
        (kind === 'payroll') !== payroll ||
        (line.kind === 'earning' && amount < 0n) ||
        (line.kind === 'deduction' && amount > 0n)
      )
        fail('FINANCE_LINE_INVALID');
      return { label, kind: line.kind, amountMinor: amount.toString() };
    });
  }

  private draftFields(movement: Movement) {
    const { data, currency, amount, categoryName, source } = movement;
    return [
      data.kind,
      data.date,
      data.ledgerId,
      data.targetLedgerId,
      currency,
      amount,
      data.amountMinor ?? null,
      data.categoryId,
      categoryName,
      data.reference,
      data.notes,
      data.paymentMethod,
      source,
      data.orderId,
      data.refundId,
      JSON.stringify(data.allocations),
      data.employeeId,
      data.period,
      JSON.stringify(data.lines),
    ];
  }

  createDraft(accountId: string, actorUserId: string, input: FinanceV2Draft): FinanceV2Entry {
    return this.db.transaction(() => {
      this.owner(accountId, actorUserId);
      const requestId = 'user:' + text(input.requestId, 500);
      // Hash the submitted command so replay remains safe after a draft has been edited or posted.
      const requestHash = hash(input);
      const previous = this.db
        .prepare(
          'SELECT id,request_hash FROM finance_v2_entries WHERE account_id=? AND request_id=?',
        )
        .get(accountId, requestId);
      if (previous) {
        if (previous.request_hash !== requestHash) fail('FINANCE_REQUEST_CONFLICT');
        return this.getEntry(accountId, value(previous, 'id'));
      }
      const movement = this.prepareMovement(accountId, input);
      const id = randomUUID();
      this.db
        .prepare(
          "INSERT INTO finance_v2_entries (account_id,id,request_id,request_hash,status,kind,event_date,ledger_id,target_ledger_id,currency,amount_minor,input_amount_minor,category_id,category_name,reference,notes,payment_method,source,order_id,refund_id,allocations_json,employee_id,period,lines_json,created_at) VALUES(?,?,?,?,'draft',?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
        )
        .run(accountId, id, requestId, requestHash, ...this.draftFields(movement), now());
      this.audit(accountId, actorUserId, 'finance-v2.entry.created', id);
      return this.getEntry(accountId, id);
    })();
  }

  updateDraft(
    accountId: string,
    actorUserId: string,
    id: string,
    input: FinanceV2Draft,
  ): FinanceV2Entry {
    return this.db.transaction(() => {
      this.owner(accountId, actorUserId);
      if (this.getEntry(accountId, id).status !== 'draft') fail('FINANCE_ENTRY_STATE_INVALID');
      const movement = this.prepareMovement(accountId, input);
      this.db
        .prepare(
          'UPDATE finance_v2_entries SET kind=?,event_date=?,ledger_id=?,target_ledger_id=?,currency=?,amount_minor=?,input_amount_minor=?,category_id=?,category_name=?,reference=?,notes=?,payment_method=?,source=?,order_id=?,refund_id=?,allocations_json=?,employee_id=?,period=?,lines_json=? WHERE account_id=? AND id=?',
        )
        .run(...this.draftFields(movement), accountId, id);
      this.audit(accountId, actorUserId, 'finance-v2.entry.updated', id);
      return this.getEntry(accountId, id);
    })();
  }

  discardDraft(accountId: string, actorUserId: string, id: string): FinanceV2Entry {
    return this.db.transaction(() => {
      this.owner(accountId, actorUserId);
      const entry = this.getEntry(accountId, id);
      if (entry.status === 'discarded') return entry;
      if (entry.status !== 'draft') fail('FINANCE_ENTRY_STATE_INVALID');
      this.db
        .prepare("UPDATE finance_v2_entries SET status='discarded' WHERE account_id=? AND id=?")
        .run(accountId, id);
      this.audit(accountId, actorUserId, 'finance-v2.entry.discarded', id);
      return this.getEntry(accountId, id);
    })();
  }

  previewDraft(accountId: string, actorUserId: string, input: FinanceV2Draft): FinanceV2Preview {
    this.owner(accountId, actorUserId);
    const movement = this.prepareMovement(accountId, input);
    this.validatePost(accountId, movement);
    const balances = movement.legs.map((leg) => {
      const before = this.balance(accountId, leg.ledgerId);
      return {
        ledgerId: leg.ledgerId,
        beforeMinor: before.toString(),
        changeMinor: leg.amount.toString(),
        afterMinor: (before + leg.amount).toString(),
      };
    });
    return {
      negativeBalance: movement.legs.some((leg) => this.wouldOverdraw(accountId, input.date, leg)),
      balances,
    };
  }

  private wouldOverdraw(accountId: string, date: string, leg: Posting): boolean {
    if (leg.amount >= 0n) return false;
    const current = this.balance(accountId, leg.ledgerId);
    const atDate = this.balance(accountId, leg.ledgerId, date);
    return current + leg.amount < 0n || atDate + leg.amount < 0n;
  }

  private assertFunds(
    accountId: string,
    date: string,
    legs: Posting[],
    overdraftReason: string | undefined,
  ): string | undefined {
    const reason = text(overdraftReason, 500);
    if (!reason && legs.some((leg) => this.wouldOverdraw(accountId, date, leg))) {
      fail('FINANCE_NEGATIVE_BALANCE_CONFIRM_REQUIRED');
    }
    return reason || undefined;
  }

  private putLegs(accountId: string, id: string, legs: Posting[]): void {
    const save = this.db.prepare(
      'INSERT INTO finance_v2_legs (account_id,entry_id,ledger_id,amount_minor) VALUES(?,?,?,?)',
    );
    for (const leg of legs) {
      save.run(accountId, id, leg.ledgerId, leg.amount);
    }
  }

  private linkedAllocations(entry: FinanceV2Entry): FinanceV2Allocation[] {
    if (
      (entry.kind === 'refund-payout' || entry.kind === 'paymob-reclassification') &&
      entry.orderId
    ) {
      return [{ orderId: entry.orderId, amountMinor: entry.amountMinor }];
    }
    return entry.allocations ?? [];
  }

  private putAllocations(accountId: string, id: string, allocations: FinanceV2Allocation[]): void {
    const save = this.db.prepare(
      'INSERT INTO finance_v2_settlement_allocations (account_id,entry_id,order_id,amount_minor) VALUES(?,?,?,?)',
    );
    for (const allocation of allocations) {
      save.run(accountId, id, allocation.orderId, BigInt(allocation.amountMinor));
    }
  }

  private settlementTotal(accountId: string, orderId: string): bigint {
    const row = this.db
      .prepare(
        "SELECT CAST(COALESCE(SUM(a.amount_minor),0) AS TEXT) total FROM finance_v2_settlement_allocations a JOIN finance_v2_entries e ON e.account_id=a.account_id AND e.id=a.entry_id WHERE a.account_id=? AND a.order_id=? AND e.kind='settlement'",
      )
      .get(accountId, orderId);
    return BigInt(String(row?.total ?? '0'));
  }

  private orderMovements(
    accountId: string,
    orderId: string,
    kind: 'refund-payout' | 'paymob-reclassification',
    ledgerId?: string,
    refundId?: string,
  ): bigint {
    const row = this.db
      .prepare(
        "SELECT CAST(COALESCE(SUM(amount_minor),0) AS TEXT) total FROM finance_v2_entries WHERE account_id=? AND order_id=? AND kind=? AND status IN ('posted','reversed') AND (? IS NULL OR ledger_id=?) AND (? IS NULL OR refund_id=?)",
      )
      .get(accountId, orderId, kind, ledgerId, ledgerId, refundId, refundId);
    return BigInt(String(row?.total ?? '0'));
  }

  private paymobRoute(accountId: string, currency: string): Row {
    return (
      this.db
        .prepare(
          'SELECT paymob_pending_account_id,paymob_bank_account_id FROM finance_v2_sales_routes WHERE account_id=? AND currency=?',
        )
        .get(accountId, currency) ?? fail('FINANCE_CONFIG_REQUIRED')
    );
  }

  private pendingForOrder(accountId: string, orderId: string, pendingLedgerId: string): bigint {
    const sale = this.db
      .prepare(
        'SELECT payment_route,CAST(booked_minor AS TEXT) amount FROM finance_v2_sales WHERE account_id=? AND order_id=?',
      )
      .get(accountId, orderId);
    if (!sale || !['paymob-pending', 'paymob-bank'].includes(value(sale, 'payment_route'))) {
      return fail('FINANCE_PAYMOB_ORDER_REQUIRED');
    }
    const limit =
      sale.payment_route === 'paymob-pending'
        ? BigInt(value(sale, 'amount'))
        : this.orderMovements(accountId, orderId, 'paymob-reclassification');
    return (
      limit -
      this.settlementTotal(accountId, orderId) -
      this.orderMovements(accountId, orderId, 'refund-payout', pendingLedgerId)
    );
  }

  private validatePost(accountId: string, movement: Movement): void {
    const { data, amount, currency } = movement;
    if (data.kind === 'refund-payout' && data.orderId) {
      const row = this.db
        .prepare(
          'SELECT CAST(COALESCE(SUM(amount_minor),0) AS TEXT) amount FROM finance_v2_refund_credits WHERE account_id=? AND order_id=? AND baseline=0',
        )
        .get(accountId, data.orderId);
      const credit = BigInt(String(row?.amount ?? '0'));
      if (credit - this.orderMovements(accountId, data.orderId, 'refund-payout') < amount) {
        fail('FINANCE_REFUND_PAYOUT_EXCEEDS_CREDIT');
      }
      if (data.refundId) {
        const selected = this.db
          .prepare(
            'SELECT CAST(amount_minor AS TEXT) amount FROM finance_v2_refund_credits WHERE account_id=? AND order_id=? AND refund_id=? AND baseline=0',
          )
          .get(accountId, data.orderId, data.refundId);
        if (!selected) return fail('FINANCE_REFUND_CREDIT_NOT_FOUND');
        if (
          BigInt(value(selected, 'amount')) -
            this.orderMovements(
              accountId,
              data.orderId,
              'refund-payout',
              undefined,
              data.refundId,
            ) <
          amount
        ) {
          fail('FINANCE_REFUND_PAYOUT_EXCEEDS_CREDIT');
        }
      }
      const route = this.db
        .prepare(
          'SELECT paymob_pending_account_id FROM finance_v2_sales_routes WHERE account_id=? AND currency=?',
        )
        .get(accountId, currency);
      if (
        route?.paymob_pending_account_id === data.ledgerId &&
        this.pendingForOrder(accountId, data.orderId, data.ledgerId) < amount
      ) {
        fail('FINANCE_PAYMOB_EXCEEDS_PENDING');
      }
    }
    if (data.kind === 'paymob-reclassification' && data.orderId) {
      const route = this.paymobRoute(accountId, currency);
      if (
        data.ledgerId !== route.paymob_bank_account_id ||
        data.targetLedgerId !== route.paymob_pending_account_id
      )
        fail('FINANCE_PAYMOB_ROUTE_INVALID');
      const sale = this.db
        .prepare(
          "SELECT CAST(booked_minor AS TEXT) amount FROM finance_v2_sales WHERE account_id=? AND order_id=? AND payment_route='paymob-bank' AND opening=1",
        )
        .get(accountId, data.orderId);
      if (!sale) return fail('FINANCE_PAYMOB_ORDER_REQUIRED');
      if (
        BigInt(value(sale, 'amount')) -
          this.orderMovements(accountId, data.orderId, 'paymob-reclassification') <
        amount
      ) {
        fail('FINANCE_PAYMOB_EXCEEDS_OPENING');
      }
    }
    if (data.kind === 'settlement') {
      const route = this.paymobRoute(accountId, currency);
      if (
        data.ledgerId !== route.paymob_pending_account_id ||
        data.targetLedgerId !== route.paymob_bank_account_id
      )
        fail('FINANCE_PAYMOB_ROUTE_INVALID');
      if (
        this.db
          .prepare(
            "SELECT 1 FROM finance_v2_entries WHERE account_id=? AND ledger_id=? AND kind='settlement' AND status='posted' AND reverses_id IS NULL AND reference=? COLLATE NOCASE",
          )
          .get(accountId, data.ledgerId, data.reference)
      )
        fail('FINANCE_SETTLEMENT_REFERENCE_EXISTS');
      for (const allocation of data.allocations ?? []) {
        const sale = this.db
          .prepare('SELECT currency FROM finance_v2_sales WHERE account_id=? AND order_id=?')
          .get(accountId, allocation.orderId);
        if (!sale) fail('FINANCE_ORDER_NOT_FOUND');
        if (sale?.currency !== currency) fail('FINANCE_CURRENCY_MISMATCH');
        if (
          this.pendingForOrder(accountId, allocation.orderId, data.ledgerId) <
          BigInt(allocation.amountMinor)
        )
          fail('FINANCE_PAYMOB_EXCEEDS_PENDING');
      }
    }
    if (
      data.kind === 'payroll' &&
      this.db
        .prepare(
          "SELECT 1 FROM finance_v2_entries WHERE account_id=? AND employee_id=? AND period=? AND kind='payroll' AND status='posted' AND reverses_id IS NULL",
        )
        .get(accountId, data.employeeId, data.period)
    )
      fail('FINANCE_PAYROLL_PERIOD_EXISTS');
  }

  postDraft(
    accountId: string,
    actorUserId: string,
    id: string,
    { overdraftReason }: { overdraftReason?: string | undefined } = {},
  ): FinanceV2Entry {
    return this.db.transaction(() => {
      this.owner(accountId, actorUserId);
      const current = this.getEntry(accountId, id);
      if (current.status === 'posted' || current.status === 'reversed') return current;
      if (current.status !== 'draft' || !current.ledgerId)
        return fail('FINANCE_ENTRY_STATE_INVALID');
      const movement = this.prepareMovement(accountId, {
        ...current,
        kind: current.kind as FinanceV2Draft['kind'],
        ledgerId: current.ledgerId,
        amountMinor: current.inputAmountMinor,
        requestId: id,
      });
      this.validatePost(accountId, movement);
      const reason = this.assertFunds(accountId, current.date, movement.legs, overdraftReason);
      this.db
        .prepare(
          "UPDATE finance_v2_entries SET status='posted',posted_at=?,overdraft_reason=?,category_name=?,source=? WHERE account_id=? AND id=?",
        )
        .run(now(), reason, movement.categoryName, movement.source, accountId, id);
      this.putLegs(accountId, id, movement.legs);
      this.putAllocations(accountId, id, this.linkedAllocations(current));
      this.audit(accountId, actorUserId, 'finance-v2.entry.posted', id);
      return this.getEntry(accountId, id);
    })();
  }

  reverseEntry(
    accountId: string,
    actorUserId: string,
    id: string,
    input: { date: string; reason: string; overdraftReason?: string | undefined },
  ): FinanceV2Entry {
    return this.db.transaction(() => {
      this.owner(accountId, actorUserId);
      const entry = this.getEntry(accountId, id);
      if (
        entry.reversesId ||
        !FINANCE_V2_DRAFT_KINDS.includes(entry.kind as FinanceV2Draft['kind'])
      ) {
        fail('FINANCE_ENTRY_STATE_INVALID');
      }
      const existing = this.db
        .prepare('SELECT id FROM finance_v2_entries WHERE account_id=? AND reverses_id=?')
        .get(accountId, id);
      if (existing) return this.getEntry(accountId, value(existing, 'id'));
      if (entry.status !== 'posted') fail('FINANCE_ENTRY_STATE_INVALID');
      assertDate(input.date);
      if (input.date < entry.date) fail('FINANCE_DATE_INVALID');
      const reason = text(input.reason, 500);
      if (!reason) fail('FINANCE_REVERSAL_REASON_REQUIRED');
      if (
        entry.kind === 'paymob-reclassification' &&
        entry.orderId &&
        entry.targetLedgerId &&
        this.pendingForOrder(accountId, entry.orderId, entry.targetLedgerId) <
          BigInt(entry.amountMinor)
      )
        fail('FINANCE_PAYMOB_EXCEEDS_PENDING');
      const legs = entry.legs.map((leg) => ({
        ledgerId: leg.ledgerId,
        amount: -BigInt(leg.amountMinor),
      }));
      const overdraftReason = this.assertFunds(accountId, input.date, legs, input.overdraftReason);
      const newId = randomUUID();
      const when = now();
      const lines = (entry.lines ?? []).map((line) => ({
        ...line,
        amountMinor: (-BigInt(line.amountMinor)).toString(),
      }));
      const allocations = this.linkedAllocations(entry).map((allocation) => ({
        ...allocation,
        amountMinor: (-BigInt(allocation.amountMinor)).toString(),
      }));
      this.db
        .prepare(
          "INSERT INTO finance_v2_entries (account_id,id,request_id,request_hash,kind,status,event_date,ledger_id,target_ledger_id,currency,amount_minor,category_id,category_name,reference,notes,payment_method,source,order_id,refund_id,allocations_json,employee_id,period,lines_json,created_at,posted_at,reverses_id,reversal_reason,overdraft_reason) SELECT account_id,?,?,'',kind,'posted',?,ledger_id,target_ledger_id,currency,-amount_minor,category_id,category_name,reference,notes,payment_method,source,order_id,refund_id,?,employee_id,period,?,?,?,?,?,? FROM finance_v2_entries WHERE account_id=? AND id=?",
        )
        .run(
          newId,
          'reverse:' + id,
          input.date,
          JSON.stringify(entry.allocations?.length ? allocations : []),
          JSON.stringify(lines),
          when,
          when,
          id,
          reason,
          overdraftReason,
          accountId,
          id,
        );
      this.putLegs(accountId, newId, legs);
      this.putAllocations(accountId, newId, allocations);
      this.db
        .prepare(
          "UPDATE finance_v2_entries SET status='reversed',reversed_at=?,reversal_reason=? WHERE account_id=? AND id=?",
        )
        .run(when, reason, accountId, id);
      this.audit(accountId, actorUserId, 'finance-v2.entry.reversed', id);
      return this.getEntry(accountId, newId);
    })();
  }

  private recordSystem(
    input: SystemMovement,
    fields: {
      kind: 'opening' | 'sale' | 'refund';
      sourceKey: string;
      source?: FinanceV2Source | undefined;
      orderId?: string | undefined;
      ledgerId?: string | undefined;
      cash: bigint;
      paymentMethod?: string | undefined;
    },
  ): string {
    assertDate(input.date);
    if (!/^[A-Z]{3}$/u.test(input.currency)) fail('FINANCE_CURRENCY_MISMATCH');
    if (
      fields.ledgerId &&
      this.ledgerCurrency(input.accountId, fields.ledgerId) !== input.currency
    ) {
      fail('FINANCE_CURRENCY_MISMATCH');
    }
    if (fields.cash !== 0n && !fields.ledgerId) fail('FINANCE_ACCOUNT_NOT_FOUND');
    return this.db.transaction(() => {
      const previous = this.db
        .prepare('SELECT id FROM finance_v2_entries WHERE account_id=? AND source_key=?')
        .get(input.accountId, fields.sourceKey);
      if (previous) return value(previous, 'id');
      const id = randomUUID();
      const when = now();
      this.db
        .prepare(
          "INSERT INTO finance_v2_entries (account_id,id,request_id,request_hash,source_key,kind,status,event_date,ledger_id,currency,amount_minor,payment_method,source,order_id,created_at,posted_at) VALUES(?,?,?,'',?,?,'posted',?,?,?,?,?,?,?,?,?)",
        )
        .run(
          input.accountId,
          id,
          'system:' + fields.sourceKey,
          fields.sourceKey,
          fields.kind,
          input.date,
          fields.ledgerId,
          input.currency,
          money(input.amountMinor),
          (fields.paymentMethod ?? '').trim().slice(0, 80),
          fields.source,
          fields.orderId,
          when,
          when,
        );
      if (fields.ledgerId && fields.cash !== 0n) {
        this.putLegs(input.accountId, id, [{ ledgerId: fields.ledgerId, amount: fields.cash }]);
      }
      return id;
    })();
  }

  recordSystemSale(input: SystemSale): string {
    const cash = money(input.amountMinor);
    const gross = positive(input.grossMinor ?? input.amountMinor);
    if (cash < 0n || cash > gross) fail('FINANCE_AMOUNT_INVALID');
    return this.recordSystem(
      { ...input, amountMinor: gross.toString() },
      {
        kind: 'sale',
        sourceKey: 'sale:' + input.origin + ':' + input.orderId,
        source: input.origin,
        orderId: input.orderId,
        ledgerId: input.account,
        paymentMethod: input.paymentMethod,
        cash,
      },
    );
  }

  recordSystemRefund(input: SystemRefund): string {
    positive(input.amountMinor);
    const sale = this.db
      .prepare(
        'SELECT ledger_id,payment_method FROM finance_v2_sales WHERE account_id=? AND order_id=? AND origin=?',
      )
      .get(input.accountId, input.orderId, input.origin);
    return this.recordSystem(input, {
      kind: 'refund',
      sourceKey: 'refund:' + input.origin + ':' + input.orderId + ':' + input.refundId,
      source: input.origin,
      orderId: input.orderId,
      ledgerId: sale ? optional(sale, 'ledger_id') : undefined,
      paymentMethod: sale ? optional(sale, 'payment_method') : undefined,
      cash: 0n,
    });
  }

  recordSystemOpening(input: SystemOpening): string {
    return this.recordSystem(input, {
      kind: 'opening',
      sourceKey: 'opening:' + input.account,
      ledgerId: input.account,
      cash: money(input.amountMinor),
    });
  }

  breakdown(accountId: string, filters: FinanceV2Filter = {}): FinanceV2Breakdown[] {
    const query = ledgerFilter(accountId, filters, true);
    const where = query.conditions.join(' AND ');
    // Reduce pooled transfers to one daily movement so cash is never counted twice.
    const daily = this.db
      .prepare(
        'WITH effects AS (SELECT e.event_date,e.currency,COALESCE((SELECT SUM(l.amount_minor) FROM finance_v2_legs l WHERE l.account_id=e.account_id AND l.entry_id=e.id AND (CASE WHEN ? IS NOT NULL THEN l.ledger_id=? ELSE NOT EXISTS (SELECT 1 FROM finance_v2_sales_routes r WHERE r.account_id=e.account_id AND r.currency=e.currency AND r.paymob_pending_account_id=l.ledger_id) END)),0) amount FROM finance_v2_entries e WHERE ' +
          where +
          '), days AS (SELECT event_date,currency,CAST(SUM(CASE WHEN amount>0 THEN amount ELSE 0 END) AS TEXT) incoming,CAST(-SUM(CASE WHEN amount<0 THEN amount ELSE 0 END) AS TEXT) outgoing,CAST(SUM(amount) AS TEXT) net,ROW_NUMBER() OVER(PARTITION BY currency ORDER BY event_date DESC) rank FROM effects WHERE amount<>0 GROUP BY currency,event_date) SELECT event_date,currency,incoming,outgoing,net FROM days WHERE rank<=366 ORDER BY currency,event_date DESC',
      )
      .all(filters.ledgerId, filters.ledgerId, ...query.parameters);
    const categories = this.db
      .prepare(
        "SELECT e.currency,e.category_id,COALESCE(c.name,e.category_name) category_name, CAST(SUM(CASE WHEN e.kind='expense' THEN e.amount_minor ELSE 0 END) AS TEXT) expenses, CAST(SUM(CASE WHEN e.kind='income' THEN e.amount_minor ELSE 0 END) AS TEXT) income FROM finance_v2_entries e LEFT JOIN finance_v2_categories c ON c.account_id=e.account_id AND c.id=e.category_id WHERE " +
          where +
          " AND e.category_id IS NOT NULL AND e.kind IN ('expense','income') GROUP BY e.currency,e.category_id ORDER BY e.currency,c.name,e.category_id",
      )
      .all(...query.parameters);
    const byCurrency = new Map<string, FinanceV2Breakdown>();
    const group = (row: Row): FinanceV2Breakdown => {
      const currency = value(row, 'currency');
      const existing = byCurrency.get(currency);
      if (existing) return existing;
      const created: FinanceV2Breakdown = { currency, daily: [], categories: [] };
      byCurrency.set(currency, created);
      return created;
    };
    for (const row of daily) {
      group(row).daily.push({
        date: value(row, 'event_date'),
        inMinor: value(row, 'incoming'),
        outMinor: value(row, 'outgoing'),
        netMinor: value(row, 'net'),
      });
    }
    for (const row of categories) {
      group(row).categories.push({
        categoryId: value(row, 'category_id'),
        name: value(row, 'category_name'),
        expensesMinor: value(row, 'expenses'),
        incomeMinor: value(row, 'income'),
      });
    }
    return [...byCurrency.values()];
  }

  summary(accountId: string, filters: FinanceV2Filter = {}): FinanceV2Summary[] {
    const query = ledgerFilter(accountId, filters, true);
    const where = query.conditions.join(' AND ');
    const monetaryColumns: Record<Total, string> = {
      periodMovementMinor: 'effect',
      cashInMinor: 'CASE WHEN effect>0 THEN effect ELSE 0 END',
      cashOutMinor: 'CASE WHEN effect<0 THEN -effect ELSE 0 END',
      incomeMinor: "CASE WHEN kind='income' THEN amount_minor ELSE 0 END",
      expensesMinor: "CASE WHEN kind='expense' THEN amount_minor ELSE 0 END",
      wooSalesMinor: "CASE WHEN kind='sale' AND source='woo' THEN amount_minor ELSE 0 END",
      manualSalesMinor: "CASE WHEN kind='sale' AND source='manual' THEN amount_minor ELSE 0 END",
      wooNetSalesMinor:
        "CASE WHEN source='woo' AND kind='sale' THEN amount_minor WHEN source='woo' AND kind='refund' THEN -amount_minor ELSE 0 END",
      manualNetSalesMinor:
        "CASE WHEN source='manual' AND kind='sale' THEN amount_minor WHEN source='manual' AND kind='refund' THEN -amount_minor ELSE 0 END",
      refundsMinor: "CASE WHEN kind='refund' THEN amount_minor ELSE 0 END",
      refundPayoutsMinor: "CASE WHEN kind='refund-payout' THEN amount_minor ELSE 0 END",
      feesMinor:
        "CASE WHEN kind='settlement' THEN -COALESCE((SELECT SUM(CAST(json_extract(line.value,'$.amountMinor') AS INTEGER)) FROM json_each(lines_json) line WHERE json_extract(line.value,'$.kind')='fee'),0) ELSE 0 END",
      payrollMinor: "CASE WHEN kind='payroll' THEN amount_minor ELSE 0 END",
      settledMinor:
        "CASE WHEN kind='settlement' THEN COALESCE((SELECT l.amount_minor FROM finance_v2_legs l WHERE l.account_id=scoped.account_id AND l.entry_id=scoped.id AND l.ledger_id=scoped.target_ledger_id),0) ELSE 0 END",
      settledGrossMinor: "CASE WHEN kind='settlement' THEN amount_minor ELSE 0 END",
      ownerContributionsMinor: "CASE WHEN kind='owner-contribution' THEN amount_minor ELSE 0 END",
      ownerWithdrawalsMinor: "CASE WHEN kind='owner-withdrawal' THEN amount_minor ELSE 0 END",
      adjustmentMinor: "CASE WHEN kind='adjustment' THEN amount_minor ELSE 0 END",
    };
    const totals = TOTALS.map((key) => 'CAST(SUM(' + monetaryColumns[key] + ') AS TEXT) ' + key);
    const rows = this.db
      .prepare(
        'WITH scoped AS (SELECT e.*,COALESCE((SELECT SUM(l.amount_minor) FROM finance_v2_legs l WHERE l.account_id=e.account_id AND l.entry_id=e.id AND (CASE WHEN ? IS NOT NULL THEN l.ledger_id=? ELSE NOT EXISTS (SELECT 1 FROM finance_v2_sales_routes r WHERE r.account_id=e.account_id AND r.currency=e.currency AND r.paymob_pending_account_id=l.ledger_id) END)),0) effect FROM finance_v2_entries e WHERE ' +
          where +
          ') SELECT currency,' +
          totals.join(',') +
          ' FROM scoped GROUP BY currency',
      )
      .all(filters.ledgerId, filters.ledgerId, ...query.parameters);
    const balances = this.db
      .prepare(
        'WITH actual AS (SELECT a.currency, r.paymob_pending_account_id=a.id is_pending, COALESCE((SELECT SUM(l.amount_minor) FROM finance_v2_legs l JOIN finance_v2_entries e ON e.account_id=l.account_id AND e.id=l.entry_id WHERE l.account_id=a.account_id AND l.ledger_id=a.id AND (? IS NULL OR e.event_date<=?)),0) AS balance FROM finance_accounts a LEFT JOIN finance_v2_sales_routes r ON r.account_id=a.account_id AND r.currency=a.currency WHERE a.account_id=? AND (? IS NULL OR a.id=?) AND (? IS NULL OR a.currency=?)) SELECT currency,CAST(SUM(balance) AS TEXT) balance,CAST(SUM(CASE WHEN is_pending=1 THEN balance ELSE 0 END) AS TEXT) pending FROM actual GROUP BY currency',
      )
      .all(
        filters.to,
        filters.to,
        accountId,
        filters.ledgerId,
        filters.ledgerId,
        filters.currency,
        filters.currency,
      );
    const byCurrency = new Map(rows.map((row) => [value(row, 'currency'), row]));
    const balanceByCurrency = new Map(balances.map((row) => [value(row, 'currency'), row]));
    const currencies = new Set([...byCurrency.keys(), ...balanceByCurrency.keys()]);
    return [...currencies].sort().map((currency) => {
      const row = byCurrency.get(currency) ?? {};
      const aggregates = Object.fromEntries(
        TOTALS.map((key) => [key, value(row, key) || '0']),
      ) as Record<Total, string>;
      const netSales =
        BigInt(aggregates.wooSalesMinor) +
        BigInt(aggregates.manualSalesMinor) -
        BigInt(aggregates.refundsMinor);
      const operatingResult =
        netSales +
        BigInt(aggregates.incomeMinor) -
        BigInt(aggregates.expensesMinor) -
        BigInt(aggregates.feesMinor) -
        BigInt(aggregates.payrollMinor);
      const balances = balanceByCurrency.get(currency) ?? {};
      const balance = value(balances, 'balance') || '0';
      const pending = value(balances, 'pending') || '0';
      return {
        currency,
        balanceMinor: balance,
        pendingPaymobMinor: pending,
        availableBalanceMinor: (BigInt(balance) - BigInt(pending)).toString(),
        ...aggregates,
        netSalesMinor: netSales.toString(),
        operatingResultMinor: operatingResult.toString(),
      };
    });
  }
}
