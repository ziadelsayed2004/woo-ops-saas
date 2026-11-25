export const MANUAL_IMPORT_COLUMNS = [
  ['reference', 'مرجع الطلب'],
  ['name', 'الاسم بالكامل'],
  ['phone', 'رقم الهاتف'],
  ['email', 'البريد الإلكتروني'],
  ['governorate', 'المحافظة'],
  ['city', 'المدينة / المنطقة'],
  ['address', 'عنوان الشحن'],
  ['sku', 'كود المنتج (SKU)'],
  ['quantity', 'الكمية'],
  ['shipping', 'مبلغ الشحن'],
  ['notes', 'ملاحظات'],
] as const;
export type ManualImportKey = (typeof MANUAL_IMPORT_COLUMNS)[number][0];
export type ManualImportRow = Record<ManualImportKey, string> & { row: number };
export type ManualImportIssue = { row: number; code: string; field?: string };
export const MAX_MANUAL_IMPORT_ROWS = 1000;
export const MAX_MANUAL_IMPORT_ORDERS = 200;
export const importMinorUnits = (value: string): string => {
  const clean = value.trim();
  if (!/^\d{1,14}(?:\.\d{1,2})?$/u.test(clean)) throw new Error('MANUAL_IMPORT_AMOUNT_INVALID');
  const [whole = '0', fraction = ''] = clean.split('.');
  return (BigInt(whole) * 100n + BigInt(fraction.padEnd(2, '0'))).toString();
};
