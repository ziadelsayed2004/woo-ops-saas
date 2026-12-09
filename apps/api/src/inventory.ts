import { lookup } from 'node:dns/promises';
import { existsSync, readFileSync } from 'node:fs';
import { request as httpsRequest } from 'node:https';
import { parseEnv } from 'node:util';
import { assertPublicStoreUrl, canonicalizeStoreUrl } from '@woo-ops/connectors';
import {
  financePinSchema,
  inventoryMovementIdSchema,
  inventoryMovementKindSchema,
  inventoryMovementRequestSchema,
  inventoryMovementResultSchema,
  type InventoryMovement,
  type InventoryMovementResult,
} from '@woo-ops/contracts';
import type {
  AccountContext,
  FinanceRepository,
  InventoryRepository,
  SqliteStore,
} from '@woo-ops/persistence';
import type { Express, Request, Response } from 'express';

type User = { id: string; accountId: string; role: string };
type RemoteBody = { status: number; body: unknown };
type RemoteOutcome =
  | { items: InventoryMovementResult['items'] }
  | { error: string; definitive: boolean; errorProductId?: number };
type BridgeRequest = (route: string, movement?: InventoryMovement) => Promise<RemoteBody>;
type Bridge = { storeUrl: string; request: BridgeRequest };
type BridgeConfigurationError =
  'missing_token' | 'invalid_token' | 'missing_store_url' | 'invalid_store_url';
type BridgeConfiguration = Bridge | { reason: BridgeConfigurationError };

const ACCESS_DURATION_MS = 15 * 60_000;
const MAX_ACCESS_GRANTS = 256;

const storeReadinessDetails = [
  'woocommerce_unavailable',
  'stock_management_disabled',
  'unsupported_storage',
  'transactional_tables_unavailable',
] as const;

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
              resolve({ status, body: null });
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
              } catch {
                resolve({ status, body: null });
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
): BridgeConfiguration => {
  const env = existsSync(envPath) ? parseEnv(readFileSync(envPath, 'utf8')) : {};
  const token = (process.env.WOO_OPS_INVENTORY_TOKEN ?? env.WOO_OPS_INVENTORY_TOKEN)?.trim();
  const url = (process.env.WOO_OPS_INVENTORY_STORE_URL ?? env.WOO_OPS_INVENTORY_STORE_URL)?.trim();
  if (!token) return { reason: 'missing_token' };
  if (!/^[A-Za-z0-9_~+.\/-]{32,256}={0,2}$/u.test(token)) return { reason: 'invalid_token' };
  if (!url) return { reason: 'missing_store_url' };
  try {
    const storeUrl = canonicalizeStoreUrl(url).href;
    return { storeUrl, request: sendToWordPress(storeUrl, token) };
  } catch {
    return { reason: 'invalid_store_url' };
  }
};

function inventoryStatus(result: RemoteBody, connectionId: string) {
  const body = record(result.body);
  if (result.status === 200 && body?.ready === true) return { ready: true, connectionId };
  if (result.status === 401 && body?.code === 'INVENTORY_UNAUTHORIZED')
    return { ready: false, reason: 'unauthorized' };
  if (result.status === 503 && body?.code === 'INVENTORY_NOT_READY') {
    const reportedDetail = record(body.data)?.reason;
    const detail = storeReadinessDetails.find((entry) => entry === reportedDetail);
    return { ready: false, reason: 'store_not_ready', ...(detail && { detail }) };
  }
  if (result.status === 404) return { ready: false, reason: 'plugin_missing' };
  if (
    (result.status >= 300 && result.status < 400) ||
    result.status === 401 ||
    result.status === 403
  )
    return { ready: false, reason: 'request_blocked' };
  return { ready: false, reason: 'remote_unavailable' };
}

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
    pinAttempts: Pick<FinanceRepository, 'unlock'>;
    verifyPin: ((pin: string) => boolean) | undefined;
    binding: (request: Request) => string | undefined;
    store: Pick<SqliteStore, 'listConnections'>;
    bridge: BridgeConfiguration;
    user: (request: Request, response: Response) => User | null;
    context: (user: User, response: Response) => AccountContext;
    csrf: (request: Request) => boolean;
    error: (response: Response, status: number, code: string, message: string) => void;
  },
) {
  const prefix = '/api/v1/inventory';
  const bridge = 'request' in deps.bridge ? deps.bridge : undefined;
  const inFlight = new Map<string, Promise<InventoryMovement>>();
  const grants = new Map<string, { accountId: string; expiresAt: number }>();
  const sessionKey = (accountId: string, userId: string, session: string) =>
    JSON.stringify([accountId, userId, session]);
  const grantExpiry = (key: string, now: number): number | null => {
    const grant = grants.get(key);
    if (!grant) return null;
    if (grant.expiresAt > now) return grant.expiresAt;
    grants.delete(key);
    return null;
  };
  const sendError = (response: Response, status: number, code: string) =>
    deps.error(response, status, code, 'Inventory request could not be completed');
  const activeConnections = (context: AccountContext) =>
    deps.store
      .listConnections(context)
      .filter(
        (connection) => connection.platform === 'woocommerce' && connection.status === 'active',
      );
  const activeConnection = (connections: ReturnType<typeof activeConnections>) =>
    bridge &&
    connections.find((connection) => {
      try {
        return canonicalizeStoreUrl(connection.storeUrl).href === bridge.storeUrl;
      } catch {
        return false;
      }
    });

  const guard = (request: Request, response: Response, requireGrant = true) => {
    response.set('Cache-Control', 'no-store');
    const user = deps.user(request, response);
    if (!user) return null;
    const session = deps.binding(request);
    if (user.role !== 'owner' || !session || (request.method === 'POST' && !deps.csrf(request))) {
      sendError(response, 403, 'INVENTORY_PERMISSION_DENIED');
      return null;
    }
    const context = { ...deps.context(user, response), actorId: user.id };
    try {
      deps.repo.assertOwner(context);
    } catch {
      sendError(response, 403, 'INVENTORY_PERMISSION_DENIED');
      return null;
    }
    const key = sessionKey(user.accountId, user.id, session);
    const now = Date.now();
    const expiresAt = grantExpiry(key, now);
    if (requireGrant && expiresAt === null) {
      sendError(response, 403, 'INVENTORY_LOCKED');
      return null;
    }
    return { context, key, now, expiresAt };
  };

  app.get(`${prefix}/access`, (request, response) => {
    const access = guard(request, response, false);
    if (!access) return;
    response.json({
      unlocked: access.expiresAt !== null,
      configured: deps.verifyPin !== undefined,
      expiresAt: access.expiresAt,
    });
  });

  app.post(`${prefix}/unlock`, (request, response) => {
    const access = guard(request, response, false);
    if (!access) return;
    const verifyPin = deps.verifyPin;
    if (!verifyPin) {
      sendError(response, 503, 'INVENTORY_PIN_NOT_CONFIGURED');
      return;
    }
    const body = financePinSchema.safeParse(request.body);
    if (!body.success) {
      sendError(response, 400, 'INVENTORY_PIN_INVALID');
      return;
    }
    try {
      deps.pinAttempts.unlock(access.context, () => verifyPin(body.data.pin), access.now);
    } catch (error) {
      const code = error instanceof Error ? error.message : '';
      if (code === 'FINANCE_PIN_THROTTLED') sendError(response, 429, 'INVENTORY_PIN_THROTTLED');
      else if (code === 'FINANCE_PIN_INVALID') sendError(response, 400, 'INVENTORY_PIN_INVALID');
      else sendError(response, 503, 'INVENTORY_STORAGE_UNAVAILABLE');
      return;
    }
    for (const [key, grant] of grants) {
      if (grant.expiresAt <= access.now) grants.delete(key);
    }
    if (!grants.has(access.key) && grants.size >= MAX_ACCESS_GRANTS) {
      const oldest = grants.keys().next().value;
      if (oldest) grants.delete(oldest);
    }
    const expiresAt = access.now + ACCESS_DURATION_MS;
    grants.set(access.key, { accountId: access.context.accountId, expiresAt });
    response.json({ unlocked: true, expiresAt });
  });

  app.post(`${prefix}/lock`, (request, response) => {
    const access = guard(request, response, false);
    if (!access) return;
    grants.delete(access.key);
    response.status(204).end();
  });

  const sendResult = (response: Response, movement: InventoryMovement) =>
    response
      .status(movement.status === 'pending' ? 202 : movement.status === 'rejected' ? 409 : 200)
      .json({ movement });

  app.get(`${prefix}/status`, async (request, response) => {
    const access = guard(request, response);
    if (!access) return;
    const { context } = access;
    if ('reason' in deps.bridge) {
      response.json({ ready: false, reason: deps.bridge.reason });
      return;
    }
    const connections = activeConnections(context);
    const connection = activeConnection(connections);
    if (!connection) {
      response.json({
        ready: false,
        reason: connections.length ? 'store_url_mismatch' : 'no_active_connection',
      });
      return;
    }
    try {
      response.json(inventoryStatus(await deps.bridge.request('/health'), connection.id));
    } catch {
      response.json({ ready: false, reason: 'remote_unavailable' });
    }
  });

  app.get(`${prefix}/movements`, (request, response) => {
    const access = guard(request, response);
    if (!access) return;
    const { context } = access;
    const cursor = inventoryMovementIdSchema.optional().safeParse(request.query.cursor);
    if (!cursor.success) {
      sendError(response, 400, 'INVENTORY_INVALID_CURSOR');
      return;
    }
    const kind = inventoryMovementKindSchema.optional().safeParse(request.query.kind);
    if (!kind.success) {
      sendError(response, 400, 'INVENTORY_INVALID_MOVEMENT_KIND');
      return;
    }
    try {
      response.json(deps.repo.list(context, cursor.data, kind.data));
    } catch (error) {
      if (error instanceof Error && error.message === 'INVENTORY_MOVEMENT_NOT_FOUND')
        sendError(response, 400, 'INVENTORY_INVALID_CURSOR');
      else sendError(response, 503, 'INVENTORY_STORAGE_UNAVAILABLE');
    }
  });

  app.get(`${prefix}/movements/:movementId`, (request, response) => {
    const access = guard(request, response);
    if (!access) return;
    const { context } = access;
    const parsed = inventoryMovementIdSchema.safeParse(request.params.movementId);
    const movement = parsed.success && deps.repo.get(context, parsed.data)?.movement;
    if (!movement) {
      sendError(response, 404, 'INVENTORY_MOVEMENT_NOT_FOUND');
      return;
    }
    response.json({ movement });
  });

  app.post(`${prefix}/movements`, async (request, response) => {
    const access = guard(request, response);
    if (!access) return;
    const { context } = access;
    const parsed = inventoryMovementRequestSchema.safeParse(request.body);
    if (!parsed.success) {
      sendError(response, 400, 'INVENTORY_INVALID_MOVEMENT');
      return;
    }
    const connection = bridge && activeConnection(activeConnections(context));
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
  return {
    catalogImageConnectionId(request: Request, context: AccountContext): string | undefined {
      if (!bridge || context.role !== 'owner' || !context.actorId) return undefined;
      const session = deps.binding(request);
      if (
        !session ||
        grantExpiry(sessionKey(context.accountId, context.actorId, session), Date.now()) === null
      )
        return undefined;
      return activeConnection(activeConnections(context))?.id;
    },
    lockAccount(accountId: string) {
      for (const [key, grant] of grants) {
        if (grant.accountId === accountId) grants.delete(key);
      }
    },
  };
}
