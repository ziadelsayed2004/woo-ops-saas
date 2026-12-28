import { createHash, randomUUID } from 'node:crypto';
import { PLUS_PAYMOB_SCHEMA } from './plus-paymob.js';
import type { PlusResource } from '@woo-ops/contracts';
import type { AccountContext, SqliteStore } from './index.js';

export const plusMigration = {
  version: 34,
  name: 'woo-plus-operations',
  sql: `
${PLUS_PAYMOB_SCHEMA}
CREATE TABLE plus_operations(
 account_id TEXT NOT NULL REFERENCES accounts(id), connection_id TEXT NOT NULL REFERENCES connections(id),
 operation_id TEXT NOT NULL, actor_id TEXT NOT NULL, actor TEXT NOT NULL, resource TEXT NOT NULL,
 request_hash TEXT NOT NULL, request_data TEXT, job_id TEXT NOT NULL, result_id INTEGER,
 status TEXT NOT NULL CHECK(status IN ('pending','succeeded','failed')),summary TEXT NOT NULL,
 changes TEXT NOT NULL DEFAULT '[]',error TEXT, retryable INTEGER NOT NULL DEFAULT 0,created_at TEXT NOT NULL,updated_at TEXT NOT NULL,
 PRIMARY KEY(account_id,operation_id)
);
CREATE INDEX plus_history ON plus_operations(account_id,connection_id,created_at DESC, operation_id DESC);
CREATE INDEX plus_job ON plus_operations(account_id,job_id);
`,
};

export const plusSetupMigration = {
  version: 35,
  name: 'woo-plus-pairing',
  sql: `
ALTER TABLE connections ADD COLUMN encrypted_plus_token TEXT;
CREATE UNIQUE INDEX plus_paired_store ON connections(account_id) WHERE encrypted_plus_token IS NOT NULL;
`,
};

// Legacy mirrors may lack a status. Never offer unpublished books (or their variations)
// in the public catalog or the local manual order import.
export const publicCatalogFilter = `(kind NOT IN ('product','variation') OR
 (COALESCE(json_extract(source_json,'$.status'),json_extract(source_json,'$.source.status'),'publish') IN ('publish','unknown')
 AND (kind <> 'variation' OR NOT EXISTS (
 SELECT 1 FROM catalog_items AS parent WHERE parent.account_id=catalog_items.account_id AND parent.connection_id=catalog_items.connection_id AND parent.kind='product'
 AND parent.external_id=catalog_items.parent_external_id AND (parent.remote_deleted_at IS NOT NULL OR
 COALESCE(json_extract(parent.source_json,'$.status'),json_extract(parent.source_json,'$.source.status'),'publish') NOT IN ('publish','unknown'))))))`;

type Row = {
  account_id: string;
  connection_id: string;
  operation_id: string;
  actor_id: string;
  actor: string;
  resource: PlusResource;
  request_hash: string;
  request_data: string | null;
  job_id: string;
  result_id: number | null;
  status: 'pending' | 'succeeded' | 'failed';
  summary: string;
  changes: string;
  error: string | null;
  retryable: number;
  created_at: string;
  job_status?: string;
};
type Change = { field: string; before: string; after: string };
const view = (row: Row, actorId: AccountContext['actorId']) => {
  const interrupted = row.status === 'pending' && row.job_status === 'dead-lettered';
  return {
    operationId: row.operation_id,
    resource: row.resource,
    id: row.result_id,
    actor: row.actor,
    createdAt: row.created_at,
    status: interrupted ? 'failed' : row.status,
    summary: row.summary,
    changes: JSON.parse(row.changes) as Change[],
    error: interrupted ? 'PLUS_INTERRUPTED' : row.error,
    retryable: row.actor_id === actorId && (interrupted || !!row.retryable),
  };
};
const query = `SELECT o.*,j.status AS job_status FROM plus_operations o LEFT JOIN jobs j ON o.job_id=j.id AND o.account_id=j.account_id WHERE o.account_id=? AND o.connection_id=?`;
export class PlusRepository {
  constructor(private readonly store: SqliteStore) {}
  private get db() {
    return this.store.db;
  }
  owner(ctx: AccountContext) {
    const member = this.db
      .prepare(
        `SELECT coalesce(nullif(m.display_name,''),u.email) AS actor FROM account_memberships m JOIN users u ON u.id=m.user_id WHERE m.account_id=? AND m.user_id=? AND m.role='owner' AND m.status='active'`,
      )
      .get(ctx.accountId, ctx.actorId);
    if (!member || ctx.role !== 'owner' || !ctx.actorId) throw Error('PLUS_PERMISSION_DENIED');
    return String(member.actor);
  }
  // Only a default browse page can be reconstructed reliably. In particular, the
  // local mirror has no author/brand mapping and does not index variation SKUs here.
  productSnapshot(ctx: AccountContext, connectionId: string, page: number, perPage: number) {
    this.owner(ctx);
    const where = `account_id = ? AND connection_id = ? AND kind = 'product'
      AND remote_deleted_at IS NULL AND external_id NOT GLOB '*[^0-9]*'
      AND CAST(external_id AS INTEGER) BETWEEN 1 AND 9007199254740991 AND json_valid(source_json)`;
    const args = [ctx.accountId, connectionId];
    const rows = this.db
      .prepare(
        `SELECT external_id,name,sku,source_json FROM catalog_items
      WHERE ${where} ORDER BY CAST(external_id AS INTEGER) DESC LIMIT ? OFFSET ?`,
      )
      .all(...args, perPage, (page - 1) * perPage);
    if (!rows.length) return null;
    const total = Number(
      this.db.prepare(`SELECT COUNT(*) AS n FROM catalog_items WHERE ${where}`).get(...args)?.n,
    );
    const items = rows.map((row) => {
      const data = JSON.parse(String(row.source_json));
      const source = data.source ?? data;
      return {
        id: Number(row.external_id),
        name: row.name,
        sku: row.sku ?? '',
        type: data.type ?? '',
        status: data.status ?? '',
        regularPrice: String(source.regular_price || source.price || ''),
        salePrice: String(source.sale_price ?? ''),
        manageStock: source.manage_stock === true,
        stockStatus: source.stock_status ?? '',
        stockQuantity: source.stock_quantity ?? null,
        categories: data.categories ?? [],
        authors: [],
        brands: [],
        images: [],
      };
    });
    return { items, total, page, pages: Math.ceil(total / perPage) };
  }
  // Only the owner setup flow reads this envelope. Connection summaries never include it.
  savedPairing(ctx: AccountContext) {
    this.owner(ctx);
    const row = this.db
      .prepare(
        "SELECT id, encrypted_plus_token FROM connections WHERE account_id=? AND platform='woocommerce' AND encrypted_plus_token IS NOT NULL",
      )
      .get(ctx.accountId);
    return row
      ? { connectionId: String(row.id), envelope: String(row.encrypted_plus_token) }
      : undefined;
  }

  savePairing(ctx: AccountContext, connectionId: string, envelope: string, previous?: string) {
    this.db.transaction(() => {
      if (this.savedPairing(ctx)?.envelope !== previous) throw Error('PLUS_CONFLICT');
      const now = new Date().toISOString();
      this.db
        .prepare(
          'UPDATE connections SET encrypted_plus_token=NULL WHERE account_id=? AND encrypted_plus_token IS NOT NULL',
        )
        .run(ctx.accountId);
      const result = this.db
        .prepare(
          "UPDATE connections SET encrypted_plus_token=?, updated_at=? WHERE id=? AND account_id=? AND platform='woocommerce' AND status IN ('active','connected')",
        )
        .run(envelope, now, connectionId, ctx.accountId);
      if (result.changes !== 1) throw Error('PLUS_STORE_MISMATCH');
      this.db
        .prepare(
          "INSERT INTO audit_events(id,account_id,actor_id,action,target_type,target_id,summary_json,correlation_id,created_at) VALUES (?,?,?,'woo-plus.paired','connection',?,'{}',?,?)",
        )
        .run(randomUUID(), ctx.accountId, ctx.actorId, connectionId, ctx.correlationId, now);
    })();
  }

  isActive(ctx: AccountContext, binding: string) {
    return !!this.db
      .prepare(
        'SELECT 1 FROM sessions WHERE account_id=? AND user_id=? AND token_hash=? AND revoked_at IS NULL AND expires_at>?',
      )
      .get(ctx.accountId, ctx.actorId, Buffer.from(binding, 'hex'), new Date().toISOString());
  }
  private row(ctx: AccountContext, connection: string, op: string) {
    this.owner(ctx);
    return this.db.prepare(query + ' AND o.operation_id=?').get(ctx.accountId, connection, op) as
      Row | undefined;
  }
  get(ctx: AccountContext, connection: string, op: string) {
    const row = this.row(ctx, connection, op);
    if (!row) throw Error('PLUS_NOT_FOUND');
    return view(row, ctx.actorId);
  }
  list(ctx: AccountContext, connection: string, page: number, perPage: number) {
    this.owner(ctx);
    const total = Number(
      this.db
        .prepare('SELECT COUNT(*) AS n FROM plus_operations WHERE account_id=? AND connection_id=?')
        .get(ctx.accountId, connection)?.n,
    );
    const rows = this.db
      .prepare(
        query.replace(
          'o.*',
          'o.operation_id,o.resource,o.result_id,o.actor_id,o.actor,o.created_at,o.status,o.summary,o.changes,o.error,o.retryable',
        ) + ' ORDER BY o.created_at DESC,o.operation_id DESC LIMIT ? OFFSET ?',
      )
      .all(ctx.accountId, connection, perPage, (page - 1) * perPage) as Row[];
    return {
      items: rows.map((row) => view(row, ctx.actorId)),
      total,
      page,
      pages: Math.ceil(total / perPage),
    };
  }
  queue(
    ctx: AccountContext,
    connection: string,
    op: string,
    grantId: string,
    command?: { resource: PlusResource; data: Record<string, unknown> },
  ) {
    const actor = this.owner(ctx);
    return this.db.transaction(() => {
      const row = this.row(ctx, connection, op);
      const now = new Date().toISOString();
      const jobId = randomUUID();
      if (command) {
        const { resource, data } = command;
        const json = JSON.stringify(data);
        const hash = createHash('sha256')
          .update(resource + json)
          .digest('hex');
        if (row) {
          if (row.request_hash !== hash) throw Error('PLUS_CONFLICT');
          return view(row, ctx.actorId);
        }
        const summary = String(data.name || data.filename || data.alt || resource).slice(0, 200);
        const inserted = this.db
          .prepare(
            `INSERT INTO plus_operations(account_id,connection_id,operation_id,actor_id,actor,resource,request_hash,request_data,job_id,status,summary,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,'pending',?,?,?) ON CONFLICT(account_id,operation_id) DO NOTHING`,
          )
          .run(
            ctx.accountId,
            connection,
            op,
            ctx.actorId,
            actor,
            resource,
            hash,
            json,
            jobId,
            summary,
            now,
            now,
          );
        if (!inserted.changes) throw Error('PLUS_CONFLICT');
      } else {
        if (!row || !view(row, ctx.actorId).retryable || !row.request_data)
          throw Error('PLUS_CONFLICT');
        this.db
          .prepare(
            `UPDATE plus_operations SET job_id=?,status='pending',retryable=0,error=NULL,updated_at=? WHERE account_id=? AND connection_id=? AND operation_id=?`,
          )
          .run(jobId, now, ctx.accountId, connection, op);
      }
      this.store.enqueueJob(ctx, {
        id: jobId,
        type: 'woo-plus.save',
        idempotencyKey: op + ':' + (row?.job_id ?? 'create'),
        payload: { operationId: op, connectionId: connection, grantId },
        maxAttempts: 3,
      });
      return this.get(ctx, connection, op);
    })();
  }
  work(accountId: string, connection: string, jobId: string, op: string) {
    const row = this.db
      .prepare(
        `SELECT actor_id,request_data,resource,result_id,changes FROM plus_operations WHERE account_id=? AND connection_id=? AND operation_id=? AND job_id=? AND status='pending'`,
      )
      .get(accountId, connection, op, jobId) as Row | undefined;
    if (!row?.request_data) return null;
    return {
      actorId: row.actor_id,
      data: JSON.parse(row.request_data) as unknown,
      resource: row.resource,
      id: row.result_id,
      inspected: row.changes !== '[]',
    };
  }
  recordChanges(ctx: AccountContext, jobId: string, changes: Change[]) {
    this.db
      .prepare('UPDATE plus_operations SET changes=? WHERE account_id=? AND job_id=?')
      .run(JSON.stringify(changes), ctx.accountId, jobId);
  }
  recordReceipt(ctx: AccountContext, jobId: string, id: number) {
    this.db
      .prepare('UPDATE plus_operations SET result_id=? WHERE account_id=? AND job_id=?')
      .run(id, ctx.accountId, jobId);
  }
  finish(ctx: AccountContext, jobId: string, op: string, error: string | null, retryable: boolean) {
    const now = new Date().toISOString();
    const status = error ? 'failed' : 'succeeded';
    this.db.transaction(() => {
      const saved = this.db
        .prepare(
          `UPDATE plus_operations SET status=?,error=?,retryable=?,updated_at=?,request_data=CASE WHEN ? THEN request_data ELSE NULL END WHERE account_id=? AND operation_id=? AND job_id=? AND status='pending'`,
        )
        .run(status, error, Number(retryable), now, Number(retryable), ctx.accountId, op, jobId);
      if (saved.changes)
        this.db
          .prepare(
            `INSERT INTO audit_events(id,account_id,actor_id,action,target_type,target_id,summary_json,correlation_id,created_at) VALUES (?,?,?,?,?,?,?,?,?)`,
          )
          .run(
            randomUUID(),
            ctx.accountId,
            ctx.actorId,
            'woo-plus.' + status,
            'plus-operation',
            op,
            JSON.stringify({ jobId, error }),
            ctx.correlationId,
            now,
          );
    })();
  }
}
