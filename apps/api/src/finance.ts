import { timingSafeEqual } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { parseEnv } from 'node:util';
import express from 'express';
import type { Express, Request, Response } from 'express';
import {
  financeAccountSchema,
  financeActionSchema,
  financeContributionFilterSchema,
  financeEmployeeSchema,
  financeEntrySchema,
  financeFilterSchema,
  financePaymentGatewaySchema,
  financePinSchema,
} from '@woo-ops/contracts';
import { generateXlsx } from '@woo-ops/exports';
import type { AccountContext, FinanceRepository } from '@woo-ops/persistence';
import { verifyPassword } from './auth.js';

type User = { id: string; accountId: string; role: string };
type ErrorSender = (response: Response, status: number, code: string, message: string) => void;
const IDLE_MS = 15 * 60_000;
// The approved default is stored as a salted verifier on the API server.
const DEFAULT_FINANCE_PIN_VERIFIER =
  'scrypt$BN7bIM8RRrqH1P3UD0fhfA$7aE8RBbla8YxYpGi6eTf6N7WkSttsuoPVTSZQ-Ty3f5BiI4MQwLmt8kwn--J9aJxrMyQ8hyJKkLtv0vi89ODkA';
const attachmentTypes: Record<string, { signature: Buffer; extension: string }> = {
  'application/pdf': { signature: Buffer.from('%PDF-'), extension: 'pdf' },
  'image/png': { signature: Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), extension: 'png' },
  'image/jpeg': { signature: Buffer.from([255, 216, 255]), extension: 'jpg' },
};
const moneyFields = new Set([
  'amount',
  'fee',
  'received',
  'total',
  'tax',
  'shipping',
  'discount',
  'refund',
  'collected',
  'outstanding',
]);

export const readFinancePin = (
  path = new URL('../../../.env', import.meta.url),
): ((pin: string) => boolean) | undefined => {
  const value =
    process.env.WOO_OPS_FINANCE_PIN ||
    (existsSync(path) ? parseEnv(readFileSync(path, 'utf8')).WOO_OPS_FINANCE_PIN : undefined);
  if (!value) return (pin) => verifyPassword(pin, DEFAULT_FINANCE_PIN_VERIFIER);
  if (!financePinSchema.shape.pin.safeParse(value).success) return undefined;

  const expected = Buffer.from(value);
  return (pin) => {
    const supplied = Buffer.from(pin);
    return supplied.length === expected.length && timingSafeEqual(expected, supplied);
  };
};

export function registerFinanceRoutes(
  app: Express,
  deps: {
    repo: FinanceRepository;
    verifyPin: ReturnType<typeof readFinancePin>;
    user: (request: Request, response: Response) => User | null;
    context: (user: User, response: Response) => AccountContext;
    binding: (request: Request) => string | undefined;
    active: (request: Request) => boolean;
    csrf: (request: Request) => boolean;
    error: ErrorSender;
  },
) {
  const grants = new Map<string, { accountId: string; expiresAt: number }>();
  const prefix = '/api/v1/finance';
  const verifyPin = deps.verifyPin;
  const sendError = (response: Response, status: number, code: string) =>
    deps.error(response, status, code, 'Finance request could not be completed');
  const guard = (request: Request, response: Response, unlocked = true) => {
    const user = deps.user(request, response);
    if (!user) return null;
    const session = deps.binding(request);
    if (user.role !== 'owner' || !session || (request.method === 'POST' && !deps.csrf(request))) {
      sendError(response, 403, 'FINANCE_PERMISSION_DENIED');
      return null;
    }
    const key = JSON.stringify([user.accountId, user.id, session]);
    const now = Date.now();
    for (const [binding, grant] of grants) if (grant.expiresAt <= now) grants.delete(binding);
    if (unlocked && !grants.has(key)) {
      sendError(response, 403, 'FINANCE_LOCKED');
      return null;
    }
    if (unlocked) grants.set(key, { accountId: user.accountId, expiresAt: now + IDLE_MS });
    return { key, now, context: { ...deps.context(user, response), actorId: user.id } };
  };
  const fail = (response: Response, error: unknown) => {
    const code =
      error instanceof Error && /^FINANCE_[A-Z_]+$/u.test(error.message)
        ? error.message
        : 'FINANCE_UNAVAILABLE';
    const status =
      code === 'FINANCE_UNAVAILABLE'
        ? 500
        : code === 'FINANCE_PIN_THROTTLED'
          ? 429
          : code === 'FINANCE_PERMISSION_DENIED'
            ? 403
            : code.endsWith('_NOT_FOUND')
              ? 404
              : code.endsWith('_CONFLICT') || code === 'FINANCE_GATEWAY_LIMIT'
                ? 409
                : 400;
    sendError(response, status, code);
  };
  app.get(prefix + '/status', (request, response) => {
    const principal = guard(request, response, false);
    if (principal)
      response.json({
        unlocked: grants.has(principal.key),
        configured: verifyPin !== undefined,
        idleMs: IDLE_MS,
      });
  });
  app.post(prefix + '/unlock', (request, response) => {
    const principal = guard(request, response, false);
    if (!principal) return;
    if (!verifyPin) {
      sendError(response, 503, 'FINANCE_PIN_NOT_CONFIGURED');
      return;
    }
    const body = financePinSchema.safeParse(request.body);
    if (!body.success) {
      sendError(response, 400, 'FINANCE_PIN_INVALID');
      return;
    }
    try {
      deps.repo.unlock(principal.context, () => verifyPin(body.data.pin), principal.now);
      if (!grants.has(principal.key) && grants.size >= 256) {
        const first = grants.keys().next().value;
        if (first) grants.delete(first);
      }
      grants.set(principal.key, {
        accountId: principal.context.accountId,
        expiresAt: principal.now + IDLE_MS,
      });
      response.json({ unlocked: true, idleMs: IDLE_MS });
    } catch (error) {
      fail(response, error);
    }
  });
  app.post(prefix + '/lock', (request, response) => {
    const principal = guard(request, response, false);
    if (principal) {
      grants.delete(principal.key);
      response.status(204).end();
    }
  });
  app.get(prefix + '/setup', (request, response) => {
    const principal = guard(request, response);
    if (!principal) return;
    try {
      response.json({
        accounts: deps.repo.accounts(principal.context),
        employees: deps.repo.employees(principal.context),
      });
    } catch (error) {
      fail(response, error);
    }
  });
  app.get(prefix + '/balances', (request, response) => {
    const principal = guard(request, response);
    if (!principal) return;
    try {
      response.json({ balances: deps.repo.balances(principal.context) });
    } catch (error) {
      fail(response, error);
    }
  });
  app.post(prefix + '/payment-gateway', (request, response) => {
    const principal = guard(request, response);
    if (!principal) return;
    const body = financePaymentGatewaySchema.safeParse(request.body);
    if (!body.success) {
      sendError(response, 400, 'FINANCE_INPUT_INVALID');
      return;
    }
    try {
      response.json({ balances: deps.repo.setPaymentGateway(principal.context, body.data) });
    } catch (error) {
      fail(response, error);
    }
  });
  app.post(prefix + '/accounts', (request, response) => {
    const principal = guard(request, response);
    if (!principal) return;
    const body = financeAccountSchema.safeParse(request.body);
    if (!body.success) {
      sendError(response, 400, 'FINANCE_INPUT_INVALID');
      return;
    }
    try {
      deps.repo.createAccount(principal.context, body.data);
      response.status(201).end();
    } catch (error) {
      fail(response, error);
    }
  });
  app.post(prefix + '/employees', (request, response) => {
    const principal = guard(request, response);
    if (!principal) return;
    const body = financeEmployeeSchema.safeParse(request.body);
    if (!body.success) {
      sendError(response, 400, 'FINANCE_INPUT_INVALID');
      return;
    }
    try {
      deps.repo.createEmployee(principal.context, body.data);
      response.status(201).end();
    } catch (error) {
      fail(response, error);
    }
  });
  app.post(prefix + '/entries', (request, response) => {
    const principal = guard(request, response);
    if (!principal) return;
    const body = financeEntrySchema.safeParse(request.body);
    if (!body.success) {
      sendError(response, 400, 'FINANCE_INPUT_INVALID');
      return;
    }
    try {
      response.status(201).json(deps.repo.createEntry(principal.context, body.data));
    } catch (error) {
      fail(response, error);
    }
  });
  app.post(prefix + '/entries/:id', (request, response) => {
    const principal = guard(request, response);
    if (!principal) return;
    const body = financeActionSchema.safeParse(request.body);
    if (!body.success) {
      sendError(response, 400, 'FINANCE_INPUT_INVALID');
      return;
    }
    try {
      deps.repo.transition(principal.context, String(request.params.id), body.data);
      response.status(204).end();
    } catch (error) {
      fail(response, error);
    }
  });
  const attachmentPath = prefix + '/entries/:id/attachment';
  app.post(
    attachmentPath,
    (request, response, next) => {
      if (guard(request, response)) next();
    },
    express.raw({ type: Object.keys(attachmentTypes), limit: 2 * 1024 * 1024, inflate: false }),
    (request, response) => {
      const principal = guard(request, response);
      if (!principal) return;
      const mime = request.get('content-type') ?? '';
      const type = Object.hasOwn(attachmentTypes, mime) ? attachmentTypes[mime] : undefined;
      if (
        !type ||
        !Buffer.isBuffer(request.body) ||
        !request.body.subarray(0, type.signature.length).equals(type.signature)
      ) {
        sendError(response, 400, 'FINANCE_ATTACHMENT_INVALID');
        return;
      }
      try {
        deps.repo.attach(principal.context, String(request.params.id), mime, request.body);
        response.status(204).end();
      } catch (error) {
        fail(response, error);
      }
    },
  );
  app.get(attachmentPath, (request, response) => {
    const principal = guard(request, response);
    if (!principal) return;
    try {
      const { mime, bytes } = deps.repo.attachment(principal.context, String(request.params.id));
      response
        .attachment('finance-attachment.' + attachmentTypes[mime]?.extension)
        .type(mime)
        .send(bytes);
    } catch (error) {
      fail(response, error);
    }
  });
  app.get(prefix + '/entries/:id', (request, response) => {
    const principal = guard(request, response);
    if (!principal) return;
    const id = request.params.id;
    if (typeof id !== 'string' || !id || id.length > 500) {
      sendError(response, 400, 'FINANCE_INPUT_INVALID');
      return;
    }
    try {
      response.json(deps.repo.entry(principal.context, id));
    } catch (error) {
      fail(response, error);
    }
  });
  app.get(prefix + '/contributions', (request, response) => {
    const principal = guard(request, response);
    if (!principal) return;
    const filter = financeContributionFilterSchema.safeParse(request.query);
    if (!filter.success) {
      sendError(response, 400, 'FINANCE_INPUT_INVALID');
      return;
    }
    try {
      response.json(deps.repo.contributions(principal.context, filter.data));
    } catch (error) {
      fail(response, error);
    }
  });
  for (const resource of ['summary', 'entries', 'orders', 'categories'] as const) {
    app.get(prefix + '/' + resource, (request, response) => {
      const principal = guard(request, response);
      if (!principal) return;
      const filter = financeFilterSchema.safeParse(request.query);
      if (!filter.success) {
        sendError(response, 400, 'FINANCE_INPUT_INVALID');
        return;
      }
      try {
        response.json(deps.repo[resource](principal.context, filter.data));
      } catch (error) {
        fail(response, error);
      }
    });
  }
  for (const resource of ['orders', 'entries'] as const)
    app.get(
      prefix + (resource === 'orders' ? '/orders.xlsx' : '/report.xlsx'),
      async (request, response) => {
        const principal = guard(request, response);
        if (!principal) return;
        const filter = financeFilterSchema.safeParse(request.query);
        if (!filter.success || filter.data.cursor) {
          sendError(response, 400, 'FINANCE_INPUT_INVALID');
          return;
        }
        try {
          const report = deps.repo[resource](principal.context, filter.data, 500);
          if (report.nextCursor) {
            sendError(response, 400, 'FINANCE_REPORT_LIMIT');
            return;
          }
          const accounts = new Map(
            deps.repo.accounts(principal.context).map((entry) => [entry.id, entry.name]),
          );
          const rows = report.rows.map((row) =>
            'accountId' in row
              ? {
                  ...row,
                  account: accounts.get(row.accountId) ?? '',
                  target: row.targetAccountId ? (accounts.get(row.targetAccountId) ?? '') : '',
                }
              : row,
          );
          const headers =
            resource === 'orders'
              ? [
                  ['date', 'التاريخ'],
                  ['orderNumber', 'رقم الطلب'],
                  ['source', 'المصدر'],
                  ['status', 'الحالة'],
                  ['currency', 'العملة'],
                  ['total', 'الإجمالي'],
                  ['tax', 'الضريبة'],
                  ['shipping', 'الشحن'],
                  ['discount', 'الخصم'],
                  ['refund', 'المرتجع'],
                  ['collectionState', 'حالة التحصيل'],
                  ['collected', 'المخصّص للتحصيل'],
                  ['outstanding', 'المتبقي'],
                ]
              : [
                  ['date', 'التاريخ'],
                  ['kind', 'النوع'],
                  ['status', 'الحالة'],
                  ['account', 'الحساب'],
                  ['target', 'الحساب المستلم'],
                  ['category', 'البند'],
                  ['reference', 'المرجع'],
                  ['currency', 'العملة'],
                  ['amount', 'المبلغ'],
                  ['fee', 'الرسوم'],
                  ['received', 'الإيداع الفعلي'],
                  ['notes', 'الملاحظات'],
                ];
          const columns = headers.map(([key, label]) => ({
            key: key!,
            label: label!,
            type: moneyFields.has(key!) ? ('number' as const) : ('text' as const),
          }));
          const collectionLabels = {
            open: 'مفتوح',
            partial: 'تحصيل جزئي',
            settled: 'تمت التسوية',
            refunded: 'مسترد بالكامل',
            ineligible: 'غير مؤهل للتحصيل',
          };
          const spreadsheetRows = rows.map((row) =>
            Object.fromEntries(
              Object.entries(row).map(([key, value]) => {
                if (key === 'collectionState' && 'collectionState' in row)
                  return [key, collectionLabels[row.collectionState]];
                const amount = Number(value);
                return [
                  key,
                  moneyFields.has(key) && typeof value === 'string' && Number.isSafeInteger(amount)
                    ? amount / 100
                    : value,
                ];
              }),
            ),
          );
          const bytes = await generateXlsx(
            spreadsheetRows,
            {
              name: resource === 'orders' ? 'مبيعات الطلبات' : 'الحركات المالية',
              format: 'xlsx',
              version: 1,
              rowMode: 'order',
              columns,
              filenameTemplate: 'finance.xlsx',
            },
            'customer-report',
          );
          // An unlock can expire or be closed while the workbook is generated. Recheck before sending.
          if (!deps.active(request)) {
            sendError(response, 403, 'FINANCE_PERMISSION_DENIED');
            return;
          }
          if (!guard(request, response)) return;
          response.attachment('finance-' + resource + '.xlsx').send(Buffer.from(bytes));
        } catch (error) {
          fail(response, error);
        }
      },
    );

  return {
    lockAccount(accountId: string) {
      for (const [key, grant] of grants) if (grant.accountId === accountId) grants.delete(key);
    },
  };
}
