import { getAppCopy, translate } from './i18n';

/** Compact operational order-line workbook: useful fields only, with one readable shipping address. */
export const wooOrderColumns = [
  ['orderNumber', 'رقم الطلب'],
  ['orderStatus', 'حالة الطلب'],
  ['orderDate', 'تاريخ الطلب'],
  ['billingFullName', 'الاسم بالكامل'],
  ['billingPhone', 'رقم الهاتف'],
  ['shippingStateName', 'المحافظة'],
  ['shippingCity', 'المدينة / المنطقة'],
  ['shippingAddress', 'عنوان الشحن'],
  ['shippingTitle', 'طريقة الشحن'],
  ['paymentTitle', 'طريقة الدفع'],
  ['shippingAmount', 'تكلفة الشحن'],
  ['orderTotal', 'إجمالي الطلب'],
  ['itemName', 'المنتج'],
  ['sku', 'كود المنتج (SKU)'],
  ['quantity', 'الكمية'],
] as const;

export const wooOrderExportColumns = wooOrderColumns.map(([key, label]) => ({
  key: `woo.${key}`,
  label,
  type: 'text' as const,
}));

/** Carrier-friendly sheet ordered for dispatch and address checking. */
export const wooShippingExportColumns = [
  ['orderNumber', 'رقم الطلب'],
  ['orderDate', 'تاريخ الطلب'],
  ['shippingFullName', 'الاسم بالكامل'],
  ['billingPhone', 'رقم الهاتف'],
  ['shippingStateName', 'المحافظة'],
  ['shippingCity', 'المدينة / المنطقة'],
  ['shippingAddress', 'عنوان الشحن'],
  ['shippingTitle', 'طريقة الشحن'],
  ['paymentTitle', 'طريقة الدفع'],
  ['orderTotal', 'المبلغ المطلوب تحصيله'],
  ['itemName', 'المنتج'],
  ['sku', 'كود المنتج (SKU)'],
  ['quantity', 'الكمية'],
].map(([key, label]) => ({ key: `woo.${key}`, label, type: 'text' as const }));

const ar = getAppCopy('ar');
const visibleColumn = (
  key: string,
  label: string,
  type: 'text' | 'number' | 'date' | 'money' = 'text',
) => ({ key, label, type });

export const wooVisibleOrderColumns = {
  orderNumber: visibleColumn('woo.orderNumber', ar.orderNumber),
  source: visibleColumn('woo.source', ar.source),
  remoteStatus: visibleColumn('woo.orderStatus', ar.remoteStatus),
  total: visibleColumn('woo.orderTotal', ar.total, 'money'),
  exportState: visibleColumn('exportState', ar.exportState),
  remoteExportStatus: visibleColumn(
    'remoteExportStatus',
    translate('ar', 'inline.app.wooExportStatus'),
  ),
  customerName: visibleColumn('woo.customerName', 'الاسم بالكامل'),
  customerEmail: visibleColumn('woo.customerEmail', ar.email),
  customerPhone: visibleColumn('woo.customerPhone', ar.phone),
  paymentMethod: visibleColumn('woo.paymentTitle', ar.payment),
  shippingMethod: visibleColumn('woo.shippingTitle', ar.shippingMethod),
  posLocation: visibleColumn('posLocation', ar.pos),
  quantityTotal: visibleColumn('quantityTotal', ar.quantity, 'number'),
  createdAt: visibleColumn('woo.orderDate', ar.created, 'date'),
  updatedAt: visibleColumn('updatedAt', ar.updated, 'date'),
  shippingAddress: visibleColumn('woo.shippingAddress', ar.shippingAddress),
  shippingGovernorate: visibleColumn('woo.shippingStateName', 'المحافظة'),
  shippingCity: visibleColumn('woo.shippingCity', 'المدينة / المنطقة'),
  shippingAmount: visibleColumn('woo.shippingAmount', 'تكلفة الشحن', 'money'),
  itemName: visibleColumn('woo.itemName', 'المنتج'),
  sku: visibleColumn('woo.sku', 'كود المنتج (SKU)'),
  itemQuantity: visibleColumn('woo.quantity', 'كمية المنتج', 'number'),
};

export type WooVisibleOrderColumn = keyof typeof wooVisibleOrderColumns;

export const isWooVisibleOrderColumn = (column: string): column is WooVisibleOrderColumn =>
  Object.hasOwn(wooVisibleOrderColumns, column);

const lineColumns = new Set<WooVisibleOrderColumn>(['itemName', 'sku', 'itemQuantity']);

export function getWooVisibleExport(visibleColumns: readonly string[]) {
  const selected = visibleColumns.filter(isWooVisibleOrderColumn);
  const rowMode = selected.some((column) => lineColumns.has(column)) ? 'line' : 'order';
  return { rowMode, columns: selected.map((column) => wooVisibleOrderColumns[column]) } as const;
}
