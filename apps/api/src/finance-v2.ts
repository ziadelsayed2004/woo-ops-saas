import express from 'express';
import type { Express, Request, Response } from 'express';
import {
  financeV2ActionSchema,
  financeV2CategorySchema,
  financeV2CategoryUpdateSchema,
  financeV2DraftSchema,
  financeV2LedgerFilterSchema,
  financeV2RefundSchema,
  financeV2ReportSchema,
  financeV2RoutingSchema,
  financeV2SaleFilterSchema,
} from '@woo-ops/contracts';
import type {
  AccountContext,
  FinanceRepository,
  FinanceV2LedgerRepository,
  FinanceV2SalesRepository,
} from '@woo-ops/persistence';
import type { FinanceV2Reports } from './finance-v2-reports.js';

type Owner = AccountContext & { actorId: string };
type AttachmentTypes = Record<string, { signature: Buffer; extension: string }>;

const validated = <T>(
  schema: { safeParse(value: unknown): { success: true; data: T } | { success: false } },
  value: unknown,
): T => {
  const parsed = schema.safeParse(value);
  if (!parsed.success) throw new Error('FINANCE_INPUT_INVALID');
  return parsed.data;
};

const id = (request: Request): string => {
  const value = request.params.id;
  if (typeof value !== 'string' || !value || value.length > 500) {
    throw new Error('FINANCE_INPUT_INVALID');
  }
  return value;
};

export function registerFinanceV2Routes(
  app: Express,
  deps: {
    legacy: FinanceRepository;
    ledger: FinanceV2LedgerRepository;
    sales: FinanceV2SalesRepository;
    reports: FinanceV2Reports;
    attachmentTypes: AttachmentTypes;
    guard: (request: Request, response: Response) => { context: Owner } | null;
    fail: (response: Response, error: unknown) => void;
    enqueueProjection: (accountId: string) => void;
  },
) {
  const { ledger, sales, reports, legacy, guard, fail, attachmentTypes } = deps;
  const prefix = '/api/v1/finance/v2/';
  type Handler = (request: Request, response: Response, context: Owner) => void;
  const guarded = (handler: Handler) => (request: Request, response: Response) => {
    const principal = guard(request, response);
    if (!principal) return;
    try {
      handler(request, response, principal.context);
    } catch (error) {
      fail(response, error);
    }
  };
  const get = (path: string, handler: Handler) => app.get(prefix + path, guarded(handler));
  const post = (path: string, handler: Handler) => app.post(prefix + path, guarded(handler));
  const active = (context: Owner) => {
    if (sales.setup(context).state !== 'active') throw new Error('FINANCE_V2_NOT_ACTIVE');
  };

  get('setup', (_request, response, context) => {
    response.json({
      accounts: ledger.listAccounts(context.accountId),
      categories: ledger.listCategories(context.accountId, { includeInactive: true }),
      employees: legacy.employees(context),
      routing: sales.setup(context),
    });
  });
  post('routing', (request, response, context) => {
    const input = validated(financeV2RoutingSchema, request.body);
    const result = sales.saveRouting(context, input);
    deps.enqueueProjection(context.accountId);
    response.json(result);
  });
  post('opening/preview', (_request, response, context) => response.json(sales.preview(context)));
  post('opening/start', (_request, response, context) => {
    const result = sales.start(context);
    deps.enqueueProjection(context.accountId);
    response.status(result.state === 'opening' ? 202 : 200).json(result);
  });
  for (const path of ['overview', 'summary', 'overview/breakdown'] as const) {
    get(path, (request, response, context) => {
      const filter = validated(financeV2LedgerFilterSchema, request.query);
      response.json(
        path === 'overview/breakdown'
          ? ledger.breakdown(context.accountId, filter)
          : ledger.summary(context.accountId, filter),
      );
    });
  }
  for (const resource of ['sales', 'refunds'] as const) {
    get(resource, (request, response, context) => {
      const filter = validated(financeV2SaleFilterSchema, request.query);
      response.json(
        resource === 'sales' ? sales.orders(context, filter) : sales.refunds(context, filter),
      );
    });
  }
  post('refunds', (request, response, context) => {
    active(context);
    const { payout, ...input } = validated(financeV2RefundSchema, request.body);
    const refund = payout
      ? sales.registerManualRefundAndPayout(context, input, payout)
      : sales.registerManualRefund(context, input);
    response.status(201).json(refund);
  });
  post('categories', (request, response, { accountId, actorId }) => {
    response
      .status(201)
      .json(
        ledger.createCategory(accountId, actorId, validated(financeV2CategorySchema, request.body)),
      );
  });
  post('categories/:id', (request, response, { accountId, actorId }) => {
    const {
      name,
      kind,
      active: categoryActive,
    } = validated(financeV2CategoryUpdateSchema, request.body);
    response.json(
      ledger.updateCategory(accountId, actorId, id(request), {
        ...(name === undefined ? {} : { name }),
        ...(kind === undefined ? {} : { kind }),
        ...(categoryActive === undefined ? {} : { active: categoryActive }),
      }),
    );
  });
  get('entries', (request, response, { accountId }) => {
    response.json(
      ledger.listEntries(accountId, validated(financeV2LedgerFilterSchema, request.query)),
    );
  });
  get('entries/:id', (request, response, { accountId }) => {
    response.json(ledger.getEntry(accountId, id(request)));
  });
  post('entries/preview', (request, response, context) => {
    active(context);
    const input = validated(financeV2DraftSchema, request.body);
    response.json(ledger.previewDraft(context.accountId, context.actorId, input));
  });
  post('entries', (request, response, context) => {
    active(context);
    const input = validated(financeV2DraftSchema, request.body);
    response.status(201).json(ledger.createDraft(context.accountId, context.actorId, input));
  });
  post('entries/:id', (request, response, context) => {
    active(context);
    const entryId = id(request);
    const { accountId, actorId } = context;
    const action = validated(financeV2ActionSchema, request.body);
    if (action.action === 'post') ledger.postDraft(accountId, actorId, entryId, action);
    else if (action.action === 'reverse') ledger.reverseEntry(accountId, actorId, entryId, action);
    else ledger.discardDraft(accountId, actorId, entryId);
    response.status(204).end();
  });
  const attachmentPath = 'entries/:id/attachment';
  app.post(
    prefix + attachmentPath,
    (request, response, next) => {
      if (guard(request, response)) next();
    },
    express.raw({ type: Object.keys(attachmentTypes), limit: 2 * 1024 * 1024, inflate: false }),
    guarded((request, response, context) => {
      active(context);
      const mime = request.get('content-type') ?? '';
      const format = Object.hasOwn(attachmentTypes, mime) ? attachmentTypes[mime] : undefined;
      const bytes: unknown = request.body;
      if (
        !format ||
        !Buffer.isBuffer(bytes) ||
        !bytes.subarray(0, format.signature.length).equals(format.signature)
      ) {
        throw new Error('FINANCE_ATTACHMENT_INVALID');
      }
      ledger.attach(context.accountId, context.actorId, id(request), mime, bytes);
      response.status(204).end();
    }),
  );
  get(attachmentPath, (request, response, context) => {
    const { mime, bytes } = ledger.attachment(context.accountId, context.actorId, id(request));
    response
      .attachment('finance-attachment.' + attachmentTypes[mime]?.extension)
      .type(mime)
      .send(bytes);
  });
  post('reports', (request, response, context) => {
    response
      .status(202)
      .json(reports.create(context, validated(financeV2ReportSchema, request.body)));
  });
  get('reports/:id.xlsx', (request, response, context) => {
    const { filename, bytes } = reports.download(context, id(request));
    response.attachment(filename).send(bytes);
  });
  get('reports/:id', (request, response, context) => {
    response.json(reports.status(context, id(request)));
  });
}
