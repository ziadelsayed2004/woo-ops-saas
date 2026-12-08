import { lookup } from 'node:dns/promises';
import { existsSync, readFileSync } from 'node:fs';
import { request as httpsRequest } from 'node:https';
import { parseEnv } from 'node:util';
import { assertPublicStoreUrl, canonicalizeStoreUrl } from '@woo-ops/connectors';
import {
  inventoryMovementIdSchema,
  inventoryMovementRequestSchema,
  inventoryMovementResultSchema,
  type InventoryMovement,
  type InventoryMovementResult,
} from '@woo-ops/contracts';
import type { AccountContext, InventoryRepository, SqliteStore } from '@woo-ops/persistence';
import type { Express, Request, Response } from 'express';

type User = { id: string; accountId: string; role: string };
type RemoteBody = { status: number; body: unknown };
type RemoteOutcome =
  | { items: InventoryMovementResult['items'] }
  | { error: string; definitive: boolean; errorProductId?: number };
type BridgeRequest = (route: string, movement?: InventoryMovement) => Promise<RemoteBody>;
type Bridge = { storeUrl: string; request: BridgeRequest };

const terminalCodes = new Set([
  'INVENTORY_IDEMPOTENCY_CONFLICT',
  'INVENTORY_PAYLOAD_INVALID',
  'INVENTORY_PRODUCT_INVALID',
  'INVENTORY_STOCK_NOT_MANAGED',
  'INVENTORY_INSUFFICIENT_STOCK',
]);
const record = (value: unknown): Record<string, unknown> | undefined =>
  value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;

const sendToWordPress =
  (storeUrl: string, token: string): BridgeRequest =>
  async (route, movement) => {
    const target = new URL(storeUrl);
    target.pathname = `${target.pathname.replace(/\/$/u, '')}/`;
    target.searchParams.set('rest_route', `/woo-ops-inventory/v1${route}`);
    const requestBody =
      movement &&
      JSON.stringify({
        movementId: movement.movementId,
        kind: movement.kind,
        lines: movement.lines.map(({ productId, quantity }) => ({ productId, quantity })),
        ...(movement.reason ? { reason: movement.reason } : {}),
      });
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), movement ? 8_000 : 3_000);
    try {
      const addresses = await Promise.race([
        lookup(target.hostname, { all: true, order: 'verbatim' }),
        new Promise<never>((_, reject) =>
          controller.signal.addEventListener(
            'abort',
            () => reject(new Error('INVENTORY_REMOTE_UNAVAILABLE')),
            { once: true },
          ),
        ),
      ]);
      await assertPublicStoreUrl(target, async () => addresses);
      const address =
        addresses.find((candidate) => candidate.family === 4) ??
        addresses.find((candidate) => /^[23][\da-f]{3}:/iu.test(candidate.address));
      if (!address || controller.signal.aborted) throw new Error('INVENTORY_REMOTE_UNAVAILABLE');

      return await new Promise<RemoteBody>((resolve, reject) => {
        const outgoing = httpsRequest(
          target,
          {
            agent: false,
            family: address.family,
            rejectUnauthorized: true,
            lookup: (_hostname, _options, callback) =>
              callback(null, address.address, address.family),
            signal: controller.signal,
            method: movement ? 'POST' : 'GET',
            headers: {
              accept: 'application/json',
              authorization: `Bearer ${token}`,
              ...(requestBody
                ? {
                    'content-type': 'application/json',
                    'content-length': Buffer.byteLength(requestBody),
                  }
                : {}),
            },
          },
          (incoming) => {
            const status = incoming.statusCode ?? 500;
            if (!/^application\/json(?:[;\s]|$)/iu.test(incoming.headers['content-type'] ?? '')) {
              incoming.destroy();
              reject(new Error('INVENTORY_REMOTE_UNAVAILABLE'));
              return;
            }
            let size = 0;
            const chunks: Buffer[] = [];
            incoming.on('data', (chunk: Buffer) => {
              size += chunk.length;
              if (size > 64 * 1024) {
                incoming.destroy(new Error('INVENTORY_REMOTE_UNAVAILABLE'));
                return;
              }
              chunks.push(chunk);
            });
            incoming.on('error', reject);
            incoming.on('end', () => {
              try {
                resolve({
                  status,
                  body: JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown,
                });
              } catch (error) {
                reject(error);
              }
            });
          },
        );
        outgoing.on('error', reject);
        outgoing.end(requestBody);
      });
    } finally {
      clearTimeout(timer);
    }
  };

export const readInventoryBridge = (
  envPath = new URL('../../../.env', import.meta.url),
): Bridge | undefined => {
  const env = existsSync(envPath) ? parseEnv(readFileSync(envPath, 'utf8')) : {};
  const token = process.env.WOO_OPS_INVENTORY_TOKEN ?? env.WOO_OPS_INVENTORY_TOKEN;
  const url = process.env.WOO_OPS_INVENTORY_STORE_URL ?? env.WOO_OPS_INVENTORY_STORE_URL;
  if (!token || !/^[A-Za-z0-9_~+.\/-]{32,256}={0,2}$/u.test(token) || !url) return;
  try {
    const storeUrl = canonicalizeStoreUrl(url).href;
    return { storeUrl, request: sendToWordPress(storeUrl, token) };
  } catch {
    return undefined;
  }
};

const remoteOutcome = (result: RemoteBody, movement: InventoryMovement): RemoteOutcome => {
  const expectedProducts = new Map(movement.lines.map((line) => [line.productId, line.quantity]));
  if (result.status >= 200 && result.status < 300) {
    const parsed = inventoryMovementResultSchema.safeParse(result.body);
    if (
      parsed.success &&
      parsed.data.movementId === movement.movementId &&
      parsed.data.items.length === expectedProducts.size
    ) {
      const changes = new Map<number, { requested: number; before: number; after: number }>();
      const valid = parsed.data.items.every((item) => {
        const quantity = expectedProducts.get(item.productId);
        if (quantity === undefined) return false;
        expectedProducts.delete(item.productId);
        const change = changes.get(item.stockOwnerId) ?? {
          requested: 0,
          before: item.quantityBefore,
          after: item.quantityAfter,
        };
        if (change.before !== item.quantityBefore || change.after !== item.quantityAfter)
          return false;
        change.requested += movement.kind === 'receipt' ? quantity : -quantity;
        changes.set(item.stockOwnerId, change);
        return true;
      });
      if (
        valid &&
        [...changes.values()].every(({ requested, before, after }) => requested === after - before)
      )
        return { items: parsed.data.items };
    }
  }
  const body = record(result.body);
  const code = typeof body?.code === 'string' ? body.code.toUpperCase() : '';
  if (result.status >= 400 && result.status < 500 && terminalCodes.has(code)) {
    const productId = record(body?.data)?.productId;
    return {
      error: code,
      definitive: true,
      ...(typeof productId === 'number' && expectedProducts.has(productId)
        ? { errorProductId: productId }
        : {}),
    };
  }
  return { error: 'INVENTORY_REMOTE_UNAVAILABLE', definitive: false };
};

export function registerInventoryRoutes(
  app: Express,
  deps: {
    repo: InventoryRepository;
    store: Pick<SqliteStore, 'listConnections'>;
    bridge: Bridge | undefined;
    user: (request: Request, response: Response) => User | null;
    context: (user: User, response: Response) => AccountContext;
    csrf: (request: Request) => boolean;
    error: (response: Response, status: number, code: string, message: string) => void;
  },
): void {
  const prefix = '/api/v1/inventory';
  const bridge = deps.bridge;
  const inFlight = new Map<string, Promise<InventoryMovement>>();
  const sendError = (response: Response, status: number, code: string) =>
    deps.error(response, status, code, 'Inventory request could not be completed');
  const activeConnection = (context: AccountContext) =>
    bridge
      ? deps.store.listConnections(context).find((connection) => {
          if (connection.platform !== 'woocommerce' || connection.status !== 'active') return false;
          try {
            return canonicalizeStoreUrl(connection.storeUrl).href === bridge.storeUrl;
          } catch {
            return false;
          }
        })
      : undefined;

  const guard = (request: Request, response: Response) => {
    response.set('Cache-Control', 'no-store');
    const user = deps.user(request, response);
    if (!user) return null;
    const context = deps.context(user, response);
    try {
      if (request.method === 'POST' && !deps.csrf(request))
        throw new Error('INVENTORY_PERMISSION_DENIED');
      deps.repo.assertOwner(context);
      return context;
    } catch {
      sendError(response, 403, 'INVENTORY_PERMISSION_DENIED');
      return null;
    }
  };

  const sendResult = (response: Response, movement: InventoryMovement) =>
    response
      .status(movement.status === 'pending' ? 202 : movement.status === 'rejected' ? 409 : 200)
      .json({ movement });

  app.get(`${prefix}/status`, async (request, response) => {
    const context = guard(request, response);
    if (!context) return;
    const connection = activeConnection(context);
    if (!bridge || !connection) {
      response.json({ ready: false });
      return;
    }
    try {
      const result = await bridge.request('/health');
      const ready = result.status === 200 && record(result.body)?.ready === true;
      response.json(ready ? { ready, connectionId: connection.id } : { ready });
    } catch {
      response.json({ ready: false });
    }
  });

  app.get(`${prefix}/movements`, (request, response) => {
    const context = guard(request, response);
    if (!context) return;
    const cursor = request.query.cursor;
    const parsed = inventoryMovementIdSchema.optional().safeParse(cursor);
    if (!parsed.success) {
      sendError(response, 400, 'INVENTORY_INVALID_CURSOR');
      return;
    }
    try {
      response.json(deps.repo.list(context, parsed.data));
    } catch {
      sendError(response, 400, 'INVENTORY_INVALID_CURSOR');
    }
  });

  app.get(`${prefix}/movements/:movementId`, (request, response) => {
    const context = guard(request, response);
    if (!context) return;
    const parsed = inventoryMovementIdSchema.safeParse(request.params.movementId);
    const movement = parsed.success && deps.repo.get(context, parsed.data)?.movement;
    if (!movement) {
      sendError(response, 404, 'INVENTORY_MOVEMENT_NOT_FOUND');
      return;
    }
    response.json({ movement });
  });

  app.post(`${prefix}/movements`, async (request, response) => {
    const context = guard(request, response);
    if (!context) return;
    const parsed = inventoryMovementRequestSchema.safeParse(request.body);
    if (!parsed.success) {
      sendError(response, 400, 'INVENTORY_INVALID_MOVEMENT');
      return;
    }
    const connection = activeConnection(context);
    let saved: ReturnType<InventoryRepository['reserve']>;
    try {
      saved = deps.repo.reserve(context, parsed.data, connection?.id);
    } catch (error) {
      const code = error instanceof Error ? error.message : '';
      if (code === 'INVENTORY_MOVEMENT_CONFLICT') sendError(response, 409, code);
      else if (code === 'INVENTORY_NOT_CONFIGURED') sendError(response, 503, code);
      else if (code === 'INVENTORY_PRODUCT_NOT_FOUND' || code === 'INVENTORY_DUPLICATE_PRODUCT')
        sendError(response, 400, code);
      else sendError(response, 500, 'INVENTORY_STORAGE_UNAVAILABLE');
      return;
    }

    const { movement } = saved;
    if (movement.status !== 'pending') {
      sendResult(response, movement);
      return;
    }
    if (!bridge || connection?.id !== saved.connectionId) {
      sendResult(
        response,
        deps.repo.resolve(context, movement.movementId, {
          error: 'INVENTORY_NOT_CONFIGURED',
          definitive: false,
        }),
      );
      return;
    }

    // A replay in the same process joins the existing request. Independent processes can replay safely at WordPress.
    const key = `${context.accountId}/${movement.movementId}`;
    let requestInFlight = inFlight.get(key);
    if (!requestInFlight) {
      requestInFlight = (async () => {
        let outcome: RemoteOutcome;
        try {
          outcome = remoteOutcome(await bridge.request('/movements', movement), movement);
        } catch {
          outcome = { error: 'INVENTORY_REMOTE_UNAVAILABLE', definitive: false };
        }
        return deps.repo.resolve(context, movement.movementId, outcome);
      })().finally(() => inFlight.delete(key));
      inFlight.set(key, requestInFlight);
    }
    try {
      sendResult(response, await requestInFlight);
    } catch {
      // The pending record survives local errors and the UUID can recover the remote result.
      sendResult(response, { ...movement, error: 'INVENTORY_STORAGE_UNAVAILABLE' });
    }
  });
}
