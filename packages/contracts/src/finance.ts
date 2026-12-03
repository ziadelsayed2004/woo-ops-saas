import { z } from 'zod';

const id = z.string().min(1).max(500);
const text = (size: number) => z.string().trim().max(size);
const amount = z
  .string()
  .refine((value) => /^\d{1,13}$/u.test(value) && BigInt(value) <= 1_000_000_000_000n);
const currency = z.string().regex(/^[A-Z]{3}$/u);
export const financePinSchema = z.object({ pin: z.string().regex(/^\d{6}$/u) }).strict();
export const financePaymentGatewaySchema = z
  .object({ currency, amount: z.string().regex(/^\d{1,19}$/u) })
  .strict();
export const financeAccountSchema = z
  .object({ name: text(100).min(1), kind: z.enum(['cash', 'bank', 'wallet']), currency })
  .strict();
export const financeEmployeeSchema = z
  .object({ name: text(120).min(1), externalRef: text(80).min(1) })
  .strict();
export const financeEntrySchema = z
  .object({
    requestId: z.uuid(),
    kind: z.enum([
      'opening',
      'income',
      'expense',
      'transfer',
      'adjustment',
      'settlement',
      'payroll',
    ]),
    date: z.iso.date(),
    ledgerId: id,
    targetLedgerId: id.optional(),
    amount: amount.optional(),
    fee: amount.optional(),
    received: amount.optional(),
    direction: z.enum(['in', 'out']).optional(),
    category: text(100).min(1),
    reference: text(140).default(''),
    notes: text(1000).default(''),
    paymentMethod: text(80).default(''),
    allocations: z
      .array(z.object({ orderId: id, amount }).strict())
      .max(100)
      .optional(),
    employeeId: id.optional(),
    period: z
      .string()
      .regex(/^\d{4}-(?:0[1-9]|1[0-2])$/u)
      .optional(),
    lines: z
      .array(
        z
          .object({ label: text(100).min(1), kind: z.enum(['earning', 'deduction']), amount })
          .strict(),
      )
      .max(50)
      .optional(),
  })
  .strict();
export const financeActionSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('post') }).strict(),
  z.object({ action: z.literal('reverse'), reason: text(500).min(1) }).strict(),
  z.object({ action: z.literal('discard') }).strict(),
]);
export const financeFilterSchema = z
  .object({
    from: z.iso.date().optional(),
    to: z.iso.date().optional(),
    currency: currency.optional(),
    source: z.enum(['woo', 'manual']).optional(),
    orderMetric: z.enum(['sales', 'refunds', 'outstanding']).optional(),
    ledgerId: id.optional(),
    category: text(100).optional(),
    kind: z
      .enum(['opening', 'income', 'expense', 'transfer', 'adjustment', 'settlement', 'payroll'])
      .optional(),
    cursor: z.string().max(1000).optional(),
  })
  .strict()
  .refine((filter) => !filter.from || !filter.to || filter.from <= filter.to);
export const financeContributionFilterSchema = financeFilterSchema.safeExtend({
  metric: z.enum(['balance', 'income', 'expenses', 'fees', 'collected', 'payroll', 'variance']),
});
