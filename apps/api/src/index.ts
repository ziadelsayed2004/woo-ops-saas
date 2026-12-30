import express, {
  type ErrorRequestHandler,
  type Express,
  type Request,
  type Response,
} from 'express';
import { createHash, createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { accessSync, existsSync, mkdirSync, readFileSync, constants as fsConstants } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import {
  bulkCreateSchema,
  bulkPreviewSchema,
  bulkFailuresSchema,
  bulkJobListSchema,
  savedViewCreateSchema,
  savedViewUpdateSchema,
  selectionCreateSchema,
  selectionResolveSchema,
  manualOrderCreateSchema,
  manualOrderTaxPreviewSchema,
  manualOrderUpdateSchema,
  exportProfileCreateSchema,
  exportProfileUpdateSchema,
  exportProfileVersionCreateSchema,
  exportBatchCreateSchema,
  exportPreviewSchema,
  exportMarkOrdersSchema,
  exportUnexportSchema,
  documentTemplateCreateSchema,
  documentTemplateUpdateSchema,
  documentPreviewSchema,
  documentJobCreateSchema,
  documentJobListSchema,
  documentIdentityPolicyUpdateSchema,
  analyticsFilterSchema,
  analyticsRebuildSchema,
  analyticsBreakdownSchema,
  costRuleCreateSchema,
  costRuleUpdateSchema,
  costOverrideCreateSchema,
  fieldMappingCreateSchema,
  fieldMappingBackfillSchema,
  healthResponseSchema,
  accountUpdateSchema,
  accountResetSchema,
  memberRoleUpdateSchema,
  adminCreateSchema,
  adminAccessSchema,
  invitationCreateSchema,
  invitationAcceptSchema,
  passwordChangeSchema,
  passwordResetRequestSchema,
  passwordResetConfirmSchema,
  sessionTargetSchema,
  operationJobListSchema,
  maintenanceJobCreateSchema,
  connectionSyncRequestSchema,
  connectionRotateSchema,
  connectionWebhookSecretSchema,
  connectionDisconnectSchema,
  orderQuerySchema,
  orderLocalWorkflowSchema,
  orderTagSchema,
  orderNoteSchema,
  catalogCategoryIdsSchema,
  customerRecoveryQuerySchema,
  customerRecoveryExportSchema,
} from '@woo-ops/contracts';
import { SqliteStore, ORDER_FILTER_CATALOG, ManualOrderImports } from '@woo-ops/persistence';
import type {
  AccountContext,
  AccountRole,
  BulkAction,
  ManualOrderInput,
  ManualOrderPatch,
  OrderQueryInput,
  OrderSort,
  SavedViewVisibility,
  ExportColumn,
  ExportFormat,
  ExportRowMode,
  ExportProfileVersion,
  DocumentTemplateRecord,
  DocumentBatchStatus,
  AnalyticsFilter,
} from '@woo-ops/persistence';
import {
  canonicalizeStoreUrl,
  assertPublicStoreUrl,
  createAuthorizationUrl,
  encryptCredentialEnvelope,
  encryptSecretEnvelope,
  decryptSecretEnvelope,
} from '@woo-ops/connectors';
import { AuthService, can, recordAudit, hashPassword } from './auth.js';
import { hasAdminPermission } from '@woo-ops/domain';
import { requiredAdminPermissions } from './admin-access.js';
import { verifyWebhookSignature } from '@woo-ops/connectors';
import { generateDocument } from '@woo-ops/documents';
import type { DocumentFormat, DocumentOrder } from '@woo-ops/documents';
import {
  previewExport,
  generateManualImportTemplate,
  parseManualImportWorkbook,
  MANUAL_IMPORT_FILE_LIMIT,
} from '@woo-ops/exports';
import type { ExportProfile as EngineExportProfile } from '@woo-ops/exports';
import { readPrivatePdf, writePrivatePdf } from './document-files.js';
import { createExportEffect } from './export-effect.js';
import { readPrivateExport } from './export-files.js';
import { createDocumentEffect } from './document-effect.js';
import { readPrivateDocumentArtifact } from './document-artifacts.js';
import { createApiJobRunner } from './job-runner.js';
import { createWooSyncEffect, healthCheckWooConnection } from './woo-sync.js';
import { readPaymentProof, writePaymentProof } from './payment-proof-files.js';
import { resolveRuntimePaths } from './runtime-paths.js';
import { migrateLegacyHostingerDatabase } from './legacy-hostinger-migration.js';
import { purgeAccountPrivateFiles } from './account-reset-files.js';
import { FinanceRepository, InventoryRepository } from '@woo-ops/persistence';
import { readFinancePin, registerFinanceRoutes } from './finance.js';
import { readPlusConfig } from './plus-bridge.js';
import { registerPlusPaymob } from './plus-paymob.js';
import { registerCrm } from './crm.js';
import { registerWooPlus } from './woo-plus.js';
import { readInventoryBridge, registerInventoryRoutes, usesStoreBundle } from './inventory.js';
import { createPublicContent } from './public-content.js';
import { registerPublicMcp } from './public-mcp.js';
import { registerPublicWeb, workspacePaths } from './public-web.js';

const port = Number(process.env.PORT ?? 3000);
const runtimePaths = resolveRuntimePaths();
const { dataDirectory, databasePath } = runtimePaths;
const documentStorageRoot = resolve(dataDirectory, 'private-documents');
const exportStorageRoot = resolve(dataDirectory, 'private-exports');
const paymentProofStorageRoot = resolve(dataDirectory, 'private-payment-proofs');
const webDistCandidates = [
  process.env.WOO_OPS_WEB_DIST_DIR ? resolve(process.env.WOO_OPS_WEB_DIST_DIR) : undefined,
  resolve(process.cwd(), 'apps/web/dist'),
  resolve(process.cwd(), '../web/dist'),
  resolve(process.cwd(), '../../apps/web/dist'),
].filter((candidate): candidate is string => candidate !== undefined);

const webDistDirectory = webDistCandidates.find((candidate) =>
  existsSync(resolve(candidate, 'index.html')),
);
const require = createRequire(import.meta.url);
const documentFontPath = process.env.WOO_OPS_DOCUMENT_FONT_PATH
  ? resolve(process.env.WOO_OPS_DOCUMENT_FONT_PATH)
  : require.resolve('dejavu-fonts-ttf/ttf/DejaVuSans.ttf');
const documentFontBytes = new Uint8Array(readFileSync(documentFontPath));
mkdirSync(dataDirectory, { recursive: true });
mkdirSync(dirname(databasePath), { recursive: true });
migrateLegacyHostingerDatabase(runtimePaths);
mkdirSync(documentStorageRoot, { recursive: true });
mkdirSync(exportStorageRoot, { recursive: true });
mkdirSync(paymentProofStorageRoot, { recursive: true });
const store = new SqliteStore(databasePath);
const auth = new AuthService(store.db);
const manualImports = new ManualOrderImports(store);
let manualImportTemplate: Promise<Uint8Array> | null = null;
// Reuse authentication only within one request. Every new request reads current permissions.
const requestUsers = new WeakMap<Request, ReturnType<AuthService['current']>>();
const currentRequestUser = (request: Request): ReturnType<AuthService['current']> => {
  if (requestUsers.has(request)) return requestUsers.get(request) ?? null;
  const user = auth.current(request);
  requestUsers.set(request, user);
  return user;
};
const boundedJobConfig = (
  name: string,
  fallback: number,
  minimum: number,
  maximum: number,
): number | undefined => {
  const raw = process.env[name];
  if (raw === undefined) return undefined;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < minimum || value > maximum)
    throw new Error(`${name}_INVALID`);
  return value === fallback ? undefined : value;
};
const configuredConcurrency = boundedJobConfig('WOO_OPS_JOB_CONCURRENCY', 2, 1, 16);
const configuredLeaseSeconds = boundedJobConfig('WOO_OPS_JOB_LEASE_SECONDS', 60, 5, 3600);
const configuredPollIntervalMs = boundedJobConfig('WOO_OPS_JOB_POLL_MS', 1000, 10, 60_000);
const jobRunner = createApiJobRunner(store, {
  ...(configuredConcurrency === undefined ? {} : { concurrency: configuredConcurrency }),
  ...(configuredLeaseSeconds === undefined ? {} : { leaseSeconds: configuredLeaseSeconds }),
  ...(configuredPollIntervalMs === undefined ? {} : { pollIntervalMs: configuredPollIntervalMs }),
  effects: {
    plus: (job, execution) => plusAccess.effect(job, execution),
    sync: createWooSyncEffect(store),
    export: createExportEffect(store, exportStorageRoot),
    document: createDocumentEffect(store, documentStorageRoot, documentFontBytes),
  },
});
const app: Express = express();
const webPublicUrl = process.env.WEB_PUBLIC_URL ?? 'http://localhost:5173';
const publicSite = createPublicContent(webPublicUrl, workspacePaths);
const automaticSyncMinutes = (() => {
  const raw = Number(process.env.WOO_OPS_SYNC_INTERVAL_MINUTES ?? 15);
  return Number.isInteger(raw) && raw >= 5 && raw <= 1440 ? raw : 15;
})();
const automaticOrderSyncSeconds = (() => {
  const raw = Number(process.env.WOO_OPS_ORDER_SYNC_INTERVAL_SECONDS ?? 60);
  return Number.isInteger(raw) && raw >= 30 && raw <= 3600 ? raw : 60;
})();
const automaticReconcileHours = (() => {
  const raw = Number(process.env.WOO_OPS_RECONCILE_INTERVAL_HOURS ?? 24);
  return Number.isInteger(raw) && raw >= 6 && raw <= 168 ? raw : 24;
})();
const enqueueAutomaticSync = (scope: 'full' | 'orders' = 'full'): void => {
  const intervalMs =
    scope === 'orders' ? automaticOrderSyncSeconds * 1000 : automaticSyncMinutes * 60_000;
  const bucket = Math.floor(Date.now() / intervalMs);
  const reconcileBucket = Math.floor(Date.now() / (automaticReconcileHours * 60 * 60_000));
  const reconcileBoundary =
    bucket % Math.max(1, Math.floor((automaticReconcileHours * 60) / automaticSyncMinutes)) === 0;
  for (const target of store.listAutomaticSyncTargets()) {
    if (store.hasActiveAutomaticSync(target.accountId, target.connectionId)) continue;
    const context: AccountContext = {
      accountId: target.accountId,
      correlationId: `automatic-sync:${bucket}`,
    };
    try {
      store.enqueueJob(context, {
        id: randomUUID(),
        type: scope === 'full' && reconcileBoundary ? 'sync.reconcile' : 'sync.incremental',
        idempotencyKey:
          scope === 'full' && reconcileBoundary
            ? `automatic-reconcile:${target.connectionId}:${reconcileBucket}`
            : `automatic-${scope}:${target.connectionId}:${bucket}`,
        payload: { connectionId: target.connectionId, scope },
        maxAttempts: 5,
      });
    } catch (error) {
      if (!(error instanceof Error) || error.message !== 'JOB_IDEMPOTENCY_CONFLICT')
        console.error('Automatic WooCommerce sync could not be queued');
    }
  }
};
const attempts = new Map<string, { count: number; resetAt: number }>();
const callbackSecret = process.env.SESSION_SECRET ?? 'development-only-session-secret';
if (process.env.NODE_ENV === 'production' && callbackSecret.length < 32)
  throw new Error('SESSION_SECRET_REQUIRED');
const assertWooPrettyPermalinks = async (storeUrl: URL): Promise<void> => {
  try {
    const pretty = await fetch(new URL('/wp-json/', storeUrl), {
      method: 'GET',
      headers: { accept: 'application/json' },
      redirect: 'manual',
      signal: AbortSignal.timeout(8_000),
    });
    if (pretty.status !== 404) return;
    const fallback = await fetch(new URL('/?rest_route=/', storeUrl), {
      method: 'GET',
      headers: { accept: 'application/json' },
      redirect: 'manual',
      signal: AbortSignal.timeout(8_000),
    });
    if (!fallback.ok) return;
    const body = (await fallback.json()) as { namespaces?: unknown };
    if (Array.isArray(body.namespaces) && body.namespaces.includes('wc/v3'))
      throw new Error('WOO_PERMALINKS_BROKEN');
  } catch (error) {
    if (error instanceof Error && error.message === 'WOO_PERMALINKS_BROKEN') throw error;
    // The Woo grant page remains authoritative when the store blocks server-side probing.
  }
};
const stateHash = (nonce: string): string => createHash('sha256').update(nonce).digest('hex');
const signState = (nonce: string): string =>
  `${nonce}.${createHmac('sha256', callbackSecret).update(nonce).digest('base64url')}`;
const readState = (state: string): string | null => {
  const [nonce, signature] = state.split('.');
  if (
    !nonce ||
    !signature ||
    state.length > 220 ||
    !/^[A-Za-z0-9_-]{32,80}$/u.test(nonce) ||
    !/^[A-Za-z0-9_-]{43}$/u.test(signature)
  )
    return null;
  const expected = createHmac('sha256', callbackSecret).update(nonce).digest();
  const received = Buffer.from(signature, 'base64url');
  return received.length === expected.length && timingSafeEqual(received, expected) ? nonce : null;
};
type CurrentUser = { id: string; accountId: string; role: string };
const correlationId = (response: Response): string =>
  String(response.getHeader('x-correlation-id') ?? randomUUID());
const sendApiError = (response: Response, status: number, code: string, message: string): void => {
  response.status(status).json({
    error: { code, message, correlationId: correlationId(response) },
  });
};
const authenticatedUser = (request: Request, response: Response): CurrentUser | null => {
  const user = currentRequestUser(request);
  if (!user) {
    sendApiError(response, 401, 'AUTH_UNAUTHENTICATED', 'Authentication required');
    return null;
  }
  return user;
};
const verifySensitiveActionPassword = (
  user: CurrentUser,
  currentPassword: string,
  response: Response,
): boolean => {
  const key = `sensitive-action:${user.accountId}:${user.id}`;
  const current = attempts.get(key);
  if (current && current.resetAt > Date.now() && current.count >= 5) {
    sendApiError(response, 429, 'AUTH_RATE_LIMITED', 'Too many password attempts');
    return false;
  }
  try {
    auth.verifyCurrentPassword(user.id, user.accountId, currentPassword);
    attempts.delete(key);
    return true;
  } catch {
    if (!current || current.resetAt <= Date.now())
      attempts.set(key, { count: 1, resetAt: Date.now() + 15 * 60_000 });
    else current.count += 1;
    sendApiError(response, 400, 'AUTH_INVALID_CREDENTIALS', 'Current password is incorrect');
    return false;
  }
};
const operationContext = (user: CurrentUser, response: Response): AccountContext => ({
  accountId: user.accountId,
  actorId: user.id,
  role: ['owner', 'admin', 'operator', 'viewer'].includes(user.role)
    ? (user.role as AccountRole)
    : 'viewer',
  correlationId: correlationId(response),
});
const operationStatus = (error: unknown): number => {
  const code = error instanceof Error ? error.message : '';
  if (code === 'MEMBER_PERMISSIONS_INVALID') return 400;
  if (code.includes('PERMISSION')) return 403;
  if (code.includes('NOT_FOUND')) return 404;
  if (code.includes('CONFLICT') || code.includes('EXPIRED') || code.includes('RETRY')) return 409;
  return 400;
};
const sendOperationError = (response: Response, error: unknown): void => {
  sendApiError(
    response,
    operationStatus(error),
    error instanceof Error ? error.message : 'OPERATIONS_INVALID',
    'Operation request could not be completed',
  );
};
const requireOperationWrite = (request: Request, response: Response): CurrentUser | null => {
  const user = authenticatedUser(request, response);
  if (!user) return null;
  if (!can(user.role, 'operations:write') || !auth.csrfValid(request)) {
    sendApiError(response, 403, 'FORBIDDEN', 'Permission or CSRF validation failed');
    return null;
  }
  return user;
};
const requireConnectionAdmin = (request: Request, response: Response): CurrentUser | null => {
  const user = authenticatedUser(request, response);
  if (!user) return null;
  if (!can(user.role, 'account:write') || !auth.csrfValid(request)) {
    sendApiError(
      response,
      403,
      'FORBIDDEN',
      'Administrator permission or CSRF validation required',
    );
    return null;
  }
  return user;
};
type AnalyticsRequestFilter = {
  from?: string | undefined;
  to?: string | undefined;
  source?: 'woo' | 'manual' | 'combined' | undefined;
  currency?: string | undefined;
  store?: string | undefined;
  status?: string | undefined;
  shippingMethod?: string | undefined;
  product?: string | undefined;
  category?: string | undefined;
  author?: string | undefined;
};
const analyticsFilterInput = (value: AnalyticsRequestFilter): AnalyticsFilter => ({
  ...(value.from === undefined ? {} : { from: value.from }),
  ...(value.to === undefined ? {} : { to: value.to }),
  ...(value.source === undefined ? {} : { source: value.source }),
  ...(value.currency === undefined ? {} : { currency: value.currency }),
  ...(value.store === undefined ? {} : { store: value.store }),
  ...(value.status === undefined ? {} : { status: value.status }),
  ...(value.shippingMethod === undefined ? {} : { shippingMethod: value.shippingMethod }),
  ...(value.product === undefined ? {} : { product: value.product }),
  ...(value.category === undefined ? {} : { category: value.category }),
  ...(value.author === undefined ? {} : { author: value.author }),
});

const documentTemplateForEngine = (template: DocumentTemplateRecord) => ({
  id: template.id,
  version: template.version,
  name: template.name,
  companyName: template.companyName,
  ...(template.companyAddress === null ? {} : { companyAddress: template.companyAddress }),
  ...(template.footerText === null ? {} : { footerText: template.footerText }),
  locale: template.locale,
  direction: template.direction,
  ...(template.body ? { body: template.body } : {}),
  ...(documentFontBytes ? { fontBytes: documentFontBytes } : {}),
});

const exportProfileForEngine = (version: ExportProfileVersion): EngineExportProfile => ({
  id: version.id,
  name: `Woo Ops export ${version.version}`,
  version: version.version,
  format: version.format,
  rowMode: version.rowMode,
  columns: version.columns,
  filenameTemplate: version.filenameTemplate,
  ...(Object.keys(version.config).length === 0 ? {} : { config: version.config }),
});

const documentFormatForAction = (
  action: 'generate-invoice' | 'generate-thermal' | 'generate-label' | 'print-documents',
): DocumentFormat | undefined =>
  action === 'generate-invoice'
    ? 'a4'
    : action === 'generate-thermal'
      ? 'thermal-80mm'
      : action === 'generate-label'
        ? 'label-100x150mm'
        : undefined;

const inventoryBridge = readInventoryBridge();
const { bridge: plusBridge, pairing } = readPlusConfig();
const imageOrigin = (bridge?: { storeUrl: string }) => {
  const origin = bridge && new URL(bridge.storeUrl).origin;
  return origin && /^https:\/\/[a-z0-9.-]+$/iu.test(origin) ? origin : undefined;
};
const catalogImageOrigin = imageOrigin('storeUrl' in inventoryBridge ? inventoryBridge : undefined);
const configuredImageOrigins = [
  ...new Set([catalogImageOrigin, imageOrigin(plusBridge)].filter(Boolean)),
].join(' ');
app.disable('x-powered-by');
app.use((request, response, next) => {
  // A paired store can serve product images without a server-wide Plus URL.
  let imageOrigins = configuredImageOrigins;
  if (
    !plusBridge &&
    request.method === 'GET' &&
    (workspacePaths.includes(request.path) || request.path === '/')
  ) {
    response.vary('Cookie');
    const user = currentRequestUser(request);
    if (user?.role === 'owner') {
      const sites = store.listConnections(operationContext(user, response)).flatMap((c) => {
        if (c.platform !== 'woocommerce' || c.status !== 'active') return [];
        try {
          const origin = canonicalizeStoreUrl(c.storeUrl).origin;
          return /^https:\/\/[a-z0-9.-]+$/iu.test(origin) ? [origin] : [];
        } catch {
          return [];
        }
      });
      imageOrigins = [...new Set([configuredImageOrigins, ...sites].filter(Boolean))].join(' ');
    }
  }
  response.setHeader('X-Content-Type-Options', 'nosniff');
  response.setHeader('X-Frame-Options', 'DENY');
  response.setHeader('Referrer-Policy', 'no-referrer');
  response.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
  response.setHeader(
    'Content-Security-Policy',
    "default-src 'self'; style-src 'self' 'unsafe-inline'; base-uri 'self'; frame-ancestors 'none'; object-src 'none'; form-action 'self'" +
      (imageOrigins ? `; img-src 'self' ${imageOrigins}` : ''),
  );
  if (process.env.NODE_ENV === 'production')
    response.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  next();
});
app.use((request, response, next) => {
  response.setHeader('x-correlation-id', randomUUID());
  if (/^\/api(?:\/|$)/iu.test(request.path)) {
    response.setHeader('Cache-Control', 'no-store');
    response.setHeader('X-Robots-Tag', 'noindex');
  }
  next();
});
registerPublicMcp(app, { origin: publicSite.origin, resources: publicSite.pages });
app.post('/api/v1/crm/exports', express.json({ limit: '2mb' }));
app.use(
  express.json({
    type: (request) =>
      !/^\/api\/v1\/woo-plus\/media\/?(?:\?|$)/i.test(request.url ?? '') &&
      /^application\/json(?:[;\s]|$)/i.test(request.headers['content-type'] ?? ''),
    limit: '256kb',
    verify: (request, _response, buffer) => {
      (request as Request & { rawBody?: Buffer }).rawBody = Buffer.from(buffer);
    },
  }),
);
app.use((request, response, next) => {
  const hasBody = Number(request.headers['content-length'] ?? 0) > 0;
  if (
    request.path.startsWith('/api/') &&
    hasBody &&
    ['POST', 'PATCH', 'PUT', 'DELETE'].includes(request.method) &&
    !String(request.headers['content-type'] ?? '')
      .toLowerCase()
      .includes('application/json') &&
    !(
      (request.path.endsWith('/payment-proof') ||
        /^\/api\/v1\/finance\/entries\/[^/]+\/attachment$/iu.test(request.path)) &&
      ['image/jpeg', 'image/png', 'application/pdf'].includes(
        String(request.headers['content-type'] ?? '').toLowerCase(),
      )
    ) &&
    !(
      request.path.toLowerCase().replace(/\/+$/u, '') === '/api/v1/manual-orders/imports/preview' &&
      String(request.headers['content-type'] ?? '').toLowerCase() ===
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
    )
  ) {
    sendApiError(response, 415, 'CONTENT_TYPE_NOT_SUPPORTED', 'JSON request body required');
    return;
  }
  next();
});
app.use((request, response, next) => {
  const origin = request.header('origin');
  if (
    ['POST', 'PATCH', 'PUT', 'DELETE'].includes(request.method) &&
    origin &&
    origin !== webPublicUrl
  ) {
    response.status(403).json({
      error: {
        code: 'ORIGIN_NOT_ALLOWED',
        message: 'Request origin is not allowed',
        correlationId: response.getHeader('x-correlation-id'),
      },
    });
    return;
  }
  next();
});
app.use((request, response, next) => {
  // Express routes are case-insensitive and accept trailing slashes by default.
  const path = request.path.toLowerCase().replace(/\/+$/u, '');
  if (
    !path.startsWith('/api/v1/') ||
    path.startsWith('/api/v1/auth/') ||
    path.startsWith('/api/v1/webhooks/') ||
    path === '/api/v1/connections/woocommerce/return'
  ) {
    next();
    return;
  }
  const user = currentRequestUser(request);
  if (!user || user.role === 'owner' || user.permissions == null) {
    next();
    return;
  }
  const required = requiredAdminPermissions(path, request.method, request.body?.action);
  if (
    required === 'owner' ||
    !required.every((permission) => hasAdminPermission(user, permission))
  ) {
    sendApiError(
      response,
      403,
      'ADMIN_PERMISSION_DENIED',
      'This action is not allowed for this administrator',
    );
    return;
  }
  next();
});
const financeRepository = new FinanceRepository(store.db);
const verifyFinancePin = readFinancePin();
const financeAccess = registerFinanceRoutes(app, {
  repo: financeRepository,
  verifyPin: verifyFinancePin,
  user: authenticatedUser,
  context: operationContext,
  binding: (request) => auth.sessionBinding(request),
  active: (request) => auth.current(request)?.role === 'owner',
  csrf: (request) => auth.csrfValid(request),
  error: sendApiError,
});
const crmAccess = registerCrm(app, {
  store,
  storageRoot: exportStorageRoot,
  verifyPin: verifyFinancePin,
  user: authenticatedUser,
  context: operationContext,
  binding: (request) => auth.sessionBinding(request),
  csrf: (request) => auth.csrfValid(request),
  error: sendApiError,
});
const plusAccess = registerWooPlus(app, {
  store,
  bridge: plusBridge,
  pairing,
  pinAttempts: financeRepository,
  verifyPin: verifyFinancePin,
  user: authenticatedUser,
  context: operationContext,
  binding: (request) => auth.sessionBinding(request),
  csrf: (request) => auth.csrfValid(request),
  error: sendApiError,
});
const inventoryAccess = registerInventoryRoutes(app, {
  repo: new InventoryRepository(store.db),
  plusGuard: plusAccess.guard,
  pinAttempts: financeRepository,
  verifyPin: verifyFinancePin,
  binding: (request) => auth.sessionBinding(request),
  store,
  bridge: inventoryBridge,
  user: authenticatedUser,
  context: operationContext,
  csrf: (request) => auth.csrfValid(request),
  error: sendApiError,
});
registerPlusPaymob(app, {
  db: store.db.native,
  guard: plusAccess.guard,
  bridge: plusAccess.bridge,
  error: sendApiError,
});
const healthBody = (): {
  body: ReturnType<typeof healthResponseSchema.parse>;
  healthy: boolean;
} => {
  const health = store.healthSnapshot();
  let storageHealthy = true;
  try {
    accessSync(dataDirectory, fsConstants.R_OK | fsConstants.W_OK);
  } catch {
    storageHealthy = false;
  }
  const healthy = health.database === 'connected' && health.schemaVersion >= 15 && storageHealthy;
  return {
    healthy,
    body: healthResponseSchema.parse({
      status: healthy ? 'ok' : 'degraded',
      service: 'api',
      database: health.database,
      version: '0.1.0',
      schemaVersion: health.schemaVersion,
      queue: health.queue,
      persistence: {
        mode: runtimePaths.persistenceMode,
        durable: runtimePaths.durable,
      },
    }),
  };
};
app.get(['/health', '/ready'], (_request, response) => {
  const result = healthBody();
  response
    .set('X-Robots-Tag', 'noindex')
    .status(result.healthy ? 200 : 503)
    .json(result.body);
});
app.get('/api/v1/operations/health', (request, response) => {
  const user = authenticatedUser(request, response);
  if (!user) return;
  try {
    response.json({
      health: store.accountHealthSnapshot(operationContext(user, response)),
      runner: {
        running: jobRunner.isRunning,
        active: jobRunner.activeCount,
        registeredTypes: jobRunner.registeredTypes,
      },
    });
  } catch (error) {
    sendOperationError(response, error);
  }
});
const operationJobPaging = (request: Request) =>
  operationJobListSchema.safeParse({
    cursor: request.query.cursor === undefined ? undefined : String(request.query.cursor),
    limit: request.query.limit === undefined ? undefined : Number(request.query.limit),
    status: request.query.status === undefined ? undefined : String(request.query.status),
    type: request.query.type === undefined ? undefined : String(request.query.type),
  });
const operationJobInput = (value: {
  cursor?: string | null | undefined;
  limit?: number | undefined;
  status?: 'queued' | 'running' | 'succeeded' | 'failed' | 'dead-lettered' | undefined;
  type?:
    | 'webhook.process'
    | 'sync.initial'
    | 'sync.incremental'
    | 'sync.reconcile'
    | 'bulk.process'
    | 'woo-plus.save'
    | 'manual.import'
    | 'export.generate'
    | 'document.generate'
    | 'analytics.rebuild'
    | 'field-mapping.backfill'
    | 'backup.create'
    | 'maintenance'
    | undefined;
}) => ({
  ...(value.cursor === undefined ? {} : { cursor: value.cursor }),
  ...(value.limit === undefined ? {} : { limit: value.limit }),
  ...(value.status === undefined ? {} : { status: value.status }),
  ...(value.type === undefined ? {} : { type: value.type }),
});
app.get('/api/v1/operations/jobs', (request, response) => {
  const user = authenticatedUser(request, response);
  if (!user) return;
  const parsed = operationJobPaging(request);
  if (!parsed.success) {
    sendApiError(response, 400, 'JOB_LIST_INPUT_INVALID', 'Job list input is invalid');
    return;
  }
  try {
    response.json(store.listJobs(operationContext(user, response), operationJobInput(parsed.data)));
  } catch (error) {
    sendOperationError(response, error);
  }
});
app.get('/api/v1/operations/jobs/:jobId', (request, response) => {
  const user = authenticatedUser(request, response);
  if (!user) return;
  try {
    response.json({ job: store.getJob(operationContext(user, response), request.params.jobId) });
  } catch (error) {
    sendOperationError(response, error);
  }
});
app.post('/api/v1/operations/jobs/:jobId/cancel', (request, response) => {
  const user = requireOperationWrite(request, response);
  if (!user) return;
  try {
    store.cancelJob(operationContext(user, response), request.params.jobId);
    response.json({ job: store.getJob(operationContext(user, response), request.params.jobId) });
  } catch (error) {
    sendOperationError(response, error);
  }
});
app.get('/api/v1/operations/dead-letters', (request, response) => {
  const user = authenticatedUser(request, response);
  if (!user) return;
  const parsed = operationJobPaging(request);
  if (!parsed.success) {
    sendApiError(response, 400, 'DEAD_LETTER_LIST_INPUT_INVALID', 'Dead-letter input is invalid');
    return;
  }
  try {
    response.json(
      store.listDeadLetters(operationContext(user, response), operationJobInput(parsed.data)),
    );
  } catch (error) {
    sendOperationError(response, error);
  }
});
app.post('/api/v1/operations/dead-letters/:jobId/replay', (request, response) => {
  const user = requireOperationWrite(request, response);
  if (!user) return;
  try {
    response.json({
      job: store.replayDeadLetter(operationContext(user, response), request.params.jobId),
    });
  } catch (error) {
    sendOperationError(response, error);
  }
});
app.get('/api/v1/operations/usage', (request, response) => {
  const user = authenticatedUser(request, response);
  if (!user) return;
  try {
    response.json({ usage: store.getJobUsage(operationContext(user, response)) });
  } catch (error) {
    sendOperationError(response, error);
  }
});
app.post('/api/v1/orders/query', (request, response) => {
  const user = currentRequestUser(request);
  if (!user) {
    response.status(401).json({
      error: {
        code: 'AUTH_UNAUTHENTICATED',
        message: 'Authentication required',
        correlationId: String(response.getHeader('x-correlation-id')),
      },
    });
    return;
  }
  const parsed = orderQuerySchema.safeParse(request.body ?? {});
  if (!parsed.success) {
    response.status(400).json({
      error: {
        code: 'ORDER_QUERY_INVALID',
        message: 'Invalid order query',
        correlationId: String(response.getHeader('x-correlation-id')),
      },
    });
    return;
  }
  try {
    const result = store.queryOrders(
      {
        accountId: user.accountId,
        actorId: user.id,
        correlationId: String(response.getHeader('x-correlation-id')),
      },
      parsed.data as OrderQueryInput,
    );
    response.json(result);
  } catch (error) {
    const code =
      error instanceof Error && error.message.startsWith('ORDER_')
        ? error.message
        : 'ORDER_QUERY_INVALID';
    response.status(400).json({
      error: {
        code,
        message: 'Invalid order query',
        correlationId: String(response.getHeader('x-correlation-id')),
      },
    });
  }
});
app.get('/api/v1/orders/filter-catalog', (request, response) => {
  const user = authenticatedUser(request, response);
  if (!user) return;
  response.json({
    fields: ORDER_FILTER_CATALOG,
    sorts: [
      'remoteCreatedAt',
      'remoteModifiedAt',
      'createdAt',
      'updatedAt',
      'orderNumber',
      'grandTotalMinor',
      'id',
    ],
  });
});
app.get('/api/v1/customers', (request, response) => {
  const user = authenticatedUser(request, response);
  if (!user) return;
  const limit = request.query.limit === undefined ? undefined : Number(request.query.limit);
  try {
    response.json(
      store.listWooCustomers(operationContext(user, response), {
        ...(request.query.search === undefined ? {} : { search: String(request.query.search) }),
        ...(request.query.productId === undefined
          ? {}
          : { productId: String(request.query.productId) }),
        ...(request.query.cursor === undefined ? {} : { cursor: String(request.query.cursor) }),
        ...(limit === undefined ? {} : { limit }),
      }),
    );
  } catch (error) {
    sendOperationError(response, error);
  }
});
app.get('/api/v1/customer-recovery', (request, response) => {
  const user = authenticatedUser(request, response);
  if (!user) return;
  const parsed = customerRecoveryQuerySchema.safeParse(request.query);
  if (!parsed.success) {
    sendApiError(response, 400, 'CUSTOMER_REPORT_INPUT_INVALID', 'Invalid report filter');
    return;
  }
  try {
    response.json(store.listCustomerRecovery(operationContext(user, response), parsed.data));
  } catch (error) {
    sendOperationError(response, error);
  }
});
app.post('/api/v1/customer-recovery/reports', (request, response) => {
  const user = requireOperationWrite(request, response);
  if (!user) return;
  const parsed = customerRecoveryExportSchema.safeParse(request.body);
  if (!parsed.success) {
    sendApiError(response, 400, 'CUSTOMER_REPORT_INPUT_INVALID', 'Invalid report request');
    return;
  }
  try {
    response.status(202).json({
      report: store.createCustomerRecoveryReport(operationContext(user, response), parsed.data),
    });
  } catch (error) {
    sendOperationError(response, error);
  }
});
app.get('/api/v1/customer-recovery/reports', (request, response) => {
  const user = authenticatedUser(request, response);
  if (!user) return;
  try {
    if (request.query.cursor !== undefined && typeof request.query.cursor !== 'string')
      throw new Error('CUSTOMER_REPORT_CURSOR_INVALID');
    response.json(
      store.listCustomerRecoveryReportPage(operationContext(user, response), {
        ...(request.query.limit === undefined ? {} : { limit: Number(request.query.limit) }),
        ...(request.query.cursor === undefined ? {} : { cursor: request.query.cursor }),
      }),
    );
  } catch (error) {
    sendOperationError(response, error);
  }
});
app.get('/api/v1/customer-recovery/reports/:reportId', (request, response) => {
  const user = authenticatedUser(request, response);
  if (!user) return;
  try {
    response.json({
      report: store.getCustomerRecoveryReport(
        operationContext(user, response),
        request.params.reportId,
      ),
    });
  } catch (error) {
    sendOperationError(response, error);
  }
});
app.delete('/api/v1/customer-recovery/reports/:reportId', (request, response) => {
  const user = requireOperationWrite(request, response);
  if (!user) return;
  try {
    store.deleteCustomerRecoveryReportHistory(
      operationContext(user, response),
      request.params.reportId,
    );
    response.status(204).end();
  } catch (error) {
    sendOperationError(response, error);
  }
});
app.get('/api/v1/customer-recovery/reports/:reportId/download', (request, response) => {
  const user = authenticatedUser(request, response);
  if (!user) return;
  try {
    const file = store.customerRecoveryDownload(
      operationContext(user, response),
      request.params.reportId,
    );
    const bytes = readPrivateExport(exportStorageRoot, file.filePath, file.checksum);
    response.setHeader(
      'Content-Disposition',
      `attachment; filename="${file.filename.replace(/[^A-Za-z0-9._-]/gu, '_')}"`,
    );
    response.setHeader(
      'Content-Type',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    );
    response.setHeader('Cache-Control', 'private, no-store');
    response.setHeader('X-Content-Type-Options', 'nosniff');
    response.send(bytes);
  } catch (error) {
    sendOperationError(response, error);
  }
});
app.get('/api/v1/customers/:customerKey', (request, response) => {
  const user = authenticatedUser(request, response);
  if (!user) return;
  const limit = request.query.limit === undefined ? undefined : Number(request.query.limit);
  try {
    const customer = store.getWooCustomer(
      operationContext(user, response),
      request.params.customerKey,
      limit === undefined ? {} : { limit },
    );
    if (!customer) {
      sendApiError(response, 404, 'CUSTOMER_NOT_FOUND', 'Customer not found');
      return;
    }
    response.json({ customer });
  } catch (error) {
    sendOperationError(response, error);
  }
});
app.get('/api/v1/orders/:orderId', (request, response) => {
  const user = currentRequestUser(request);
  if (!user) {
    response.status(401).json({
      error: {
        code: 'AUTH_UNAUTHENTICATED',
        message: 'Authentication required',
        correlationId: String(response.getHeader('x-correlation-id')),
      },
    });
    return;
  }
  const order = store.getOrder(
    {
      accountId: user.accountId,
      actorId: user.id,
      correlationId: String(response.getHeader('x-correlation-id')),
    },
    request.params.orderId,
  );
  if (!order) {
    response.status(404).json({
      error: {
        code: 'ORDER_NOT_FOUND',
        message: 'Order not found',
        correlationId: String(response.getHeader('x-correlation-id')),
      },
    });
    return;
  }
  response.json({
    order:
      order.origin === 'manual'
        ? {
            ...order,
            hasPaymentProof: Boolean(
              store.getManualPaymentProof(operationContext(user, response), request.params.orderId),
            ),
          }
        : order,
  });
});
app.get('/api/v1/orders/:orderId/timeline', (request, response) => {
  const user = authenticatedUser(request, response);
  if (!user) return;
  const limit = request.query.limit === undefined ? undefined : Number(request.query.limit);
  try {
    response.json({
      timeline: store.listOrderTimeline(operationContext(user, response), request.params.orderId, {
        ...(request.query.cursor ? { cursor: String(request.query.cursor) } : {}),
        ...(limit === undefined ? {} : { limit }),
      }),
    });
  } catch (error) {
    sendOperationError(response, error);
  }
});
app.post('/api/v1/orders/:orderId/resync', (request, response) => {
  const user = requireOperationWrite(request, response);
  if (!user) return;
  try {
    response.status(202).json({
      resync: store.enqueueOrderResync(operationContext(user, response), request.params.orderId),
    });
  } catch (error) {
    sendOperationError(response, error);
  }
});
app.patch('/api/v1/orders/:orderId/local-workflow', (request, response) => {
  const user = requireOperationWrite(request, response);
  if (!user) return;
  const parsed = orderLocalWorkflowSchema.safeParse(request.body);
  if (!parsed.success) {
    sendApiError(response, 400, 'ORDER_WORKFLOW_INVALID', 'Order workflow data is invalid');
    return;
  }
  try {
    response.json({
      order: store.updateOrderLocalWorkflow(
        operationContext(user, response),
        request.params.orderId,
        parsed.data,
      ),
    });
  } catch (error) {
    sendOperationError(response, error);
  }
});
app.post('/api/v1/orders/:orderId/tags', (request, response) => {
  const user = requireOperationWrite(request, response);
  if (!user) return;
  const parsed = orderTagSchema.safeParse(request.body);
  if (!parsed.success) {
    sendApiError(response, 400, 'ORDER_TAG_INVALID', 'Order tag data is invalid');
    return;
  }
  try {
    response.json({
      order: store.addOrderTag(
        operationContext(user, response),
        request.params.orderId,
        parsed.data,
      ),
    });
  } catch (error) {
    sendOperationError(response, error);
  }
});
app.delete('/api/v1/orders/:orderId/tags/:tag', (request, response) => {
  const user = requireOperationWrite(request, response);
  if (!user) return;
  const parsed = orderTagSchema.safeParse({
    tag: request.params.tag,
    version: request.body?.version,
  });
  if (!parsed.success) {
    sendApiError(response, 400, 'ORDER_TAG_INVALID', 'Order tag data is invalid');
    return;
  }
  try {
    response.json({
      order: store.removeOrderTag(
        operationContext(user, response),
        request.params.orderId,
        parsed.data,
      ),
    });
  } catch (error) {
    sendOperationError(response, error);
  }
});
app.post('/api/v1/orders/:orderId/notes', (request, response) => {
  const user = requireOperationWrite(request, response);
  if (!user) return;
  const parsed = orderNoteSchema.safeParse(request.body);
  if (!parsed.success) {
    sendApiError(response, 400, 'ORDER_NOTE_INVALID', 'Order note data is invalid');
    return;
  }
  try {
    response.status(201).json({
      order: store.addOrderNote(
        operationContext(user, response),
        request.params.orderId,
        parsed.data,
      ),
    });
  } catch (error) {
    sendOperationError(response, error);
  }
});
app.get('/api/v1/manual-orders/imports/template', async (request, response) => {
  const user = authenticatedUser(request, response);
  if (!user) return;
  if (!can(user.role, 'operations:write')) {
    sendApiError(response, 403, 'FORBIDDEN', 'Write access required');
    return;
  }
  try {
    manualImportTemplate ??= generateManualImportTemplate();
    const bytes = await manualImportTemplate;
    response.setHeader(
      'Content-Type',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    );
    response.setHeader(
      'Content-Disposition',
      'attachment; filename="manual-orders-import-template.xlsx"',
    );
    response.send(Buffer.from(bytes));
  } catch {
    manualImportTemplate = null;
    sendApiError(response, 400, 'MANUAL_IMPORT_FILE_INVALID', 'Template could not be generated');
  }
});
app.post(
  '/api/v1/manual-orders/imports/preview',
  (request, response, next) => {
    const user = requireOperationWrite(request, response);
    if (!user) return;
    const key = `manual-import:${user.accountId}`;
    const current = attempts.get(key);
    if (current && current.resetAt > Date.now() && current.count >= 10) {
      sendApiError(
        response,
        429,
        'MANUAL_IMPORT_RATE_LIMITED',
        'Please wait before uploading another workbook',
      );
      return;
    }
    if (!current || current.resetAt <= Date.now())
      attempts.set(key, { count: 1, resetAt: Date.now() + 60000 });
    else current.count += 1;
    next();
  },
  express.raw({
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    limit: MANUAL_IMPORT_FILE_LIMIT,
  }),
  async (request, response) => {
    const user = requireOperationWrite(request, response);
    if (!user) return;
    if (!Buffer.isBuffer(request.body)) {
      sendApiError(response, 400, 'MANUAL_IMPORT_FILE_INVALID', 'Upload an XLSX workbook');
      return;
    }
    try {
      const parsed = await parseManualImportWorkbook(request.body);
      if (parsed.issues.length) {
        response.json({ issues: parsed.issues, batch: null });
        return;
      }
      response.json(manualImports.preview(operationContext(user, response), parsed.rows));
    } catch (error) {
      sendOperationError(response, error);
    }
  },
);
app.get('/api/v1/manual-orders/imports/:importId', (request, response) => {
  const user = authenticatedUser(request, response);
  if (!user) return;
  try {
    response.json({
      batch: manualImports.status(operationContext(user, response), request.params.importId),
    });
  } catch (error) {
    sendOperationError(response, error);
  }
});
for (const action of ['commit', 'cancel'] as const)
  app.post(`/api/v1/manual-orders/imports/:importId/${action}`, (request, response) => {
    const user = requireOperationWrite(request, response);
    if (!user) return;
    try {
      response.status(action === 'commit' ? 202 : 200).json({
        batch: manualImports[action](operationContext(user, response), request.params.importId),
      });
    } catch (error) {
      sendOperationError(response, error);
    }
  });
app.post('/api/v1/manual-orders', (request, response) => {
  const user = requireOperationWrite(request, response);
  if (!user) return;
  const parsed = manualOrderCreateSchema.safeParse(request.body);
  if (!parsed.success) {
    sendApiError(response, 400, 'MANUAL_ORDER_INVALID', 'Manual order data is invalid');
    return;
  }
  try {
    const order = store.createManualOrder(operationContext(user, response), {
      ...(parsed.data as ManualOrderInput),
      localStatus: 'confirmed',
    });
    response.status(201).json({ order });
  } catch (error) {
    sendOperationError(response, error);
  }
});
app.get('/api/v1/catalog', (request, response) => {
  const user = authenticatedUser(request, response);
  if (!user) return;
  const categoryIds = catalogCategoryIdsSchema.safeParse(request.query.categoryId);
  if (!categoryIds.success) {
    sendApiError(response, 400, 'CATALOG_CATEGORY_IDS_INVALID', 'Category selection is invalid');
    return;
  }
  try {
    const bundle = usesStoreBundle(request) ? plusAccess.guard(request, response) : undefined;
    if (bundle === null) return;
    const context = bundle?.context ?? operationContext(user, response);
    const origin = bundle ? imageOrigin(bundle.bridge) : catalogImageOrigin;
    const imageConnectionId =
      request.query.includeImages === '1' && origin
        ? (bundle?.connectionId ?? inventoryAccess.catalogImageConnectionId(request, context))
        : undefined;
    response.json(
      store.listCatalog(context, {
        categoryIds: categoryIds.data,
        ...(bundle && { connectionId: bundle.connectionId }),
        ...(imageConnectionId && origin
          ? { images: { origin, connectionId: imageConnectionId } }
          : {}),
        ...(request.query.search === undefined ? {} : { search: String(request.query.search) }),
        ...(request.query.kind === undefined
          ? {}
          : {
              kind: String(request.query.kind) as
                'product' | 'variation' | 'category' | 'tag' | 'shipping_class',
            }),
        ...(request.query.category === undefined
          ? {}
          : { category: String(request.query.category) }),
        ...(request.query.stockStatus === undefined
          ? {}
          : {
              stockStatus: String(request.query.stockStatus) as
                'instock' | 'outofstock' | 'onbackorder',
            }),
        ...(request.query.backorders === undefined
          ? {}
          : { backorders: String(request.query.backorders) as 'no' | 'notify' | 'yes' }),
        ...(request.query.visibility === undefined
          ? {}
          : {
              visibility: String(request.query.visibility) as
                'visible' | 'catalog' | 'search' | 'hidden',
            }),
        ...(request.query.cursor === undefined ? {} : { cursor: String(request.query.cursor) }),
        ...(request.query.limit === undefined ? {} : { limit: Number(request.query.limit) }),
      }),
    );
  } catch (error) {
    sendOperationError(response, error);
  }
});
app.post('/api/v1/manual-orders/tax-preview', (request, response) => {
  const user = authenticatedUser(request, response);
  if (!user) return;
  const parsed = manualOrderTaxPreviewSchema.safeParse(request.body);
  if (!parsed.success) {
    sendApiError(response, 400, 'MANUAL_ORDER_INVALID', 'Manual order data is invalid');
    return;
  }
  try {
    const preview = store.previewManualOrderTaxes(
      operationContext(user, response),
      parsed.data as ManualOrderInput,
    );
    response.json({
      amounts: preview.amounts,
      lines: preview.lines,
      taxLines: preview.taxLines,
      policyHash: preview.taxSnapshot?.policyHash,
    });
  } catch (error) {
    sendOperationError(response, error);
  }
});
app.get('/api/v1/manual-orders/config', (request, response) => {
  const user = authenticatedUser(request, response);
  if (!user) return;
  try {
    const context = operationContext(user, response);
    const wooRates = store.listWooShippingRates(context);
    const taxes = store.getWooTaxPolicy(context);
    const taxError =
      taxes.error ??
      (!taxes.policy || !taxes.syncedAt
        ? 'STORE_TAX_NOT_SYNCED'
        : Date.now() - Date.parse(taxes.syncedAt) > 24 * 60 * 60 * 1000
          ? 'STORE_TAX_SETTINGS_STALE'
          : null);
    const raw = process.env.WOO_OPS_EGYPT_SHIPPING_RATES_JSON ?? '{}';
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed))
      throw new Error('SHIPPING_RATES_INVALID');
    const fallbackRates = Object.entries(parsed as Record<string, unknown>).flatMap(
      ([governorate, value]) =>
        typeof value === 'string' && /^\d+$/u.test(value) && value.length <= 18
          ? [
              {
                governorate: governorate.slice(0, 120),
                amountMinor: value,
                title: 'Configured rate',
                methodId: 'configured-rate',
                source: 'environment' as const,
              },
            ]
          : [],
    );
    const rates =
      wooRates.length > 0
        ? wooRates.map((rate) => ({
            governorate: rate.stateCode,
            amountMinor: rate.amountMinor,
            title: rate.title,
            methodId: rate.methodId,
            source: 'woocommerce' as const,
          }))
        : fallbackRates;
    response.json({
      currency: 'EGP',
      rates,
      taxes: {
        status: taxes.policy && !taxError ? 'ready' : 'unavailable',
        enabled: taxes.policy?.enabled ?? null,
        pricesIncludeTax: taxes.policy?.pricesIncludeTax ?? null,
        syncedAt: taxes.syncedAt,
        policyHash: taxes.hash,
        error: taxError,
      },
      ratesSource:
        wooRates.length > 0 ? 'woocommerce' : fallbackRates.length > 0 ? 'environment' : 'none',
      requiredFields: ['customerName', 'customerPhone', 'address1', 'governorate'],
      proofTypes: ['image/jpeg', 'image/png', 'application/pdf'],
      proofMaxBytes: 5 * 1024 * 1024,
    });
  } catch (error) {
    sendOperationError(response, error);
  }
});
app.patch('/api/v1/manual-orders/:orderId', (request, response) => {
  const user = requireOperationWrite(request, response);
  if (!user) return;
  const parsed = manualOrderUpdateSchema.safeParse(request.body);
  if (!parsed.success) {
    sendApiError(response, 400, 'MANUAL_ORDER_INVALID', 'Manual order data is invalid');
    return;
  }
  try {
    const context = operationContext(user, response);
    const order = store.updateManualOrder(
      context,
      request.params.orderId,
      parsed.data as ManualOrderPatch,
    );
    response.json({ order });
  } catch (error) {
    sendOperationError(response, error);
  }
});
app.post(
  '/api/v1/manual-orders/:orderId/payment-proof',
  express.raw({ type: ['image/jpeg', 'image/png', 'application/pdf'], limit: '5mb' }),
  (request, response) => {
    const user = requireOperationWrite(request, response);
    if (!user) return;
    try {
      const bytes = request.body;
      if (!Buffer.isBuffer(bytes)) throw new Error('PAYMENT_PROOF_INVALID');
      const context = operationContext(user, response);
      const order = store.getOrder(context, request.params.orderId);
      if (!order || order.origin !== 'manual') throw new Error('MANUAL_ORDER_NOT_FOUND');
      if (store.getManualPaymentProof(context, request.params.orderId))
        throw new Error('PAYMENT_PROOF_CONFLICT');
      let requestedFilename = String(request.header('x-file-name') ?? 'payment-proof');
      if (request.header('x-file-name-encoding') === 'uri-component') {
        try {
          requestedFilename = decodeURIComponent(requestedFilename);
        } catch {
          throw new Error('PAYMENT_PROOF_FILENAME_INVALID');
        }
      }
      requestedFilename = requestedFilename.slice(0, 180);
      const filename = requestedFilename.replace(/[^\p{L}\p{N}._ -]/gu, '_');
      const mimeType = String(request.headers['content-type'] ?? '').toLowerCase();
      const proofId = randomUUID();
      const stored = writePaymentProof(
        paymentProofStorageRoot,
        user.accountId,
        request.params.orderId,
        proofId,
        mimeType,
        bytes,
      );
      const proof = store.createManualPaymentProof(context, {
        id: proofId,
        orderId: request.params.orderId,
        filename,
        mimeType,
        ...stored,
      });
      response.status(201).json({ proof });
    } catch (error) {
      sendOperationError(response, error);
    }
  },
);
app.get('/api/v1/manual-orders/:orderId/payment-proof', (request, response) => {
  const user = authenticatedUser(request, response);
  if (!user) return;
  try {
    const proof = store.getManualPaymentProof(
      operationContext(user, response),
      request.params.orderId,
    );
    if (!proof) {
      sendApiError(response, 404, 'PAYMENT_PROOF_NOT_FOUND', 'Payment proof not found');
      return;
    }
    const bytes = readPaymentProof(paymentProofStorageRoot, proof.relativePath, proof.checksum);
    response.setHeader('Content-Type', proof.mimeType);
    response.setHeader('Content-Disposition', `attachment; filename="payment-proof-${proof.id}"`);
    response.setHeader('X-Content-Type-Options', 'nosniff');
    response.send(bytes);
  } catch (error) {
    sendOperationError(response, error);
  }
});
app.post('/api/v1/webhooks/woocommerce/:connectionId', (request, response) => {
  const rawBody = (request as Request & { rawBody?: Buffer }).rawBody;
  const connectionId = request.params.connectionId;
  const connection = store.getConnectionForWebhook(connectionId);
  let secret = process.env.WOOCOMMERCE_WEBHOOK_SECRET ?? '';
  if (connection?.encryptedWebhookSecret) {
    const encryptionKey = process.env.TOKEN_ENCRYPTION_KEY;
    if (!encryptionKey) secret = '';
    else {
      try {
        secret = decryptSecretEnvelope(
          JSON.parse(connection.encryptedWebhookSecret) as unknown,
          encryptionKey,
        );
      } catch {
        secret = '';
      }
    }
  }
  const signature = request.header('x-wc-webhook-signature');
  if (
    !connection ||
    connection.status === 'disabled' ||
    !rawBody ||
    !secret ||
    !signature ||
    !verifyWebhookSignature(rawBody, signature, secret)
  ) {
    response.status(401).json({
      error: {
        code: 'WEBHOOK_INVALID',
        message: 'Webhook verification failed',
        correlationId: response.getHeader('x-correlation-id'),
      },
    });
    return;
  }
  const checksum = createHash('sha256').update(rawBody).digest('hex');
  const deliveryKey =
    request.header('x-wc-webhook-delivery-id') ??
    `${request.header('x-wc-webhook-topic') ?? 'unknown'}:${checksum}`;
  try {
    const accepted = store.acceptWebhook({
      id: randomUUID(),
      accountId: connection.accountId,
      connectionId: connection.id,
      deliveryKey,
      topic: request.header('x-wc-webhook-topic') ?? 'unknown',
      body: rawBody,
      checksum,
    });
    if (accepted.accepted) {
      store.enqueueJob(
        { accountId: connection.accountId, correlationId: randomUUID() },
        {
          id: randomUUID(),
          type: 'webhook.process',
          idempotencyKey: deliveryKey,
          payload: { inboxId: accepted.inboxId },
          maxAttempts: 5,
        },
      );
    }
    response
      .status(accepted.accepted ? 202 : 200)
      .json({ accepted: true, duplicate: !accepted.accepted, inboxId: accepted.inboxId });
  } catch (error) {
    sendApiError(
      response,
      400,
      error instanceof Error ? error.message : 'WEBHOOK_INPUT_INVALID',
      'Webhook could not be accepted',
    );
  }
});
app.post('/api/v1/connections/woocommerce/authorize', async (request, response) => {
  const user = requireConnectionAdmin(request, response);
  if (!user) return;
  try {
    const storeUrl = canonicalizeStoreUrl(String(request.body?.storeUrl ?? ''));
    await assertPublicStoreUrl(storeUrl);
    await assertWooPrettyPermalinks(storeUrl);
    const nonce = randomBytes(24).toString('base64url');
    const now = new Date();
    store.createAuthorizationState(operationContext(user, response), {
      stateHash: stateHash(nonce),
      userId: user.id,
      storeUrl: storeUrl.toString(),
      expiresAt: new Date(now.getTime() + 600000).toISOString(),
    });
    const returnUrl = `${webPublicUrl}/connections/woocommerce/callback`;
    const callbackUrl = `${process.env.API_PUBLIC_URL ?? 'http://localhost:3000'}/api/v1/connections/woocommerce/return`;
    response.json({
      authorizationUrl: createAuthorizationUrl(storeUrl, {
        state: signState(nonce),
        returnUrl,
        callbackUrl,
      }),
    });
  } catch (error) {
    response.status(400).json({
      error: {
        code: error instanceof Error ? error.message : 'CONNECTOR_URL_INVALID',
        message:
          error instanceof Error && error.message === 'WOO_PERMALINKS_BROKEN'
            ? 'WooCommerce is active but WordPress pretty permalinks are not routing API and wc-auth paths'
            : 'Invalid WooCommerce store URL',
        correlationId: response.getHeader('x-correlation-id'),
      },
    });
  }
});
app.post('/api/v1/connections/woocommerce/return', (request, response) => {
  const nonce = readState(String(request.body?.user_id ?? ''));
  const key = String(request.body?.consumer_key ?? '');
  const secret = String(request.body?.consumer_secret ?? '');
  const permissions = String(request.body?.key_permissions ?? '');
  if (
    !nonce ||
    permissions !== 'read' ||
    !/^ck_[A-Za-z0-9_-]{1,200}$/u.test(key) ||
    !/^cs_[A-Za-z0-9_-]{1,200}$/u.test(secret)
  ) {
    response.status(400).json({
      error: {
        code: 'CONNECTOR_CALLBACK_INVALID',
        message: 'Authorization callback is invalid',
        correlationId: response.getHeader('x-correlation-id'),
      },
    });
    return;
  }
  const encryptionKey = process.env.TOKEN_ENCRYPTION_KEY;
  if (!encryptionKey) {
    response.status(503).json({
      error: {
        code: 'CREDENTIAL_ENCRYPTION_UNAVAILABLE',
        message: 'Connector encryption is not configured',
        correlationId: response.getHeader('x-correlation-id'),
      },
    });
    return;
  }
  try {
    const connection = store.completeAuthorization({
      stateHash: stateHash(nonce),
      encryptedCredentials: JSON.stringify(
        encryptCredentialEnvelope({ key, secret }, encryptionKey),
      ),
    });
    store.enqueueJob(
      {
        accountId: connection.accountId,
        correlationId: String(response.getHeader('x-correlation-id')),
      },
      {
        id: randomUUID(),
        type: 'sync.initial',
        idempotencyKey: `initial-after-authorization:${connection.id}:${stateHash(nonce)}`,
        payload: { connectionId: connection.id },
        maxAttempts: 5,
      },
    );
    response.json({ connected: true, syncQueued: true });
    return;
  } catch (error) {
    const code = error instanceof Error ? error.message : 'CONNECTOR_CALLBACK_INVALID';
    response
      .status(
        code === 'CONNECTOR_CALLBACK_REPLAYED' || code === 'CONNECTION_LIMIT_REACHED' ? 409 : 400,
      )
      .json({
        error: {
          code,
          message: 'Authorization callback is invalid or was already used',
          correlationId: response.getHeader('x-correlation-id'),
        },
      });
    return;
  }
});
app.get('/api/v1/connections', (request, response) => {
  const user = authenticatedUser(request, response);
  if (!user) return;
  try {
    response.json({ items: store.listConnections(operationContext(user, response)) });
  } catch (error) {
    sendOperationError(response, error);
  }
});
app.get('/api/v1/connections/:connectionId', (request, response) => {
  const user = authenticatedUser(request, response);
  if (!user) return;
  try {
    response.json({
      connection: store.getConnection(
        operationContext(user, response),
        request.params.connectionId,
      ),
    });
  } catch (error) {
    sendOperationError(response, error);
  }
});
app.post('/api/v1/operations/maintenance', (request, response) => {
  const user = requireOperationWrite(request, response);
  if (!user) return;
  const parsed = maintenanceJobCreateSchema.safeParse(request.body);
  if (!parsed.success) {
    sendApiError(response, 400, 'MAINTENANCE_INPUT_INVALID', 'Maintenance input is invalid');
    return;
  }
  try {
    const context = operationContext(user, response);
    const job = store.enqueueJob(context, {
      id: randomUUID(),
      type: 'maintenance',
      idempotencyKey: parsed.data.idempotencyKey,
      payload: {},
      maxAttempts: 3,
    });
    response.status(202).json({ job: store.getJob(context, job.id) });
  } catch (error) {
    sendOperationError(response, error);
  }
});
app.get('/api/v1/connections/:connectionId/fields', (request, response) => {
  const user = authenticatedUser(request, response);
  if (!user) return;
  try {
    const context = operationContext(user, response);
    response.json({
      catalog: store.listFieldCatalog(context, request.params.connectionId),
      mappings: store.listFieldMappings(context, request.params.connectionId),
    });
  } catch (error) {
    sendOperationError(response, error);
  }
});
app.put('/api/v1/connections/:connectionId/field-mappings', (request, response) => {
  const user = requireConnectionAdmin(request, response);
  if (!user) return;
  const parsed = fieldMappingCreateSchema.safeParse(request.body);
  if (!parsed.success) {
    sendApiError(response, 400, 'FIELD_MAPPING_INPUT_INVALID', 'Field mapping is invalid');
    return;
  }
  try {
    const input = parsed.data;
    const mapping = store.createFieldMapping(operationContext(user, response), {
      connectionId: request.params.connectionId,
      sourceKey: input.sourceKey,
      label: input.label,
      type: input.type,
      ...(input.targetFacet === undefined ? {} : { targetFacet: input.targetFacet }),
    });
    response.status(201).json({ mapping });
  } catch (error) {
    sendOperationError(response, error);
  }
});
app.post('/api/v1/connections/:connectionId/field-mappings/backfill', (request, response) => {
  const user = requireConnectionAdmin(request, response);
  if (!user) return;
  const parsed = fieldMappingBackfillSchema.safeParse(request.body);
  if (!parsed.success) {
    sendApiError(
      response,
      400,
      'FIELD_MAPPING_BACKFILL_INPUT_INVALID',
      'Backfill input is invalid',
    );
    return;
  }
  try {
    const context = operationContext(user, response);
    const mapping = store
      .listFieldMappings(context, request.params.connectionId)
      .find((item) => item.id === parsed.data.mappingId);
    if (!mapping) throw new Error('FIELD_MAPPING_NOT_FOUND');
    const idempotencyKey =
      parsed.data.idempotencyKey ??
      `field-mapping:${request.params.connectionId}:${mapping.id}:${randomUUID()}`;
    const job = store.enqueueJob(context, {
      id: randomUUID(),
      type: 'field-mapping.backfill',
      idempotencyKey,
      payload: { mappingId: mapping.id },
      maxAttempts: 5,
    });
    response.status(202).json({ job: store.getJob(context, job.id), mapping });
  } catch (error) {
    sendOperationError(response, error);
  }
});
app.post('/api/v1/connections/:connectionId/health-checks', async (request, response) => {
  const user = requireOperationWrite(request, response);
  if (!user) return;
  try {
    const connection = await healthCheckWooConnection(
      store,
      operationContext(user, response),
      request.params.connectionId,
    );
    response.json({ connection });
  } catch (error) {
    sendOperationError(response, error);
  }
});
const queueConnectionSync = (
  request: Request,
  response: Response,
  type: 'sync.initial' | 'sync.incremental' | 'sync.reconcile',
): void => {
  const user = requireOperationWrite(request, response);
  if (!user) return;
  const parsed = connectionSyncRequestSchema.safeParse(request.body);
  if (!parsed.success) {
    sendApiError(response, 400, 'SYNC_INPUT_INVALID', 'Sync request is invalid');
    return;
  }
  const context = operationContext(user, response);
  const connectionId = request.params.connectionId;
  if (typeof connectionId !== 'string') {
    sendApiError(response, 400, 'CONNECTION_ID_INVALID', 'Connection id is invalid');
    return;
  }
  try {
    store.markConnectionSyncQueued(context, connectionId);
    const job = store.enqueueJob(context, {
      id: randomUUID(),
      type,
      idempotencyKey: `connection:${connectionId}:${parsed.data.idempotencyKey}`,
      payload: { connectionId },
      maxAttempts: 5,
    });
    response.status(202).json({ job: store.getJob(context, job.id) });
  } catch (error) {
    sendOperationError(response, error);
  }
};
app.post('/api/v1/connections/:connectionId/sync-runs', (request, response) => {
  queueConnectionSync(request, response, 'sync.initial');
});
app.post('/api/v1/connections/:connectionId/sync-runs/incremental', (request, response) => {
  queueConnectionSync(request, response, 'sync.incremental');
});
app.post('/api/v1/connections/:connectionId/reconcile', (request, response) => {
  queueConnectionSync(request, response, 'sync.reconcile');
});
app.post('/api/v1/connections/:connectionId/rotate', (request, response) => {
  const user = requireConnectionAdmin(request, response);
  if (!user) return;
  const parsed = connectionRotateSchema.safeParse(request.body);
  if (!parsed.success) {
    sendApiError(response, 400, 'CREDENTIALS_INVALID', 'WooCommerce credentials are invalid');
    return;
  }
  const encryptionKey = process.env.TOKEN_ENCRYPTION_KEY;
  if (!encryptionKey) {
    sendApiError(
      response,
      503,
      'CREDENTIAL_ENCRYPTION_UNAVAILABLE',
      'Connector encryption is not configured',
    );
    return;
  }
  try {
    response.json({
      connection: store.rotateConnection(
        operationContext(user, response),
        request.params.connectionId,
        JSON.stringify(encryptCredentialEnvelope(parsed.data, encryptionKey)),
      ),
    });
  } catch (error) {
    sendOperationError(response, error);
  }
});
app.post('/api/v1/connections/:connectionId/webhook-secret', (request, response) => {
  const user = requireConnectionAdmin(request, response);
  if (!user) return;
  const parsed = connectionWebhookSecretSchema.safeParse(request.body);
  if (!parsed.success) {
    sendApiError(response, 400, 'WEBHOOK_SECRET_INVALID', 'Webhook secret is invalid');
    return;
  }
  const encryptionKey = process.env.TOKEN_ENCRYPTION_KEY;
  if (!encryptionKey) {
    sendApiError(
      response,
      503,
      'CREDENTIAL_ENCRYPTION_UNAVAILABLE',
      'Connector encryption is not configured',
    );
    return;
  }
  try {
    response.json({
      connection: store.setWebhookSecret(
        operationContext(user, response),
        request.params.connectionId,
        JSON.stringify(encryptSecretEnvelope(parsed.data.secret, encryptionKey)),
      ),
    });
  } catch (error) {
    sendOperationError(response, error);
  }
});
app.post('/api/v1/connections/:connectionId/disable', (request, response) => {
  const user = authenticatedUser(request, response);
  if (!user) return;
  if (user.role !== 'owner' || !auth.csrfValid(request)) {
    sendApiError(response, 403, 'FORBIDDEN', 'Only the account owner can disconnect a store');
    return;
  }
  const parsed = connectionDisconnectSchema.safeParse(request.body);
  if (!parsed.success) {
    sendApiError(
      response,
      400,
      'CONNECTION_DISCONNECT_CONFIRMATION_INVALID',
      'Disconnect confirmation is invalid',
    );
    return;
  }
  if (!verifySensitiveActionPassword(user, parsed.data.currentPassword, response)) return;
  try {
    response.json({
      connection: store.disableConnection(
        operationContext(user, response),
        request.params.connectionId,
      ),
    });
  } catch (error) {
    sendOperationError(response, error);
  }
});
app.get('/api/v1/auth/setup', (_request, response) => {
  response.json({ registrationOpen: auth.registrationOpen() });
});
app.post('/api/v1/auth/register', (request, response) => {
  try {
    const key = request.ip ?? 'unknown';
    const current = attempts.get(key);
    if (current && current.resetAt > Date.now() && current.count >= 10) {
      response.status(429).json({
        error: {
          code: 'AUTH_RATE_LIMITED',
          message: 'Too many attempts',
          correlationId: response.getHeader('x-correlation-id'),
        },
      });
      return;
    }
    const user = auth.register(
      String(request.body?.email ?? ''),
      String(request.body?.password ?? ''),
      String(request.body?.accountName ?? ''),
    );
    const loggedIn = auth.login(String(request.body.email), String(request.body.password));
    auth.setCookies(response, loggedIn);
    recordAudit(store.db, {
      accountId: user.accountId,
      actorId: user.id,
      action: 'account.registered',
      targetType: 'account',
      targetId: user.accountId,
      correlationId: String(response.getHeader('x-correlation-id')),
      summary: { role: user.role },
    });
    response.status(201).json({ user });
  } catch (error) {
    const code =
      error instanceof Error &&
      ['AUTH_ACCOUNT_EXISTS', 'AUTH_REGISTRATION_CLOSED'].includes(error.message)
        ? error.message
        : 'AUTH_INVALID_INPUT';
    response.status(code === 'AUTH_INVALID_INPUT' ? 400 : 409).json({
      error: {
        code,
        message:
          code === 'AUTH_ACCOUNT_EXISTS' ? 'Unable to create account' : 'Invalid registration data',
        correlationId: response.getHeader('x-correlation-id'),
      },
    });
  }
});
app.post('/api/v1/auth/login', (request, response) => {
  const key = request.ip ?? 'unknown';
  const current = attempts.get(key);
  if (!current || current.resetAt <= Date.now())
    attempts.set(key, { count: 1, resetAt: Date.now() + 900000 });
  else current.count += 1;
  if ((attempts.get(key)?.count ?? 0) > 10) {
    response.status(429).json({
      error: {
        code: 'AUTH_RATE_LIMITED',
        message: 'Too many attempts',
        correlationId: response.getHeader('x-correlation-id'),
      },
    });
    return;
  }
  try {
    const loggedIn = auth.login(
      String(request.body?.email ?? ''),
      String(request.body?.password ?? ''),
    );
    auth.setCookies(response, loggedIn);
    response.json({ user: loggedIn.user });
  } catch {
    response.status(401).json({
      error: {
        code: 'AUTH_INVALID_CREDENTIALS',
        message: 'Invalid email or password',
        correlationId: response.getHeader('x-correlation-id'),
      },
    });
  }
});
app.get('/api/v1/auth/session', (request, response) => {
  const user = currentRequestUser(request);
  if (!user) {
    response.status(401).json({
      error: {
        code: 'AUTH_UNAUTHENTICATED',
        message: 'Authentication required',
        correlationId: response.getHeader('x-correlation-id'),
      },
    });
    return;
  }
  response.json({ user });
});
app.post('/api/v1/auth/logout', (request, response) => {
  const currentUser = currentRequestUser(request);
  if (!currentUser) {
    response.status(204).end();
    return;
  }
  if (!auth.csrfValid(request)) {
    response.status(403).json({
      error: {
        code: 'CSRF_INVALID',
        message: 'CSRF token required',
        correlationId: response.getHeader('x-correlation-id'),
      },
    });
    return;
  }
  auth.logout(request, response);
  recordAudit(store.db, {
    accountId: currentUser.accountId,
    actorId: currentUser.id,
    action: 'auth.logged_out',
    targetType: 'user',
    targetId: currentUser.id,
    correlationId: String(response.getHeader('x-correlation-id')),
    summary: {},
  });
  response.status(204).end();
});
app.post('/api/v1/auth/password/change', (request, response) => {
  const currentUser = authenticatedUser(request, response);
  if (!currentUser) return;
  if (!auth.csrfValid(request)) {
    sendApiError(response, 403, 'CSRF_INVALID', 'CSRF token required');
    return;
  }
  const parsed = passwordChangeSchema.safeParse(request.body);
  if (!parsed.success) {
    sendApiError(response, 400, 'AUTH_PASSWORD_INPUT_INVALID', 'Password data is invalid');
    return;
  }
  try {
    const loggedIn = auth.changePassword(
      currentUser.id,
      currentUser.accountId,
      parsed.data.currentPassword,
      parsed.data.newPassword,
      String(response.getHeader('x-correlation-id')),
    );
    auth.setCookies(response, loggedIn);
    response.json({ user: loggedIn.user });
  } catch (error) {
    const code = error instanceof Error ? error.message : 'AUTH_PASSWORD_CHANGE_FAILED';
    const status = code === 'AUTH_INVALID_CREDENTIALS' ? 401 : 400;
    sendApiError(response, status, code, 'Password could not be changed');
  }
});
app.post('/api/v1/auth/password/reset/request', (request, response) => {
  const key = `password-reset:${request.ip ?? 'unknown'}`;
  const current = attempts.get(key);
  if (!current || current.resetAt <= Date.now())
    attempts.set(key, { count: 1, resetAt: Date.now() + 900000 });
  else current.count += 1;
  if ((attempts.get(key)?.count ?? 0) > 10) {
    response.status(202).json({ accepted: true });
    return;
  }
  const parsed = passwordResetRequestSchema.safeParse(request.body);
  if (!parsed.success) {
    sendApiError(response, 400, 'AUTH_RESET_INPUT_INVALID', 'Password reset data is invalid');
    return;
  }
  try {
    auth.requestPasswordReset(parsed.data.email, String(response.getHeader('x-correlation-id')));
  } catch {
    // Keep this endpoint non-enumerating even when the input is syntactically valid.
  }
  response.status(202).json({ accepted: true });
});
app.post('/api/v1/auth/password/reset/confirm', (request, response) => {
  const parsed = passwordResetConfirmSchema.safeParse(request.body);
  if (!parsed.success) {
    sendApiError(response, 400, 'AUTH_RESET_INPUT_INVALID', 'Password reset data is invalid');
    return;
  }
  try {
    auth.confirmPasswordReset(
      parsed.data.token,
      parsed.data.newPassword,
      String(response.getHeader('x-correlation-id')),
    );
    response.json({ reset: true });
  } catch (error) {
    const code = error instanceof Error ? error.message : 'AUTH_RESET_INVALID';
    sendApiError(response, 400, code, 'Password reset could not be completed');
  }
});
app.get('/api/v1/account', (request, response) => {
  const user = authenticatedUser(request, response);
  if (!user) return;
  try {
    response.json({ account: store.getAccount(operationContext(user, response)), user });
  } catch (error) {
    sendOperationError(response, error);
  }
});
app.patch('/api/v1/account', (request, response) => {
  const user = authenticatedUser(request, response);
  if (!user) return;
  if (!can(user.role, 'account:write') || !auth.csrfValid(request)) {
    sendApiError(response, 403, 'FORBIDDEN', 'Permission or CSRF validation failed');
    return;
  }
  const parsed = accountUpdateSchema.safeParse(request.body);
  if (!parsed.success) {
    sendApiError(response, 400, 'ACCOUNT_INPUT_INVALID', 'Account settings are invalid');
    return;
  }
  try {
    response.json({
      account: store.updateAccount(operationContext(user, response), parsed.data),
    });
  } catch (error) {
    sendOperationError(response, error);
  }
});
app.post('/api/v1/account/reset', (request, response) => {
  const user = authenticatedUser(request, response);
  if (!user) return;
  if (user.role !== 'owner' || !auth.csrfValid(request)) {
    sendApiError(response, 403, 'FORBIDDEN', 'Only the account owner can reset account data');
    return;
  }
  const parsed = accountResetSchema.safeParse(request.body);
  if (!parsed.success) {
    sendApiError(
      response,
      400,
      'ACCOUNT_RESET_CONFIRMATION_INVALID',
      'Reset confirmation is invalid',
    );
    return;
  }
  if (!verifySensitiveActionPassword(user, parsed.data.currentPassword, response)) return;
  try {
    const result = store.resetAccountOperationalData(operationContext(user, response));
    financeAccess.lockAccount(user.accountId);
    crmAccess.lockAccount(user.accountId);
    inventoryAccess.lockAccount(user.accountId);
    plusAccess.lockAccount(user.accountId);
    purgeAccountPrivateFiles(
      [documentStorageRoot, exportStorageRoot, paymentProofStorageRoot],
      user.accountId,
    );
    response.json({ reset: true, ...result });
  } catch (error) {
    sendOperationError(response, error);
  }
});
const requireMemberAdmin = (
  request: Request,
  response: Response,
  write = false,
): CurrentUser | null => {
  const user = authenticatedUser(request, response);
  if (!user) return null;
  if (
    !can(user.role, write ? 'members:write' : 'members:read') ||
    (write && !auth.csrfValid(request))
  ) {
    sendApiError(response, 403, 'FORBIDDEN', 'Permission or CSRF validation failed');
    return null;
  }
  return user;
};
app.get('/api/v1/members', (request, response) => {
  const user = requireMemberAdmin(request, response);
  if (!user) return;
  try {
    response.json({ items: store.listMembers(operationContext(user, response)) });
  } catch (error) {
    sendOperationError(response, error);
  }
});
app.post('/api/v1/members', (request, response) => {
  const user = requireMemberAdmin(request, response, true);
  if (!user) return;
  if (user.role !== 'owner') {
    sendApiError(response, 403, 'FORBIDDEN', 'Super Admin required');
    return;
  }
  const parsed = adminCreateSchema.safeParse(request.body);
  if (!parsed.success) {
    sendApiError(response, 400, 'MEMBER_INPUT_INVALID', 'Administrator data is invalid');
    return;
  }
  try {
    const { password, ...input } = parsed.data;
    const member = store.createManagedAdmin(operationContext(user, response), {
      ...input,
      passwordHash: hashPassword(password),
    });
    response.status(201).json({ member });
  } catch (error) {
    sendOperationError(response, error);
  }
});
app.patch('/api/v1/members/:userId/access', (request, response) => {
  const user = requireMemberAdmin(request, response, true);
  if (!user) return;
  if (user.role !== 'owner') {
    sendApiError(response, 403, 'FORBIDDEN', 'Super Admin required');
    return;
  }
  const parsed = adminAccessSchema.safeParse(request.body);
  if (!parsed.success) {
    sendApiError(response, 400, 'MEMBER_INPUT_INVALID', 'Administrator access is invalid');
    return;
  }
  try {
    response.json({
      member: store.updateManagedAdminAccess(
        operationContext(user, response),
        request.params.userId,
        parsed.data,
      ),
    });
  } catch (error) {
    sendOperationError(response, error);
  }
});
app.get('/api/v1/members/invitations', (request, response) => {
  const user = requireMemberAdmin(request, response);
  if (!user) return;
  try {
    response.json({ items: store.listInvitations(operationContext(user, response)) });
  } catch (error) {
    sendOperationError(response, error);
  }
});
app.post('/api/v1/members/invitations', (request, response) => {
  const user = requireMemberAdmin(request, response, true);
  if (!user) return;
  const parsed = invitationCreateSchema.safeParse(request.body);
  if (!parsed.success) {
    sendApiError(response, 400, 'INVITATION_INPUT_INVALID', 'Invitation data is invalid');
    return;
  }
  try {
    response.status(201).json({
      invitation: store.createInvitation(operationContext(user, response), parsed.data),
    });
  } catch (error) {
    sendOperationError(response, error);
  }
});
app.post('/api/v1/members/invitations/:invitationId/accept', (request, response) => {
  const user = authenticatedUser(request, response);
  if (!user) return;
  if (!auth.csrfValid(request)) {
    sendApiError(response, 403, 'CSRF_INVALID', 'CSRF token required');
    return;
  }
  const parsed = invitationAcceptSchema.safeParse(request.body);
  if (!parsed.success) {
    sendApiError(response, 400, 'INVITATION_INPUT_INVALID', 'Invitation token is invalid');
    return;
  }
  try {
    response.json({
      member: store.acceptInvitation(
        user.id,
        request.params.invitationId,
        parsed.data.token,
        String(response.getHeader('x-correlation-id')),
      ),
    });
  } catch (error) {
    sendOperationError(response, error);
  }
});
app.post('/api/v1/members/invitations/:invitationId/revoke', (request, response) => {
  const user = requireMemberAdmin(request, response, true);
  if (!user) return;
  try {
    store.revokeInvitation(operationContext(user, response), request.params.invitationId);
    response.status(204).end();
  } catch (error) {
    sendOperationError(response, error);
  }
});
app.patch('/api/v1/members/:userId', (request, response) => {
  const user = requireMemberAdmin(request, response, true);
  if (!user) return;
  const parsed = memberRoleUpdateSchema.safeParse(request.body);
  if (!parsed.success) {
    sendApiError(response, 400, 'MEMBER_ROLE_INVALID', 'Member role is invalid');
    return;
  }
  try {
    response.json({
      member: store.changeMemberRole(
        operationContext(user, response),
        request.params.userId,
        parsed.data.role,
      ),
    });
  } catch (error) {
    sendOperationError(response, error);
  }
});
app.delete('/api/v1/members/:userId', (request, response) => {
  const user = requireMemberAdmin(request, response, true);
  if (!user) return;
  try {
    store.revokeMembership(operationContext(user, response), request.params.userId);
    response.status(204).end();
  } catch (error) {
    sendOperationError(response, error);
  }
});
app.get('/api/v1/sessions', (request, response) => {
  const user = authenticatedUser(request, response);
  if (!user) return;
  const parsed = sessionTargetSchema.safeParse(request.query);
  if (!parsed.success) {
    sendApiError(response, 400, 'SESSION_INPUT_INVALID', 'Session query is invalid');
    return;
  }
  try {
    response.json({
      items: store.listSessions(operationContext(user, response), parsed.data.targetUserId),
    });
  } catch (error) {
    sendOperationError(response, error);
  }
});
app.post('/api/v1/sessions/:sessionId/revoke', (request, response) => {
  const user = authenticatedUser(request, response);
  if (!user) return;
  if (!can(user.role, 'sessions:write') || !auth.csrfValid(request)) {
    sendApiError(response, 403, 'FORBIDDEN', 'Permission or CSRF validation failed');
    return;
  }
  try {
    store.revokeSession(operationContext(user, response), request.params.sessionId);
    response.status(204).end();
  } catch (error) {
    sendOperationError(response, error);
  }
});
app.post('/api/v1/sessions/revoke-all', (request, response) => {
  const user = authenticatedUser(request, response);
  if (!user) return;
  if (!can(user.role, 'sessions:write') || !auth.csrfValid(request)) {
    sendApiError(response, 403, 'FORBIDDEN', 'Permission or CSRF validation failed');
    return;
  }
  const parsed = sessionTargetSchema.safeParse(request.body ?? {});
  if (!parsed.success) {
    sendApiError(response, 400, 'SESSION_INPUT_INVALID', 'Session input is invalid');
    return;
  }
  try {
    response.json({
      revoked: store.revokeAllSessions(operationContext(user, response), parsed.data.targetUserId),
    });
  } catch (error) {
    sendOperationError(response, error);
  }
});
app.get('/api/v1/audit-events', (request, response) => {
  const user = currentRequestUser(request);
  if (!user || !can(user.role, 'audit:read')) {
    response.status(401).json({
      error: {
        code: 'AUTH_UNAUTHENTICATED',
        message: 'Authentication required',
        correlationId: response.getHeader('x-correlation-id'),
      },
    });
    return;
  }
  const limit = Math.min(Math.max(Number(request.query.limit ?? 50), 1), 100);
  const events = store.db
    .prepare(
      'SELECT id, actor_id, action, target_type, target_id, summary_json, correlation_id, created_at FROM audit_events WHERE account_id = ? ORDER BY created_at DESC, id DESC LIMIT ?',
    )
    .all(user.accountId, limit);
  response.json({ items: events, limit });
});
app.post('/api/v1/selections', (request, response) => {
  const user = requireOperationWrite(request, response);
  if (!user) return;
  const parsed = selectionCreateSchema.safeParse(request.body);
  if (!parsed.success) {
    sendApiError(response, 400, 'SELECTION_INPUT_INVALID', 'Selection input is invalid');
    return;
  }
  const body = parsed.data;
  try {
    const selection = store.createSelection(operationContext(user, response), {
      mode: body.mode,
      ...(body.orderIds !== undefined ? { orderIds: body.orderIds } : {}),
      ...(body.query !== undefined ? { query: body.query as OrderQueryInput } : {}),
      ...(body.exclusions !== undefined ? { exclusions: body.exclusions } : {}),
      ...(body.watermark !== undefined ? { watermark: body.watermark } : {}),
      ...(body.expiresAt !== undefined ? { expiresAt: body.expiresAt } : {}),
    });
    response.status(201).json({ selection });
  } catch (error) {
    sendOperationError(response, error);
  }
});
app.get('/api/v1/selections/:selectionId', (request, response) => {
  const user = authenticatedUser(request, response);
  if (!user) return;
  try {
    response.json({
      selection: store.getSelection(operationContext(user, response), request.params.selectionId),
    });
  } catch (error) {
    sendOperationError(response, error);
  }
});
app.delete('/api/v1/selections/:selectionId', (request, response) => {
  const user = requireOperationWrite(request, response);
  if (!user) return;
  try {
    store.deleteSelection(operationContext(user, response), request.params.selectionId);
    response.status(204).end();
  } catch (error) {
    sendOperationError(response, error);
  }
});
app.post('/api/v1/selections/:selectionId/resolve-count', (request, response) => {
  const user = authenticatedUser(request, response);
  if (!user) return;
  const parsed = selectionResolveSchema.safeParse(request.body ?? {});
  if (!parsed.success) {
    sendApiError(
      response,
      400,
      'SELECTION_RESOLVE_INPUT_INVALID',
      'Selection paging input is invalid',
    );
    return;
  }
  try {
    const paging = {
      ...(parsed.data.cursor !== undefined ? { cursor: parsed.data.cursor } : {}),
      ...(parsed.data.limit !== undefined ? { limit: parsed.data.limit } : {}),
    };
    response.json({
      page: store.resolveSelection(
        operationContext(user, response),
        request.params.selectionId,
        paging,
      ),
    });
  } catch (error) {
    sendOperationError(response, error);
  }
});
app.get('/api/v1/saved-views', (request, response) => {
  const user = authenticatedUser(request, response);
  if (!user) return;
  try {
    response.json({ items: store.listSavedViews(operationContext(user, response)) });
  } catch (error) {
    sendOperationError(response, error);
  }
});
app.post('/api/v1/saved-views', (request, response) => {
  const user = requireOperationWrite(request, response);
  if (!user) return;
  const parsed = savedViewCreateSchema.safeParse(request.body);
  if (!parsed.success) {
    sendApiError(response, 400, 'SAVED_VIEW_INPUT_INVALID', 'Saved view input is invalid');
    return;
  }
  const body = parsed.data;
  try {
    const view = store.createSavedView(operationContext(user, response), {
      name: body.name,
      ...(body.query !== undefined ? { query: body.query as OrderQueryInput } : {}),
      ...(body.sort !== undefined ? { sort: body.sort as OrderSort | null } : {}),
      ...(body.columns !== undefined ? { columns: body.columns } : {}),
      ...(body.pageSize !== undefined ? { pageSize: body.pageSize } : {}),
      ...(body.visibility !== undefined
        ? { visibility: body.visibility as SavedViewVisibility }
        : {}),
    });
    response.status(201).json({ view });
  } catch (error) {
    sendOperationError(response, error);
  }
});
app.patch('/api/v1/saved-views/:viewId', (request, response) => {
  const user = requireOperationWrite(request, response);
  if (!user) return;
  const parsed = savedViewUpdateSchema.safeParse(request.body);
  if (!parsed.success) {
    sendApiError(response, 400, 'SAVED_VIEW_INPUT_INVALID', 'Saved view input is invalid');
    return;
  }
  const body = parsed.data;
  try {
    const view = store.updateSavedView(operationContext(user, response), request.params.viewId, {
      ...(body.name !== undefined ? { name: body.name } : {}),
      ...(body.query !== undefined ? { query: body.query as OrderQueryInput } : {}),
      ...(body.sort !== undefined ? { sort: body.sort as OrderSort | null } : {}),
      ...(body.columns !== undefined ? { columns: body.columns } : {}),
      ...(body.pageSize !== undefined ? { pageSize: body.pageSize } : {}),
      ...(body.visibility !== undefined
        ? { visibility: body.visibility as SavedViewVisibility }
        : {}),
      ...(body.version !== undefined ? { version: body.version } : {}),
    });
    response.json({ view });
  } catch (error) {
    sendOperationError(response, error);
  }
});
app.delete('/api/v1/saved-views/:viewId', (request, response) => {
  const user = requireOperationWrite(request, response);
  if (!user) return;
  try {
    store.deleteSavedView(operationContext(user, response), request.params.viewId);
    response.status(204).end();
  } catch (error) {
    sendOperationError(response, error);
  }
});
app.post('/api/v1/bulk-jobs/preview', (request, response) => {
  const user = authenticatedUser(request, response);
  if (!user) return;
  const parsed = bulkPreviewSchema.safeParse(request.body);
  if (!parsed.success) {
    sendApiError(response, 400, 'BULK_INPUT_INVALID', 'Bulk preview input is invalid');
    return;
  }
  const body = parsed.data;
  try {
    response.json({
      preview: store.previewBulk(operationContext(user, response), {
        selectionId: body.selectionId,
        action: body.action as BulkAction,
        ...(body.parameters !== undefined ? { parameters: body.parameters } : {}),
      }),
    });
  } catch (error) {
    sendOperationError(response, error);
  }
});
app.post('/api/v1/bulk-jobs', (request, response) => {
  const user = requireOperationWrite(request, response);
  if (!user) return;
  const parsed = bulkCreateSchema.safeParse(request.body);
  if (!parsed.success) {
    sendApiError(response, 400, 'BULK_INPUT_INVALID', 'Bulk input is invalid');
    return;
  }
  const body = parsed.data;
  try {
    const job = store.createBulkJob(operationContext(user, response), {
      selectionId: body.selectionId,
      action: body.action as BulkAction,
      idempotencyKey: body.idempotencyKey,
      ...(body.parameters !== undefined ? { parameters: body.parameters } : {}),
    });
    response.status(202).json({ job });
  } catch (error) {
    sendOperationError(response, error);
  }
});
app.get('/api/v1/bulk-jobs', (request, response) => {
  const user = authenticatedUser(request, response);
  if (!user) return;
  const parsed = bulkJobListSchema.safeParse({
    cursor: request.query.cursor === undefined ? undefined : String(request.query.cursor),
    limit: request.query.limit === undefined ? undefined : Number(request.query.limit),
    status: request.query.status === undefined ? undefined : String(request.query.status),
  });
  if (!parsed.success) {
    sendApiError(response, 400, 'BULK_JOB_LIST_INPUT_INVALID', 'Bulk job list input is invalid');
    return;
  }
  try {
    const paging = {
      ...(parsed.data.cursor !== undefined ? { cursor: parsed.data.cursor } : {}),
      ...(parsed.data.limit !== undefined ? { limit: parsed.data.limit } : {}),
      ...(parsed.data.status !== undefined ? { status: parsed.data.status } : {}),
    };
    response.json(store.listBulkJobs(operationContext(user, response), paging));
  } catch (error) {
    sendOperationError(response, error);
  }
});
app.get('/api/v1/bulk-jobs/:jobId', (request, response) => {
  const user = authenticatedUser(request, response);
  if (!user) return;
  try {
    response.json({
      job: store.getBulkJob(operationContext(user, response), request.params.jobId),
    });
  } catch (error) {
    sendOperationError(response, error);
  }
});
app.post('/api/v1/bulk-jobs/:jobId/retry-failures', (request, response) => {
  const user = requireOperationWrite(request, response);
  if (!user) return;
  try {
    response.json({
      job: store.retryBulkFailures(operationContext(user, response), request.params.jobId),
    });
  } catch (error) {
    sendOperationError(response, error);
  }
});
app.post('/api/v1/bulk-jobs/:jobId/cancel', (request, response) => {
  const user = requireOperationWrite(request, response);
  if (!user) return;
  try {
    response.json({
      job: store.cancelBulkJob(operationContext(user, response), request.params.jobId),
    });
  } catch (error) {
    sendOperationError(response, error);
  }
});
app.get('/api/v1/bulk-jobs/:jobId/errors', (request, response) => {
  const user = authenticatedUser(request, response);
  if (!user) return;
  const parsed = bulkFailuresSchema.safeParse({
    cursor: request.query.cursor === undefined ? undefined : String(request.query.cursor),
    limit: request.query.limit === undefined ? undefined : Number(request.query.limit),
  });
  if (!parsed.success) {
    sendApiError(
      response,
      400,
      'BULK_FAILURE_INPUT_INVALID',
      'Bulk failure paging input is invalid',
    );
    return;
  }
  try {
    const paging = {
      ...(parsed.data.cursor !== undefined ? { cursor: parsed.data.cursor } : {}),
      ...(parsed.data.limit !== undefined ? { limit: parsed.data.limit } : {}),
    };
    response.json({
      ...store.listBulkFailures(operationContext(user, response), request.params.jobId, paging),
    });
  } catch (error) {
    sendOperationError(response, error);
  }
});
app.get('/api/v1/export-profiles', (request, response) => {
  const user = authenticatedUser(request, response);
  if (!user) return;
  try {
    response.json({ items: store.listExportProfiles(operationContext(user, response)) });
  } catch (error) {
    sendOperationError(response, error);
  }
});
app.post('/api/v1/export-profiles', (request, response) => {
  const user = requireOperationWrite(request, response);
  if (!user) return;
  const parsed = exportProfileCreateSchema.safeParse(request.body);
  if (!parsed.success) {
    sendApiError(response, 400, 'EXPORT_PROFILE_INPUT_INVALID', 'Export profile input is invalid');
    return;
  }
  try {
    response.status(201).json({
      profile: store.createExportProfile(operationContext(user, response), {
        name: parsed.data.name,
        ...(parsed.data.description !== undefined ? { description: parsed.data.description } : {}),
      }),
    });
  } catch (error) {
    sendOperationError(response, error);
  }
});
app.patch('/api/v1/export-profiles/:profileId', (request, response) => {
  const user = requireOperationWrite(request, response);
  if (!user) return;
  const parsed = exportProfileUpdateSchema.safeParse(request.body);
  if (!parsed.success) {
    sendApiError(response, 400, 'EXPORT_PROFILE_INPUT_INVALID', 'Export profile input is invalid');
    return;
  }
  try {
    const body = parsed.data;
    response.json({
      profile: store.updateExportProfile(
        operationContext(user, response),
        request.params.profileId,
        {
          ...(body.name === undefined ? {} : { name: body.name }),
          ...(body.description === undefined ? {} : { description: body.description }),
          ...(body.active === undefined ? {} : { active: body.active }),
        },
      ),
    });
  } catch (error) {
    sendOperationError(response, error);
  }
});
app.get('/api/v1/export-profiles/:profileId/versions', (request, response) => {
  const user = authenticatedUser(request, response);
  if (!user) return;
  try {
    response.json({
      items: store.listExportProfileVersions(
        operationContext(user, response),
        request.params.profileId,
      ),
    });
  } catch (error) {
    sendOperationError(response, error);
  }
});
app.post('/api/v1/export-profiles/:profileId/versions', (request, response) => {
  const user = requireOperationWrite(request, response);
  if (!user) return;
  const parsed = exportProfileVersionCreateSchema.safeParse(request.body);
  if (!parsed.success) {
    sendApiError(
      response,
      400,
      'EXPORT_PROFILE_VERSION_INPUT_INVALID',
      'Export profile version input is invalid',
    );
    return;
  }
  const body = parsed.data;
  try {
    response.status(201).json({
      version: store.createExportProfileVersion(
        operationContext(user, response),
        request.params.profileId,
        {
          format: body.format as ExportFormat,
          rowMode: body.rowMode as ExportRowMode,
          columns: body.columns as ExportColumn[],
          filenameTemplate: body.filenameTemplate,
          ...(body.config !== undefined ? { config: body.config } : {}),
        },
      ),
    });
  } catch (error) {
    sendOperationError(response, error);
  }
});
app.post('/api/v1/export-profiles/:profileId/preview', (request, response) => {
  const user = authenticatedUser(request, response);
  if (!user) return;
  const parsed = exportPreviewSchema.safeParse(request.body);
  if (!parsed.success) {
    sendApiError(response, 400, 'EXPORT_PREVIEW_INPUT_INVALID', 'Export preview input is invalid');
    return;
  }
  try {
    const context = operationContext(user, response);
    const version = store.getExportProfileVersion(context, parsed.data.profileVersionId);
    if (version.profileId !== request.params.profileId)
      throw new Error('EXPORT_PROFILE_VERSION_NOT_FOUND');
    const page = store.resolveSelection(context, parsed.data.selectionId, {
      limit: parsed.data.maxOrders ?? 100,
    });
    const orders = page.items
      .map((orderId) => store.getOrder(context, orderId))
      .filter((order): order is Record<string, unknown> => order !== null);
    const preview = previewExport(
      { profile: exportProfileForEngine(version), orders },
      parsed.data.maxOrders ?? 100,
      parsed.data.maxRows ?? 500,
    );
    response.json({
      preview: {
        ...preview,
        warnings: page.hasMore ? [...preview.warnings, 'SELECTION_TRUNCATED'] : preview.warnings,
      },
      selection: { hasMore: page.hasMore, totalCount: page.totalCount },
    });
  } catch (error) {
    sendOperationError(response, error);
  }
});
app.post('/api/v1/export-batches', (request, response) => {
  const user = requireOperationWrite(request, response);
  if (!user) return;
  const parsed = exportBatchCreateSchema.safeParse(request.body);
  if (!parsed.success) {
    sendApiError(response, 400, 'EXPORT_BATCH_INPUT_INVALID', 'Export batch input is invalid');
    return;
  }
  try {
    const context = operationContext(user, response);
    const batch = store.createExportBatch(context, parsed.data);
    response.status(202).json({
      batch,
      job: batch.jobId === null ? null : store.getJob(context, batch.jobId),
    });
  } catch (error) {
    sendOperationError(response, error);
  }
});
app.get('/api/v1/export-batches', (request, response) => {
  const user = authenticatedUser(request, response);
  if (!user) return;
  const rawLimit = request.query.limit === undefined ? undefined : Number(request.query.limit);
  try {
    const context = operationContext(user, response);
    if (request.query.cursor !== undefined && typeof request.query.cursor !== 'string')
      throw new Error('EXPORT_BATCH_CURSOR_INVALID');
    const page = store.listExportBatchPage(context, {
      ...(rawLimit === undefined ? {} : { limit: rawLimit }),
      ...(request.query.cursor === undefined ? {} : { cursor: request.query.cursor }),
    });
    response.json({
      ...page,
      items: page.items.map((batch) => ({
        ...batch,
        job: batch.jobId === null ? null : store.getJob(context, batch.jobId),
      })),
    });
  } catch (error) {
    sendOperationError(response, error);
  }
});
app.delete('/api/v1/export-batches/:batchId', (request, response) => {
  const user = requireOperationWrite(request, response);
  if (!user) return;
  try {
    store.deleteExportBatchHistory(operationContext(user, response), request.params.batchId);
    response.status(204).end();
  } catch (error) {
    sendOperationError(response, error);
  }
});
app.get('/api/v1/export-batches/:batchId', (request, response) => {
  const user = authenticatedUser(request, response);
  if (!user) return;
  try {
    const context = operationContext(user, response);
    const batch = store.getExportBatch(context, request.params.batchId);
    response.json({
      batch,
      job: batch.jobId === null ? null : store.getJob(context, batch.jobId),
    });
  } catch (error) {
    sendOperationError(response, error);
  }
});
app.post(
  ['/api/v1/export-batches/:batchId/retry', '/api/v1/export-batches/:batchId/retry-failures'],
  (request, response) => {
    const user = requireOperationWrite(request, response);
    if (!user) return;
    try {
      const context = operationContext(user, response);
      const batchId = request.params.batchId;
      if (typeof batchId !== 'string') throw new Error('EXPORT_BATCH_NOT_FOUND');
      const batch = store.retryExportBatch(context, batchId);
      response.status(202).json({
        batch,
        job: batch.jobId === null ? null : store.getJob(context, batch.jobId),
      });
    } catch (error) {
      sendOperationError(response, error);
    }
  },
);
app.get('/api/v1/export-batches/:batchId/download', (request, response) => {
  const user = authenticatedUser(request, response);
  if (!user) return;
  try {
    const batch = store.getExportBatch(operationContext(user, response), request.params.batchId);
    if (batch.status !== 'completed' || !batch.filePath || !batch.checksum || !batch.filename) {
      sendApiError(response, 409, 'EXPORT_FILE_NOT_READY', 'Export file is not ready');
      return;
    }
    const bytes = readPrivateExport(exportStorageRoot, batch.filePath, batch.checksum);
    const asciiFilename = batch.filename.replace(/[^\x20-\x7e]/gu, '_').replace(/["\\]/gu, '_');
    response.setHeader(
      'Content-Disposition',
      `attachment; filename="${asciiFilename}"; filename*=UTF-8''${encodeURIComponent(batch.filename)}`,
    );
    response.setHeader(
      'Content-Type',
      batch.format === 'xlsx'
        ? 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
        : 'text/csv; charset=utf-8',
    );
    response.setHeader('Content-Length', bytes.byteLength);
    response.setHeader('Cache-Control', 'private, no-store');
    response.setHeader('X-Export-Checksum', batch.checksum);
    response.send(bytes);
  } catch (error) {
    const code = error instanceof Error ? error.message : '';
    if (code === 'ENOENT') {
      sendApiError(response, 404, 'EXPORT_FILE_NOT_FOUND', 'Export file not found');
      return;
    }
    sendOperationError(response, error);
  }
});
app.get('/api/v1/export-batches/:batchId/errors', (request, response) => {
  const user = authenticatedUser(request, response);
  if (!user) return;
  try {
    const batch = store.getExportBatch(operationContext(user, response), request.params.batchId);
    response.json({ error: batch.error, status: batch.status });
  } catch (error) {
    sendOperationError(response, error);
  }
});
app.post('/api/v1/export-batches/:batchId/mark-exported', (request, response) => {
  const user = requireOperationWrite(request, response);
  if (!user) return;
  const parsed = exportMarkOrdersSchema.safeParse(request.body);
  if (!parsed.success) {
    sendApiError(response, 400, 'EXPORT_MARK_INPUT_INVALID', 'Export order IDs are invalid');
    return;
  }
  try {
    response.json({
      result: store.recordExportedOrders(
        operationContext(user, response),
        request.params.batchId,
        parsed.data.orderIds,
        parsed.data.snapshotHash,
      ),
    });
  } catch (error) {
    sendOperationError(response, error);
  }
});
app.get('/api/v1/orders/:orderId/export-history', (request, response) => {
  const user = authenticatedUser(request, response);
  if (!user) return;
  try {
    response.json({
      items: store.listOrderExportEvents(operationContext(user, response), request.params.orderId),
    });
  } catch (error) {
    sendOperationError(response, error);
  }
});
app.post('/api/v1/orders/:orderId/export-state/unexport', (request, response) => {
  const user = requireOperationWrite(request, response);
  if (!user) return;
  const parsed = exportUnexportSchema.safeParse(request.body);
  if (!parsed.success) {
    sendApiError(response, 400, 'EXPORT_UNEXPORT_INPUT_INVALID', 'An unexport reason is required');
    return;
  }
  try {
    response.json({
      event: store.unexportOrder(
        operationContext(user, response),
        request.params.orderId,
        parsed.data.reason,
      ),
    });
  } catch (error) {
    sendOperationError(response, error);
  }
});
app.get('/api/v1/document-identity-policy', (request, response) => {
  const user = authenticatedUser(request, response);
  if (!user) return;
  try {
    response.json({ policy: store.getDocumentIdentityPolicy(operationContext(user, response)) });
  } catch (error) {
    sendOperationError(response, error);
  }
});
app.patch('/api/v1/document-identity-policy', (request, response) => {
  const user = requireConnectionAdmin(request, response);
  if (!user) return;
  const parsed = documentIdentityPolicyUpdateSchema.safeParse(request.body);
  if (!parsed.success) {
    sendApiError(
      response,
      400,
      'DOCUMENT_POLICY_INPUT_INVALID',
      'Document identity policy is invalid',
    );
    return;
  }
  try {
    const policyInput = {
      ...(parsed.data.invoiceNumberingEnabled === undefined
        ? {}
        : { invoiceNumberingEnabled: parsed.data.invoiceNumberingEnabled }),
      ...(parsed.data.legalInvoiceEnabled === undefined
        ? {}
        : { legalInvoiceEnabled: parsed.data.legalInvoiceEnabled }),
      ...(parsed.data.approvalReference === undefined
        ? {}
        : { approvalReference: parsed.data.approvalReference }),
      ...(parsed.data.invoicePrefix === undefined
        ? {}
        : { invoicePrefix: parsed.data.invoicePrefix }),
      ...(parsed.data.nextInvoiceSequence === undefined
        ? {}
        : { nextInvoiceSequence: parsed.data.nextInvoiceSequence }),
    };
    response.json({
      policy: store.updateDocumentIdentityPolicy(operationContext(user, response), policyInput),
    });
  } catch (error) {
    sendOperationError(response, error);
  }
});
app.get('/api/v1/document-templates', (request, response) => {
  const user = authenticatedUser(request, response);
  if (!user) return;
  try {
    response.json({ items: store.listDocumentTemplates(operationContext(user, response)) });
  } catch (error) {
    sendOperationError(response, error);
  }
});
app.post('/api/v1/document-templates', (request, response) => {
  const user = requireOperationWrite(request, response);
  if (!user) return;
  const parsed = documentTemplateCreateSchema.safeParse(request.body);
  if (!parsed.success) {
    sendApiError(
      response,
      400,
      'DOCUMENT_TEMPLATE_INPUT_INVALID',
      'Document template input is invalid',
    );
    return;
  }
  try {
    const body = parsed.data;
    response.status(201).json({
      template: store.createDocumentTemplate(operationContext(user, response), {
        name: body.name,
        format: body.format,
        ...(body.locale === undefined ? {} : { locale: body.locale }),
        ...(body.direction === undefined ? {} : { direction: body.direction }),
        ...(body.body === undefined ? {} : { body: body.body }),
        companyName: body.companyName,
        ...(body.companyAddress === undefined ? {} : { companyAddress: body.companyAddress }),
        ...(body.footerText === undefined ? {} : { footerText: body.footerText }),
      }),
    });
  } catch (error) {
    sendOperationError(response, error);
  }
});
app.patch('/api/v1/document-templates/:templateId', (request, response) => {
  const user = requireOperationWrite(request, response);
  if (!user) return;
  const parsed = documentTemplateUpdateSchema.safeParse(request.body);
  if (!parsed.success) {
    sendApiError(
      response,
      400,
      'DOCUMENT_TEMPLATE_INPUT_INVALID',
      'Document template input is invalid',
    );
    return;
  }
  try {
    const body = parsed.data;
    response.json({
      template: store.updateDocumentTemplate(
        operationContext(user, response),
        request.params.templateId,
        {
          ...(body.name === undefined ? {} : { name: body.name }),
          ...(body.format === undefined ? {} : { format: body.format }),
          ...(body.locale === undefined ? {} : { locale: body.locale }),
          ...(body.direction === undefined ? {} : { direction: body.direction }),
          ...(body.body === undefined ? {} : { body: body.body }),
          ...(body.companyName === undefined ? {} : { companyName: body.companyName }),
          ...(body.companyAddress === undefined ? {} : { companyAddress: body.companyAddress }),
          ...(body.footerText === undefined ? {} : { footerText: body.footerText }),
          ...(body.active === undefined ? {} : { active: body.active }),
        },
      ),
    });
  } catch (error) {
    sendOperationError(response, error);
  }
});
app.post('/api/v1/document-templates/:templateId/preview', async (request, response) => {
  const user = authenticatedUser(request, response);
  if (!user) return;
  const parsed = documentPreviewSchema.safeParse(request.body);
  if (!parsed.success) {
    sendApiError(
      response,
      400,
      'DOCUMENT_PREVIEW_INPUT_INVALID',
      'Document preview input is invalid',
    );
    return;
  }
  try {
    const template = store.getDocumentTemplate(
      operationContext(user, response),
      request.params.templateId,
    );
    const result = await generateDocument({
      order: parsed.data.order as DocumentOrder,
      format: parsed.data.format ?? template.format,
      template: documentTemplateForEngine(template),
      ...(parsed.data.orderId === undefined ? {} : { orderId: parsed.data.orderId }),
      ...(parsed.data.documentNumber === undefined
        ? {}
        : { documentNumber: parsed.data.documentNumber }),
      ...(parsed.data.barcodeValue === undefined ? {} : { barcodeValue: parsed.data.barcodeValue }),
      ...(parsed.data.qrValue === undefined ? {} : { qrValue: parsed.data.qrValue }),
      ...(parsed.data.thermalHeightMm === undefined
        ? {}
        : { thermalHeightMm: parsed.data.thermalHeightMm }),
    });
    response.setHeader('Content-Type', 'application/pdf');
    response.setHeader('Content-Length', result.bytes.byteLength);
    response.setHeader('Content-Security-Policy', "default-src 'none'");
    response.setHeader('Cache-Control', 'no-store');
    response.setHeader('X-Content-Type-Options', 'nosniff');
    response.setHeader('X-Document-Checksum', result.checksum);
    response.setHeader('Content-Disposition', 'inline; filename="document-preview.pdf"');
    response.send(Buffer.from(result.bytes));
  } catch (error) {
    sendOperationError(response, error);
  }
});
app.post('/api/v1/document-templates/:templateId/orders/:orderId', async (request, response) => {
  const user = requireOperationWrite(request, response);
  if (!user) return;
  const parsed = documentPreviewSchema.safeParse(request.body ?? {});
  if (!parsed.success) {
    sendApiError(
      response,
      400,
      'DOCUMENT_GENERATION_INPUT_INVALID',
      'Document generation input is invalid',
    );
    return;
  }
  try {
    const context = operationContext(user, response);
    const template = store.getDocumentTemplate(context, request.params.templateId);
    const order = store.getOrder(context, request.params.orderId);
    if (!order) throw new Error('ORDER_NOT_FOUND');
    const format = parsed.data.format ?? template.format;
    const result = await generateDocument({
      order: order as DocumentOrder,
      format,
      template: documentTemplateForEngine(template),
      orderId: request.params.orderId,
      ...(parsed.data.documentNumber === undefined
        ? {}
        : { documentNumber: parsed.data.documentNumber }),
      ...(parsed.data.barcodeValue === undefined ? {} : { barcodeValue: parsed.data.barcodeValue }),
      ...(parsed.data.qrValue === undefined ? {} : { qrValue: parsed.data.qrValue }),
      ...(parsed.data.thermalHeightMm === undefined
        ? {}
        : { thermalHeightMm: parsed.data.thermalHeightMm }),
    });
    const fileId = randomUUID();
    const stored = writePrivatePdf(documentStorageRoot, user.accountId, fileId, result.bytes);
    const orderNumber = String(order.orderNumber ?? request.params.orderId);
    const documentName =
      format === 'a4'
        ? 'invoice-a4'
        : format === 'a5'
          ? 'invoice-a5'
          : format === 'thermal-80mm'
            ? 'receipt-80mm'
            : 'shipping-label-80mm';
    const filename = `${documentName}-order-${orderNumber}.pdf`
      .replace(/[^A-Za-z0-9._-]/gu, '_')
      .slice(0, 160);
    const file = store.registerDocumentFile(context, {
      id: fileId,
      orderId: request.params.orderId,
      templateId: template.id,
      format,
      relativePath: stored.relativePath,
      filename: filename.endsWith('.pdf') ? filename : `${filename}.pdf`,
      byteSize: stored.byteSize,
      checksum: stored.checksum,
    });
    response.status(201).json({ file });
  } catch (error) {
    sendOperationError(response, error);
  }
});
app.get('/api/v1/orders/:orderId/documents', (request, response) => {
  const user = authenticatedUser(request, response);
  if (!user) return;
  try {
    const context = operationContext(user, response);
    response.json({
      items: [
        ...store.listDocumentFiles(context, request.params.orderId),
        ...store.listDocumentArtifacts(context, { orderId: request.params.orderId }),
      ],
    });
  } catch (error) {
    sendOperationError(response, error);
  }
});
app.get('/api/v1/document-files/:fileId', (request, response) => {
  const user = authenticatedUser(request, response);
  if (!user) return;
  try {
    const file = store.getDocumentFile(operationContext(user, response), request.params.fileId);
    const bytes = readPrivatePdf(documentStorageRoot, file.relativePath, file.checksum);
    const safeFilename = file.filename.replace(/[^A-Za-z0-9._-]/gu, '_');
    response.setHeader('Content-Type', file.mimeType);
    response.setHeader('Content-Length', bytes.byteLength);
    response.setHeader('Content-Disposition', `inline; filename="${safeFilename}"`);
    response.setHeader('Content-Security-Policy', "default-src 'none'");
    response.setHeader('Cache-Control', 'private, no-store');
    response.setHeader('X-Content-Type-Options', 'nosniff');
    response.setHeader('X-Document-Checksum', file.checksum);
    response.send(bytes);
  } catch (error) {
    const code = error instanceof Error ? (error as Error & { code?: string }).code : undefined;
    if (code === 'ENOENT') {
      sendApiError(response, 404, 'DOCUMENT_FILE_NOT_FOUND', 'Document file not found');
      return;
    }
    sendOperationError(response, error);
  }
});
app.post('/api/v1/document-jobs', (request, response) => {
  const user = requireOperationWrite(request, response);
  if (!user) return;
  const parsed = documentJobCreateSchema.safeParse(request.body);
  if (!parsed.success) {
    sendApiError(response, 400, 'DOCUMENT_JOB_INPUT_INVALID', 'Document job input is invalid');
    return;
  }
  try {
    const body = parsed.data;
    const context = operationContext(user, response);
    store.getDocumentTemplate(context, body.templateId);
    const format = body.format ?? documentFormatForAction(body.action);
    const batch = store.createDocumentBatch(context, {
      selectionId: body.selectionId,
      action: body.action,
      templateId: body.templateId,
      ...(format === undefined ? {} : { format }),
      idempotencyKey: body.idempotencyKey,
    });
    response
      .status(202)
      .json({ batch, job: batch.jobId === null ? null : store.getJob(context, batch.jobId) });
  } catch (error) {
    sendOperationError(response, error);
  }
});
app.get('/api/v1/document-jobs', (request, response) => {
  const user = authenticatedUser(request, response);
  if (!user) return;
  const parsed = documentJobListSchema.safeParse({
    cursor: request.query.cursor === undefined ? undefined : String(request.query.cursor),
    limit: request.query.limit === undefined ? undefined : Number(request.query.limit),
    status: request.query.status === undefined ? undefined : String(request.query.status),
  });
  if (!parsed.success) {
    sendApiError(
      response,
      400,
      'DOCUMENT_JOB_LIST_INPUT_INVALID',
      'Document job list input is invalid',
    );
    return;
  }
  try {
    response.json({
      ...store.listDocumentBatches(operationContext(user, response), {
        ...(parsed.data.cursor === undefined ? {} : { cursor: parsed.data.cursor }),
        ...(parsed.data.limit === undefined ? {} : { limit: parsed.data.limit }),
        ...(parsed.data.status === undefined
          ? {}
          : { status: parsed.data.status as DocumentBatchStatus }),
      }),
    });
  } catch (error) {
    sendOperationError(response, error);
  }
});
app.get('/api/v1/document-jobs/:batchId', (request, response) => {
  const user = authenticatedUser(request, response);
  if (!user) return;
  try {
    const context = operationContext(user, response);
    const batch = store.getDocumentBatch(context, request.params.batchId);
    const batchItems = store.listDocumentBatchItems(context, batch.id);
    response.json({
      batch,
      items: batchItems.items,
      itemsNextCursor: batchItems.nextCursor,
      itemsHasMore: batchItems.hasMore,
      artifacts: store.listDocumentArtifacts(context, { batchId: batch.id }),
    });
  } catch (error) {
    sendOperationError(response, error);
  }
});
app.get('/api/v1/document-jobs/:batchId/items', (request, response) => {
  const user = authenticatedUser(request, response);
  if (!user) return;
  try {
    const limit = request.query.limit === undefined ? undefined : Number(request.query.limit);
    response.json({
      ...store.listDocumentBatchItems(operationContext(user, response), request.params.batchId, {
        ...(request.query.cursor === undefined ? {} : { cursor: String(request.query.cursor) }),
        ...(limit === undefined ? {} : { limit }),
      }),
    });
  } catch (error) {
    sendOperationError(response, error);
  }
});
app.get('/api/v1/document-jobs/:batchId/errors', (request, response) => {
  const user = authenticatedUser(request, response);
  if (!user) return;
  try {
    const context = operationContext(user, response);
    const result = store.listDocumentBatchItems(context, request.params.batchId, { limit: 500 });
    response.json({ ...result, items: result.items.filter((item) => item.status === 'failed') });
  } catch (error) {
    sendOperationError(response, error);
  }
});
app.post('/api/v1/document-jobs/:batchId/retry-failures', (request, response) => {
  const user = requireOperationWrite(request, response);
  if (!user) return;
  try {
    const context = operationContext(user, response);
    const batch = store.retryDocumentBatchFailures(context, request.params.batchId);
    response
      .status(202)
      .json({ batch, job: batch.jobId === null ? null : store.getJob(context, batch.jobId) });
  } catch (error) {
    sendOperationError(response, error);
  }
});
app.post('/api/v1/document-jobs/:batchId/cancel', (request, response) => {
  const user = requireOperationWrite(request, response);
  if (!user) return;
  try {
    const context = operationContext(user, response);
    const batch = store.getDocumentBatch(context, request.params.batchId);
    if (batch.jobId) store.cancelJob(context, batch.jobId);
    response.json({ batch: store.cancelDocumentBatchForWorker(context, batch.id) });
  } catch (error) {
    sendOperationError(response, error);
  }
});
app.get('/api/v1/document-jobs/:batchId/artifacts', (request, response) => {
  const user = authenticatedUser(request, response);
  if (!user) return;
  try {
    response.json({
      items: store.listDocumentArtifacts(operationContext(user, response), {
        batchId: request.params.batchId,
      }),
    });
  } catch (error) {
    sendOperationError(response, error);
  }
});
app.get('/api/v1/document-artifacts/:artifactId', (request, response) => {
  const user = authenticatedUser(request, response);
  if (!user) return;
  try {
    const context = operationContext(user, response);
    const artifact = store.getDocumentArtifact(context, request.params.artifactId);
    const bytes = readPrivateDocumentArtifact(
      documentStorageRoot,
      artifact.relativePath,
      artifact.checksum,
    );
    const safeFilename = artifact.filename.replace(/[^A-Za-z0-9._-]/gu, '_');
    const disposition = request.query.download === '1' ? 'attachment' : 'inline';
    response.setHeader('Content-Type', artifact.mimeType);
    response.setHeader('Content-Length', bytes.byteLength);
    response.setHeader('Content-Disposition', `${disposition}; filename="${safeFilename}"`);
    response.setHeader('Content-Security-Policy', "default-src 'none'");
    response.setHeader('Cache-Control', 'private, no-store');
    response.setHeader('X-Content-Type-Options', 'nosniff');
    response.setHeader('X-Document-Checksum', artifact.checksum);
    response.send(bytes);
  } catch (error) {
    const code = error instanceof Error ? (error as Error & { code?: string }).code : undefined;
    if (code === 'ENOENT') {
      sendApiError(response, 404, 'DOCUMENT_ARTIFACT_NOT_FOUND', 'Document artifact not found');
      return;
    }
    sendOperationError(response, error);
  }
});
app.get('/api/v1/analytics/rebuilds/:jobId', (request, response) => {
  const user = authenticatedUser(request, response);
  if (!user) return;
  try {
    const job = store.getJob(operationContext(user, response), request.params.jobId);
    if (job.type !== 'analytics.rebuild') {
      sendApiError(response, 404, 'JOB_NOT_FOUND', 'Analytics job not found');
      return;
    }
    response.json({ job });
  } catch (error) {
    sendOperationError(response, error);
  }
});
app.get('/api/v1/analytics/metric-definitions', (request, response) => {
  const user = authenticatedUser(request, response);
  if (!user) return;
  response.json({ items: store.getAnalyticsSummary(operationContext(user, response)).definitions });
});
app.post('/api/v1/analytics/summary', (request, response) => {
  const user = authenticatedUser(request, response);
  if (!user) return;
  const parsed = analyticsFilterSchema.safeParse(request.body ?? {});
  if (!parsed.success) {
    sendApiError(response, 400, 'ANALYTICS_INPUT_INVALID', 'Analytics filter is invalid');
    return;
  }
  try {
    response.json({
      summary: store.getAnalyticsSummary(
        operationContext(user, response),
        analyticsFilterInput(parsed.data),
      ),
    });
  } catch (error) {
    sendOperationError(response, error);
  }
});
app.post('/api/v1/analytics/timeseries', (request, response) => {
  const user = authenticatedUser(request, response);
  if (!user) return;
  const parsed = analyticsFilterSchema.safeParse(request.body ?? {});
  if (!parsed.success) {
    sendApiError(response, 400, 'ANALYTICS_INPUT_INVALID', 'Analytics filter is invalid');
    return;
  }
  try {
    response.json({
      timeseries: store.getAnalyticsTimeseries(
        operationContext(user, response),
        analyticsFilterInput(parsed.data),
      ),
    });
  } catch (error) {
    sendOperationError(response, error);
  }
});
app.post('/api/v1/analytics/breakdown', (request, response) => {
  const user = authenticatedUser(request, response);
  if (!user) return;
  const parsed = analyticsBreakdownSchema.safeParse(request.body ?? {});
  if (!parsed.success) {
    sendApiError(response, 400, 'ANALYTICS_INPUT_INVALID', 'Analytics breakdown is invalid');
    return;
  }
  try {
    const filter = analyticsFilterInput(parsed.data);
    response.json({
      breakdown: store.getAnalyticsBreakdown(operationContext(user, response), {
        ...filter,
        ...(parsed.data.dimension === undefined ? {} : { dimension: parsed.data.dimension }),
        ...(parsed.data.dailyProductKey === undefined
          ? {}
          : { dailyProductKey: parsed.data.dailyProductKey }),
      }),
    });
  } catch (error) {
    sendOperationError(response, error);
  }
});
app.get('/api/v1/orders/:orderId/cost-overrides', (request, response) => {
  const user = authenticatedUser(request, response);
  if (!user) return;
  try {
    response.json({
      items: store.listCostOverrides(operationContext(user, response), request.params.orderId),
    });
  } catch (error) {
    sendOperationError(response, error);
  }
});
app.post('/api/v1/orders/:orderId/cost-overrides', (request, response) => {
  const user = requireOperationWrite(request, response);
  if (!user) return;
  const parsed = costOverrideCreateSchema.safeParse(request.body);
  if (!parsed.success) {
    sendApiError(response, 400, 'COST_OVERRIDE_INPUT_INVALID', 'Cost override is invalid');
    return;
  }
  try {
    response.status(201).json({
      override: store.createCostOverride(
        operationContext(user, response),
        request.params.orderId,
        parsed.data,
      ),
    });
  } catch (error) {
    sendOperationError(response, error);
  }
});
app.get('/api/v1/cost-rules', (request, response) => {
  const user = authenticatedUser(request, response);
  if (!user) return;
  try {
    const rawScope = typeof request.query.scope === 'string' ? request.query.scope : undefined;
    const scopes = ['product', 'variation', 'shipping', 'payment', 'return'] as const;
    if (rawScope !== undefined && !scopes.includes(rawScope as (typeof scopes)[number]))
      throw new Error('COST_RULE_SCOPE_INVALID');
    response.json({
      items: store.listCostRules(operationContext(user, response), {
        ...(rawScope === undefined ? {} : { scope: rawScope as (typeof scopes)[number] }),
        ...(typeof request.query.currency === 'string' ? { currency: request.query.currency } : {}),
      }),
    });
  } catch (error) {
    sendOperationError(response, error);
  }
});
app.post('/api/v1/cost-rules', (request, response) => {
  const user = requireOperationWrite(request, response);
  if (!user) return;
  const parsed = costRuleCreateSchema.safeParse(request.body);
  if (!parsed.success) {
    sendApiError(response, 400, 'COST_RULE_INPUT_INVALID', 'Cost rule input is invalid');
    return;
  }
  try {
    const input = parsed.data;
    response.status(201).json({
      rule: store.createCostRule(operationContext(user, response), {
        scope: input.scope,
        key: input.key,
        currency: input.currency,
        amountMinor: input.amountMinor,
        source: input.source,
        effectiveFrom: input.effectiveFrom,
        ...(input.effectiveTo === undefined ? {} : { effectiveTo: input.effectiveTo }),
        ...(input.active === undefined ? {} : { active: input.active }),
      }),
    });
  } catch (error) {
    sendOperationError(response, error);
  }
});
app.patch('/api/v1/cost-rules/:ruleId', (request, response) => {
  const user = requireOperationWrite(request, response);
  if (!user) return;
  const parsed = costRuleUpdateSchema.safeParse(request.body);
  if (!parsed.success) {
    sendApiError(response, 400, 'COST_RULE_INPUT_INVALID', 'Cost rule input is invalid');
    return;
  }
  try {
    const input = parsed.data;
    response.json({
      rule: store.updateCostRule(operationContext(user, response), request.params.ruleId, {
        ...(input.active === undefined ? {} : { active: input.active }),
        ...(input.effectiveTo === undefined ? {} : { effectiveTo: input.effectiveTo }),
      }),
    });
  } catch (error) {
    sendOperationError(response, error);
  }
});
app.post('/api/v1/analytics/rebuilds', (request, response) => {
  const user = requireOperationWrite(request, response);
  if (!user) return;
  const parsed = analyticsRebuildSchema.safeParse(request.body ?? {});
  if (!parsed.success) {
    sendApiError(response, 400, 'ANALYTICS_INPUT_INVALID', 'Analytics rebuild input is invalid');
    return;
  }
  try {
    const context = operationContext(user, response);
    const filter = analyticsFilterInput(parsed.data);
    const requestKey = parsed.data.idempotencyKey ?? randomUUID();
    const scopeHash = createHash('sha256')
      .update(JSON.stringify(filter))
      .digest('hex')
      .slice(0, 32);
    const job = store.enqueueJob(context, {
      id: randomUUID(),
      type: 'analytics.rebuild',
      idempotencyKey: `analytics:${scopeHash}:${requestKey}`,
      payload: filter,
      maxAttempts: 3,
    });
    response.status(202).json({
      job: store.getJob(context, job.id),
      freshness: store.getAnalyticsSummary(context, filter).freshness,
    });
  } catch (error) {
    sendOperationError(response, error);
  }
});
app.get('/api/v1/meta', (_request, response) =>
  response.json({ locale: 'ar-EG', direction: 'rtl', readOnlyConnector: true }),
);

const apiErrorHandler: ErrorRequestHandler = (error, _request, response, next) => {
  if (response.headersSent) {
    next(error);
    return;
  }
  const type =
    typeof error === 'object' && error !== null && 'type' in error ? error.type : undefined;
  if (type === 'entity.too.large') {
    sendApiError(response, 413, 'REQUEST_BODY_TOO_LARGE', 'Request body is too large');
    return;
  }
  if (type === 'entity.parse.failed') {
    sendApiError(response, 400, 'REQUEST_BODY_INVALID', 'Request body is invalid JSON');
    return;
  }
  next(error);
};
registerPublicWeb(app, publicSite, webDistDirectory);
app.use(apiErrorHandler);

const server = app.listen(port, process.env.WOO_OPS_BIND_HOST ?? '0.0.0.0', () => {
  jobRunner.start();
  enqueueAutomaticSync('full');
  console.log(`Woo Ops API listening on ${port}`);
});
const automaticSyncTimer = setInterval(
  () => enqueueAutomaticSync('full'),
  automaticSyncMinutes * 60_000,
);
automaticSyncTimer.unref();
const automaticOrderSyncTimer = setInterval(
  () => enqueueAutomaticSync('orders'),
  automaticOrderSyncSeconds * 1000,
);
automaticOrderSyncTimer.unref();
let shuttingDown = false;
const shutdown = (): void => {
  if (shuttingDown) return;
  shuttingDown = true;
  clearInterval(automaticSyncTimer);
  clearInterval(automaticOrderSyncTimer);
  void jobRunner
    .stop({ drain: true, timeoutMs: 5_000 })
    .catch(() => undefined)
    .finally(() => server.close());
};
process.once('SIGTERM', shutdown);
process.once('SIGINT', shutdown);

export { app, store, jobRunner };
