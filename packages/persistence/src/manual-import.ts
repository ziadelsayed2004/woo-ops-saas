import { publicCatalogFilter } from './woo-plus.js';
import { createHash, randomUUID } from 'node:crypto';
import {
  egyptianGovernorate,
  hasAdminPermission,
  importMinorUnits,
  MAX_MANUAL_IMPORT_ORDERS,
  MAX_MANUAL_IMPORT_ROWS,
  type ManualImportRow,
  type ManualImportIssue,
} from '@woo-ops/domain';
import type { AccountContext, ManualOrderInput, SqliteStore } from './index.js';

type SnapshotOrder = {
  reference: string;
  row: number;
  input: ManualOrderInput;
  totalMinor: string;
};
type ImportRecord = {
  id: string;
  created_by: string;
  snapshot_json: string;
  job_id: string | null;
  created_at: string;
  expires_at: string;
  completed_at: string | null;
  cancelled: number;
  error: string | null;
};
type CatalogRow = {
  external_id: string;
  parent_external_id: string | null;
  kind: string;
  name: string;
  sku: string;
  source_json: string;
};
const metadata = [
  'name',
  'phone',
  'email',
  'governorate',
  'city',
  'address',
  'shipping',
  'notes',
] as const;

export class ManualOrderImports {
  constructor(private readonly store: SqliteStore) {}

  private actor(context: AccountContext): string {
    if (!context.accountId || !context.actorId || !context.correlationId)
      throw new Error('MANUAL_IMPORT_PERMISSION_DENIED');
    const member = this.store.db
      .prepare(
        "SELECT role, permissions_json FROM account_memberships WHERE account_id = ? AND user_id = ? AND status = 'active'",
      )
      .get(context.accountId, context.actorId) as
      { role: string; permissions_json: string | null } | undefined;
    if (
      !member ||
      member.role === 'viewer' ||
      !hasAdminPermission(
        {
          role: member.role,
          permissions:
            member.permissions_json === null
              ? null
              : (JSON.parse(member.permissions_json) as string[]),
        },
        'orders:write',
      )
    )
      throw new Error('MANUAL_IMPORT_PERMISSION_DENIED');
    return context.actorId;
  }

  private audit(context: AccountContext, action: string, id: string, count: number): void {
    this.store.db
      .prepare(
        'INSERT INTO audit_events (id, account_id, actor_id, action, target_type, target_id, summary_json, correlation_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
      )
      .run(
        randomUUID(),
        context.accountId,
        context.actorId ?? null,
        action,
        'manual-import',
        id,
        JSON.stringify({ orderCount: count }),
        context.correlationId,
        new Date().toISOString(),
      );
  }

  private record(context: AccountContext, id: string): ImportRecord {
    const row = this.store.db
      .prepare('SELECT * FROM manual_imports WHERE account_id = ? AND id = ?')
      .get(context.accountId, id) as ImportRecord | undefined;
    if (!row) throw new Error('MANUAL_IMPORT_NOT_FOUND');
    return row;
  }

  status(context: AccountContext, id: string) {
    this.actor(context);
    const record = this.record(context, id);
    const orders = JSON.parse(record.snapshot_json) as SnapshotOrder[];
    const job = record.job_id ? this.store.getJob(context, record.job_id) : null;
    const saved = this.store.db
      .prepare(
        'SELECT m.reference, o.order_number FROM manual_import_orders m JOIN orders o ON o.account_id = m.account_id AND o.id = m.order_id WHERE m.account_id = ? AND m.import_id = ?',
      )
      .all(context.accountId, id) as { reference: string; order_number: string }[];
    const savedNumbers = new Map(saved.map((entry) => [entry.reference, entry.order_number]));
    return {
      id,
      jobId: record.job_id,
      status: record.completed_at
        ? 'completed'
        : record.cancelled || job?.cancelRequested
          ? 'cancelled'
          : job?.status === 'dead-lettered' || job?.status === 'failed'
            ? 'failed'
            : (job?.status ?? 'preview'),
      orderCount: orders.length,
      lineCount: orders.reduce((sum, order) => sum + order.input.lines.length, 0),
      completedCount: saved.length,
      error: record.error,
      createdAt: record.created_at,
      orders: orders.map((order) => ({
        reference: order.reference,
        name: String(order.input.customer?.name ?? ''),
        lineCount: order.input.lines.length,
        totalMinor: order.totalMinor,
        currency: order.input.currency,
        orderNumber: savedNumbers.get(order.reference) ?? null,
      })),
    };
  }

  preview(context: AccountContext, rows: readonly ManualImportRow[]) {
    const actorId = this.actor(context);
    if (!rows.length || rows.length > MAX_MANUAL_IMPORT_ROWS)
      throw new Error('MANUAL_IMPORT_LIMIT_OR_SHEET_INVALID');
    const groups = new Map<string, ManualImportRow[]>();
    const issues: ManualImportIssue[] = [];
    for (const row of rows) {
      if (!row.reference || row.reference.length > 80 || /[\u0000-\u001f]/u.test(row.reference)) {
        issues.push({ row: row.row, field: 'reference', code: 'MANUAL_IMPORT_REQUIRED' });
        continue;
      }
      const group = groups.get(row.reference) ?? [];
      group.push(row);
      groups.set(row.reference, group);
    }
    if (groups.size > MAX_MANUAL_IMPORT_ORDERS)
      throw new Error('MANUAL_IMPORT_LIMIT_OR_SHEET_INVALID');
    const orders: SnapshotOrder[] = [];
    const taxes = this.store.getWooTaxPolicy(context);
    if (!taxes.policy || taxes.error || !taxes.hash) throw new Error('STORE_TAX_NOT_SYNCED');
    const rates = this.store.listWooShippingRates(context);
    const findSku = this.store.db.prepare(
      `SELECT external_id, parent_external_id, kind, name, sku, source_json FROM catalog_items WHERE account_id = ? AND sku = ? AND kind IN ('product', 'variation') AND remote_deleted_at IS NULL AND ${publicCatalogFilter} LIMIT 2`,
    );
    for (const [reference, group] of groups) {
      const first = group[0]!;
      try {
        if (
          this.store.db
            .prepare('SELECT 1 FROM manual_import_orders WHERE account_id = ? AND reference = ?')
            .get(context.accountId, reference)
        )
          throw new Error('MANUAL_IMPORT_REFERENCE_EXISTS');
        for (const key of ['name', 'phone', 'governorate', 'address'] as const)
          if (!first[key]) {
            issues.push({ row: first.row, field: key, code: 'MANUAL_IMPORT_REQUIRED' });
          }
        const conflict = group.find((row) =>
          metadata.some((key) => row[key] && row[key] !== first[key]),
        );
        if (conflict) {
          issues.push({ row: conflict.row, code: 'MANUAL_IMPORT_GROUP_CONFLICT' });
          continue;
        }
        if (!/^\+?\d{8,15}$/u.test(first.phone.replace(/[ ()-]/gu, '')))
          throw new Error('MANUAL_IMPORT_PHONE_INVALID');
        if (
          first.name.length > 240 ||
          first.address.length > 500 ||
          first.notes.length > 500 ||
          (first.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/u.test(first.email))
        )
          throw new Error('MANUAL_IMPORT_CUSTOMER_INVALID');
        const governorate = egyptianGovernorate(first.governorate);
        if (!governorate) throw new Error('MANUAL_IMPORT_GOVERNORATE_INVALID');
        const availableRates = rates.filter(
          (rate) => rate.stateCode === governorate.code && rate.currency === taxes.policy!.currency,
        );
        const shippingMinor = first.shipping
          ? importMinorUnits(first.shipping)
          : availableRates[0]?.amountMinor;
        if (shippingMinor === undefined) throw new Error('MANUAL_IMPORT_SHIPPING_UNAVAILABLE');
        const rate = availableRates.find((entry) => entry.amountMinor === shippingMinor);
        const lines: ManualOrderInput['lines'][number][] = [];
        for (const row of group) {
          if (!/^[1-9]\d{0,5}$/u.test(row.quantity) || Number(row.quantity) > 100000) {
            issues.push({
              row: row.row,
              field: 'quantity',
              code: 'MANUAL_IMPORT_QUANTITY_INVALID',
            });
            continue;
          }
          const products = findSku.all(context.accountId, row.sku) as CatalogRow[];
          if (!row.sku || row.sku.length > 120 || products.length !== 1) {
            issues.push({ row: row.row, field: 'sku', code: 'MANUAL_IMPORT_SKU_INVALID' });
            continue;
          }
          const product = products[0]!;
          const snapshot = JSON.parse(product.source_json) as Record<string, unknown>;
          const source = (snapshot.source ?? snapshot) as Record<string, unknown>;
          const price = typeof source.price === 'string' ? importMinorUnits(source.price) : null;
          if (price === null) throw new Error('MANUAL_ORDER_CATALOG_PRICE_INVALID');
          lines.push({
            name: product.name,
            sku: product.sku,
            quantity: Number(row.quantity),
            unitPriceMinor: price,
            productId:
              product.kind === 'variation'
                ? (product.parent_external_id ?? '')
                : product.external_id,
            ...(product.kind === 'variation' ? { variationId: product.external_id } : {}),
          });
        }
        if (group.length > 500) {
          issues.push({ row: first.row, code: 'MANUAL_IMPORT_LIMIT_OR_SHEET_INVALID' });
          continue;
        }
        if (lines.length !== group.length) continue;
        const address = {
          first_name: first.name,
          last_name: '',
          phone: first.phone,
          email: first.email,
          country: 'EG',
          state: governorate.code,
          city: first.city,
          address_1: first.address,
        };
        const input: ManualOrderInput = {
          taxMode: 'store',
          taxPolicyHash: taxes.hash,
          currency: taxes.policy.currency,
          customer: { name: first.name, email: first.email, phone: first.phone },
          billing: address,
          shipping: address,
          payment: { methodId: 'bacs', title: 'Bank transfer', status: 'pending' },
          shippingMethod: {
            methodId: rate?.methodId ?? 'import-explicit',
            title: rate?.title ?? 'Shipping',
          },
          shippingCollectedMinor: shippingMinor,
          lines,
          localStatus: 'confirmed',
          ...(first.notes ? { notes: first.notes } : {}),
        };
        const normalized = this.store.previewManualOrderTaxes(context, input);
        orders.push({
          reference,
          row: first.row,
          input,
          totalMinor: normalized.amounts.grandTotalMinor ?? '0',
        });
      } catch (error) {
        issues.push({
          row: first.row,
          code: error instanceof Error ? error.message : 'MANUAL_IMPORT_INVALID',
        });
      }
    }
    if (issues.length) return { issues: issues.slice(0, 100), batch: null };
    if (!orders.length) throw new Error('MANUAL_IMPORT_EMPTY');
    const snapshot = JSON.stringify(orders);
    if (Buffer.byteLength(snapshot) > 2 * 1024 * 1024)
      throw new Error('MANUAL_IMPORT_LIMIT_OR_SHEET_INVALID');
    const hash = createHash('sha256').update(snapshot).digest('hex');
    let id: string = randomUUID();
    this.store.db.transaction(() => {
      const existing = this.store.db
        .prepare('SELECT id, job_id FROM manual_imports WHERE account_id = ? AND content_hash = ?')
        .get(context.accountId, hash) as { id: string; job_id: string | null } | undefined;
      if (existing) {
        id = existing.id;
        if (!existing.job_id)
          this.store.db
            .prepare(
              'UPDATE manual_imports SET expires_at = ?, cancelled = 0 WHERE account_id = ? AND id = ?',
            )
            .run(new Date(Date.now() + 3600000).toISOString(), context.accountId, id);
        return;
      }
      this.store.db
        .prepare(
          'DELETE FROM manual_imports WHERE account_id = ? AND job_id IS NULL AND expires_at < ?',
        )
        .run(context.accountId, new Date().toISOString());
      const pending = this.store.db
        .prepare(
          'SELECT COUNT(*) AS count FROM manual_imports WHERE account_id = ? AND job_id IS NULL',
        )
        .get(context.accountId) as { count: number };
      if (pending.count >= 20) throw new Error('MANUAL_IMPORT_PREVIEW_LIMIT');
      this.store.db
        .prepare(
          'INSERT INTO manual_imports (id, account_id, created_by, content_hash, snapshot_json, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
        )
        .run(
          id,
          context.accountId,
          actorId,
          hash,
          snapshot,
          new Date().toISOString(),
          new Date(Date.now() + 3600000).toISOString(),
        );
      this.audit(context, 'manual-import.previewed', id, orders.length);
    })();
    return { issues: [], batch: this.status(context, id) };
  }

  commit(context: AccountContext, id: string) {
    this.actor(context);
    this.store.db.transaction(() => {
      const record = this.record(context, id);
      if (record.cancelled) throw new Error('MANUAL_IMPORT_CANCELLED');
      if (record.job_id) return;
      if (record.expires_at < new Date().toISOString())
        throw new Error('MANUAL_IMPORT_PREVIEW_EXPIRED');
      const orders = JSON.parse(record.snapshot_json) as SnapshotOrder[];
      for (const order of orders) {
        if (
          this.store.db
            .prepare('SELECT 1 FROM manual_import_orders WHERE account_id = ? AND reference = ?')
            .get(context.accountId, order.reference)
        )
          throw new Error('MANUAL_IMPORT_REFERENCE_EXISTS');
        const checked = this.store.previewManualOrderTaxes(context, order.input);
        if (checked.amounts.grandTotalMinor !== order.totalMinor)
          throw new Error('STORE_TAX_SETTINGS_CHANGED');
      }
      const job = this.store.enqueueJob(context, {
        id: randomUUID(),
        type: 'manual.import',
        idempotencyKey: `manual-import:${id}`,
        payload: { importId: id },
        maxAttempts: 3,
      });
      this.store.db
        .prepare(
          'UPDATE manual_imports SET job_id = ?, created_by = ? WHERE account_id = ? AND id = ?',
        )
        .run(job.id, context.actorId, context.accountId, id);
      this.audit(context, 'manual-import.queued', id, orders.length);
    })();
    return this.status(context, id);
  }

  processNext(
    accountId: string,
    id: string,
    jobId: string,
    correlationId: string,
  ): { done: boolean; completed: number; total: number } {
    const base = { accountId, correlationId };
    const record = this.record(base, id);
    if (record.job_id !== jobId) throw new Error('MANUAL_IMPORT_JOB_MISMATCH');
    if (record.cancelled) throw new Error('MANUAL_IMPORT_CANCELLED');
    const context = { ...base, actorId: record.created_by };
    this.actor(context);
    const orders = JSON.parse(record.snapshot_json) as SnapshotOrder[];
    const existing = this.store.db
      .prepare('SELECT reference FROM manual_import_orders WHERE account_id = ? AND import_id = ?')
      .all(accountId, id) as { reference: string }[];
    const complete = new Set(existing.map((entry) => entry.reference));
    const next = orders.find((order) => !complete.has(order.reference));
    if (!next) {
      this.store.db
        .prepare(
          'UPDATE manual_imports SET completed_at = COALESCE(completed_at, ?), error = NULL WHERE account_id = ? AND id = ?',
        )
        .run(new Date().toISOString(), accountId, id);
      this.store.enqueueJob(context, {
        id: randomUUID(),
        type: 'analytics.rebuild',
        idempotencyKey: `manual-import-analytics:${id}`,
        payload: { source: 'manual' },
      });
      return { done: true, completed: complete.size, total: orders.length };
    }
    try {
      this.store.db.transaction(() => {
        if (
          this.store.db
            .prepare('SELECT 1 FROM manual_import_orders WHERE account_id = ? AND reference = ?')
            .get(accountId, next.reference)
        )
          throw new Error('MANUAL_IMPORT_REFERENCE_EXISTS');
        const order = this.store.createManualOrder(context, {
          ...next.input,
          localStatus: 'confirmed',
        });
        const amounts = order.amounts as { grandTotalMinor: string };
        if (amounts.grandTotalMinor !== next.totalMinor)
          throw new Error('STORE_TAX_SETTINGS_CHANGED');
        this.store.db
          .prepare(
            'INSERT INTO manual_import_orders (account_id, import_id, reference, order_id) VALUES (?, ?, ?, ?)',
          )
          .run(accountId, id, next.reference, order.id as string);
      })();
    } catch (error) {
      this.store.db
        .prepare('UPDATE manual_imports SET error = ? WHERE account_id = ? AND id = ?')
        .run(
          error instanceof Error ? error.message.slice(0, 120) : 'MANUAL_IMPORT_INVALID',
          accountId,
          id,
        );
      throw error;
    }
    return { done: false, completed: complete.size + 1, total: orders.length };
  }

  cancel(context: AccountContext, id: string) {
    this.actor(context);
    const record = this.record(context, id);
    if (record.completed_at) return this.status(context, id);
    if (record.job_id) this.store.cancelJob(context, record.job_id);
    this.store.db
      .prepare(
        'UPDATE manual_imports SET cancelled = 1 WHERE account_id = ? AND id = ? AND completed_at IS NULL',
      )
      .run(context.accountId, id);
    const saved = this.store.db
      .prepare(
        'SELECT COUNT(*) AS count FROM manual_import_orders WHERE account_id = ? AND import_id = ?',
      )
      .get(context.accountId, id) as { count: number };
    if (saved.count > 0)
      this.store.enqueueJob(context, {
        id: randomUUID(),
        type: 'analytics.rebuild',
        idempotencyKey: `manual-import-analytics-cancel:${id}`,
        payload: { source: 'manual' },
      });
    return this.status(context, id);
  }
}
