import type { Express, Request, Response } from 'express';
import { z } from 'zod';
import {
  crmExportSchema,
  crmFilterSchema,
  crmSettingsSchema,
  crmUpdateSchema,
  financePinSchema,
} from '@woo-ops/contracts';
import { hasAdminPermission } from '@woo-ops/domain';
import {
  CrmExports,
  CrmRepository,
  type AccountContext,
  type SqliteStore,
} from '@woo-ops/persistence';
import { deleteCrmExportFile } from './crm-export.js';
import { readPrivateExport } from './export-files.js';

type User = { id: string; accountId: string; role: string; permissions?: readonly string[] | null };
const idleMs = 15 * 60_000;
const searchSchema = z.strictObject({
  filter: crmFilterSchema,
  cursor: z.string().max(128).optional(),
  limit: z.int().min(1).max(100).default(50),
});
const segmentSchema = z.strictObject({
  name: z.string().trim().min(1).max(80),
  filter: crmFilterSchema,
});
const errors: Record<string, number> = {
  CRM_PIN_INVALID: 400,
  CRM_PIN_NOT_CONFIGURED: 503,
  CRM_PIN_THROTTLED: 429,
  CRM_LOCKED: 403,
  CRM_PERMISSION_DENIED: 403,
  CRM_NOT_FOUND: 404,
  CRM_INVALID: 400,
  CRM_CONFLICT: 409,
  CRM_ASSIGNED: 409,
  CRM_OPTED_OUT: 409,
  CRM_POINTS_INVALID: 409,
  CRM_EXPORT_FORBIDDEN: 403,
  CRM_EXPORT_BUSY: 409,
  CRM_EXPORT_CONFLICT: 409,
  CRM_EXPORT_NOT_FOUND: 404,
  CRM_EXPORT_OPTED_OUT: 409,
  CRM_EXPORT_NOT_READY: 409,
};
export function registerCrm(
  app: Express,
  deps: {
    store: SqliteStore;
    storageRoot: string;
    verifyPin: ((pin: string) => boolean) | undefined;
    user: (request: Request, response: Response) => User | null;
    context: (user: User, response: Response) => AccountContext;
    binding: (request: Request) => string | undefined;
    csrf: (request: Request) => boolean;
    error: (response: Response, status: number, code: string, message: string) => void;
  },
) {
  const grants = new Map<string, { accountId: string; expiresAt: number }>();
  const repo = new CrmRepository(deps.store.db);
  const files = new CrmExports(deps.store);
  const prefix = '/api/v1/crm';
  const renew = (key: string, accountId: string) => {
    grants.delete(key);
    const oldest = grants.keys().next().value;
    if (grants.size >= 256 && oldest) grants.delete(oldest);
    grants.set(key, { accountId, expiresAt: Date.now() + idleMs });
  };
  function route(
    method: 'get' | 'post' | 'put' | 'delete',
    path: string,
    access: 'gate' | 'read' | 'write' | 'owner' | 'export',
    action: (
      ctx: AccountContext & { actorId: string },
      req: Request,
      res: Response,
      key: string,
    ) => void,
  ) {
    app[method](prefix + path, (req: Request, res: Response) => {
      res.set('Cache-Control', 'private, no-store');
      const user = deps.user(req, res);
      if (!user) return;
      const session = deps.binding(req);
      try {
        if (
          !session ||
          !hasAdminPermission(user, 'customers:read') ||
          (method !== 'get' && !deps.csrf(req)) ||
          (access === 'owner' && user.role !== 'owner') ||
          (access === 'write' &&
            (user.role === 'viewer' || !hasAdminPermission(user, 'customers:write'))) ||
          (access === 'export' &&
            (user.role === 'viewer' || !hasAdminPermission(user, 'exports:write')))
        )
          throw new Error('CRM_PERMISSION_DENIED');
        const key = JSON.stringify([user.accountId, user.id, session]);
        const now = Date.now();
        for (const [id, grant] of grants) if (grant.expiresAt <= now) grants.delete(id);
        if (access !== 'gate') {
          if (!grants.has(key)) throw new Error('CRM_LOCKED');
          renew(key, user.accountId);
        }
        action({ ...deps.context(user, res), actorId: user.id }, req, res, key);
      } catch (e) {
        const code =
          e instanceof z.ZodError
            ? 'CRM_INVALID'
            : e instanceof Error && Object.hasOwn(errors, e.message)
              ? e.message
              : 'CRM_UNAVAILABLE';
        deps.error(res, errors[code] ?? 500, code, 'CRM request could not be completed');
      }
    });
  }
  route('get', '/status', 'gate', (_, req, res, key) =>
    res.json({
      configured: !!deps.verifyPin,
      unlocked: grants.has(key),
      idleMs,
      remainingMs: Math.max(0, (grants.get(key)?.expiresAt ?? 0) - Date.now()),
    }),
  );
  route('post', '/unlock', 'gate', (ctx, req, res, key) => {
    const verify = deps.verifyPin;
    if (!verify) throw new Error('CRM_PIN_NOT_CONFIGURED');
    const parsed = financePinSchema.safeParse(req.body);
    if (!parsed.success) throw new Error('CRM_PIN_INVALID');
    repo.unlock(ctx, () => verify(parsed.data.pin), Date.now());
    renew(key, ctx.accountId);
    res.json({ unlocked: true, configured: true, idleMs });
  });
  route('post', '/lock', 'gate', (_, req, res, key) => {
    grants.delete(key);
    res.status(204).end();
  });
  route('get', '/config', 'read', (ctx, req, res) => res.json(repo.config(ctx.accountId)));
  route('put', '/settings', 'owner', (ctx, req, res) =>
    res.json(repo.saveSettings(ctx, crmSettingsSchema.parse(req.body))),
  );
  route('post', '/segments', 'write', (ctx, req, res) => {
    const { name, filter } = segmentSchema.parse(req.body);
    res.json(repo.saveSegment(ctx, name, filter));
  });
  route('delete', '/segments/:id', 'write', (ctx, req, res) => {
    repo.deleteSegment(ctx, String(req.params.id));
    res.status(204).end();
  });
  route('post', '/search', 'read', (ctx, req, res) => {
    const { filter, limit, cursor } = searchSchema.parse(req.body);
    res.json(repo.search(ctx.accountId, filter, limit, cursor));
  });
  route('get', '/customers/:key', 'read', (ctx, req, res) =>
    res.json(repo.detail(ctx.accountId, String(req.params.key))),
  );
  route('post', '/customers/:key', 'write', (ctx, req, res) =>
    res.json(repo.update(ctx, String(req.params.key), crmUpdateSchema.parse(req.body))),
  );
  route('post', '/exports', 'export', (ctx, req, res) =>
    res.status(202).json(files.create(ctx, crmExportSchema.parse(req.body))),
  );
  route('get', '/exports', 'export', (ctx, req, res) =>
    res.json(files.list(ctx, z.string().max(256).optional().parse(req.query.cursor))),
  );
  route('get', '/exports/:id', 'export', (ctx, req, res) =>
    res.json(files.get(ctx, String(req.params.id))),
  );
  route('delete', '/exports/:id', 'export', (ctx, req, res) => {
    deleteCrmExportFile(deps.storageRoot, files.remove(ctx, String(req.params.id)));
    res.status(204).end();
  });
  route('get', '/exports/:id/download', 'export', (ctx, req, res) => {
    const file = files.download(ctx, String(req.params.id));
    const bytes = readPrivateExport(deps.storageRoot, file.filePath, file.checksum);
    res.set('X-Content-Type-Options', 'nosniff');
    res.attachment(file.filename.replace(/[^A-Za-z0-9._-]/gu, '_'));
    res
      .type(
        file.format === 'csv'
          ? 'text/csv; charset=utf-8'
          : 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      )
      .send(bytes);
  });
  return {
    lockAccount(accountId: string) {
      for (const [key, grant] of grants) if (grant.accountId === accountId) grants.delete(key);
    },
  };
}
