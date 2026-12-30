import { z } from 'zod';

const term = z.string().trim().max(160);
const id = z.string().min(1).max(128);
const segment = z.enum(['vip', 'loyal', 'new', 'inactive', 'recovery', 'review']);
export type CrmSegment = z.infer<typeof segment>;
export const crmSettingsSchema = z.strictObject({
  currency: z.string().regex(/^[A-Z]{3}$/u),
  vipMinor: z.string().regex(/^[1-9]\d{0,14}$/u),
  loyalOrders: z.int().min(2).max(10000),
  newDays: z.int().min(1).max(3650),
  inactiveDays: z.int().min(1).max(3650),
  recoveryDays: z.int().min(0).max(3650),
  reviewCount: z.int().min(1).max(10000),
  conversionDays: z.int().min(1).max(365),
  pointCostMinor: z.string().regex(/^[1-9]\d{0,12}$/u),
  template: z.string().trim().min(1).max(1000),
});
export type CrmSettings = z.infer<typeof crmSettingsSchema>;
export const crmDefaults: CrmSettings = {
  currency: 'EGP',
  vipMinor: '500000',
  loyalOrders: 3,
  newDays: 30,
  inactiveDays: 60,
  recoveryDays: 0,
  reviewCount: 2,
  conversionDays: 14,
  pointCostMinor: '1000',
  template: 'أهلًا {{name}}، بنتابع معاك بخصوص كتاب {{book}}. هل نقدر نساعدك؟',
};
export const crmProfileSchema = z.strictObject({
  assigneeId: id.nullable(),
  nextAt: z.iso.datetime().nullable(),
  tags: z.array(z.string().trim().min(1).max(60)).max(25),
  grade: term,
  track: term,
  subjects: term,
  teachers: term,
  guardian: term,
  optedOut: z.boolean(),
});
export type CrmProfile = z.infer<typeof crmProfileSchema>;
export const emptyCrmProfile: CrmProfile = {
  assigneeId: null,
  nextAt: null,
  tags: [],
  grade: '',
  track: '',
  subjects: '',
  teachers: '',
  guardian: '',
  optedOut: false,
};
export const crmFilterSchema = z
  .strictObject({
    search: term.optional(),
    segment: segment.optional(),
    bought: term.optional(),
    missing: term.optional(),
    teacher: term.optional(),
    subject: term.optional(),
    grade: term.optional(),
    restocked: term.optional(),
    governorate: term.optional(),
    tag: term.optional(),
    assigneeId: id.optional(), // "unassigned" includes customers with no owner
    due: z.enum(['overdue', 'scheduled', 'none']).optional(),
    source: z.enum(['manual', 'woo']).optional(),
    contact: z.enum(['allowed', 'optedOut']).optional(),
    from: z.iso.date().optional(),
    to: z.iso.date().optional(),
    sort: z.enum(['recent', 'spend', 'due', 'orders']).optional(),
  })
  .refine((f) => !f.from || !f.to || f.from <= f.to);
export type CrmFilter = z.infer<typeof crmFilterSchema>;
export const crmUpdateSchema = z
  .strictObject({
    revision: z.int().nonnegative(),
    profile: crmProfileSchema,
    kind: z.enum(['update', 'note', 'call', 'whatsapp', 'redeem']),
    body: z.string().trim().max(2000).optional(),
    outcome: z.string().trim().max(120).optional(),
    points: z.int().positive().optional(),
    requestId: z.uuid(),
  })
  .refine(
    (v) =>
      (v.kind === 'redeem') === !!v.points &&
      (v.kind !== 'note' || !!v.body) &&
      (!['call', 'whatsapp'].includes(v.kind) || !!v.outcome),
  );
export type CrmUpdate = z.infer<typeof crmUpdateSchema>;
export const crmExportSchema = z
  .strictObject({
    filter: crmFilterSchema,
    keys: z.array(id).min(1).max(10000).optional(),
    count: z.int().positive().optional(),
    locale: z.enum(['ar', 'en']),
    template: z.string().trim().min(1).max(1000),
    book: term,
    format: z.enum(['xlsx', 'csv']),
    requestId: z.uuid(),
  })
  .refine((v) => !v.keys || !v.count);
export type CrmExportInput = z.infer<typeof crmExportSchema>;
export type CrmCustomer = {
  key: string;
  name: string;
  phone: string;
  email: string;
  governorate: string;
  orderCount: number;
  purchaseCount: number;
  spentMinor: string;
  averageMinor: string;
  currency: string;
  lastPurchase: string | null;
  daysSince: number | null;
  books: string[];
  segments: CrmSegment[];
  revision: number;
  profile: CrmProfile;
  points: number;
};
export type CrmEvent = {
  id: string;
  actorName: string;
  kind: string;
  body: string;
  outcome: string;
  points: number;
  createdAt: string;
};
export type CrmOrder = {
  id: string;
  number: string;
  source: string;
  status: string;
  date: string;
  totalMinor: string;
  currency: string;
  books: string[];
};
export type CrmDetail = {
  customer: CrmCustomer;
  orders: CrmOrder[];
  phones: string[];
  addresses: string[];
  events: CrmEvent[];
  suggestions: { grade: string; teachers: string; subjects: string };
  totals: { currency: string; spentMinor: string; purchaseCount: number; averageMinor: string }[];
};
export type CrmPeriod = {
  newCustomers: number;
  returning: number;
  buyers: number;
  salesMinor: string;
  recoveredMinor: string;
};
export type CrmAnalytics = {
  currency: string;
  current: CrmPeriod;
  previous: CrmPeriod | null;
  top: { key: string; name: string; spentMinor: string }[];
  governorates: { name: string; count: number }[];
  staff: { id: string; contacts: number; converted: number; recoveredMinor: string }[];
  overdue: number;
};
export type CrmResult = { items: CrmCustomer[]; analytics: CrmAnalytics };
export function crmPhone(value: string) {
  const phone = value
    .replace(/[٠-٩۰-۹]/gu, (digit) => String(digit.charCodeAt(0) & 15))
    .trim()
    .replace(/[\s().-]/gu, '')
    .replace(/^(?:\+|00)/u, '');
  if (/^01[0125]\d{8}$/u.test(phone)) return '2' + phone;
  if (/^1[0125]\d{8}$/u.test(phone)) return '20' + phone;
  return /^[1-9]\d{7,14}$/u.test(phone) ? phone : '';
}
export const crmMessage = (
  template: string,
  customer: Pick<CrmCustomer, 'name' | 'books'>,
  book: string,
) =>
  template.replace(/\{\{(name|book)\}\}/gu, (_, key: string) =>
    key === 'name' ? customer.name : book || customer.books[0] || '',
  );
