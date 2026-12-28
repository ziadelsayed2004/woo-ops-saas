import type { DatabaseSync } from 'node:sqlite';
import type { Express, Request, Response } from 'express';
import { z } from 'zod';
import { generateXlsx } from '@woo-ops/exports';
import {
  PaymobRepository,
  type AccountContext,
  type PaymobFilters,
  type PaymobRow,
} from '@woo-ops/persistence';

const statusSchema = z.object({
  installed: z.boolean(),
  active: z.boolean(),
  mode: z.enum(['live', 'test', 'unknown']),
  lastCallbackAt: z.iso.datetime().nullable(),
  inquiryAvailable: z.boolean(),
  callbackAvailable: z.boolean(),
  gateways: z
    .array(z.object({ id: z.string().max(128), title: z.string().max(250), enabled: z.boolean() }))
    .max(100),
});
const transactionId = z.string().regex(/^[1-9]\d{0,18}$/u);
const minor = z.string().regex(/^(0|[1-9]\d{0,17})$/u);
const statuses = z.enum(['pending', 'paid', 'failed', 'refunded', 'voided', 'unknown']);
const factSchema = z
  .object({
    transactionId,
    amountMinor: minor,
    refundMinor: minor.nullable(),
    currency: z.string().regex(/^[A-Z]{3}$/u),
    status: statuses,
    method: z.string().min(1).max(40),
    createdAt: z.iso.datetime(),
    verifiedAt: z.iso.datetime(),
  })
  .refine((f) => f.refundMinor === null || BigInt(f.refundMinor) <= BigInt(f.amountMinor));
const inquirySchema = factSchema
  .safeExtend({
    mode: z.enum(['live', 'test']).optional(),
    settlement: z.enum(['settled', 'unsettled']).optional(),
    settlementMinor: minor.optional(),
  })
  .refine(
    (f) => !f.settlement || (f.mode === 'live' && (f.status === 'paid' || f.status === 'refunded')),
  )
  .refine(
    (f) =>
      f.settlementMinor === undefined ||
      (f.settlement === 'settled' && BigInt(f.settlementMinor) <= BigInt(f.amountMinor)),
  )
  .refine((f) =>
    f.status === 'refunded'
      ? f.refundMinor !== '0'
      : f.status !== 'paid' || f.refundMinor === null || f.refundMinor === '0',
  );
const eventsSchema = z.object({
  more: z.boolean(),
  items: z.array(z.object({ seq: z.int().positive(), fact: factSchema })).max(100),
});
const querySchema = z
  .strictObject({
    mode: z.enum(['live', 'test', 'unknown']).optional(),
    source: z.enum(['woo', 'inquiry', 'callback']).optional(),
    currency: z
      .string()
      .trim()
      .toUpperCase()
      .regex(/^[A-Z]{3}$/u)
      .optional(),
    method: z.string().trim().max(100).optional(),
    transactionId: transactionId.optional(),
    search: z.string().trim().max(100).optional(),
    status: statuses.optional(),
    match: z
      .enum([
        'issues',
        'matched',
        'unverified',
        'unlinked',
        'amount',
        'status',
        'currency',
        'duplicate',
        'refund',
      ])
      .optional(),
    from: z.iso.date().optional(),
    to: z.iso.date().optional(),
    cursor: z
      .string()
      .max(300)
      .regex(/^[A-Za-z0-9_-]+$/u)
      .optional(),
  })
  .refine((q) => !q.from || !q.to || q.from <= q.to);
const cursorSchema = z.strictObject({
  date: z.string().min(1).max(48),
  key: z.string().min(1).max(140),
});
function filters(params: unknown): PaymobFilters | null {
  const parsed = querySchema.safeParse(params);
  if (!parsed.success) return null;
  const { cursor, ...fields } = parsed.data;
  if (!cursor) return fields;
  try {
    return {
      ...fields,
      cursor: cursorSchema.parse(JSON.parse(Buffer.from(cursor, 'base64url').toString())),
    };
  } catch {
    return null;
  }
}

const headers = {
  orderNumber: 'Woo order',
  transactionId: 'Paymob ID',
  method: 'Method',
  createdAt: 'Date (UTC)',
  currency: 'Currency',
  amountMinor: 'Gross',
  refundMinor: 'Refund',
  status: 'Payment status',
  source: 'Source',
  verifiedAt: 'Verified (UTC)',
  orderStatus: 'Woo status',
  orderCurrency: 'Woo currency',
  orderAmount: 'Woo total',
  orderRefund: 'Woo refund',
  match: 'Reconciliation',
  mode: 'Transaction mode',
  receivedMinor: 'Paymob confirmed after known refunds',
  settlement: 'Paymob settlement status',
  settlementMinor: 'Paymob settlement amount',
};
const decimal = (minor: string | null) =>
  minor === null ? '' : minor.padStart(3, '0').replace(/(\d\d)$/u, '.$1');
function workbook(items: PaymobRow[]) {
  const rows = items.map((r) => ({
    ...r,
    amountMinor: decimal(r.amountMinor),
    mode: r.mode ?? 'unknown',
    settlement: r.settlement ?? 'unknown',
    receivedMinor: decimal(r.receivedMinor),
    settlementMinor: decimal(r.settlementMinor),
    refundMinor: decimal(r.refundMinor),
    orderAmount: decimal(r.orderAmount),
    orderRefund: decimal(r.orderRefund),
  }));
  return generateXlsx(
    rows,
    {
      name: 'Paymob',
      format: 'xlsx',
      version: 1,
      rowMode: 'order',
      filenameTemplate: 'paymob.xlsx',
      columns: Object.entries(headers).map(([key, label]) => ({
        key,
        label,
        type: 'text' as const,
      })),
    },
    'customer-report',
  );
}

type Access = { context: AccountContext; connectionId: string; grantId?: string };
export function registerPlusPaymob(
  app: Express,
  deps: {
    guard: (req: Request, res: Response) => Access | null;
    db: DatabaseSync;
    bridge: (
      path: string,
      body: unknown,
      scope: { context: AccountContext; connectionId: string },
    ) => Promise<unknown>;
    error: (res: Response, status: number, code: string, message: string) => void;
  },
) {
  const repo = new PaymobRepository(deps.db);
  const base = '/api/v1/woo-plus/paymob';
  const latest = (ctx: AccountContext, id: string) => {
    const { lastVerifiedAt, lastVerifiedPaidAt } = repo.latest(ctx, id);
    return { lastVerifiedAt, lastVerifiedPaidAt };
  };
  const error = (res: Response, status: number, code: string) =>
    deps.error(res, status, code, 'Payment monitoring unavailable');
  const route = (
    method: 'get' | 'post',
    path: string,
    handle: (req: Request, res: Response, access: Access, active: () => boolean) => Promise<void>,
  ) => {
    app[method](base + path, async (req, res) => {
      res.set('Cache-Control', 'no-store, private');
      const access = deps.guard(req, res);
      if (!access) return;
      const active = () => {
        const current = deps.guard(req, res);
        if (!current) return false;
        if (
          current.grantId === access.grantId &&
          current.connectionId === access.connectionId &&
          current.context.accountId === access.context.accountId &&
          current.context.actorId === access.context.actorId
        )
          return true;
        error(res, 403, 'PLUS_LOCKED');
        return false;
      };
      try {
        await handle(req, res, access, active);
      } catch (err) {
        if (res.headersSent) return;
        const message = err instanceof Error ? err.message : '';
        if (message === 'PLUS_PERMISSION_DENIED') error(res, 403, 'PLUS_LOCKED');
        else if (message === 'PAYMOB_NOT_CONFIGURED') error(res, 503, message);
        else error(res, 502, 'PAYMOB_UNAVAILABLE');
      }
    });
  };
  route('get', '/status', async (_req, res, { context, connectionId }, active) => {
    const info = statusSchema.parse(
      await deps.bridge('/paymob/status', undefined, { context, connectionId }),
    );
    if (!active()) return;
    const { lastPaidAt, lastVerifiedAt, lastVerifiedPaidAt } = repo.latest(context, connectionId);
    res.json({
      ...info,
      enabled: info.active && info.gateways.some((g) => g.enabled),
      lastPaidAt,
      lastVerifiedAt,
      lastVerifiedPaidAt,
      checkedAt: new Date().toISOString(),
    });
  });
  route('post', '/sync', async (req, res, { context, connectionId }, active) => {
    if (!z.strictObject({}).safeParse(req.body).success) return error(res, 400, 'PAYMOB_INPUT');
    const since = repo.latest(context, connectionId).seq;
    const { items, more } = eventsSchema.parse(
      await deps.bridge('/paymob/events', { since }, { context, connectionId }),
    );
    if (!active()) return;
    if (
      (more && !items.length) ||
      items.some((item, i) => item.seq <= (items[i - 1]?.seq ?? since))
    )
      return error(res, 502, 'PAYMOB_UNAVAILABLE');
    repo.observe(context, connectionId, items, 'callback');
    res.json({
      more,
      count: items.length,
      ...(items.length ? { latest: latest(context, connectionId) } : {}),
    });
  });
  route('post', '/inquire', async (req, res, { context, connectionId }, active) => {
    const body = z.strictObject({ transactionId }).safeParse(req.body);
    if (!body.success) return error(res, 400, 'PAYMOB_INPUT');
    const fact = inquirySchema.parse(
      await deps.bridge('/paymob/inquire', body.data, { context, connectionId }),
    );
    if (!active()) return;
    if (fact.transactionId !== body.data.transactionId)
      return error(res, 502, 'PAYMOB_UNAVAILABLE');
    repo.observe(context, connectionId, [{ fact, seq: 0 }], 'inquiry');
    res.json({ ...fact, latest: latest(context, connectionId) });
  });
  route('get', '/transactions', async (req, res, { context, connectionId }) => {
    const filter = filters(req.query);
    if (!filter) return error(res, 400, 'PAYMOB_INPUT');
    res.json(repo.list(context, connectionId, filter));
  });
  route('get', '/export', async (req, res, { context, connectionId }, active) => {
    const filter = filters(req.query);
    if (!filter || filter.cursor) return error(res, 400, 'PAYMOB_INPUT');
    const { items, cursor } = repo.list(context, connectionId, filter, 3000);
    if (cursor) return error(res, 422, 'PAYMOB_NARROW_FILTERS');
    const bytes = await workbook(items);
    if (!active()) return;
    repo.audit(context, connectionId, 'export', items.length);
    res.attachment('paymob.xlsx').send(Buffer.from(bytes));
  });
}
