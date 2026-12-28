import type { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import type { AccountContext } from './index.js';

const paymobOrders = `origin='woo' AND remote_deleted_at IS NULL AND
 (instr(lower(payment_method_id), 'paymob')>0 OR instr(lower(payment_method_title), 'paymob')>0)`;
const reference = `CASE WHEN json_valid(remote_payload_json)
  THEN CAST(json_extract(remote_payload_json, '$.transaction_id') AS TEXT) END`;

export const PLUS_PAYMOB_SCHEMA = `
CREATE TABLE IF NOT EXISTS plus_paymob (
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  connection_id TEXT NOT NULL REFERENCES connections(id) ON DELETE CASCADE,
  transaction_id TEXT NOT NULL, status TEXT NOT NULL,
  amount_minor TEXT NOT NULL, refund_minor TEXT, currency TEXT NOT NULL,
  method TEXT NOT NULL, created_at TEXT NOT NULL, verified_at TEXT NOT NULL,
  source TEXT NOT NULL CHECK (source IN ('callback','inquiry')), event_seq INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY(account_id, connection_id, transaction_id)
);
CREATE INDEX IF NOT EXISTS plus_paymob_events ON plus_paymob(account_id,connection_id,event_seq);
CREATE INDEX IF NOT EXISTS plus_paymob_orders ON orders(account_id,connection_id,${reference},paid_at)
 WHERE ${paymobOrders};`;

export const plusPaymentMigration = {
  version: 36,
  name: 'woo-plus-paymob-receipts',
  sql: `
ALTER TABLE plus_paymob ADD COLUMN mode TEXT CHECK(mode IN ('test','live'));
ALTER TABLE plus_paymob ADD COLUMN settlement TEXT CHECK(settlement IN ('settled','unsettled'));
ALTER TABLE plus_paymob ADD COLUMN settlement_minor TEXT;
`,
};

export function migratePlusPaymob(db: DatabaseSync) {
  db.exec(PLUS_PAYMOB_SCHEMA);
  if (!db.prepare("SELECT 1 FROM pragma_table_info('plus_paymob') WHERE name='mode'").get())
    db.exec(plusPaymentMigration.sql);
}

export type PaymobFact = {
  transactionId: string;
  status: string;
  currency: string;
  amountMinor: string;
  refundMinor: string | null;
  method: string;
  createdAt: string;
  verifiedAt: string;
  mode?: 'live' | 'test' | undefined;
  settlement?: 'settled' | 'unsettled' | undefined;
  settlementMinor?: string | undefined;
};
export type PaymobRow = Omit<
  PaymobFact,
  'transactionId' | 'verifiedAt' | 'mode' | 'settlement' | 'settlementMinor'
> & {
  mode: 'live' | 'test' | null;
  settlement: 'settled' | 'unsettled' | null;
  settlementMinor: string | null;
  receivedMinor: string | null;
  key: string;
  orderId: string | null;
  orderNumber: string | null;
  orderStatus: string | null;
  transactionId: string | null;
  verifiedAt: string | null;
  source: 'woo' | 'callback' | 'inquiry';
  orderAmount: string | null;
  orderCurrency: string | null;
  orderRefund: string | null;
  match:
    | 'unverified'
    | 'unlinked'
    | 'amount'
    | 'status'
    | 'currency'
    | 'refund'
    | 'matched'
    | 'duplicate';
};
export type PaymobFilters = {
  source?: string | undefined;
  mode?: string | undefined;
  currency?: string | undefined;
  method?: string | undefined;
  transactionId?: string | undefined;
  search?: string | undefined;
  status?: string | undefined;
  match?: string | undefined;
  from?: string | undefined;
  to?: string | undefined;
  cursor?: { date: string; key: string } | undefined;
};

const records = `WITH raw AS (
 SELECT id,order_number AS num,remote_status AS remote,payment_method_title AS title,
 currency AS iso,grand_total_minor AS total,CAST(ABS(CAST(refund_minor AS INTEGER)) AS TEXT) AS refund,
 paid_at AS paid,coalesce(paid_at,remote_created_at,created_at) AS stamp, ${reference} AS ref
 FROM orders WHERE account_id=? AND connection_id=? AND ${paymobOrders}
), woo AS (
 SELECT *,CASE WHEN ref NOT GLOB '*[^0-9]*' AND ref GLOB '[1-9]*' AND length(ref)<=19 THEN ref END AS tx,
 CASE WHEN refund<>'0' OR remote='refunded' THEN 'refunded'
  WHEN paid IS NOT NULL THEN 'paid' WHEN remote='failed' THEN 'failed'
  WHEN remote IN ('pending','on-hold') THEN 'pending' ELSE 'unknown' END AS state
 FROM raw
), refs AS (
 SELECT tx,count(*) AS copies FROM woo WHERE tx IS NOT NULL GROUP BY tx
), facts AS (
 SELECT * FROM plus_paymob WHERE account_id=? AND connection_id=?
), joined AS (
 SELECT 'w:'||w.id AS key,w.id AS orderId,w.num AS orderNumber,w.remote AS orderStatus,w.tx AS transactionId,
 w.total AS orderAmount,w.iso AS orderCurrency,w.refund AS orderRefund,
 coalesce(f.created_at,w.stamp) AS createdAt,coalesce(f.status,w.state) AS status,
 coalesce(w.title,f.method,'Paymob') AS method,coalesce(f.amount_minor,w.total) AS amountMinor,
 coalesce(f.currency,w.iso) AS currency,CASE WHEN f.transaction_id IS NULL THEN w.refund ELSE f.refund_minor END AS refundMinor,
 coalesce(f.source,'woo') AS source,f.verified_at AS verifiedAt,
 f.mode,f.settlement,f.settlement_minor AS settlementMinor,
 CASE WHEN r.copies>1 THEN 'duplicate' WHEN f.transaction_id IS NULL THEN 'unverified'
  WHEN w.iso<>f.currency THEN 'currency' WHEN w.total<>f.amount_minor THEN 'amount'
  WHEN f.status='unknown' OR w.state='unknown' THEN 'unverified'
  WHEN w.state<>f.status THEN 'status'
  WHEN f.refund_minor IS NOT NULL AND w.refund<>f.refund_minor THEN 'refund'
  WHEN f.status='refunded' AND f.refund_minor IS NULL THEN 'unverified' ELSE 'matched' END AS match
 FROM woo w LEFT JOIN refs r ON r.tx=w.tx LEFT JOIN facts f ON f.transaction_id=w.tx AND r.copies=1
 UNION ALL
 SELECT 'p:'||f.transaction_id,NULL,NULL,NULL,f.transaction_id,NULL,NULL,NULL,
 f.created_at,f.status,f.method,f.amount_minor,f.currency,f.refund_minor,f.source,f.verified_at,f.mode,f.settlement,f.settlement_minor,'unlinked'
 FROM facts f LEFT JOIN refs r ON f.transaction_id=r.tx WHERE r.copies IS NULL
), receipts AS (
 SELECT *, CASE WHEN mode='live' AND source='inquiry' THEN
   CASE WHEN status='paid' THEN amountMinor
        WHEN status='refunded' AND refundMinor IS NOT NULL THEN CAST(CAST(amountMinor AS INTEGER)-CAST(refundMinor AS INTEGER) AS TEXT) END
   END AS receivedMinor FROM joined
)`;

export class PaymobRepository {
  constructor(private readonly db: DatabaseSync) {}
  private scope(ctx: AccountContext, connectionId: string) {
    if (
      ctx.role !== 'owner' ||
      !ctx.actorId ||
      !this.db
        .prepare(
          `SELECT 1 FROM connections c
   JOIN account_memberships m ON c.account_id=m.account_id
   WHERE c.account_id=? AND c.id=? AND c.platform='woocommerce' AND c.status='active'
    AND m.user_id=? AND m.role='owner' AND m.status='active'`,
        )
        .get(ctx.accountId, connectionId, ctx.actorId)
    )
      throw new Error('PLUS_PERMISSION_DENIED');
    return [ctx.accountId, connectionId] as const;
  }
  latest(ctx: AccountContext, id: string) {
    const scope = this.scope(ctx, id);
    const woo = this.db
      .prepare(
        `SELECT max(paid_at) AS lastPaidAt FROM orders WHERE account_id=? AND connection_id=? AND ${paymobOrders}`,
      )
      .get(...scope);
    const verified = this.db
      .prepare(
        `SELECT max(verified_at) AS lastVerifiedAt,
    max(CASE WHEN status='paid' THEN created_at END) AS lastVerifiedPaidAt, coalesce(max(event_seq),0) AS seq
    FROM plus_paymob WHERE account_id=? AND connection_id=?`,
      )
      .get(...scope);
    return {
      lastPaidAt: woo?.lastPaidAt ?? null,
      lastVerifiedAt: verified?.lastVerifiedAt ?? null,
      lastVerifiedPaidAt: verified?.lastVerifiedPaidAt ?? null,
      seq: Number(verified?.seq ?? 0),
    };
  }
  observe(
    ctx: AccountContext,
    id: string,
    items: ReadonlyArray<{ seq: number; fact: PaymobFact }>,
    source: 'callback' | 'inquiry',
  ) {
    const scope = this.scope(ctx, id);
    const save = this.db
      .prepare(`INSERT INTO plus_paymob(account_id,connection_id,transaction_id,status,amount_minor,refund_minor,currency,method,created_at,verified_at,source,event_seq,mode,settlement,settlement_minor)
   VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(account_id,connection_id,transaction_id) DO UPDATE SET
   status=excluded.status,amount_minor=excluded.amount_minor,refund_minor=excluded.refund_minor,currency=excluded.currency,
   method=excluded.method,created_at=excluded.created_at,verified_at=excluded.verified_at,source=excluded.source,
   mode=excluded.mode,settlement=excluded.settlement,settlement_minor=excluded.settlement_minor,
   event_seq=max(event_seq,excluded.event_seq)
   WHERE excluded.verified_at>=verified_at AND (excluded.source='inquiry' OR (
    excluded.event_seq>event_seq AND (status NOT IN ('refunded','voided') OR excluded.status IN ('refunded','voided'))
    AND (status<>'paid' OR excluded.status IN ('paid','refunded','voided'))
    AND NOT (source='inquiry' AND mode IS NOT NULL AND status='paid' AND excluded.status='paid'
     AND excluded.amount_minor=amount_minor AND excluded.currency=currency)))`);
    const advance = this.db.prepare(
      `UPDATE plus_paymob SET event_seq=? WHERE account_id=? AND connection_id=? AND transaction_id=? AND event_seq<?`,
    );
    this.db.exec('SAVEPOINT paymob_observe');
    try {
      for (const { fact, seq } of items) {
        const result = save.run(
          ...scope,
          fact.transactionId,
          fact.status,
          fact.amountMinor,
          fact.refundMinor,
          fact.currency,
          fact.method,
          fact.createdAt,
          fact.verifiedAt,
          source,
          seq,
          source === 'inquiry' ? (fact.mode ?? null) : null,
          source === 'inquiry' ? (fact.settlement ?? null) : null,
          source === 'inquiry' ? (fact.settlementMinor ?? null) : null,
        );
        if (!result.changes) advance.run(seq, ...scope, fact.transactionId, seq);
      }
      if (items.length) this.audit(ctx, id, source, items.length);
      this.db.exec('RELEASE paymob_observe');
    } catch (error) {
      this.db.exec('ROLLBACK TO paymob_observe; RELEASE paymob_observe');
      throw error;
    }
  }
  audit(ctx: AccountContext, id: string, action: 'inquiry' | 'callback' | 'export', count: number) {
    this.scope(ctx, id);
    this.db
      .prepare(
        `INSERT INTO audit_events(id,account_id,actor_id,action,target_type,target_id,summary_json,correlation_id,created_at)
  VALUES(?,?,?,?,?,?,?,?,?)`,
      )
      .run(
        randomUUID(),
        ctx.accountId,
        ctx.actorId!,
        'plus.paymob.' + action,
        'connection',
        id,
        JSON.stringify({ count }),
        ctx.correlationId,
        new Date().toISOString(),
      );
  }
  list(ctx: AccountContext, id: string, filter: PaymobFilters, limit = 40) {
    const scope = this.scope(ctx, id);
    const args: string[] = [...scope, ...scope];
    const clauses = ['1'];
    if (filter.source) {
      clauses.push('source=?');
      args.push(filter.source);
    }
    if (filter.mode) {
      if (filter.mode === 'unknown') clauses.push('mode IS NULL');
      else {
        clauses.push('mode=?');
        args.push(filter.mode);
      }
    }
    if (filter.currency) {
      clauses.push('currency=?');
      args.push(filter.currency);
    }
    if (filter.method) {
      clauses.push('instr(lower(method),lower(?))>0');
      args.push(filter.method);
    }
    if (filter.transactionId) {
      clauses.push('transactionId=?');
      args.push(filter.transactionId);
    }
    if (filter.search) {
      clauses.push('(instr(lower(orderNumber),lower(?))>0 OR instr(transactionId,?)>0)');
      args.push(filter.search, filter.search);
    }
    if (filter.status) {
      clauses.push('status=?');
      args.push(filter.status);
    }
    if (filter.from) {
      clauses.push('createdAt>=?');
      args.push(filter.from);
    }
    if (filter.to) {
      clauses.push('substr(createdAt,1,10)<=?');
      args.push(filter.to);
    }
    if (filter.match === 'issues') clauses.push("match NOT IN ('matched','unverified')");
    else if (filter.match) {
      clauses.push('match=?');
      args.push(filter.match);
    }
    const where = clauses.join(' AND ');
    const totals = this.db
      .prepare(
        records +
          ` SELECT currency,count(*) AS total,
     sum(CASE WHEN status='paid' THEN 1 ELSE 0 END) AS successful,
     sum(CASE WHEN status='failed' THEN 1 ELSE 0 END) AS failed,
     sum(CASE WHEN status='pending' THEN 1 ELSE 0 END) AS pending,
     sum(CASE WHEN status='refunded' THEN 1 ELSE 0 END) AS refunded,
     sum(CASE WHEN source='woo' THEN 1 ELSE 0 END) AS wooOnly,
     sum(CASE WHEN match NOT IN ('matched','unverified') THEN 1 ELSE 0 END) AS issues,
     cast(sum(CASE WHEN status IN ('paid','refunded') AND match<>'duplicate' THEN CAST(amountMinor AS INTEGER) ELSE 0 END) AS TEXT) AS paid,
     cast(sum(CASE WHEN match<>'duplicate' THEN CAST(coalesce(refundMinor,'0') AS INTEGER) ELSE 0 END) AS TEXT) AS refunds,
     sum(CASE WHEN status='refunded' AND refundMinor IS NULL THEN 1 ELSE 0 END) AS unknownRefunds,
     count(receivedMinor) AS confirmedCount,
     CAST(sum(CAST(receivedMinor AS INTEGER)) AS TEXT) AS received,
     sum(CASE WHEN mode='live' AND status='refunded' AND refundMinor IS NULL THEN 1 ELSE 0 END) AS unknownLiveRefunds,
     sum(CASE WHEN source<>'woo' AND mode IS NULL AND status IN ('paid','refunded') THEN 1 ELSE 0 END) AS unknownModeCount,
     sum(CASE WHEN mode='test' THEN 1 ELSE 0 END) AS testCount,
     sum(CASE WHEN settlement='settled' THEN 1 ELSE 0 END) AS settledCount,
     CAST(sum(CAST(settlementMinor AS INTEGER)) AS TEXT) AS settled,
     sum(CASE WHEN settlement='settled' AND settlementMinor IS NULL THEN 1 ELSE 0 END) AS unknownSettlements
    FROM receipts WHERE ${where} GROUP BY currency ORDER BY currency`,
      )
      .all(...args);
    if (filter.cursor) {
      clauses.push('(createdAt,key)<(?,?)');
      args.push(filter.cursor.date, filter.cursor.key);
    }
    const rows = this.db
      .prepare(
        records +
          ` SELECT * FROM receipts WHERE ${clauses.join(' AND ')}
      ORDER BY createdAt DESC,key DESC LIMIT ?`,
      )
      .all(...args, limit + 1) as PaymobRow[];
    const last = rows[limit - 1];
    return {
      totals,
      items: rows.slice(0, limit),
      cursor:
        rows.length > limit && last
          ? Buffer.from(JSON.stringify({ date: last.createdAt, key: last.key })).toString(
              'base64url',
            )
          : null,
    };
  }
}
