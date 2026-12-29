import { createHash, randomUUID } from 'node:crypto';
import type {
  InventoryMovement,
  InventoryMovementKind,
  InventoryMovementLine,
  InventoryMovementRequest,
  InventoryMovementResult,
} from '@woo-ops/contracts';
import type { AccountContext } from './index.js';
import type { SqliteDatabase } from './sqlite.js';

export const inventoryMigration = {
  version: 33,
  name: 'woocommerce-inventory-movements',
  sql: `
    CREATE TABLE inventory_movements (
      account_id TEXT NOT NULL REFERENCES accounts(id),
      movement_id TEXT NOT NULL,
      connection_id TEXT NOT NULL REFERENCES connections(id),
      actor_id TEXT NOT NULL,
      actor_label TEXT,
      kind TEXT NOT NULL CHECK (kind IN ('receipt', 'withdrawal')),
      reason TEXT,
      request_hash TEXT NOT NULL,
      status TEXT NOT NULL CHECK (status IN ('pending', 'applied', 'rejected')),
      lines_json TEXT NOT NULL,
      items_json TEXT NOT NULL DEFAULT '[]',
      error_code TEXT,
      error_product_id INTEGER,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      PRIMARY KEY (account_id, movement_id)
    );
    CREATE INDEX inventory_movements_history
      ON inventory_movements(account_id, created_at DESC, movement_id DESC);
  `,
};

type MovementRow = {
  movement_id: string;
  connection_id: string;
  actor_id: string;
  actor_label: string | null;
  kind: InventoryMovement['kind'];
  reason: string | null;
  request_hash: string;
  status: InventoryMovement['status'];
  lines_json: string;
  items_json: string;
  error_code: string | null;
  error_product_id: number | null;
  created_at: string;
  updated_at: string;
};

type StoredMovement = { connectionId: string; movement: InventoryMovement };

const toMovement = (row: MovementRow): InventoryMovement => ({
  movementId: row.movement_id,
  actorId: row.actor_id,
  actor: row.actor_label,
  kind: row.kind,
  reason: row.reason,
  status: row.status,
  lines: JSON.parse(row.lines_json) as InventoryMovement['lines'],
  items: JSON.parse(row.items_json) as InventoryMovement['items'],
  error: row.error_code,
  errorProductId: row.error_product_id,
  createdAt: row.created_at,
  updatedAt: row.updated_at,
});

const sha256 = (value: string) => createHash('sha256').update(value).digest('hex');
const asRecord = (value: unknown): Record<string, unknown> | undefined =>
  value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;

export class InventoryRepository {
  constructor(private readonly db: SqliteDatabase) {}

  assertOwner(context: AccountContext): string {
    const actorId = context.actorId;
    if (
      context.role !== 'owner' ||
      !actorId ||
      !this.db
        .prepare(
          `SELECT 1 FROM account_memberships
        WHERE account_id = ? AND user_id = ? AND role = 'owner' AND status = 'active'`,
        )
        .get(context.accountId, actorId)
    )
      throw new Error('INVENTORY_PERMISSION_DENIED');
    return actorId;
  }

  private find(accountId: string, movementId: string): MovementRow | undefined {
    return this.db
      .prepare(`SELECT * FROM inventory_movements WHERE account_id = ? AND movement_id = ?`)
      .get(accountId, movementId) as MovementRow | undefined;
  }

  get(context: AccountContext, movementId: string): StoredMovement | undefined {
    this.assertOwner(context);
    const row = this.find(context.accountId, movementId);
    return row && { connectionId: row.connection_id, movement: toMovement(row) };
  }

  list(
    context: AccountContext,
    beforeMovementId?: string,
    kind?: InventoryMovementKind,
    connectionId?: string,
  ) {
    this.assertOwner(context);
    const anchor = beforeMovementId ? this.find(context.accountId, beforeMovementId) : undefined;
    if (
      beforeMovementId &&
      (!anchor ||
        (kind && anchor.kind !== kind) ||
        (connectionId && anchor.connection_id !== connectionId))
    )
      throw new Error('INVENTORY_MOVEMENT_NOT_FOUND');
    const filters = ['account_id = ?'];
    const values = [context.accountId];
    if (connectionId) {
      filters.push('connection_id = ?');
      values.push(connectionId);
    }
    if (kind) {
      filters.push('kind = ?');
      values.push(kind);
    }
    if (anchor) {
      filters.push('(created_at, movement_id) < (?, ?)');
      values.push(anchor.created_at, anchor.movement_id);
    }
    const rows = this.db
      .prepare(
        `SELECT * FROM inventory_movements WHERE ${filters.join(' AND ')}
          ORDER BY created_at DESC, movement_id DESC LIMIT 51`,
      )
      .all(...values) as MovementRow[];
    const items = rows.slice(0, 50).map(toMovement);
    return {
      items,
      nextCursor: rows.length > items.length ? (items.at(-1)?.movementId ?? null) : null,
    };
  }

  reserve(
    context: AccountContext,
    input: InventoryMovementRequest,
    connectionId?: string,
  ): StoredMovement {
    const actorId = this.assertOwner(context);
    const reason = input.reason || null;
    const lines = [...input.lines].sort((a, b) => a.catalogItemId.localeCompare(b.catalogItemId));
    const hash = sha256(JSON.stringify({ kind: input.kind, reason, lines }));

    return this.db.transaction((): StoredMovement => {
      const previous = this.find(context.accountId, input.movementId);
      if (previous) {
        if (previous.request_hash !== hash) throw new Error('INVENTORY_MOVEMENT_CONFLICT');
        return { connectionId: previous.connection_id, movement: toMovement(previous) };
      }
      if (
        !connectionId ||
        !this.db
          .prepare(
            `SELECT 1 FROM connections
          WHERE account_id = ? AND id = ? AND platform = 'woocommerce' AND status = 'active'`,
          )
          .get(context.accountId, connectionId)
      )
        throw new Error('INVENTORY_NOT_CONFIGURED');

      const product = this.db.prepare(`SELECT external_id, name, sku FROM catalog_items
        WHERE account_id = ? AND connection_id = ? AND id = ?
        AND kind IN ('product', 'variation') AND remote_deleted_at IS NULL`);
      const storedLines = lines.map((line): InventoryMovementLine => {
        const row = product.get(context.accountId, connectionId, line.catalogItemId) as
          { external_id: string; name: string; sku: string | null } | undefined;
        const productId = Number(row?.external_id);
        if (!row || !/^[1-9]\d*$/u.test(row.external_id) || !Number.isSafeInteger(productId))
          throw new Error('INVENTORY_PRODUCT_NOT_FOUND');
        return { ...line, productId, name: row.name, sku: row.sku };
      });
      if (new Set(storedLines.map((line) => line.productId)).size !== storedLines.length)
        throw new Error('INVENTORY_DUPLICATE_PRODUCT');

      const actor =
        (
          this.db
            .prepare(
              `SELECT COALESCE(NULLIF(TRIM(m.display_name), ''), u.email) AS label
        FROM account_memberships m JOIN users u ON m.user_id = u.id
        WHERE m.account_id = ? AND m.user_id = ?`,
            )
            .get(context.accountId, actorId) as { label: string } | undefined
        )?.label ?? null;
      const now = new Date().toISOString();
      this.db
        .prepare(
          `INSERT INTO inventory_movements
        (account_id, movement_id, connection_id, actor_id, actor_label, kind, reason, request_hash,
          status, lines_json, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?)`,
        )
        .run(
          context.accountId,
          input.movementId,
          connectionId,
          actorId,
          actor,
          input.kind,
          reason,
          hash,
          JSON.stringify(storedLines),
          now,
          now,
        );
      return {
        connectionId,
        movement: {
          movementId: input.movementId,
          kind: input.kind,
          reason,
          status: 'pending',
          actorId,
          actor,
          lines: storedLines,
          items: [],
          error: null,
          errorProductId: null,
          createdAt: now,
          updatedAt: now,
        },
      };
    })();
  }

  resolve(
    context: AccountContext,
    movementId: string,
    outcome:
      | { items: InventoryMovementResult['items'] }
      | { error: string; definitive: boolean; errorProductId?: number },
  ): InventoryMovement {
    this.assertOwner(context);
    return this.db.transaction((): InventoryMovement => {
      const row = this.find(context.accountId, movementId);
      if (!row) throw new Error('INVENTORY_MOVEMENT_NOT_FOUND');
      if (row.status !== 'pending') return toMovement(row);

      const now = new Date().toISOString();
      const status = 'items' in outcome ? 'applied' : outcome.definitive ? 'rejected' : 'pending';
      const error = 'error' in outcome ? outcome.error : null;
      const errorProductId = 'error' in outcome ? (outcome.errorProductId ?? null) : null;
      const items = 'items' in outcome ? outcome.items : [];
      if (status === 'applied') this.projectCatalog(context.accountId, row, items, now);
      this.db
        .prepare(
          `UPDATE inventory_movements SET status = ?, items_json = ?, error_code = ?, error_product_id = ?,
        updated_at = ? WHERE account_id = ? AND movement_id = ?`,
        )
        .run(
          status,
          JSON.stringify(items),
          error,
          errorProductId,
          now,
          context.accountId,
          movementId,
        );
      if (status !== 'pending') {
        this.db
          .prepare(
            `INSERT INTO audit_events (id, account_id, actor_id, action, target_type, target_id,
          summary_json, correlation_id, created_at) VALUES (?, ?, ?, ?, 'inventory-movement', ?, ?, ?, ?)`,
          )
          .run(
            randomUUID(),
            context.accountId,
            row.actor_id,
            `inventory.${status}`,
            movementId,
            JSON.stringify({ kind: row.kind, products: items.length, error }),
            context.correlationId,
            now,
          );
      }
      return { ...toMovement(row), status, items, error, errorProductId, updatedAt: now };
    })();
  }

  private projectCatalog(
    accountId: string,
    movement: MovementRow,
    items: InventoryMovementResult['items'],
    now: string,
  ): void {
    const read = this.db
      .prepare(`SELECT id, source_json, updated_at, parent_external_id FROM catalog_items
      WHERE account_id = ? AND connection_id = ? AND external_id = ?
      AND kind IN ('product', 'variation') AND remote_deleted_at IS NULL`);
    const write = this.db
      .prepare(`UPDATE catalog_items SET source_json = ?, source_hash = ?, updated_at = ?
      WHERE account_id = ? AND id = ?`);
    const results = new Map<number, InventoryMovementResult['items'][number]>();
    for (const item of items) {
      results.set(item.productId, item);
      if (!results.has(item.stockOwnerId)) results.set(item.stockOwnerId, item);
    }
    for (const [productId, item] of results) {
      const row = read.get(accountId, movement.connection_id, String(productId)) as
        | { id: string; source_json: string; updated_at: string; parent_external_id: string | null }
        | undefined;
      if (!row) continue;
      const ownsStock = productId === item.stockOwnerId;
      if (!ownsStock && row.parent_external_id !== String(item.stockOwnerId)) continue;
      const snapshot = asRecord(JSON.parse(row.source_json));
      if (!snapshot) continue;
      const source = asRecord(snapshot.source) ?? snapshot;
      if (source.stock_quantity !== item.quantityBefore && row.updated_at > movement.created_at)
        continue;
      if (ownsStock || typeof source.stock_quantity === 'number')
        source.stock_quantity = item.quantityAfter;
      const status = productId === item.productId ? item.stockStatus : item.stockOwnerStatus;
      if (status) source.stock_status = status;
      const json = JSON.stringify(snapshot);
      write.run(json, sha256(json), now, accountId, row.id);
    }
  }
}
