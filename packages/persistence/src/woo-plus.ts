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

// Older product snapshots can still reference a removed category. Preserve the
// source JSON and filter only known deletions from this account and store.
const assignedCategories = `CASE WHEN catalog_items.kind = 'variation' THEN
    (SELECT CASE WHEN json_valid(parent.source_json)
       THEN json_extract(parent.source_json, '$.categories') END FROM catalog_items AS parent
     WHERE parent.account_id = catalog_items.account_id
       AND parent.connection_id = catalog_items.connection_id
       AND parent.kind = 'product' AND parent.external_id = catalog_items.parent_external_id
       AND parent.remote_deleted_at IS NULL LIMIT 1)
    WHEN json_valid(catalog_items.source_json)
      THEN json_extract(catalog_items.source_json, '$.categories') END`;
export const effectiveCategories = `(SELECT json_group_array(json(assignment.value))
  FROM json_each(${assignedCategories}) AS assignment
  WHERE assignment.type='object' AND NOT EXISTS (
    SELECT 1 FROM catalog_items AS removed
    WHERE removed.account_id=catalog_items.account_id AND removed.connection_id=catalog_items.connection_id
    AND removed.kind='category' AND removed.external_id=CAST(json_extract(assignment.value,'$.id') AS TEXT)
    AND removed.remote_deleted_at IS NOT NULL))`;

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
// Keep the target and intent after request_data is scrubbed, including for failed deletes.
type Deletion = { action: 'delete'; pluginVersion?: string; targetId: number; changes: Change[] };
function readChanges(json: string) {
  const stored = JSON.parse(json) as Change[] | Deletion;
  return Array.isArray(stored) ? { changes: stored } : stored;
}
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
    ...readChanges(row.changes),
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
        `SELECT external_id,name,sku,source_json,${effectiveCategories} AS categories FROM catalog_items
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
        categories: JSON.parse(String(row.categories)),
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
        const deletion: Deletion | undefined =
          data.action === 'delete' && typeof data.id === 'number'
            ? { action: 'delete', targetId: data.id, changes: [] }
            : undefined;
        const summary = deletion
          ? '#' + deletion.targetId
          : String(data.name || data.filename || data.alt || resource).slice(0, 200);
        const inserted = this.db
          .prepare(
            `INSERT INTO plus_operations(account_id,connection_id,operation_id,actor_id,actor,resource,request_hash,request_data,job_id,status,summary,changes,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,'pending',?,?,?,?) ON CONFLICT(account_id,operation_id) DO NOTHING`,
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
            JSON.stringify(deletion ?? []),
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
      inspected: readChanges(row.changes).changes.length > 0,
    };
  }
  recordDeleteTarget(ctx: AccountContext, jobId: string, targetId: number, name: string) {
    const deletion: Deletion = {
      action: 'delete',
      targetId,
      changes: [{ field: 'name', before: name.slice(0, 200), after: '' }],
    };
    this.db
      .prepare(
        "UPDATE plus_operations SET changes=?,summary=? WHERE account_id=? AND job_id=? AND status='pending'",
      )
      .run(
        JSON.stringify(deletion),
        ('#' + targetId + ' ' + name).trim().slice(0, 200),
        ctx.accountId,
        jobId,
      );
  }
  recordChanges(ctx: AccountContext, jobId: string, changes: Change[]) {
    this.db
      .prepare('UPDATE plus_operations SET changes=? WHERE account_id=? AND job_id=?')
      .run(JSON.stringify(changes), ctx.accountId, jobId);
  }
  recordReceipt(ctx: AccountContext, jobId: string, id: number) {
    this.db.transaction(() => {
      const saved = this.db
        .prepare(
          `UPDATE plus_operations SET result_id=? WHERE account_id=? AND job_id=? AND status='pending' AND result_id IS NULL
           RETURNING resource,connection_id,json_extract(changes,'$.action') AS action`,
        )
        .get(id, ctx.accountId, jobId);
      if (!saved || saved.action !== 'delete') return;
      const { resource, connection_id: connection } = saved;
      if (resource !== 'products' && resource !== 'categories') return;
      // A receipt is authoritative even if the grant expires during delivery. Apply
      // the local change once, in the same transaction, without fetching a deleted item.
      const now = new Date().toISOString();
      const kind = resource === 'products' ? 'product' : 'category';
      const removed = this.db
        .prepare(
          `UPDATE catalog_items SET remote_deleted_at=?,updated_at=?
           WHERE account_id=? AND connection_id=? AND remote_deleted_at IS NULL
           AND ((kind=? AND external_id=?) OR (?='product' AND kind='variation' AND parent_external_id=?))`,
        )
        .run(now, now, ctx.accountId, connection, kind, String(id), kind, String(id));
      // The owner can delete an item before its first sync page arrives. Leave a
      // tombstone in that case too, so the in-flight page cannot reintroduce it.
      const identity =
        kind === 'product' ? 'product:' + id + ':variation:base' : 'categories:' + id;
      const receipt = JSON.stringify({ id, deleted: true });
      this.db
        .prepare(
          `INSERT INTO catalog_items (id,account_id,connection_id,kind,external_id,name,source_json,source_hash,remote_deleted_at,created_at,updated_at)
           VALUES (?,?,?,?,?,'',?,?,?,?,?)
           ON CONFLICT(account_id,connection_id,kind,external_id) DO UPDATE SET
             remote_deleted_at=excluded.remote_deleted_at,updated_at=excluded.updated_at`,
        )
        .run(
          ctx.accountId + ':' + connection + ':' + identity,
          ctx.accountId,
          connection,
          kind,
          String(id),
          receipt,
          createHash('sha256').update(receipt).digest('hex'),
          now,
          now,
          now,
        );
      if (removed.changes)
        this.db
          .prepare(
            'UPDATE connections SET catalog_deleted_count=catalog_deleted_count+? WHERE account_id=? AND id=?',
          )
          .run(removed.changes, ctx.accountId, connection);
    })();
  }
  finish(
    ctx: AccountContext,
    jobId: string,
    op: string,
    error: string | null,
    retryable: boolean,
    pluginVersion: string | null = null,
  ) {
    const now = new Date().toISOString();
    const status = error ? 'failed' : 'succeeded';
    this.db.transaction(() => {
      const saved = this.db
        .prepare(
          `UPDATE plus_operations SET status=?,error=?,retryable=?,updated_at=?,
            changes=CASE WHEN ? IS NOT NULL AND json_extract(changes,'$.action')='delete' THEN json_set(changes,'$.pluginVersion',?) ELSE changes END,
            request_data=CASE WHEN ? THEN request_data ELSE NULL END WHERE account_id=? AND operation_id=? AND job_id=? AND status='pending'
          RETURNING resource,connection_id,json_extract(changes,'$.action') AS action,json_extract(changes,'$.targetId') AS targetId`,
        )
        .get(
          status,
          error,
          Number(retryable),
          now,
          pluginVersion,
          pluginVersion,
          Number(retryable),
          ctx.accountId,
          op,
          jobId,
        );
      if (saved)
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
            JSON.stringify({
              jobId,
              error,
              ...(saved.action === 'delete'
                ? {
                    action: 'delete',
                    resource: saved.resource,
                    targetId: saved.targetId,
                    connectionId: saved.connection_id,
                  }
                : {}),
            }),
            ctx.correlationId,
            now,
          );
    })();
  }
}
