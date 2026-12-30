import { createHash, randomUUID } from 'node:crypto';
import {
  crmExportSchema,
  crmMessage,
  crmPhone,
  type CrmCustomer,
  type CrmExportInput,
} from '@woo-ops/contracts';
import { hasAdminPermission, validateAdminPermissions } from '@woo-ops/domain';
import type { AccountContext, SqliteStore } from './index.js';
import { CrmRepository } from './crm.js';
import { readCrm, crmExcludedPhones } from './crm-read.js';

export const crmExportSql = `
  CREATE TABLE IF NOT EXISTS crm_exports (
    id TEXT PRIMARY KEY, account_id TEXT NOT NULL REFERENCES accounts(id),
    actor_id TEXT NOT NULL REFERENCES users(id), job_id TEXT NOT NULL UNIQUE,
    request_id TEXT NOT NULL, request_hash TEXT NOT NULL, request_json TEXT,
    format TEXT NOT NULL CHECK(format IN ('xlsx','csv')),
    locale TEXT NOT NULL CHECK(locale IN ('ar','en')), filename TEXT NOT NULL,
    created_at TEXT NOT NULL, snapshot_at TEXT, row_count INTEGER NOT NULL DEFAULT 0,
    file_path TEXT, checksum TEXT, completed_at TEXT, deleted_at TEXT,
    UNIQUE(account_id, actor_id, request_id), UNIQUE(account_id,id)
  );
  CREATE INDEX IF NOT EXISTS crm_exports_history ON crm_exports(account_id, actor_id, created_at DESC,id DESC)
    WHERE deleted_at IS NULL;
  CREATE TABLE IF NOT EXISTS crm_export_rows (
    account_id TEXT NOT NULL, export_id TEXT NOT NULL, position INTEGER NOT NULL,
    customer_key TEXT NOT NULL, phone_hash TEXT, data_json TEXT,
    PRIMARY KEY (account_id, export_id, position),
    FOREIGN KEY (account_id, export_id) REFERENCES crm_exports(account_id, id)
  );
`;

type JobRef = { accountId: string; id: string };
type RecordRow = {
  id: string;
  actor_id: string;
  format: CrmExportInput['format'];
  locale: CrmExportInput['locale'];
  filename: string;
  status: 'queued' | 'running' | 'completed' | 'failed';
  row_count: number;
  created_at: string;
  file_path: string | null;
  checksum: string | null;
};
type WorkerRow = Omit<RecordRow, 'status'> & {
  completed_at: string | null;
  snapshot_at: string | null;
  request_json: string | null;
};

const visible = `SELECT e.id,e.actor_id,e.format,e.locale,e.filename,e.row_count,e.created_at,e.file_path,e.checksum,
  CASE WHEN e.completed_at IS NOT NULL THEN 'completed'
       WHEN j.status IN ('queued','running') THEN j.status ELSE 'failed' END AS status
  FROM crm_exports e LEFT JOIN jobs j ON j.account_id=e.account_id AND j.id=e.job_id
  WHERE e.account_id=? AND e.actor_id=? AND e.deleted_at IS NULL`;
const summary = (r: RecordRow) => ({
  id: r.id,
  filename: r.filename,
  format: r.format,
  status: r.status,
  rowCount: r.row_count,
  createdAt: r.created_at,
});
const hash = (value: string) => createHash('sha256').update(value).digest('hex');
const toRow = (customer: CrmCustomer, input: CrmExportInput, assignee: string) => {
  const message = crmMessage(input.template, customer, input.book);
  const phone = crmPhone(customer.phone);
  const contact = { name: customer.name, phone, message };
  if (input.format === 'csv') return contact;
  return { ...contact, customer, assignee };
};
type SnapshotRow = {
  name: string;
  phone: string;
  message: string;
  customer?: CrmCustomer;
  assignee?: string;
};

export class CrmExports {
  constructor(private readonly store: SqliteStore) {}

  private actor(ctx: AccountContext) {
    const member = this.store.db
      .prepare(
        "SELECT role,permissions_json FROM account_memberships WHERE account_id=? AND user_id=? AND status='active'",
      )
      .get(ctx.accountId, ctx.actorId);
    if (
      !ctx.actorId ||
      !ctx.correlationId ||
      !member ||
      member.role === 'viewer' ||
      ctx.role === 'viewer'
    )
      throw new Error('CRM_EXPORT_FORBIDDEN');
    const user = {
      role: String(member.role),
      permissions:
        member.permissions_json === null
          ? null
          : validateAdminPermissions(JSON.parse(String(member.permissions_json))),
    };
    if (!hasAdminPermission(user, 'customers:read') || !hasAdminPermission(user, 'exports:write'))
      throw new Error('CRM_EXPORT_FORBIDDEN');
    return ctx.actorId;
  }

  private audit(ctx: AccountContext, action: string, id: string) {
    this.store.db
      .prepare(
        "INSERT INTO audit_events(id,account_id,actor_id,action,target_type,target_id,summary_json,correlation_id,created_at) VALUES (?,?,?,?,'crm_export',?,'{}',?,?)",
      )
      .run(
        randomUUID(),
        ctx.accountId,
        ctx.actorId,
        action,
        id,
        ctx.correlationId,
        new Date().toISOString(),
      );
  }

  create(ctx: AccountContext, input: CrmExportInput) {
    const json = JSON.stringify(crmExportSchema.parse(input));
    const fingerprint = hash(json);
    const db = this.store.db;
    return db.transaction(() => {
      const actor = this.actor(ctx);
      const previous = db
        .prepare(
          'SELECT id,request_hash FROM crm_exports WHERE account_id=? AND actor_id=? AND request_id=?',
        )
        .get(ctx.accountId, actor, input.requestId);
      if (previous) {
        if (fingerprint !== previous.request_hash) throw new Error('CRM_EXPORT_CONFLICT');
        return this.get(ctx, String(previous.id));
      }
      const busy = db
        .prepare(
          `SELECT COUNT(*) AS n FROM crm_exports e JOIN jobs j
        ON j.account_id=e.account_id AND j.id=e.job_id WHERE e.account_id=? AND e.actor_id=?
        AND e.completed_at IS NULL AND j.status IN ('queued','running')`,
        )
        .get(ctx.accountId, actor);
      if (Number(busy?.n) >= 2) throw new Error('CRM_EXPORT_BUSY');
      const id = randomUUID(),
        jobId = randomUUID(),
        now = new Date().toISOString();
      const filename = `crm-customers-${now.slice(0, 10)}-${id.slice(0, 8)}.${input.format}`;
      db.prepare(
        `INSERT INTO crm_exports
        (id,account_id,actor_id,job_id,request_id,request_hash,request_json,format,locale,filename,created_at)
        VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
      ).run(
        id,
        ctx.accountId,
        actor,
        jobId,
        input.requestId,
        fingerprint,
        json,
        input.format,
        input.locale,
        filename,
        now,
      );
      this.store.enqueueJob(ctx, {
        id: jobId,
        type: 'export.generate',
        idempotencyKey: `crm:${id}`,
        payload: { crmExportId: id },
        maxAttempts: 3,
      });
      this.audit(ctx, 'crm-export.created', id);
      return this.get(ctx, id);
    })();
  }

  private owned(ctx: AccountContext, id: string) {
    const row = this.store.db
      .prepare(visible + ' AND e.id=?')
      .get(ctx.accountId, this.actor(ctx), id) as RecordRow | undefined;
    if (!row) throw new Error('CRM_EXPORT_NOT_FOUND');
    return row;
  }

  get(ctx: AccountContext, id: string) {
    return summary(this.owned(ctx, id));
  }

  list(ctx: AccountContext, cursor?: string) {
    const actor = this.actor(ctx);
    const last = cursor ? this.owned(ctx, cursor) : null;
    const page = this.store.db
      .prepare(
        visible +
          (last ? ' AND (e.created_at,e.id)<(?,?)' : '') +
          ' ORDER BY e.created_at DESC,e.id DESC LIMIT 21',
      )
      .all(ctx.accountId, actor, ...(last ? [last.created_at, last.id] : [])) as RecordRow[];
    const items = page.slice(0, 20).map(summary);
    return { items, nextCursor: page.length > items.length ? items.at(-1)!.id : null };
  }

  private checkConsent(accountId: string, id: string) {
    const excluded = crmExcludedPhones(this.store.db, accountId);
    const blocked = this.store.db
      .prepare(
        `SELECT 1 FROM crm_export_rows r
      LEFT JOIN crm_profiles p ON p.account_id=r.account_id AND p.customer_key=r.customer_key
      WHERE r.account_id=? AND r.export_id=? AND (json_extract(p.data_json,'$.optedOut')=1 OR
        r.phone_hash IN (SELECT value FROM json_each(?))) LIMIT 1`,
      )
      .get(accountId, id, JSON.stringify([...excluded]));
    if (blocked) throw new Error('CRM_EXPORT_OPTED_OUT');
  }

  download(ctx: AccountContext, id: string) {
    return this.store.db.transaction(() => {
      const row = this.owned(ctx, id);
      if (row.status !== 'completed' || !row.file_path || !row.checksum)
        throw new Error('CRM_EXPORT_NOT_READY');
      // Never hand off a historical file after a recipient opts out. Regenerate with current consent.
      this.checkConsent(ctx.accountId, id);
      this.audit(ctx, 'crm-export.downloaded', id);
      return {
        filename: row.filename,
        format: row.format,
        filePath: row.file_path,
        checksum: row.checksum,
      };
    })();
  }

  remove(ctx: AccountContext, id: string) {
    const db = this.store.db;
    return db.transaction(() => {
      const row = this.owned(ctx, id);
      if (row.status === 'queued' || row.status === 'running') throw new Error('CRM_EXPORT_BUSY');
      db.prepare('DELETE FROM crm_export_rows WHERE account_id=? AND export_id=?').run(
        ctx.accountId,
        id,
      );
      db.prepare(
        `UPDATE crm_exports SET deleted_at=?,request_json=NULL,file_path=NULL,checksum=NULL
        WHERE account_id=? AND actor_id=? AND id=?`,
      ).run(new Date().toISOString(), ctx.accountId, ctx.actorId, id);
      this.audit(ctx, 'crm-export.deleted', id);
      return { filePath: row.file_path, checksum: row.checksum };
    })();
  }

  private workerRecord(job: JobRef, id: string) {
    const row = this.store.db
      .prepare(
        'SELECT * FROM crm_exports WHERE account_id=? AND id=? AND job_id=? AND deleted_at IS NULL',
      )
      .get(job.accountId, id, job.id) as WorkerRow | undefined;
    if (!row) throw new Error('CRM_EXPORT_NOT_FOUND');
    this.actor({ accountId: job.accountId, actorId: row.actor_id, correlationId: job.id });
    return row;
  }

  // Retrying the job reuses the exact same customers, order totals and personalized messages.
  snapshot(job: JobRef, id: string) {
    const db = this.store.db;
    return db.transaction(() => {
      const record = this.workerRecord(job, id);
      if (record.snapshot_at) return record;
      const input = crmExportSchema.parse(JSON.parse(String(record.request_json)));
      const keys = input.keys ? new Set(input.keys) : null;
      const now = new Date().toISOString();
      const settings = new CrmRepository(db).settings(job.accountId);
      const { items } = readCrm(db, job.accountId, settings, input.filter, now);
      const names = new Map(
        db
          .prepare(
            `SELECT m.user_id, coalesce(nullif(m.display_name,''),u.email) AS name
        FROM account_memberships m JOIN users u ON u.id=m.user_id WHERE m.account_id=?`,
          )
          .all(job.accountId)
          .map((row) => [String(row.user_id), String(row.name)]),
      );
      const insert =
        db.prepare(`INSERT INTO crm_export_rows(account_id,export_id,position,customer_key,phone_hash,data_json)
        VALUES (?,?,?,?,?,?)`);
      let count = 0;
      const sent = new Set<string>();
      for (const customer of items) {
        if (customer.profile.optedOut || (keys && !keys.has(customer.key))) continue;
        const row = toRow(customer, input, names.get(customer.profile.assigneeId ?? '') ?? '');
        if (input.format === 'csv') {
          if (!row.phone || sent.has(row.phone)) continue;
          sent.add(row.phone);
        }
        insert.run(
          job.accountId,
          id,
          ++count,
          customer.key,
          row.phone ? hash(row.phone) : null,
          JSON.stringify(row),
        );
        if (count === input.count) break;
      }
      db.prepare(
        'UPDATE crm_exports SET snapshot_at=?,row_count=?,request_json=NULL WHERE account_id=? AND id=?',
      ).run(now, count, job.accountId, id);
      return this.workerRecord(job, id);
    })();
  }

  page(job: JobRef, id: string, after: number): SnapshotRow[] {
    this.workerRecord(job, id);
    return this.store.db
      .prepare(
        `SELECT data_json FROM crm_export_rows WHERE account_id=? AND export_id=?
      AND position>? ORDER BY position LIMIT 250`,
      )
      .all(job.accountId, id, after)
      .map((row) => JSON.parse(String(row.data_json)) as SnapshotRow);
  }

  stage(job: JobRef, id: string, filePath: string, checksum: string) {
    const db = this.store.db;
    db.transaction(() => {
      this.workerRecord(job, id);
      this.checkConsent(job.accountId, id);
      const result = db
        .prepare(
          `UPDATE crm_exports SET file_path=?,checksum=? WHERE account_id=? AND id=?
        AND job_id=? AND completed_at IS NULL`,
        )
        .run(filePath, checksum, job.accountId, id, job.id);
      if (!result.changes) throw new Error('CRM_EXPORT_CONFLICT');
    })();
  }

  complete(job: JobRef, id: string, checksum: string) {
    const db = this.store.db;
    db.transaction(() => {
      const row = this.workerRecord(job, id);
      if (row.checksum !== checksum || !row.file_path) throw new Error('CRM_EXPORT_CONFLICT');
      this.checkConsent(job.accountId, id);
      db.prepare('UPDATE crm_exports SET completed_at=? WHERE account_id=? AND id=?').run(
        new Date().toISOString(),
        job.accountId,
        id,
      );
      // Retain only identities for the opt-out check, not a second copy of the sheet.
      db.prepare(
        'UPDATE crm_export_rows SET data_json=NULL WHERE account_id=? AND export_id=?',
      ).run(job.accountId, id);
    })();
  }
}
