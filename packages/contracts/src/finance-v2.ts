import { z } from 'zod';

const id = z.string().min(1).max(500);
const text = (size: number) => z.string().trim().max(size);
const currency = z.string().regex(/^[A-Z]{3}$/u);
const money = z
  .string()
  .regex(/^-?\d{1,13}$/u, { abort: true })
  .refine((value) => {
    const amount = BigInt(value);
    return amount >= -1_000_000_000_000n && amount <= 1_000_000_000_000n;
  });
const amount = money.refine((value) => !value.startsWith('-') && BigInt(value) > 0n);
const draftKinds = [
  'income',
  'expense',
  'owner-contribution',
  'owner-withdrawal',
  'adjustment',
  'transfer',
  'settlement',
  'refund-payout',
  'paymob-reclassification',
  'payroll',
] as const;
const query = {
  from: z.iso.date().optional(),
  to: z.iso.date().optional(),
  currency: currency.optional(),
  ledgerId: id.optional(),
  source: z.enum(['woo', 'manual']).optional(),
  search: text(256).optional(),
  cursor: z.string().max(1000).optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
};
const dateRange = (value: { from?: string | undefined; to?: string | undefined }) =>
  !value.from || !value.to || value.from <= value.to;
const ledgerFilters = z.strictObject({
  ...query,
  kind: z.enum([...draftKinds, 'opening', 'sale', 'refund']).optional(),
  status: z.enum(['draft', 'posted', 'reversed', 'discarded']).optional(),
  categoryId: id.optional(),
  paymentMethod: text(100).optional(),
  orderId: id.optional(),
  direction: z.enum(['in', 'out']).optional(),
});
const saleFilters = z.strictObject({
  ...query,
  paymentRoute: z.enum(['company', 'paymob-pending', 'paymob-bank']).optional(),
  paymentMethod: text(100).optional(),
  pendingOnly: z
    .union([z.boolean(), z.enum(['true', 'false']).transform((value) => value === 'true')])
    .optional(),
  review: z
    .union([z.boolean(), z.enum(['true', 'false']).transform((value) => value === 'true')])
    .optional(),
});
export const financeV2LedgerFilterSchema = ledgerFilters.refine(dateRange);
export const financeV2SaleFilterSchema = saleFilters.refine(dateRange);
export const financeV2DraftSchema = z.strictObject({
  requestId: z.uuid(),
  kind: z.enum(draftKinds),
  date: z.iso.date(),
  ledgerId: id,
  targetLedgerId: id.optional(),
  amountMinor: money.optional(),
  categoryId: id.optional(),
  reference: text(140).optional(),
  notes: text(1000).optional(),
  paymentMethod: text(100).optional(),
  orderId: id.optional(),
  refundId: id.optional(),
  employeeId: id.optional(),
  period: z
    .string()
    .regex(/^\d{4}-(?:0[1-9]|1[0-2])$/u)
    .optional(),
  allocations: z
    .array(z.strictObject({ orderId: id, amountMinor: amount }))
    .max(100)
    .optional(),
  lines: z
    .array(
      z.strictObject({
        label: text(100).min(1),
        kind: z.enum(['adjustment', 'fee', 'shipping', 'return', 'earning', 'deduction']),
        amountMinor: money,
      }),
    )
    .max(50)
    .optional(),
});
const reason = text(500).min(1);
export const financeV2ActionSchema = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('post'), overdraftReason: reason.optional() }),
  z.strictObject({ action: z.literal('discard') }),
  z.strictObject({
    action: z.literal('reverse'),
    date: z.iso.date(),
    reason,
    overdraftReason: reason.optional(),
  }),
]);
export const financeV2CategorySchema = z.strictObject({
  name: text(100).min(1),
  kind: z.enum(['income', 'expense', 'both']),
});
export const financeV2CategoryUpdateSchema = financeV2CategorySchema
  .partial()
  .extend({
    active: z.boolean().optional(),
  })
  .refine((value) => Object.keys(value).length > 0);
export const financeV2RoutingSchema = z.strictObject({
  routes: z
    .array(
      z.strictObject({
        currency,
        companyAccountId: id,
        paymobPendingAccountId: id,
        paymobBankAccountId: id,
        paymentMethods: z
          .array(z.strictObject({ method: text(100).min(1), accountId: id }))
          .max(50)
          .optional(),
      }),
    )
    .min(1)
    .max(32),
});
export const financeV2RefundSchema = z.strictObject({
  requestId: z.uuid(),
  orderId: id,
  date: z.iso.date(),
  amountMinor: amount,
  reason,
  payout: z.strictObject({ ledgerId: id, overdraftReason: reason.optional() }).optional(),
});
const report = {
  requestId: z.uuid(),
  locale: z.enum(['ar', 'en']),
};
export const financeV2ReportSchema = z.discriminatedUnion('resource', [
  z.strictObject({
    ...report,
    resource: z.literal('entries'),
    filter: ledgerFilters.omit({ cursor: true, limit: true }).refine(dateRange),
  }),
  z.strictObject({
    ...report,
    resource: z.enum(['sales', 'refunds']),
    filter: saleFilters.omit({ cursor: true, limit: true }).refine(dateRange),
  }),
]);
export type FinanceV2ReportRequest = z.infer<typeof financeV2ReportSchema>;
