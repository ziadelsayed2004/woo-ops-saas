import { createHash, randomUUID } from 'node:crypto';
import {
  crmDefaults,
  crmFilterSchema,
  crmPhone,
  crmSettingsSchema,
  crmUpdateSchema,
  type CrmFilter,
  type CrmSettings,
  type CrmUpdate,
} from '@woo-ops/contracts';
import { hasAdminPermission, validateAdminPermissions } from '@woo-ops/domain';
import type { AccountContext } from './index.js';
import type { SqliteDatabase } from './sqlite.js';
import { crmDetails, readCrm } from './crm-read.js';
import { verifySectionPin } from './finance.js';

export const crmSql = `
  CREATE TABLE IF NOT EXISTS crm_profiles(
    account_id TEXT NOT NULL REFERENCES accounts(id), customer_key TEXT NOT NULL,
    revision INTEGER NOT NULL, data_json TEXT NOT NULL,
    PRIMARY KEY(account_id,customer_key));
  CREATE TABLE IF NOT EXISTS crm_events(
    id TEXT NOT NULL, account_id TEXT NOT NULL REFERENCES accounts(id), customer_key TEXT NOT NULL,
    actor_id TEXT NOT NULL, actor_name TEXT NOT NULL, kind TEXT NOT NULL,
    body TEXT NOT NULL, outcome TEXT NOT NULL, points INTEGER NOT NULL, created_at TEXT NOT NULL,
    request_hash TEXT NOT NULL, PRIMARY KEY(account_id,id));
  CREATE INDEX IF NOT EXISTS crm_timeline ON crm_events(account_id,customer_key,created_at);
  CREATE TABLE IF NOT EXISTS crm_exclusions(
    account_id TEXT NOT NULL REFERENCES accounts(id), phone_hash TEXT NOT NULL, customer_key TEXT NOT NULL,
    PRIMARY KEY(account_id,phone_hash,customer_key));
  CREATE INDEX IF NOT EXISTS crm_optout ON crm_exclusions(account_id,customer_key);
  CREATE TABLE IF NOT EXISTS crm_segments(
    id TEXT NOT NULL, account_id TEXT NOT NULL REFERENCES accounts(id),
    name TEXT NOT NULL COLLATE NOCASE, filter_json TEXT NOT NULL,
    PRIMARY KEY(account_id,id), UNIQUE(account_id,name));
  CREATE TABLE IF NOT EXISTS crm_settings(
    account_id TEXT PRIMARY KEY REFERENCES accounts(id), data_json TEXT NOT NULL);
`;

const hash = (value: string) => createHash('sha256').update(value).digest('hex');
type Actor = AccountContext & { actorId: string };
export class CrmRepository {
  constructor(private readonly db: SqliteDatabase) {}

  private team(accountId: string) {
    return this.db
      .prepare(
        `SELECT m.user_id,coalesce(nullif(m.display_name,''),u.email) AS name,m.role,m.permissions_json
      FROM account_memberships m JOIN users u ON u.id=m.user_id
      WHERE m.account_id=? AND m.status='active' AND m.role<>'viewer' ORDER BY name`,
      )
      .all(accountId)
      .filter((m) =>
        hasAdminPermission(
          {
            role: String(m.role),
            permissions:
              m.permissions_json == null
                ? null
                : validateAdminPermissions(JSON.parse(String(m.permissions_json))),
          },
          'customers:write',
        ),
      )
      .map((m) => ({ id: String(m.user_id), name: String(m.name), owner: m.role === 'owner' }));
  }

  private writer(ctx: Actor, ownerOnly = false) {
    const actor = this.team(ctx.accountId).find((m) => m.id === ctx.actorId);
    if (!actor || (ownerOnly && !actor.owner)) throw new Error('CRM_PERMISSION_DENIED');
    return actor;
  }

  private audit(ctx: Actor, action: string, id: string) {
    this.db
      .prepare(
        "INSERT INTO audit_events(id,account_id,actor_id,action,target_type,target_id,summary_json,correlation_id,created_at) VALUES (?,?,?,?,'crm',?,'{}',?,?)",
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

  unlock(ctx: Actor, verify: () => boolean, now: number) {
    const m = this.db
      .prepare(
        "SELECT role,permissions_json FROM account_memberships WHERE account_id=? AND user_id=? AND status='active'",
      )
      .get(ctx.accountId, ctx.actorId);
    if (
      !m ||
      !hasAdminPermission(
        {
          role: String(m.role),
          permissions:
            m.permissions_json == null
              ? null
              : validateAdminPermissions(JSON.parse(String(m.permissions_json))),
        },
        'customers:read',
      )
    )
      throw new Error('CRM_PERMISSION_DENIED');
    try {
      verifySectionPin(this.db, ctx, verify, now);
    } catch (e) {
      if (e instanceof Error && e.message.startsWith('FINANCE_PIN_'))
        throw new Error(e.message.replace('FINANCE_', 'CRM_'));
      throw e;
    }
  }

  settings(accountId: string): CrmSettings {
    const row = this.db
      .prepare('SELECT data_json FROM crm_settings WHERE account_id=?')
      .get(accountId);
    return row ? crmSettingsSchema.parse(JSON.parse(String(row.data_json))) : { ...crmDefaults };
  }

  config(accountId: string) {
    const segments = this.db
      .prepare('SELECT id,name,filter_json FROM crm_segments WHERE account_id=? ORDER BY name')
      .all(accountId)
      .map((row) => ({
        id: String(row.id),
        name: String(row.name),
        filter: crmFilterSchema.parse(JSON.parse(String(row.filter_json))),
      }));
    return {
      settings: this.settings(accountId),
      members: this.team(accountId).map(({ id, name }) => ({ id, name })),
      segments,
    };
  }

  saveSettings(ctx: Actor, settings: CrmSettings) {
    return this.db.transaction(() => {
      this.writer(ctx, true);
      const value = crmSettingsSchema.parse(settings);
      this.db
        .prepare(
          'INSERT INTO crm_settings VALUES(?,?) ON CONFLICT(account_id) DO UPDATE SET data_json=excluded.data_json',
        )
        .run(ctx.accountId, JSON.stringify(value));
      this.audit(ctx, 'crm.settings', ctx.accountId);
      return value;
    })();
  }

  saveSegment(ctx: Actor, name: string, filter: CrmFilter) {
    return this.db.transaction(() => {
      this.writer(ctx);
      const row = this.db
        .prepare(
          `INSERT INTO crm_segments(id,account_id,name,filter_json) VALUES(?,?,?,?)
        ON CONFLICT(account_id,name) DO UPDATE SET filter_json=excluded.filter_json RETURNING id`,
        )
        .get(randomUUID(), ctx.accountId, name, JSON.stringify(crmFilterSchema.parse(filter)));
      this.audit(ctx, 'crm.segment.save', String(row?.id));
      return { id: String(row?.id), name, filter };
    })();
  }

  deleteSegment(ctx: Actor, id: string) {
    this.db.transaction(() => {
      this.writer(ctx);
      if (
        !this.db
          .prepare('DELETE FROM crm_segments WHERE account_id=? AND id=?')
          .run(ctx.accountId, id).changes
      )
        throw new Error('CRM_NOT_FOUND');
      this.audit(ctx, 'crm.segment.delete', id);
    })();
  }

  search(accountId: string, filter: CrmFilter, limit: number, cursor?: string) {
    const { items, analytics } = readCrm(
      this.db,
      accountId,
      this.settings(accountId),
      filter,
      new Date().toISOString(),
    );
    const start = cursor ? items.findIndex((item) => item.key === cursor) + 1 : 0;
    if (cursor && !start) throw new Error('CRM_CONFLICT');
    const page = items.slice(start, start + limit);
    return {
      items: page,
      total: items.length,
      analytics,
      nextCursor: start + limit < items.length ? (page.at(-1)?.key ?? null) : null,
    };
  }

  detail(accountId: string, key: string) {
    const detail = crmDetails(
      this.db,
      accountId,
      this.settings(accountId),
      key,
      new Date().toISOString(),
    );
    if (!detail) throw new Error('CRM_NOT_FOUND');
    return detail;
  }

  update(ctx: Actor, key: string, input: CrmUpdate) {
    const change = crmUpdateSchema.parse(input);
    const { accountId, actorId } = ctx;
    const { requestId, profile, kind } = change;
    const digest = hash(JSON.stringify([actorId, key, change]));
    return this.db.transaction(() => {
      const actor = this.writer(ctx);
      const previous = this.db
        .prepare('SELECT request_hash FROM crm_events WHERE account_id=? AND id=?')
        .get(accountId, requestId);
      if (previous) {
        if (previous.request_hash !== digest) throw new Error('CRM_CONFLICT');
        return this.detail(accountId, key);
      }
      const detail = this.detail(accountId, key);
      const customer = detail.customer;
      if (change.revision !== customer.revision) throw new Error('CRM_CONFLICT');
      const assigned = customer.profile.assigneeId;
      if (
        !actor.owner &&
        ((assigned && assigned !== actorId) ||
          (profile.assigneeId && profile.assigneeId !== actorId))
      )
        throw new Error('CRM_ASSIGNED');
      if (profile.assigneeId && !this.team(accountId).some((m) => m.id === profile.assigneeId))
        throw new Error('CRM_ASSIGNED');
      const contact = kind === 'call' || kind === 'whatsapp';
      if (
        contact &&
        ((assigned && assigned !== actorId) ||
          (profile.assigneeId && profile.assigneeId !== actorId))
      )
        throw new Error('CRM_ASSIGNED');
      if (contact) profile.assigneeId = actorId;
      if (
        (contact && (profile.optedOut || customer.profile.optedOut)) ||
        (!actor.owner && customer.profile.optedOut && !profile.optedOut)
      )
        throw new Error('CRM_OPTED_OUT');
      if (kind === 'redeem' && (change.points ?? 0) > customer.points)
        throw new Error('CRM_POINTS_INVALID');
      this.db
        .prepare(
          `INSERT INTO crm_profiles(account_id,customer_key,revision,data_json) VALUES(?,?,?,?)
        ON CONFLICT(account_id,customer_key) DO UPDATE SET revision=excluded.revision,data_json=excluded.data_json`,
        )
        .run(accountId, key, change.revision + 1, JSON.stringify(profile));
      if (profile.optedOut) {
        const add = this.db.prepare('INSERT OR IGNORE INTO crm_exclusions VALUES(?,?,?)');
        for (const phone of detail.phones.map(crmPhone).filter(Boolean))
          add.run(accountId, hash(phone), key);
      } else if (customer.profile.optedOut) {
        this.db
          .prepare('DELETE FROM crm_exclusions WHERE account_id=? AND customer_key=?')
          .run(accountId, key);
      }
      this.db
        .prepare(
          `INSERT INTO crm_events(id,account_id,customer_key,actor_id,actor_name,kind,body,outcome,points,created_at,request_hash)
        VALUES(?,?,?,?,?,?,?,?,?,?,?)`,
        )
        .run(
          requestId,
          accountId,
          key,
          actorId,
          actor.name,
          kind,
          change.body ?? '',
          change.outcome ?? '',
          change.points ?? 0,
          new Date().toISOString(),
          digest,
        );
      this.audit(ctx, 'crm.' + kind, key);
      return this.detail(accountId, key);
    })();
  }
}
