export * from './tax.js';
export * from './finance.js';
export type Origin = 'woo' | 'manual';
export const MANUAL_ORDER_STATUSES = ['confirmed', 'cancelled'] as const;
export type ManualOrderStatus = (typeof MANUAL_ORDER_STATUSES)[number];
export const isManualOrderStatus = (value: unknown): value is ManualOrderStatus =>
  MANUAL_ORDER_STATUSES.some((status) => status === value);
export type SyncPolicy = 'read-only' | 'never';
export type InventoryPolicy = 'observe' | 'ignore';
export type Money = { amountMinor: string; currency: string };
export type CanonicalOrderIdentity = {
  id: string;
  orderNumber: string;
  origin: Origin;
  externalOrderId?: string;
  syncPolicy: SyncPolicy;
  inventoryPolicy: InventoryPolicy;
};
export const manualOrderInvariant = (identity: CanonicalOrderIdentity): boolean =>
  identity.origin === 'manual' &&
  identity.syncPolicy === 'never' &&
  identity.inventoryPolicy === 'ignore' &&
  identity.externalOrderId === undefined;

export type EgyptianGovernorate = { code: string; ar: string; en: string };

const governorates = [
  ['EGALX', 'الإسكندرية', 'Alexandria'],
  ['EGASN', 'أسوان', 'Aswan'],
  ['EGAST', 'أسيوط', 'Asyut'],
  ['EGBA', 'البحر الأحمر', 'Red Sea'],
  ['EGBH', 'البحيرة', 'Beheira'],
  ['EGBNS', 'بني سويف', 'Beni Suef'],
  ['EGC', 'القاهرة', 'Cairo'],
  ['EGDK', 'الدقهلية', 'Dakahlia'],
  ['EGDT', 'دمياط', 'Damietta'],
  ['EGFYM', 'الفيوم', 'Faiyum'],
  ['EGGH', 'الغربية', 'Gharbia'],
  ['EGGZ', 'الجيزة', 'Giza'],
  ['EGIS', 'الإسماعيلية', 'Ismailia'],
  ['EGJS', 'جنوب سيناء', 'South Sinai'],
  ['EGKB', 'القليوبية', 'Qalyubia'],
  ['EGKFS', 'كفر الشيخ', 'Kafr el-Sheikh'],
  ['EGKN', 'قنا', 'Qena'],
  ['EGLX', 'الأقصر', 'Luxor'],
  ['EGMN', 'المنيا', 'Minya'],
  ['EGMNF', 'المنوفية', 'Monufia'],
  ['EGMT', 'مطروح', 'Matrouh'],
  ['EGPTS', 'بورسعيد', 'Port Said'],
  ['EGSHG', 'سوهاج', 'Sohag'],
  ['EGSHR', 'الشرقية', 'Sharqia'],
  ['EGSIN', 'شمال سيناء', 'North Sinai'],
  ['EGSUZ', 'السويس', 'Suez'],
  ['EGWAD', 'الوادي الجديد', 'New Valley'],
] as const;

export const EGYPTIAN_GOVERNORATES: readonly EgyptianGovernorate[] = governorates.map(
  ([code, ar, en]) => ({ code, ar, en }),
);

export const egyptianGovernorate = (value: unknown): EgyptianGovernorate | null => {
  if (typeof value !== 'string') return null;
  const byName = EGYPTIAN_GOVERNORATES.find(
    (item) => item.ar === value.trim() || item.en.toLowerCase() === value.trim().toLowerCase(),
  );
  if (byName) return byName;
  const compact = value
    .trim()
    .toUpperCase()
    .replace(/[^A-Z]/gu, '');
  const candidates = [compact];
  let withoutDuplicateCountry = compact;
  while (withoutDuplicateCountry.startsWith('EGEG')) {
    withoutDuplicateCountry = withoutDuplicateCountry.slice(2);
    candidates.push(withoutDuplicateCountry);
  }
  if (!withoutDuplicateCountry.startsWith('EG')) candidates.push(`EG${withoutDuplicateCountry}`);
  return EGYPTIAN_GOVERNORATES.find((item) => candidates.includes(item.code)) ?? null;
};

export const egyptianGovernorateName = (value: unknown, locale: 'ar' | 'en' = 'ar'): string =>
  egyptianGovernorate(value)?.[locale] ?? (typeof value === 'string' ? value.trim() : '');
export * from './permissions.js';
export * from './manual-import.js';
