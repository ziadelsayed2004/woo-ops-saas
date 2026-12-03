import type {
  FinanceAccount,
  FinanceEmployee,
  FinanceEntry,
  FinanceOrder,
  FinanceSalesBalance,
  FinanceSummary,
} from '@woo-ops/domain';
import type { getFinanceAccessCopy } from './i18n';

const currency = 'EGP';
const balance: FinanceSalesBalance = {
  currency,
  wooSales: '1560000',
  manualSales: '420000',
  spent: '248000',
  balance: '1732000',
  gatewayCollected: '1120000',
  gatewayRecorded: '1120000',
};

const summary: FinanceSummary = {
  currency,
  balance: '1360000',
  wooSales: balance.wooSales,
  manualSales: balance.manualSales,
  income: '84000',
  expenses: '124000',
  refunds: '48000',
  fees: '12000',
  payroll: '112000',
  collected: '1320000',
  outstanding: '660000',
  variance: '0',
};

const date = '2026-09-15';
const order: FinanceOrder = {
  id: 'sample-woo-order',
  orderNumber: 'DEMO-1046',
  source: 'woo',
  status: 'processing',
  date,
  currency,
  total: '85000',
  refund: '0',
  shipping: '4500',
  tax: '0',
  discount: '0',
  collected: '50000',
  outstanding: '35000',
  collectionState: 'partial',
};
const orders: FinanceOrder[] = [
  order,
  {
    ...order,
    id: 'sample-manual-order',
    orderNumber: 'DEMO-MAN-102',
    source: 'manual',
    status: 'confirmed',
    total: '62000',
    collected: '0',
    outstanding: '62000',
    collectionState: 'open',
  },
  {
    ...order,
    id: 'sample-woo-refund',
    orderNumber: 'DEMO-1042',
    status: 'refunded',
    total: '48000',
    refund: '48000',
    collected: '0',
    outstanding: '0',
    collectionState: 'refunded',
  },
];

function previewEntries(sample: ReturnType<typeof getFinanceAccessCopy>['sample']) {
  const entry: FinanceEntry = {
    id: 'sample-expense',
    kind: 'expense',
    status: 'posted',
    date,
    accountId: 'sample-cash',
    currency,
    amount: summary.expenses,
    fee: '0',
    category: sample.expense,
    reference: 'DEMO-EXP-04',
    notes: '',
    paymentMethod: '',
    hasAttachment: false,
    allocations: [],
    lines: [],
  };
  return [
    entry,
    {
      ...entry,
      id: 'sample-income',
      kind: 'income',
      category: sample.income,
      reference: 'DEMO-INC-07',
      amount: summary.income,
    },
    {
      ...entry,
      id: 'sample-settlement',
      kind: 'settlement',
      accountId: 'sample-bank',
      category: '',
      reference: 'DEMO-SET-12',
      amount: summary.collected,
    },
    {
      ...entry,
      id: 'sample-payroll',
      kind: 'payroll',
      employeeId: 'sample-employee',
      period: date.slice(0, 7),
      category: '',
      reference: 'DEMO-PAY-09',
      amount: summary.payroll,
    },
  ] satisfies FinanceEntry[];
}

export function getFinancePreview(sample: ReturnType<typeof getFinanceAccessCopy>['sample']) {
  const accounts: FinanceAccount[] = [
    { id: 'sample-cash', name: sample.cash, kind: 'cash', currency, balance: '420000' },
    { id: 'sample-bank', name: sample.bank, kind: 'bank', currency, balance: '940000' },
  ];
  const employees: FinanceEmployee[] = [
    { id: 'sample-employee', name: sample.employee, externalRef: '' },
  ];
  return {
    accounts,
    employees,
    balances: [balance],
    summary: [summary],
    orders,
    entries: previewEntries(sample),
    categories: [
      { currency, kind: 'income', category: sample.income, amount: summary.income },
      { currency, kind: 'expense', category: sample.expense, amount: summary.expenses },
    ] as const,
  };
}
