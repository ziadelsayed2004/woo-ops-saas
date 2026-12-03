export const FINANCE_KINDS = [
  'opening',
  'income',
  'expense',
  'transfer',
  'adjustment',
  'settlement',
  'payroll',
] as const;
export type FinanceKind = (typeof FINANCE_KINDS)[number];
export type FinanceStatus = 'draft' | 'posted' | 'reversed' | 'discarded';
export type FinanceAccount = {
  id: string;
  name: string;
  kind: 'cash' | 'bank' | 'wallet';
  currency: string;
  balance: string;
};
export type FinanceEmployee = { id: string; name: string; externalRef: string };
export type FinanceLine = { label: string; kind: 'earning' | 'deduction'; amount: string };
export type FinanceAllocation = {
  orderId: string;
  amount: string;
  orderNumber?: string;
  source?: string;
};
export type FinanceEntry = {
  id: string;
  kind: FinanceKind;
  status: FinanceStatus;
  date: string;
  accountId: string;
  targetAccountId?: string;
  currency: string;
  amount: string;
  fee: string;
  received?: string;
  reversalReason?: string;
  category: string;
  reference: string;
  notes: string;
  paymentMethod: string;
  hasAttachment: boolean;
  direction?: 'in' | 'out';
  allocations: FinanceAllocation[];
  employeeId?: string;
  period?: string;
  lines: FinanceLine[];
  reversedAt?: string;
};
export type FinanceCollectionState = 'open' | 'partial' | 'settled' | 'refunded' | 'ineligible';
export type FinanceOrderMetric = 'sales' | 'refunds' | 'outstanding';
export type FinanceOrder = {
  id: string;
  orderNumber: string;
  source: 'woo' | 'manual';
  status: string;
  date: string;
  currency: string;
  total: string;
  refund: string;
  shipping: string;
  tax: string;
  discount: string;
  collected: string;
  outstanding: string | null;
  collectionState: FinanceCollectionState;
};
export type FinanceContributionMetric =
  'balance' | 'income' | 'expenses' | 'fees' | 'collected' | 'payroll' | 'variance';
export type FinanceContribution = {
  id: string;
  entryId: string;
  date: string;
  kind: FinanceKind;
  accountId: string;
  currency: string;
  category: string;
  reference: string;
  amount: string;
  reversal: boolean;
};
export type FinanceSummary = {
  currency: string;
  balance: string;
  income: string;
  expenses: string;
  fees: string;
  payroll: string;
  collected: string;
  wooSales: string;
  manualSales: string;
  refunds: string;
  outstanding: string;
  variance: string;
};

export type FinanceSalesBalance = {
  currency: string;
  wooSales: string;
  manualSales: string;
  spent: string;
  balance: string;
  gatewayCollected: string;
  gatewayRecorded: string;
};
