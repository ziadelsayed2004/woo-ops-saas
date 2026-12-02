export const FINANCE_V2_DRAFT_KINDS = [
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

export const FINANCE_V2_ENTRY_KINDS = [
  ...FINANCE_V2_DRAFT_KINDS,
  'opening',
  'sale',
  'refund',
] as const;

export const FINANCE_V2_LINE_KINDS = [
  'adjustment',
  'fee',
  'shipping',
  'return',
  'earning',
  'deduction',
] as const;

export type FinanceV2Kind = (typeof FINANCE_V2_ENTRY_KINDS)[number];
export type FinanceV2DraftKind = (typeof FINANCE_V2_DRAFT_KINDS)[number];
export type FinanceV2LineKind = (typeof FINANCE_V2_LINE_KINDS)[number];
export type FinanceV2Status = 'draft' | 'posted' | 'reversed' | 'discarded';
export type FinanceV2CategoryKind = 'income' | 'expense' | 'both';
export type FinanceV2Source = 'woo' | 'manual';

export type FinanceV2Category = {
  id: string;
  name: string;
  kind: FinanceV2CategoryKind;
  active: boolean;
};

export type FinanceV2Line = {
  label: string;
  kind: FinanceV2LineKind;
  amountMinor: string;
};

export type FinanceV2Allocation = {
  orderId: string;
  amountMinor: string;
};

export type FinanceV2Draft = {
  requestId: string;
  kind: FinanceV2DraftKind;
  date: string;
  ledgerId: string;
  targetLedgerId?: string | undefined;
  /** Positive magnitude except for an adjustment, which accepts a signed amount. */
  amountMinor?: string | undefined;
  categoryId?: string | undefined;
  reference?: string | undefined;
  notes?: string | undefined;
  paymentMethod?: string | undefined;
  orderId?: string | undefined;
  refundId?: string | undefined;
  allocations?: FinanceV2Allocation[] | undefined;
  employeeId?: string | undefined;
  period?: string | undefined;
  /** Positive amounts add to the net result, negative amounts subtract. */
  lines?: FinanceV2Line[] | undefined;
};

export type FinanceV2Leg = {
  ledgerId: string;
  amountMinor: string;
};

export type FinanceV2Entry = Omit<
  FinanceV2Draft,
  'requestId' | 'kind' | 'ledgerId' | 'amountMinor'
> & {
  id: string;
  kind: FinanceV2Kind;
  status: FinanceV2Status;
  currency: string;
  ledgerId?: string | undefined;
  amountMinor: string;
  inputAmountMinor?: string | undefined;
  categoryName?: string | undefined;
  source?: FinanceV2Source | undefined;
  legs: FinanceV2Leg[];
  hasAttachment: boolean;
  createdAt: string;
  postedAt?: string | undefined;
  reversedAt?: string | undefined;
  reversesId?: string | undefined;
  reversalReason?: string | undefined;
  overdraftReason?: string | undefined;
};

export type FinanceV2Filter = {
  from?: string | undefined;
  to?: string | undefined;
  ledgerId?: string | undefined;
  currency?: string | undefined;
  kind?: FinanceV2Kind | undefined;
  status?: FinanceV2Status | undefined;
  categoryId?: string | undefined;
  source?: FinanceV2Source | undefined;
  paymentMethod?: string | undefined;
  orderId?: string | undefined;
  direction?: 'in' | 'out' | undefined;
  search?: string | undefined;
  cursor?: string | undefined;
  limit?: number | undefined;
};

export type FinanceV2Summary = {
  currency: string;
  balanceMinor: string;
  availableBalanceMinor: string;
  pendingPaymobMinor: string;
  periodMovementMinor: string;
  cashInMinor: string;
  cashOutMinor: string;
  incomeMinor: string;
  expensesMinor: string;
  wooSalesMinor: string;
  manualSalesMinor: string;
  wooNetSalesMinor: string;
  manualNetSalesMinor: string;
  refundsMinor: string;
  refundPayoutsMinor: string;
  netSalesMinor: string;
  feesMinor: string;
  payrollMinor: string;
  settledMinor: string;
  settledGrossMinor: string;
  ownerContributionsMinor: string;
  ownerWithdrawalsMinor: string;
  adjustmentMinor: string;
  operatingResultMinor: string;
};

export type FinanceV2Preview = {
  negativeBalance: boolean;
  balances: { ledgerId: string; beforeMinor: string; changeMinor: string; afterMinor: string }[];
};

export type FinanceV2Breakdown = {
  currency: string;
  daily: { date: string; inMinor: string; outMinor: string; netMinor: string }[];
  categories: { categoryId: string; name: string; incomeMinor: string; expensesMinor: string }[];
};
