import { randomUUID } from 'node:crypto';
import express, { type Express, type Request, type Response } from 'express';
import { z } from 'zod';
import type { ApiJobEffect } from './job-runner.js';
import { canonicalizeStoreUrl, normalizeCatalogRecord, toCatalogItems } from '@woo-ops/connectors';
import {
  financePinSchema,
  plusCommand,
  plusDeleteReceipt,
  plusDeleteSupport,
  plusHealth,
  plusInputs,
  plusListQuery,
  plusOutputs,
  plusOverview,
  plusPage,
  plusPaging,
  plusReceipt,
  plusResource,
  plusShipping,
  type PlusResource,
} from '@woo-ops/contracts';
import {
  PlusRepository,
  type AccountContext,
  type FinanceRepository,
  type SqliteStore,
} from '@woo-ops/persistence';
import { BridgeError, type PlusBridge, type PlusPairing } from './plus-bridge.js';
import { PlusSetup } from './plus-setup.js';

type User = { accountId: string; id: string; role: string };
type Deps = {
  store: SqliteStore;
  pinAttempts: Pick<FinanceRepository, 'unlock'>;
  verifyPin: ((pin: string) => boolean) | undefined;
  bridge: PlusBridge | undefined;
  pairing?: PlusPairing;
  user: (req: Request, res: Response) => User | null;
  binding: (req: Request) => string | undefined;
  csrf: (req: Request) => boolean;
  context: (user: User, res: Response) => AccountContext;
  error: (res: Response, status: number, code: string, message: string) => void;
};
const prefix = '/api/v1/woo-plus';
const jobPayload = z.strictObject({
  operationId: z.uuid(),
  connectionId: z.string().min(1),
  grantId: z.uuid(),
});
const errors: Record<string, number> = {
  PLUS_NOT_FOUND: 404,
  PLUS_INVALID: 400,
  PLUS_INVALID_RESPONSE: 502,
  PLUS_CONFLICT: 409,
  PLUS_LOCKED: 403,
  PLUS_UNAUTHORIZED: 502,
  PLUS_PERMISSION_DENIED: 403,
  PLUS_NOT_CONFIGURED: 503,
  PLUS_KEY_UNAVAILABLE: 503,
  PLUS_NO_CONNECTION: 409,
  PLUS_INVALID_TOKEN: 400,
  PLUS_TOKEN_REUSED: 400,
  PLUS_ENV_CONFIGURED: 409,
  PLUS_PLUGIN_MISSING: 502,
  PLUS_STORE_MISMATCH: 409,
  PLUS_PIN_INVALID: 400,
  PLUS_PIN_THROTTLED: 429,
  PLUS_PIN_NOT_CONFIGURED: 503,
};
function codeOf(error: unknown) {
  return error instanceof BridgeError ||
    (error instanceof Error && Object.hasOwn(errors, error.message))
    ? error.message
    : 'PLUS_UNAVAILABLE';
}
const imageHeader = (b: Buffer, filename: string) => {
  if (b.length > 4194304) return false;
  if (/\.png$/i.test(filename)) return b.subarray(0, 8).toString('hex') === '89504e470d0a1a0a';
  if (/\.webp$/i.test(filename))
    return b.toString('ascii', 0, 4) === 'RIFF' && b.toString('ascii', 8, 12) === 'WEBP';
  return b.subarray(0, 3).toString('hex') === 'ffd8ff';
};
function changes(old: Record<string, unknown>, data: Record<string, unknown>) {
  const before = { ...old };
  for (const [key, field] of Object.entries({
    images: 'imageIds',
    categories: 'categoryIds',
    authors: 'authorIds',
    brands: 'brandIds',
  })) {
    const list = old[key];
    if (Array.isArray(list)) before[field] = list.map((item) => item.id);
  }
  if ('image' in old) before.imageId = (old.image as { id: number } | null)?.id ?? 0;
  const format = (v: unknown) =>
    v == null ? '' : (typeof v === 'string' ? v : JSON.stringify(v)).slice(0, 300);
  return Object.entries(data)
    .filter(([k]) => !['id', 'version', 'base64'].includes(k))
    .flatMap(([field, value]) => {
      const from = format(before[field]),
        to = format(value);
      return from === to ? [] : [{ field, before: from, after: to }];
    });
}
export function registerWooPlus(app: Express, deps: Deps) {
  const repo = new PlusRepository(deps.store);
  app.use(prefix, (_req, res, next) => {
    res.set('Cache-Control', 'private, no-store');
    next();
  });
  const grants = new Map<
    string,
    { id: string; accountId: string; actorId: string; binding: string; expiresAt: number }
  >();
  const fail = (res: Response, error: unknown) => {
    const code = codeOf(error);
    deps.error(
      res,
      error instanceof BridgeError ? error.status : (errors[code] ?? 503),
      code,
      'Store management request could not be completed',
    );
  };
  const authorize = (req: Request, res: Response, locked = true) => {
    const user = deps.user(req, res);
    if (!user) return null;
    const binding = deps.binding(req);
    if (user.role !== 'owner' || !binding || (req.method === 'POST' && !deps.csrf(req))) {
      fail(res, Error('PLUS_PERMISSION_DENIED'));
      return null;
    }
    const context = { ...deps.context(user, res), actorId: user.id };
    try {
      repo.owner(context);
    } catch {
      fail(res, Error('PLUS_PERMISSION_DENIED'));
      return null;
    }
    const key = JSON.stringify([context.accountId, user.id, binding]);
    const now = Date.now();
    for (const [k, grant] of grants) if (grant.expiresAt <= now) grants.delete(k);
    const grant = grants.get(key);
    if (locked && (!grant || !repo.isActive(context, binding))) {
      fail(res, Error('PLUS_LOCKED'));
      return null;
    }
    return { context, key, binding, grant, now };
  };
  const setup = new PlusSetup(deps.store, repo, deps.bridge, deps.pairing);
  const connectionFor = (ctx: AccountContext) => setup.resolve(ctx).connectionId;
  const guard = (req: Request, res: Response) => {
    const access = authorize(req, res);
    if (!access?.grant) return null;
    try {
      return {
        context: access.context,
        ...setup.resolve(access.context),
        grantId: access.grant.id,
      };
    } catch (error) {
      fail(res, error);
      return null;
    }
  };
  const remoteRead = async (
    req: Request,
    res: Response,
    path: string,
    schema: z.ZodType,
    browse?: { page: number; perPage: number },
  ) => {
    const initial = guard(req, res);
    if (!initial) return;
    try {
      let failure: string | undefined;
      let result: unknown;
      try {
        const parsed = schema.safeParse(await initial.bridge.request(path));
        if (!parsed.success) throw Error('PLUS_INVALID_RESPONSE');
        result = parsed.data;
      } catch (error) {
        const code = codeOf(error);
        if (
          !browse ||
          !(error instanceof BridgeError || code === 'PLUS_INVALID_RESPONSE') ||
          ![
            'PLUS_INVALID_RESPONSE',
            'PLUS_UNAVAILABLE',
            'PRODUCTS_UNAVAILABLE',
            'TERMS_UNAVAILABLE',
          ].includes(code)
        )
          throw error;
        failure = code;
      }
      const current = guard(req, res);
      if (!current) return;
      if (initial.grantId !== current.grantId || initial.connectionId !== current.connectionId)
        throw Error('PLUS_LOCKED');
      if (failure && browse) {
        const snapshot = plusPage('products').safeParse(
          repo.productSnapshot(current.context, current.connectionId, browse.page, browse.perPage),
        );
        if (!snapshot.success) throw new BridgeError(502, failure);
        res.json({ ...snapshot.data, snapshot: true });
        return;
      }
      if (
        path === '/health' &&
        canonicalizeStoreUrl(plusHealth.parse(result).storeUrl).href !== initial.bridge.storeUrl
      )
        throw Error('PLUS_STORE_MISMATCH');
      res.json(result);
    } catch (error) {
      fail(res, error);
    }
  };
  const bridge = async (
    path: string,
    body: unknown,
    scope: { context: AccountContext; connectionId: string },
  ) => {
    const target = setup.resolve(scope.context);
    if (target.connectionId !== scope.connectionId) throw Error('PLUS_STORE_MISMATCH');
    return target.bridge.request(path, body);
  };
  app.get(prefix + '/setup', (req, res) => {
    const a = authorize(req, res);
    if (a) res.json(setup.describe(a.context));
  });
  app.post(prefix + '/setup', async (req, res) => {
    const a = authorize(req, res);
    if (!a?.grant) return;
    const grantId = a.grant.id;
    try {
      const save = await setup.verify(a.context, req.body);
      const current = authorize(req, res);
      if (!current) return;
      if (current.key !== a.key || current.grant?.id !== grantId) throw Error('PLUS_LOCKED');
      save();
      for (const [key, grant] of grants)
        if (grant.accountId === a.context.accountId && key !== a.key) grants.delete(key);
      grants.set(a.key, { ...current.grant, id: randomUUID() });
      res.json(setup.describe(a.context));
    } catch (error) {
      fail(res, error);
    }
  });
  app.get(prefix + '/access', (req, res) => {
    const a = authorize(req, res, false);
    if (!a) return;
    const grant = a.grant && repo.isActive(a.context, a.binding) ? a.grant : null;
    res.json({
      unlocked: !!grant,
      ...(grant ? { setup: setup.describe(a.context) } : {}),
      expiresAt: grant?.expiresAt ?? null,
      configured: !!deps.verifyPin,
    });
  });
  app.post(prefix + '/unlock', (req, res) => {
    const a = authorize(req, res, false);
    if (!a) return;
    const verify = deps.verifyPin;
    if (!verify) return fail(res, Error('PLUS_PIN_NOT_CONFIGURED'));
    const input = financePinSchema.safeParse(req.body);
    if (!input.success) return fail(res, Error('PLUS_PIN_INVALID'));
    try {
      deps.pinAttempts.unlock(a.context, () => verify(input.data.pin), a.now);
    } catch (error) {
      return fail(
        res,
        Error(
          error instanceof Error ? error.message.replace(/^FINANCE_/, 'PLUS_') : 'PLUS_UNAVAILABLE',
        ),
      );
    }
    if (grants.size >= 256) grants.delete(grants.keys().next().value!);
    const expiresAt = a.now + 15 * 60_000;
    grants.set(a.key, {
      id: randomUUID(),
      accountId: a.context.accountId,
      actorId: a.context.actorId,
      binding: a.binding,
      expiresAt,
    });
    res.json({ unlocked: true, expiresAt, setup: setup.describe(a.context) });
  });
  app.post(prefix + '/lock', (req, res) => {
    const a = authorize(req, res, false);
    if (a) {
      grants.delete(a.key);
      res.status(204).end();
    }
  });

  for (const [route, schema] of Object.entries({
    health: plusHealth,
    overview: plusOverview,
    'shipping-classes': plusShipping,
  })) {
    app.get(prefix + '/' + route, (req, res) =>
      remoteRead(req, res, route === 'overview' ? '/overview?compact=1' : '/' + route, schema),
    );
  }
  app.get(prefix + '/operations', (req, res) => {
    const a = guard(req, res);
    if (!a) return;
    const input = plusPaging.safeParse(req.query);
    if (!input.success) return fail(res, Error('PLUS_INVALID'));
    try {
      res.json(repo.list(a.context, a.connectionId, input.data.page, input.data.perPage));
    } catch (error) {
      fail(res, error);
    }
  });
  app.get(prefix + '/operations/:id', (req, res) => {
    const a = guard(req, res);
    if (!a) return;
    if (!z.uuid().safeParse(req.params.id).success) return fail(res, Error('PLUS_INVALID'));
    try {
      res.json(repo.get(a.context, a.connectionId, String(req.params.id)));
    } catch (error) {
      fail(res, error);
    }
  });
  app.post(prefix + '/operations/:id/retry', (req, res) => {
    const a = guard(req, res);
    if (!a) return;
    if (!z.uuid().safeParse(req.params.id).success) return fail(res, Error('PLUS_INVALID'));
    try {
      res.status(202).json(repo.queue(a.context, a.connectionId, String(req.params.id), a.grantId));
    } catch (error) {
      fail(res, error);
    }
  });
  // Only authenticated owners with an open Plus grant can access the larger JSON parser.
  app.post(
    prefix + '/media',
    (req, res, next) => {
      if (guard(req, res)) next();
    },
    express.json({ limit: '5600kb', inflate: false }),
  );
  for (const resource of plusResource.options) {
    const path = prefix + '/' + resource;
    app.get(path, async (req, res) => {
      if (!guard(req, res)) return;
      const query = plusListQuery.safeParse(req.query);
      if (!query.success) return fail(res, Error('PLUS_INVALID'));
      const params = new URLSearchParams();
      for (const [key, value] of Object.entries(query.data)) params.set(key, String(value));
      if (resource === 'products') params.set('compact', '1');
      const browse =
        resource === 'products' &&
        Object.keys(query.data).every(
          (key) =>
            key === 'page' || key === 'perPage' || (key === 'sort' && query.data.sort === 'newest'),
        );
      await remoteRead(
        req,
        res,
        '/' + resource + '?' + params,
        plusPage(resource),
        browse ? query.data : undefined,
      );
    });
    app.get(path + '/:id', async (req, res) => {
      if (!guard(req, res)) return;
      if (!/^[1-9]\d{0,14}$/.test(String(req.params.id))) return fail(res, Error('PLUS_INVALID'));
      await remoteRead(
        req,
        res,
        '/' + resource + '/' + String(req.params.id),
        plusOutputs[resource],
      );
    });
    app.post(path, (req, res) => {
      const a = guard(req, res);
      if (!a) return;
      const input = plusCommand.safeParse(req.body);
      if (!input.success) return fail(res, Error('PLUS_INVALID'));
      const payload = plusInputs[resource].safeParse(input.data.data);
      if (!payload.success) return fail(res, Error('PLUS_INVALID'));
      const data = payload.data;
      if ('base64' in data && !imageHeader(Buffer.from(data.base64, 'base64'), data.filename))
        return fail(res, Error('PLUS_INVALID'));
      try {
        res.status(202).json(
          repo.queue(a.context, a.connectionId, input.data.operationId, a.grantId, {
            resource,
            data,
          }),
        );
      } catch (error) {
        fail(res, error);
      }
    });
  }

  async function refresh(
    ctx: AccountContext,
    connectionId: string,
    resource: PlusResource,
    id: number,
  ) {
    if (resource !== 'products' && resource !== 'categories') return;
    const fetchedAfter = new Date().toISOString();
    const url = resource === 'products' ? '/mirror/' : '/categories/';
    const raw = await bridge(url + id, undefined, { context: ctx, connectionId });
    if (!raw || typeof raw !== 'object' || !('id' in raw) || raw.id !== id)
      throw Error('PLUS_UNAVAILABLE');
    const record = normalizeCatalogRecord(resource, raw);
    const items = toCatalogItems({ kind: resource, items: [record], page: 1, totalPages: 1 });
    if (connectionFor(ctx) !== connectionId) throw Error('PLUS_STORE_MISMATCH');
    const saved = deps.store.upsertCatalogPage(ctx, {
      connectionId,
      cursor: '',
      pages: 1,
      items,
      singleRefresh: true,
      fetchedAfter,
    });
    if (saved.insertedOrUpdated !== items.length) throw Error('PLUS_UNAVAILABLE');
  }
  const deleteRejection = async (ctx: AccountContext, check: () => void) => {
    // INVALID_PAYLOAD also occurs on current plugins. Only trust a fresh read
    // from the same store. A diagnostic failure must never replay the delete.
    try {
      check();
      const { bridge: target } = setup.resolve(ctx);
      const health = plusHealth.parse(await target.request('/health'));
      check();
      if (canonicalizeStoreUrl(health.storeUrl).href === target.storeUrl) {
        const support = plusDeleteSupport(health.version);
        if (support === 'unsupported')
          return { code: 'PLUS_PLUGIN_OUTDATED', version: health.version };
        if (support === 'supported')
          return { code: 'PLUS_DELETE_INVALID', version: health.version };
      }
    } catch {
      // Preserve the non-retryable rejection when the version is unavailable.
    }
    return { code: 'PLUS_DELETE_UNVERIFIED', version: null };
  };

  const effect: ApiJobEffect = async (job, execution) => {
    const { operationId, connectionId, grantId } = jobPayload.parse(job.payload);
    const work = repo.work(job.accountId, connectionId, job.id, operationId);
    if (!work) return;
    const ctx: AccountContext = {
      accountId: job.accountId,
      actorId: work.actorId,
      role: 'owner',
      correlationId: execution.correlationId,
    };
    const check = () => {
      if (execution.signal.aborted) throw Error('PLUS_UNAVAILABLE');
      const grant = [...grants.values()].find(
        (g) => g.id === grantId && g.accountId === job.accountId && g.actorId === work.actorId,
      );
      if (!grant || grant.expiresAt <= Date.now() || !repo.isActive(ctx, grant.binding))
        throw Error('PLUS_LOCKED');
      repo.owner(ctx);
      if (connectionFor(ctx) !== connectionId) throw Error('PLUS_STORE_MISMATCH');
    };
    let pluginVersion: string | null = null;
    try {
      check();
      const { resource } = work;
      const data = plusInputs[resource].parse(work.data);
      const deleting = 'action' in data;
      let id = work.id;
      if (id === null) {
        if (!work.inspected) {
          const old =
            'id' in data && data.id
              ? plusOutputs[resource].parse(
                  await bridge('/' + resource + '/' + data.id, undefined, {
                    context: ctx,
                    connectionId,
                  }),
                )
              : null;
          if (deleting) {
            if (!old || old.id !== data.id) throw Error('PLUS_INVALID_RESPONSE');
            if (old.version !== data.version) throw new BridgeError(409, 'STALE_VERSION');
            repo.recordDeleteTarget(ctx, job.id, data.id, 'name' in old ? old.name : old.title);
          } else {
            repo.recordChanges(ctx, job.id, changes(old ?? {}, data));
          }
        }
        check();
        // Reuse the exact command on uncertain delivery. WordPress verifies its hash
        // before returning a stored receipt, including after a crash before recordReceipt.
        const result = await bridge(
          '/' + resource,
          { operationId, data },
          { context: ctx, connectionId },
        ).catch(async (error: unknown) => {
          if (
            deleting &&
            error instanceof BridgeError &&
            error.status === 422 &&
            error.message === 'INVALID_PAYLOAD'
          ) {
            const rejection = await deleteRejection(ctx, check);
            pluginVersion = rejection.version;
            throw new BridgeError(422, rejection.code);
          }
          throw error;
        });
        if (deleting) {
          const receipt = plusDeleteReceipt.safeParse(result);
          if (!receipt.success || receipt.data.id !== data.id) throw Error('PLUS_INVALID_RESPONSE');
          id = receipt.data.id;
        } else {
          id = plusReceipt.parse(result).id;
        }
        repo.recordReceipt(ctx, job.id, id);
      }
      // A confirmed delete needs no further store access. An intervening lock
      // must not turn a committed deletion into a failed operation.
      if (!deleting) {
        check();
        await refresh(ctx, connectionId, resource, id);
      }
      repo.finish(ctx, job.id, operationId, null, false);
    } catch (error) {
      const code = codeOf(error);
      const transient =
        error instanceof BridgeError
          ? error.status >= 500 || error.status === 429
          : code === 'PLUS_UNAVAILABLE';
      if (transient && job.attempts < job.maxAttempts) throw Error(code);
      repo.finish(
        ctx,
        job.id,
        operationId,
        code,
        transient ||
          code === 'PLUS_LOCKED' ||
          code === 'PLUS_STORE_MISMATCH' ||
          code === 'PLUS_INVALID_RESPONSE',
        pluginVersion,
      );
      throw Error(code);
    }
  };
  return {
    effect,
    guard,
    bridge,
    lockAccount(accountId: string) {
      for (const [key, grant] of grants) if (grant.accountId === accountId) grants.delete(key);
    },
  };
}
