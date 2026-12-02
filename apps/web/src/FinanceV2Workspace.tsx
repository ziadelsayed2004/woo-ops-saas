import './FinanceV2Workspace.css';
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import {
  Alert,
  Button,
  Chip,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  LinearProgress,
  MenuItem,
  Paper,
  Tab,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableRow,
  Tabs,
  TextField,
  Typography,
} from '@mui/material';
import AddRounded from '@mui/icons-material/AddRounded';
import AccountBalanceWalletOutlined from '@mui/icons-material/AccountBalanceWalletOutlined';
import FileDownloadOutlined from '@mui/icons-material/FileDownloadOutlined';
import LockOutlined from '@mui/icons-material/LockOutlined';
import {
  type FinanceAccount,
  type FinanceEmployee,
  type FinanceV2Category,
  type FinanceV2Draft,
  type FinanceV2DraftKind,
  type FinanceV2Entry,
  type FinanceV2Filter,
  type FinanceV2Kind,
  type FinanceV2LineKind,
  type FinanceV2Summary,
} from '@woo-ops/domain';
import { translate, type AppLocale } from './i18n';

type V2Key = keyof (typeof import('./locales/en.json'))['financeV2'];
type LegacyKey = keyof (typeof import('./locales/en.json'))['finance'];
type Copy = { text: (key: V2Key) => string; legacy: (key: LegacyKey) => string };
type FinanceTab = 'overview' | 'entries' | 'sales' | 'settlements' | 'payroll' | 'settings';
type Routes = {
  currency: string;
  companyAccountId: string;
  paymobPendingAccountId: string;
  paymobBankAccountId: string;
  paymentMethods?: { method: string; accountId: string }[];
};
type Routing = {
  state: 'inactive' | 'opening' | 'active';
  cutoff: string | null;
  processed: number;
  total: number;
  deferredOrders: number;
  routes: Routes[];
};
type Setup = {
  accounts: FinanceAccount[];
  employees: FinanceEmployee[];
  categories: FinanceV2Category[];
  routing: Routing;
};
type Sale = {
  id: string;
  orderNumber: string;
  source: 'woo' | 'manual';
  date: string;
  status: string;
  paymentMethod: string;
  paymentRoute: 'company' | 'paymob-pending' | 'paymob-bank' | null;
  ledgerId: string | null;
  currency: string;
  grossMinor: string;
  bookedMinor: string;
  refundMinor: string;
  refundOutstandingMinor: string;
  pendingMinor: string;
  opening: boolean;
  reviewReasons: string[];
};
type Refund = {
  id: string;
  orderId: string;
  orderNumber: string;
  source: Sale['source'];
  date: string;
  currency: string;
  amountMinor: string;
  paidMinor: string;
  outstandingMinor: string;
  reason: string;
  baseline: boolean;
};
type Breakdown = {
  currency: string;
  daily: { date: string; inMinor: string; outMinor: string; netMinor: string }[];
  categories: { categoryId: string; name: string; expensesMinor: string; incomeMinor: string }[];
};
type OpeningPreview = {
  eligibleOrders: number;
  unroutedOrders: number;
  totals: {
    currency: string;
    ledgerId: string | null;
    route: 'company' | 'paymob-bank';
    grossMinor: string;
    refundMinor: string;
    netMinor: string;
    count: number;
  }[];
  routes: Routes[];
};
type ReportResource = 'entries' | 'sales' | 'refunds';
type Report = {
  id: string;
  resource: ReportResource;
  status: 'queued' | 'running' | 'succeeded' | 'completed' | 'ready' | 'failed' | 'dead-lettered';
  filename?: string;
  error?: string;
};
type Page<T> = { items: T[]; nextCursor: string | null };
type EntryPage = { rows: FinanceV2Entry[]; nextCursor: string | null };
type OrderTarget = Pick<
  Sale,
  'id' | 'orderNumber' | 'ledgerId' | 'currency' | 'refundOutstandingMinor'
>;
type Editor =
  | { kind: FinanceV2DraftKind; order?: OrderTarget; allocation?: Sale; refundId?: string }
  | 'category'
  | 'account'
  | 'employee'
  | 'manualRefund'
  | 'reports'
  | 'opening';
type SettlementView = 'settlementsList' | 'refundsList' | 'collections';
type Today = { from: string; to: string };

const tabs: FinanceTab[] = ['overview', 'entries', 'sales', 'settlements', 'payroll', 'settings'];
const movementKinds: FinanceV2DraftKind[] = [
  'income',
  'expense',
  'owner-contribution',
  'owner-withdrawal',
  'adjustment',
  'transfer',
];
const settlementKinds: FinanceV2DraftKind[] = [
  'settlement',
  'refund-payout',
  'paymob-reclassification',
];
const emptyPage = { items: [], nextCursor: null };
const emptyEntries = { rows: [], nextCursor: null };
const financeUrl = '/api/v1/finance/';
const v2Url = financeUrl + 'v2/';
const blanks = {
  from: '',
  to: '',
  currency: '',
  ledgerId: '',
  source: '',
  kind: '',
  status: '',
  categoryId: '',
  direction: '',
  paymentMethod: '',
  paymentRoute: '',
  search: '',
  review: '',
};
type FilterInputs = typeof blanks;
type Preview = {
  negativeBalance: boolean;
  balances: { ledgerId: string; beforeMinor: string; changeMinor: string; afterMinor: string }[];
};
const kindKey: Partial<Record<FinanceV2Kind, V2Key>> = {
  'owner-contribution': 'ownerContribution',
  'owner-withdrawal': 'ownerWithdrawal',
  'refund-payout': 'refundPayout',
  'paymob-reclassification': 'paymobReclassification',
  sale: 'sale',
  refund: 'refund',
};
const kindLabel = (copy: Copy, kind: FinanceV2Kind) => {
  const key = kindKey[kind];
  return key ? copy.text(key) : copy.legacy(kind as LegacyKey);
};
const lineLabel = (copy: Copy, kind: FinanceV2LineKind) => {
  switch (kind) {
    case 'fee':
    case 'shipping':
    case 'return':
      return copy.text(kind);
    default:
      return copy.legacy(kind);
  }
};
const csrfToken = () => document.cookie.match(/(?:^|;\s*)woo_ops_csrf=([^;]+)/u)?.[1] ?? '';
const ymd = (date = new Date()) =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Cairo', dateStyle: 'short' }).format(date);
const recentPeriod = (): Today => {
  const now = new Date();
  return { from: ymd(new Date(now.getTime() - 29 * 86_400_000)), to: ymd(now) };
};
const toMinor = (input: string) => {
  const match = /^([+-]?)(\d{1,12})(?:[.](\d{1,2}))?$/u.exec(input.trim().replace('−', '-'));
  if (!match) throw new Error('FINANCE_AMOUNT_INVALID');
  const value = BigInt(match[2]!) * 100n + BigInt((match[3] ?? '').padEnd(2, '0'));
  return String(match[1] === '-' ? -value : value);
};
const money = (input: string, currency: string, showPlus = false) => {
  const amount = BigInt(input);
  const absolute = amount < 0n ? -amount : amount;
  const displayed =
    (amount < 0n ? '−' : showPlus && amount > 0n ? '+' : '') +
    (absolute / 100n).toLocaleString('en-US') +
    '.' +
    String(absolute % 100n).padStart(2, '0');
  return (
    <bdi dir="ltr" className="finance-v2__money">
      {displayed} {currency}
    </bdi>
  );
};
const decimalInput = (amount: string) => {
  const minor = BigInt(amount);
  const abs = minor < 0n ? -minor : minor;
  return (minor < 0n ? '-' : '') + String(abs / 100n) + '.' + String(abs % 100n).padStart(2, '0');
};
const query = (filter: object) =>
  new URLSearchParams(
    Object.entries(filter)
      .filter(([, value]) => value !== undefined && value !== '')
      .map(([key, value]) => [key, String(value)]),
  ).toString();
const statusLabel = (copy: Copy, status: FinanceV2Entry['status']) => (
  <Chip
    size="small"
    label={copy.legacy(status)}
    color={status === 'posted' ? 'success' : status === 'draft' ? 'warning' : 'default'}
    variant={status === 'posted' ? 'filled' : 'outlined'}
  />
);
const sourceLabel = (copy: Copy, source: Sale['source']) =>
  source === 'woo' ? 'WooCommerce' : copy.legacy('manual');

async function request<T>(
  path: string,
  body?: object,
  signal?: AbortSignal,
  root = v2Url,
): Promise<T> {
  const response = await fetch(root + path, {
    credentials: 'same-origin',
    ...(signal ? { signal } : {}),
    ...(body
      ? {
          method: 'POST',
          headers: {
            'Content-Type': body instanceof File ? body.type : 'application/json',
            'x-csrf-token': csrfToken(),
          },
          body: body instanceof File ? body : JSON.stringify(body),
        }
      : {}),
  });
  if (!response.ok) {
    const result = (await response.json().catch(() => null)) as {
      error?: { code?: string };
    } | null;
    throw new Error(result?.error?.code ?? 'FINANCE_UNAVAILABLE');
  }
  if (response.status === 204 || !response.headers.get('Content-Type')?.includes('json'))
    return undefined as T;
  return response.json() as Promise<T>;
}
const errorMessage = (copy: Copy, error: unknown) => {
  const code = error instanceof Error ? error.message : '';
  switch (code) {
    case 'FINANCE_AMOUNT_INVALID':
      return copy.text('amountRequired');
    case 'FINANCE_CATEGORY_INVALID':
    case 'FINANCE_CATEGORY_REQUIRED':
      return copy.text('categoryNeeded');
    case 'FINANCE_REFUND_PAYOUT_EXCEEDS_CREDIT':
    case 'FINANCE_V2_REFUND_EXCEEDS_SALE':
      return copy.text('payoutLimit');
    case 'FINANCE_PAYMOB_EXCEEDS_PENDING':
    case 'FINANCE_PAYMOB_ORDER_REQUIRED':
      return copy.text('paymobLimit');
    case 'FINANCE_PAYMOB_ROUTE_INVALID':
    case 'FINANCE_V2_ROUTING_INVALID':
    case 'FINANCE_V2_ROUTING_IN_USE':
    case 'FINANCE_CURRENCY_MISMATCH':
    case 'FINANCE_TARGET_ACCOUNT_INVALID':
      return copy.text('routeInvalid');
    case 'FINANCE_ENTRY_STATE_INVALID':
      return copy.text('staleEntry');
    case 'FINANCE_CONFIG_REQUIRED':
    case 'FINANCE_V2_ROUTING_REQUIRED':
      return copy.text('openingNeedsRoutes');
    case 'FINANCE_NEGATIVE_BALANCE_CONFIRM_REQUIRED':
      return copy.text('overdraftHint');
    case 'FINANCE_DATE_INVALID':
    case 'FINANCE_V2_DATE_INVALID':
      return copy.legacy('invalidDate');
    case 'FINANCE_ALLOCATION_CONFLICT':
      return copy.legacy('allocationConflict');
    case 'FINANCE_CONFLICT':
      return copy.legacy('conflict');
    case 'FINANCE_FILTER_DATE_INVALID':
      return copy.text('invalidFilter');
    case 'FINANCE_INPUT_INVALID':
    case 'FINANCE_V2_REFUND_INVALID':
      return copy.legacy('invalidInput');
    case 'FINANCE_TRANSFER_INVALID':
      return copy.legacy('invalidTransfer');
    case 'FINANCE_SETTLEMENT_INVALID':
      return copy.legacy('invalidSettlement');
    case 'FINANCE_PAYROLL_INVALID':
      return copy.legacy('invalidPayroll');
    case 'FINANCE_ATTACHMENT_INVALID':
    case 'REQUEST_BODY_TOO_LARGE':
      return copy.legacy('attachmentInvalid');
    case 'FINANCE_ATTACHMENT_LIMIT':
      return copy.legacy('attachmentLimit');
    default:
      return copy.legacy('error');
  }
};
const isLocked = (failure: unknown) =>
  failure instanceof Error &&
  ['FINANCE_LOCKED', 'FINANCE_PERMISSION_DENIED', 'AUTH_UNAUTHENTICATED'].includes(failure.message);
const reportReady = (status: Report['status']) =>
  status === 'succeeded' || status === 'completed' || status === 'ready';
const reportPending = (status: Report['status']) => status === 'queued' || status === 'running';

function FinanceV2Table({
  headers,
  rows,
  empty,
}: {
  headers: string[];
  rows: { id: string; cells: ReactNode[] }[];
  empty: string;
}) {
  return rows.length ? (
    <Paper
      variant="outlined"
      className="finance-v2__table"
      tabIndex={0}
      role="region"
      aria-label={headers.join(' · ')}
    >
      <Table size="small">
        <TableHead>
          <TableRow>
            {headers.map((header) => (
              <TableCell key={header}>{header}</TableCell>
            ))}
          </TableRow>
        </TableHead>
        <TableBody>
          {rows.map((row) => (
            <TableRow key={row.id} hover>
              {row.cells.map((cell, index) => (
                <TableCell key={headers[index]}>{cell}</TableCell>
              ))}
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </Paper>
  ) : (
    <Paper variant="outlined" className="finance-v2__empty">
      {empty}
    </Paper>
  );
}

function FinanceV2Dialog({
  title,
  copy,
  busy,
  onClose,
  children,
  actions,
}: {
  title: string;
  copy: Copy;
  busy?: boolean;
  onClose: () => void;
  children: ReactNode;
  actions?: ReactNode;
}) {
  return (
    <Dialog
      open
      fullWidth
      className="finance-v2__dialog"
      onClose={() => !busy && onClose()}
      aria-labelledby="finance-v2-dialog-title"
    >
      <DialogTitle id="finance-v2-dialog-title">{title}</DialogTitle>
      <DialogContent dividers className="finance-v2__dialog-body">
        {children}
      </DialogContent>
      <DialogActions className="finance-v2__dialog-actions">
        <Button onClick={onClose} disabled={busy}>
          {copy.legacy('close')}
        </Button>
        {actions}
      </DialogActions>
    </Dialog>
  );
}

export function FinanceV2Workspace({
  locale,
  onOpenOrder,
  onArchive,
  onLock,
  onExpired,
  onRead,
}: {
  locale: AppLocale;
  onOpenOrder: (id: string) => Promise<void>;
  onArchive: () => void;
  onLock: () => Promise<void>;
  onExpired: () => void;
  onRead: () => void;
}) {
  const copy: Copy = {
    text: (key) => translate(locale, ('financeV2.' + key) as `financeV2.${V2Key}`),
    legacy: (key) => translate(locale, ('finance.' + key) as `finance.${LegacyKey}`),
  };
  const { text, legacy } = copy;
  const [tab, setTab] = useState<FinanceTab>('overview');
  const [settlementView, setSettlementView] = useState<SettlementView>('settlementsList');
  const [filters, setFilters] = useState<Partial<Record<FinanceTab, FilterInputs>>>({});
  const [applied, setApplied] = useState<Partial<Record<FinanceTab, FilterInputs>>>({});
  const [setup, setSetup] = useState<Setup>();
  const [summary, setSummary] = useState<FinanceV2Summary[]>([]);
  const [breakdown, setBreakdown] = useState<Breakdown[]>([]);
  const [entries, setEntries] = useState<EntryPage>(emptyEntries);
  const [sales, setSales] = useState<Page<Sale>>(emptyPage);
  const [refunds, setRefunds] = useState<Page<Refund>>(emptyPage);
  const [revision, setRevision] = useState(0);
  const [setupRevision, setSetupRevision] = useState(0);
  const [editor, setEditor] = useState<Editor>();
  const [category, setCategory] = useState<FinanceV2Category>();
  const [detail, setDetail] = useState<FinanceV2Entry>();
  const [reports, setReports] = useState<Report[]>([]);
  const [error, setError] = useState<unknown>();
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(false);
  const [saved, setSaved] = useState(false);
  const storedCallbacks = useRef({ onRead, onExpired });
  storedCallbacks.current = { onRead, onExpired };
  const active = setup?.routing.state === 'active';
  const currentFilter = filters[tab] ?? blanks;
  const currentQuery: FilterInputs = { ...(applied[tab] ?? blanks) };
  if (tab === 'payroll') currentQuery.kind = 'payroll';
  if (tab === 'settlements' && !currentQuery.kind) currentQuery.kind = 'settlement';
  const resource: 'overview' | ReportResource =
    tab === 'overview'
      ? 'overview'
      : tab === 'sales' || (tab === 'settlements' && settlementView === 'collections')
        ? 'sales'
        : tab === 'settlements' && settlementView === 'refundsList'
          ? 'refunds'
          : 'entries';
  if (resource !== 'entries') {
    currentQuery.kind = '';
    currentQuery.categoryId = '';
    currentQuery.status = '';
    currentQuery.direction = '';
  }
  if (resource !== 'sales') {
    currentQuery.paymentRoute = '';
    currentQuery.review = '';
  }
  const pendingOnly = resource === 'sales' && tab === 'settlements';
  const requestFilter = { ...currentQuery, ...(pendingOnly ? { pendingOnly: true } : {}) };
  const entryQuery = query(requestFilter);
  const fail = (failure: unknown) => {
    if (isLocked(failure)) storedCallbacks.current.onExpired();
    else setError(failure);
  };
  const reload = () => {
    setSetupRevision((value) => value + 1);
    setRevision((value) => value + 1);
  };

  useEffect(() => {
    const controller = new AbortController();
    let poll: number | undefined;
    const load = async (isPolling = false) => {
      try {
        const result = await request<Setup>('setup', undefined, controller.signal);
        if (controller.signal.aborted) return;
        setSetup(result);
        if (!isPolling) storedCallbacks.current.onRead();
        if (result.routing.state === 'opening')
          poll = window.setTimeout(() => void load(true), 3000);
      } catch (failure) {
        if (!controller.signal.aborted) fail(failure);
      }
    };
    void load();
    return () => {
      controller.abort();
      window.clearTimeout(poll);
    };
  }, [setupRevision]);

  useEffect(() => {
    if (!active || tab === 'settings') return;
    const controller = new AbortController();
    setLoading(true);
    setError(undefined);
    setEntries(emptyEntries);
    setSales(emptyPage);
    setRefunds(emptyPage);
    setSummary([]);
    setBreakdown([]);
    const path = resource + '?' + entryQuery;
    const signal = controller.signal;
    const run = async () => {
      try {
        if (resource === 'overview') {
          const [data, detail] = await Promise.all([
            request<FinanceV2Summary[]>(path, undefined, signal),
            request<Breakdown[]>('overview/breakdown?' + entryQuery, undefined, signal),
          ]);
          if (!signal.aborted) {
            setSummary(data);
            setBreakdown(detail);
          }
        } else if (resource === 'entries')
          setEntries(await request<EntryPage>(path, undefined, signal));
        else if (resource === 'sales') setSales(await request<Page<Sale>>(path, undefined, signal));
        else setRefunds(await request<Page<Refund>>(path, undefined, signal));
        if (!signal.aborted) storedCallbacks.current.onRead();
      } catch (failure) {
        if (!signal.aborted) fail(failure);
      } finally {
        if (!signal.aborted) setLoading(false);
      }
    };
    void run();
    return () => controller.abort();
  }, [active, tab, resource, entryQuery, revision]);

  const pendingReportIds = reports
    .filter((report) => reportPending(report.status))
    .map((report) => report.id)
    .join(',');
  useEffect(() => {
    if (!pendingReportIds) return;
    const controller = new AbortController();
    const refresh = async () => {
      try {
        const pending = await Promise.all(
          pendingReportIds
            .split(',')
            .map((id) =>
              request<Omit<Report, 'resource'>>('reports/' + id, undefined, controller.signal),
            ),
        );
        if (controller.signal.aborted) return;
        setReports((current) =>
          current.map((report) => ({
            ...report,
            ...pending.find((updated) => updated.id === report.id),
          })),
        );
      } catch (failure) {
        if (!controller.signal.aborted) fail(failure);
      }
    };
    const timer = window.setInterval(() => void refresh(), 2500);
    return () => {
      window.clearInterval(timer);
      controller.abort();
    };
  }, [pendingReportIds]);

  const act = async (operation: () => Promise<void>, refreshSession = true) => {
    if (busy) return;
    setBusy(true);
    setError(undefined);
    setSaved(false);
    try {
      await operation();
      if (refreshSession) storedCallbacks.current.onRead();
    } catch (failure) {
      fail(failure);
    } finally {
      setBusy(false);
    }
  };
  const openEditor = (value: Editor) => {
    setError(undefined);
    setSaved(false);
    setEditor(value);
  };
  const closeEditor = () => {
    setEditor(undefined);
    setCategory(undefined);
    setError(undefined);
  };
  const onSaved = () => {
    closeEditor();
    reload();
    setSaved(true);
  };
  const updateFilter = (key: keyof FilterInputs, value: string) => {
    setFilters((current) => ({ ...current, [tab]: { ...currentFilter, [key]: value } }));
  };
  const applyFilter = (event: FormEvent) => {
    event.preventDefault();
    if (currentFilter.from && currentFilter.to && currentFilter.from > currentFilter.to) {
      setError(new Error('FINANCE_FILTER_DATE_INVALID'));
      return;
    }
    setError(undefined);
    setApplied((current) => ({ ...current, [tab]: currentFilter }));
  };
  const changeTab = (next: FinanceTab) => {
    setError(undefined);
    setSaved(false);
    setTab(next);
  };
  const setQuickPeriod = (period: Today) => {
    setError(undefined);
    const next = { ...currentFilter, ...period };
    setFilters((current) => ({ ...current, [tab]: next }));
    setApplied((current) => ({ ...current, [tab]: next }));
  };
  const drill = (nextTab: FinanceTab, next: Partial<FilterInputs>, view?: SettlementView) => {
    const { from, to, currency } = currentQuery;
    const nextFilter = { ...blanks, from, to, currency, ...next };
    setFilters((current) => ({ ...current, [nextTab]: nextFilter }));
    setApplied((current) => ({ ...current, [nextTab]: nextFilter }));
    if (view) setSettlementView(view);
    changeTab(nextTab);
  };
  const moreCursor =
    resource === 'entries'
      ? entries.nextCursor
      : resource === 'sales'
        ? sales.nextCursor
        : resource === 'refunds'
          ? refunds.nextCursor
          : null;
  const loadMore = () =>
    void act(async () => {
      if (!moreCursor) return;
      const path = resource + '?' + query({ ...requestFilter, cursor: moreCursor });
      if (resource === 'entries') {
        const page = await request<EntryPage>(path);
        setEntries((old) => ({ rows: [...old.rows, ...page.rows], nextCursor: page.nextCursor }));
      } else if (resource === 'sales') {
        const page = await request<Page<Sale>>(path);
        setSales((old) => ({ items: [...old.items, ...page.items], nextCursor: page.nextCursor }));
      } else if (resource === 'refunds') {
        const page = await request<Page<Refund>>(path);
        setRefunds((old) => ({
          items: [...old.items, ...page.items],
          nextCursor: page.nextCursor,
        }));
      }
    });
  const startReport = () =>
    void act(async () => {
      const requested = resource === 'overview' ? 'entries' : resource;
      const filter = Object.fromEntries(new URLSearchParams(entryQuery)) as FinanceV2Filter;
      const reportFilter = pendingOnly ? { ...filter, pendingOnly: true } : filter;
      const report = await request<{ id: string }>('reports', {
        resource: requested,
        filter: reportFilter,
        locale,
        requestId: crypto.randomUUID(),
      });
      setReports((current) => [
        { id: report.id, resource: requested, status: 'queued' },
        ...current,
      ]);
      openEditor('reports');
    });
  const accountName = (id: string | null | undefined) =>
    id ? (setup?.accounts.find((account) => account.id === id)?.name ?? id) : '—';
  const openOrder = (id: string) =>
    void act(async () => {
      await onOpenOrder(id);
      setDetail(undefined);
    });
  const showDetail = (id: string) =>
    void act(async () => {
      setDetail(await request<FinanceV2Entry>('entries/' + encodeURIComponent(id)));
    });
  const renderEntryTable = (records: FinanceV2Entry[]) => (
    <FinanceV2Table
      headers={[
        legacy('date'),
        legacy('type'),
        legacy('account'),
        legacy('category'),
        legacy('reference'),
        legacy('amount'),
        legacy('status'),
        legacy('actions'),
      ]}
      rows={records.map((entry) => ({
        id: entry.id,
        cells: [
          <bdi>{entry.date}</bdi>,
          kindLabel(copy, entry.kind),
          accountName(entry.ledgerId),
          entry.categoryName ??
            setup?.employees.find((person) => person.id === entry.employeeId)?.name ??
            '—',
          entry.reference || '—',
          money(entry.amountMinor, entry.currency, entry.kind === 'adjustment'),
          statusLabel(copy, entry.status),
          <Button size="small" disabled={busy} onClick={() => showDetail(entry.id)}>
            {legacy('details')}
          </Button>,
        ],
      }))}
      empty={text('noEntries')}
    />
  );
  const salesTable = (
    <FinanceV2Table
      headers={[
        text('orderNumber'),
        legacy('source'),
        legacy('date'),
        legacy('paymentMethod'),
        legacy('amount'),
        text('recognized'),
        legacy('refunds'),
        legacy('outstanding'),
        legacy('status'),
        legacy('actions'),
      ]}
      rows={sales.items.map((order) => ({
        id: order.id,
        cells: [
          <Button size="small" disabled={busy} onClick={() => openOrder(order.id)}>
            <bdi>{order.orderNumber}</bdi>
          </Button>,
          sourceLabel(copy, order.source),
          <bdi>{order.date.slice(0, 10)}</bdi>,
          order.paymentMethod || '—',
          money(order.grossMinor, order.currency),
          money((BigInt(order.grossMinor) - BigInt(order.refundMinor)).toString(), order.currency),
          money(order.refundMinor, order.currency),
          money(order.pendingMinor, order.currency),
          order.reviewReasons.length ? (
            <Chip
              color="warning"
              size="small"
              label={text('discrepancy')}
              title={order.reviewReasons.join(' · ')}
            />
          ) : (
            order.status
          ),
          <div className="finance-v2__actions">
            {BigInt(order.pendingMinor) > 0n && (
              <Button
                size="small"
                onClick={() => openEditor({ kind: 'settlement', allocation: order })}
              >
                {legacy('newSettlement')}
              </Button>
            )}
            {BigInt(order.refundOutstandingMinor) > 0n && (
              <Button size="small" onClick={() => openEditor({ kind: 'refund-payout', order })}>
                {text('refundPayout')}
              </Button>
            )}
          </div>,
        ],
      }))}
      empty={text('noSales')}
    />
  );
  const refundTable = (
    <FinanceV2Table
      headers={[
        text('orderNumber'),
        legacy('source'),
        legacy('date'),
        legacy('amount'),
        text('refundPayouts'),
        legacy('outstanding'),
        legacy('notes'),
        legacy('actions'),
      ]}
      rows={refunds.items.map((refund) => ({
        id: refund.orderId + ':' + refund.id,
        cells: [
          <Button size="small" disabled={busy} onClick={() => openOrder(refund.orderId)}>
            {refund.orderNumber}
          </Button>,
          sourceLabel(copy, refund.source),
          <bdi>{refund.date.slice(0, 10)}</bdi>,
          money(refund.amountMinor, refund.currency),
          money(refund.paidMinor, refund.currency),
          money(refund.outstandingMinor, refund.currency),
          refund.reason || '—',
          !refund.baseline && BigInt(refund.outstandingMinor) > 0n && (
            <Button
              size="small"
              onClick={() =>
                openEditor({
                  kind: 'refund-payout',
                  refundId: refund.id,
                  order: {
                    id: refund.orderId,
                    orderNumber: refund.orderNumber,
                    currency: refund.currency,
                    refundOutstandingMinor: refund.outstandingMinor,
                    ledgerId: null,
                  },
                })
              }
            >
              {text('refundPayout')}
            </Button>
          ),
        ],
      }))}
      empty={text('noRefunds')}
    />
  );
  const currencies = [...new Set(setup?.accounts.map((account) => account.currency) ?? [])].sort();
  const errorBanner = Boolean(error) && <Alert severity="error">{errorMessage(copy, error)}</Alert>;
  const settings = setup && (
    <FinanceV2Settings
      setup={setup}
      copy={copy}
      busy={busy}
      onAccount={() => openEditor('account')}
      onEmployee={() => openEditor('employee')}
      onCategory={(value) => {
        setCategory(value);
        openEditor('category');
      }}
      onToggleCategory={(value) =>
        void act(async () => {
          await request('categories/' + encodeURIComponent(value.id), { active: !value.active });
          reload();
        })
      }
      onRouting={(routes) =>
        void act(async () => {
          await request('routing', { routes });
          reload();
          setSaved(true);
        })
      }
      onOpening={() => openEditor('opening')}
    />
  );

  return (
    <main className="finance-v2">
      <header className="finance-v2__header">
        <div className="finance-v2__heading">
          <span className="finance-v2__heading-icon" aria-hidden="true">
            <AccountBalanceWalletOutlined />
          </span>
          <div>
            <Typography variant="h4" component="h1">
              {legacy('title')}
            </Typography>
            <Typography variant="body2" color="text.secondary">
              {text('subtitle')}
            </Typography>
          </div>
        </div>
        <div className="finance-v2__actions">
          <Button variant="text" onClick={onArchive} disabled={busy}>
            {text('archive')}
          </Button>
          <Button
            variant="outlined"
            startIcon={<LockOutlined />}
            disabled={busy}
            onClick={() => void act(onLock, false)}
          >
            {legacy('lock')}
          </Button>
        </div>
      </header>
      {!editor && !detail && errorBanner}
      {saved && (
        <Alert severity="success" onClose={() => setSaved(false)}>
          {text('saved')}
        </Alert>
      )}
      {!setup && !error && <LinearProgress aria-label={legacy('loading')} />}
      {!setup && Boolean(error) && <Button onClick={reload}>{text('retry')}</Button>}
      {setup && (
        <>
          {setup.routing.state === 'opening' && (
            <Paper variant="outlined" className="finance-v2__panel">
              <Typography variant="h6" component="h2">
                {text('openingProgress')}
              </Typography>
              <Typography color="text.secondary">{text('openingWorking')}</Typography>
              <LinearProgress
                aria-label={text('openingProgress')}
                {...(setup.routing.total > 0
                  ? {
                      variant: 'determinate' as const,
                      value: Math.min(100, (100 * setup.routing.processed) / setup.routing.total),
                    }
                  : {})}
              />
              <bdi>
                {setup.routing.processed} / {setup.routing.total}
              </bdi>
            </Paper>
          )}
          {!active && setup.routing.state === 'inactive' && (
            <Alert severity="info">{text('openingInactive')}</Alert>
          )}
          {active && (
            <Paper variant="outlined" className="finance-v2__tabs">
              <Tabs
                value={tab}
                onChange={(_event, value: FinanceTab) => changeTab(value)}
                variant="scrollable"
                scrollButtons="auto"
                allowScrollButtonsMobile
                aria-label={legacy('title')}
              >
                {tabs.map((id) => (
                  <Tab key={id} value={id} label={text(id)} />
                ))}
              </Tabs>
            </Paper>
          )}
          {!active || tab === 'settings' ? (
            settings
          ) : (
            <>
              {tab === 'settlements' && (
                <Tabs
                  value={settlementView}
                  onChange={(_event, value: SettlementView) => setSettlementView(value)}
                  variant="scrollable"
                  scrollButtons="auto"
                  aria-label={text('settlements')}
                >
                  {(['settlementsList', 'collections', 'refundsList'] as const).map((id) => (
                    <Tab key={id} value={id} label={text(id)} />
                  ))}
                </Tabs>
              )}
              <Paper
                variant="outlined"
                component="form"
                className="finance-v2__panel"
                onSubmit={applyFilter}
              >
                <div className="finance-v2__section-heading">
                  <Typography variant="subtitle1" component="h2">
                    {text('filterHeading')}
                  </Typography>
                  <div className="finance-v2__actions">
                    <Button size="small" onClick={() => setQuickPeriod({ from: ymd(), to: ymd() })}>
                      {text('today')}
                    </Button>
                    <Button size="small" onClick={() => setQuickPeriod(recentPeriod())}>
                      {text('last30')}
                    </Button>
                  </div>
                </div>
                <div className="finance-v2__fields">
                  {(['from', 'to'] as const).map((key) => (
                    <TextField
                      key={key}
                      type="date"
                      size="small"
                      label={legacy(key)}
                      slotProps={{ inputLabel: { shrink: true } }}
                      value={currentFilter[key]}
                      onChange={(event) => updateFilter(key, event.target.value)}
                    />
                  ))}
                  <TextField
                    select
                    size="small"
                    label={legacy('currency')}
                    value={currentFilter.currency}
                    onChange={(event) => {
                      const currency = event.target.value;
                      setFilters((current) => ({
                        ...current,
                        [tab]: { ...currentFilter, currency, ledgerId: '' },
                      }));
                    }}
                  >
                    <MenuItem value="">{text('allCurrencies')}</MenuItem>
                    {currencies.map((currency) => (
                      <MenuItem key={currency} value={currency}>
                        {currency}
                      </MenuItem>
                    ))}
                  </TextField>
                  <TextField
                    select
                    size="small"
                    label={legacy('account')}
                    value={currentFilter.ledgerId}
                    onChange={(event) => updateFilter('ledgerId', event.target.value)}
                  >
                    <MenuItem value="">{legacy('all')}</MenuItem>
                    {setup.accounts
                      .filter(
                        (account) =>
                          !currentFilter.currency || account.currency === currentFilter.currency,
                      )
                      .map((account) => (
                        <MenuItem key={account.id} value={account.id}>
                          {account.name}
                        </MenuItem>
                      ))}
                  </TextField>
                  {resource !== 'overview' && (
                    <TextField
                      size="small"
                      label={resource === 'entries' ? text('search') : text('orderNumber')}
                      value={currentFilter.search}
                      onChange={(event) => updateFilter('search', event.target.value)}
                    />
                  )}
                  {(resource === 'sales' || resource === 'refunds' || resource === 'overview') && (
                    <TextField
                      select
                      size="small"
                      label={legacy('source')}
                      value={currentFilter.source}
                      onChange={(event) => updateFilter('source', event.target.value)}
                    >
                      <MenuItem value="">{legacy('all')}</MenuItem>
                      <MenuItem value="woo">WooCommerce</MenuItem>
                      <MenuItem value="manual">{legacy('manual')}</MenuItem>
                    </TextField>
                  )}
                  {resource === 'sales' && (
                    <>
                      <TextField
                        size="small"
                        label={legacy('paymentMethod')}
                        value={currentFilter.paymentMethod}
                        onChange={(event) => updateFilter('paymentMethod', event.target.value)}
                      />
                      <TextField
                        select
                        size="small"
                        label={text('routing')}
                        value={currentFilter.paymentRoute}
                        onChange={(event) => updateFilter('paymentRoute', event.target.value)}
                      >
                        <MenuItem value="">{legacy('all')}</MenuItem>
                        <MenuItem value="company">{text('companyAccount')}</MenuItem>
                        <MenuItem value="paymob-pending">{text('pendingAccount')}</MenuItem>
                        <MenuItem value="paymob-bank">{text('paymobBank')}</MenuItem>
                      </TextField>
                      <TextField
                        select
                        size="small"
                        label={text('reviewStatus')}
                        value={currentFilter.review}
                        onChange={(event) => updateFilter('review', event.target.value)}
                      >
                        <MenuItem value="">{legacy('all')}</MenuItem>
                        <MenuItem value="true">{text('needsReview')}</MenuItem>
                        <MenuItem value="false">{text('noReview')}</MenuItem>
                      </TextField>
                    </>
                  )}
                  {resource === 'entries' && tab !== 'payroll' && (
                    <TextField
                      select
                      size="small"
                      label={legacy('type')}
                      value={currentFilter.kind || (tab === 'settlements' ? 'settlement' : '')}
                      onChange={(event) => updateFilter('kind', event.target.value)}
                    >
                      {tab === 'entries' && <MenuItem value="">{legacy('all')}</MenuItem>}
                      {(tab === 'settlements'
                        ? settlementKinds
                        : ([...movementKinds, ...settlementKinds, 'payroll', 'opening'] as const)
                      ).map((kind) => (
                        <MenuItem key={kind} value={kind}>
                          {kindLabel(copy, kind)}
                        </MenuItem>
                      ))}
                    </TextField>
                  )}
                  {tab === 'entries' && (
                    <TextField
                      select
                      size="small"
                      label={text('direction')}
                      value={currentFilter.direction}
                      onChange={(event) => updateFilter('direction', event.target.value)}
                    >
                      <MenuItem value="">{legacy('all')}</MenuItem>
                      <MenuItem value="in">{text('moneyIn')}</MenuItem>
                      <MenuItem value="out">{text('moneyOut')}</MenuItem>
                    </TextField>
                  )}
                  {tab === 'entries' && (
                    <TextField
                      select
                      size="small"
                      label={legacy('category')}
                      value={currentFilter.categoryId}
                      onChange={(event) => updateFilter('categoryId', event.target.value)}
                    >
                      <MenuItem value="">{legacy('all')}</MenuItem>
                      {setup.categories.map((item) => (
                        <MenuItem key={item.id} value={item.id}>
                          {item.name}
                        </MenuItem>
                      ))}
                    </TextField>
                  )}
                  {resource === 'entries' && (
                    <TextField
                      select
                      size="small"
                      label={legacy('status')}
                      value={currentFilter.status}
                      onChange={(event) => updateFilter('status', event.target.value)}
                    >
                      <MenuItem value="">{legacy('all')}</MenuItem>
                      {(['draft', 'posted', 'reversed', 'discarded'] as const).map((status) => (
                        <MenuItem key={status} value={status}>
                          {legacy(status)}
                        </MenuItem>
                      ))}
                    </TextField>
                  )}
                </div>
                <div className="finance-v2__actions">
                  <Button type="submit" variant="contained" disabled={loading}>
                    {legacy('apply')}
                  </Button>
                  <Button
                    onClick={() => {
                      setFilters((current) => ({ ...current, [tab]: blanks }));
                      setApplied((current) => ({ ...current, [tab]: blanks }));
                      setError(undefined);
                    }}
                  >
                    {text('clear')}
                  </Button>
                </div>
              </Paper>

              <div className="finance-v2__section-heading">
                <Typography variant="h6" component="h2">
                  {text(tab)}
                </Typography>
                <div className="finance-v2__actions">
                  {tab === 'entries' && (
                    <Button
                      variant="contained"
                      startIcon={<AddRounded />}
                      onClick={() => openEditor({ kind: 'income' })}
                    >
                      {text('newMovement')}
                    </Button>
                  )}
                  {tab === 'settlements' && (
                    <>
                      <Button
                        variant="contained"
                        startIcon={<AddRounded />}
                        onClick={() => openEditor({ kind: 'settlement' })}
                      >
                        {legacy('newSettlement')}
                      </Button>
                      <Button
                        variant="outlined"
                        onClick={() => openEditor({ kind: 'refund-payout' })}
                      >
                        {text('newRefund')}
                      </Button>
                      <Button onClick={() => openEditor({ kind: 'paymob-reclassification' })}>
                        {text('newReclassification')}
                      </Button>
                      <Button onClick={() => openEditor('manualRefund')}>
                        {text('manualRefund')}
                      </Button>
                    </>
                  )}
                  {tab === 'payroll' && (
                    <>
                      <Button
                        variant="contained"
                        startIcon={<AddRounded />}
                        disabled={!setup.employees.length}
                        onClick={() => openEditor({ kind: 'payroll' })}
                      >
                        {legacy('newPayroll')}
                      </Button>
                      <Button onClick={() => openEditor('employee')}>
                        {legacy('newEmployee')}
                      </Button>
                    </>
                  )}
                  <Button
                    variant="outlined"
                    startIcon={<FileDownloadOutlined />}
                    disabled={busy || loading}
                    onClick={startReport}
                  >
                    {text('requestReport')}
                  </Button>
                  <Button onClick={() => openEditor('reports')}>{text('reports')}</Button>
                </div>
              </div>
              {loading ? (
                <LinearProgress aria-label={legacy('loading')} />
              ) : (
                <>
                  {resource === 'overview' && (
                    <FinanceV2Overview
                      copy={copy}
                      summary={summary}
                      breakdown={breakdown}
                      setup={setup}
                      filter={currentQuery}
                      drill={drill}
                    />
                  )}
                  {resource === 'entries' && renderEntryTable(entries.rows)}
                  {resource === 'sales' && (
                    <>
                      <Typography variant="body2" color="text.secondary">
                        {tab === 'settlements' ? text('collectionsHint') : text('ordersHint')}
                      </Typography>
                      {salesTable}
                    </>
                  )}
                  {resource === 'refunds' && refundTable}
                  {moreCursor && (
                    <Button disabled={busy} onClick={loadMore}>
                      {legacy('more')}
                    </Button>
                  )}
                </>
              )}
            </>
          )}
        </>
      )}
      {setup && editor && typeof editor === 'object' && (
        <FinanceV2Movement
          copy={copy}
          setup={setup}
          editor={editor}
          onClose={closeEditor}
          onSaved={onSaved}
          onRead={onRead}
          onExpired={onExpired}
        />
      )}
      {setup && (editor === 'account' || editor === 'category' || editor === 'employee') && (
        <FinanceV2SetupForm
          copy={copy}
          editor={editor}
          category={category}
          busy={busy}
          error={errorBanner}
          onClose={closeEditor}
          onSave={(values) =>
            void act(async () => {
              if (editor === 'category')
                await request(
                  category ? 'categories/' + encodeURIComponent(category.id) : 'categories',
                  values,
                );
              else
                await request(
                  editor === 'account' ? 'accounts' : 'employees',
                  values,
                  undefined,
                  financeUrl,
                );
              onSaved();
            })
          }
        />
      )}
      {setup && editor === 'opening' && (
        <FinanceV2Opening
          copy={copy}
          setup={setup}
          onClose={closeEditor}
          onStarted={() => {
            closeEditor();
            reload();
          }}
          onExpired={onExpired}
        />
      )}
      {setup && editor === 'manualRefund' && (
        <FinanceV2ManualRefund
          setup={setup}
          copy={copy}
          onClose={closeEditor}
          onSaved={onSaved}
          onExpired={onExpired}
        />
      )}
      {editor === 'reports' && (
        <FinanceV2Dialog title={text('reportsHistory')} copy={copy} onClose={closeEditor}>
          {errorBanner}
          {!reports.length && <Typography color="text.secondary">{text('noReports')}</Typography>}
          {reports.map((report) => (
            <div key={report.id} className="finance-v2__row">
              <Typography>
                {report.resource === 'refunds' ? text('refundsList') : text(report.resource)}
              </Typography>
              {reportReady(report.status) ? (
                <Button
                  component="a"
                  href={v2Url + 'reports/' + report.id + '.xlsx'}
                  download={report.filename ?? true}
                >
                  {text('reportReady')}
                </Button>
              ) : (
                <Typography
                  variant="body2"
                  color={reportPending(report.status) ? 'text.secondary' : 'error'}
                >
                  {text(
                    reportPending(report.status)
                      ? 'reportPending'
                      : report.error === 'FINANCE_REPORT_TOO_LARGE'
                        ? 'reportTooLarge'
                        : 'reportFailed',
                  )}
                </Typography>
              )}
            </div>
          ))}
        </FinanceV2Dialog>
      )}
      {detail && setup && (
        <FinanceV2Detail
          entry={detail}
          copy={copy}
          setup={setup}
          onOpenOrder={openOrder}
          onClose={() => setDetail(undefined)}
          onSaved={() => {
            setDetail(undefined);
            reload();
            setSaved(true);
          }}
          onRead={onRead}
          onExpired={onExpired}
        />
      )}
    </main>
  );
}

function FinanceV2Overview({
  copy,
  summary,
  breakdown,
  setup,
  filter,
  drill,
}: {
  copy: Copy;
  summary: FinanceV2Summary[];
  breakdown: Breakdown[];
  setup: Setup;
  filter: FilterInputs;
  drill: (tab: FinanceTab, filter: Partial<FilterInputs>, view?: SettlementView) => void;
}) {
  const { text, legacy } = copy;
  const ledgers = setup.accounts.filter(
    (account) =>
      (!filter.currency || filter.currency === account.currency) &&
      (!filter.ledgerId || account.id === filter.ledgerId),
  );
  return (
    <div className="finance-v2__overview">
      <Typography variant="body2" color="text.secondary">
        {text('overviewHint')}
      </Typography>
      {summary.map((total) => {
        const currency = total.currency;
        const detail = breakdown.find((item) => item.currency === currency);
        const daily = detail?.daily.slice(0, 30).reverse() ?? [];
        const expenses = (detail?.categories ?? []).filter(
          (item) => BigInt(item.expensesMinor) !== 0n,
        );
        const maxCash = Math.max(1, ...daily.map((item) => Math.abs(Number(item.netMinor))));
        const openEntries = (kind: string) =>
          drill('entries', { currency, kind, ledgerId: filter.ledgerId });
        const headline: { name: string; value: string; click?: () => void; emphasis?: boolean }[] =
          [
            { name: text('balance'), value: total.availableBalanceMinor, emphasis: true },
            {
              name: text('pendingPaymob'),
              value: total.pendingPaymobMinor,
              click: () => drill('settlements', { currency }, 'collections'),
            },
            {
              name: text('periodMovement'),
              value: total.periodMovementMinor,
              click: () => openEntries(''),
            },
            {
              name: text('netSales'),
              value: total.netSalesMinor,
              click: () => drill('sales', { currency }),
            },
            { name: text('operatingResult'), value: total.operatingResultMinor },
          ];
        const sales = [
          {
            name: legacy('wooSales'),
            value: total.wooNetSalesMinor,
            click: () => drill('sales', { currency, source: 'woo' }),
          },
          {
            name: legacy('manualSales'),
            value: total.manualNetSalesMinor,
            click: () => drill('sales', { currency, source: 'manual' }),
          },
          {
            name: legacy('refunds'),
            value: total.refundsMinor,
            click: () => drill('settlements', { currency }, 'refundsList'),
          },
          {
            name: text('settlementNet'),
            value: total.settledMinor,
            click: () => drill('settlements', { currency }, 'settlementsList'),
          },
        ];
        const operations = [
          { name: text('moneyIn'), value: total.cashInMinor },
          { name: text('moneyOut'), value: total.cashOutMinor },
          { name: legacy('income'), value: total.incomeMinor, click: () => openEntries('income') },
          {
            name: legacy('expenses'),
            value: total.expensesMinor,
            click: () => openEntries('expense'),
          },
          {
            name: legacy('payroll'),
            value: total.payrollMinor,
            click: () => drill('payroll', { currency }),
          },
          { name: legacy('fees'), value: total.feesMinor },
          {
            name: text('refundPayouts'),
            value: total.refundPayoutsMinor,
            click: () => openEntries('refund-payout'),
          },
          {
            name: text('ownerContribution'),
            value: total.ownerContributionsMinor,
            click: () => openEntries('owner-contribution'),
          },
          {
            name: text('ownerWithdrawal'),
            value: total.ownerWithdrawalsMinor,
            click: () => openEntries('owner-withdrawal'),
          },
          {
            name: legacy('adjustment'),
            value: total.adjustmentMinor,
            click: () => openEntries('adjustment'),
          },
        ];
        const list = (label: string, data: typeof sales | typeof operations) => (
          <Paper className="finance-v2__panel" variant="outlined">
            <Typography variant="subtitle1" component="h3">
              {label}
            </Typography>
            <dl className="finance-v2__values">
              {data.map((item) => (
                <div className="finance-v2__row" key={item.name}>
                  <dt>
                    {item.click ? (
                      <Button size="small" onClick={item.click}>
                        {item.name}
                      </Button>
                    ) : (
                      item.name
                    )}
                  </dt>
                  <dd>{money(item.value, currency)}</dd>
                </div>
              ))}
            </dl>
          </Paper>
        );
        return (
          <section key={currency} className="finance-v2__overview">
            <Typography variant="h6" component="h3">
              <bdi>{currency}</bdi>
            </Typography>
            <div className="finance-v2__metrics">
              {headline.map((item) => (
                <Paper
                  variant="outlined"
                  key={item.name}
                  className={
                    'finance-v2__metric' + (item.emphasis ? ' finance-v2__metric--primary' : '')
                  }
                >
                  {item.click ? (
                    <Button size="small" onClick={item.click}>
                      {item.name}
                    </Button>
                  ) : (
                    <Typography variant="body2" color="text.secondary">
                      {item.name}
                    </Typography>
                  )}
                  <Typography variant="h5">{money(item.value, currency)}</Typography>
                </Paper>
              ))}
            </div>
            <div className="finance-v2__split">
              {list(text('salesBreakdown'), sales)}
              {list(text('operatingBreakdown'), operations)}
            </div>
            {(daily.length > 0 || expenses.length > 0) && (
              <div className="finance-v2__split">
                <Paper className="finance-v2__panel" variant="outlined">
                  <Typography variant="subtitle1" component="h3">
                    {text('cashTrend')}
                  </Typography>
                  {daily.length ? (
                    <ol className="finance-v2__trend">
                      {daily.map((item) => (
                        <li key={item.date}>
                          <bdi>{item.date}</bdi>
                          <meter
                            min={0}
                            max={maxCash}
                            value={Math.abs(Number(item.netMinor))}
                            className={
                              BigInt(item.netMinor) < 0n ? 'finance-v2__trend-out' : undefined
                            }
                            aria-label={item.date + ' ' + text('periodMovement')}
                          />
                          {money(item.netMinor, currency, true)}
                        </li>
                      ))}
                    </ol>
                  ) : (
                    <Typography color="text.secondary">{legacy('empty')}</Typography>
                  )}
                </Paper>
                <Paper className="finance-v2__panel" variant="outlined">
                  <Typography variant="subtitle1" component="h3">
                    {text('expenseBreakdown')}
                  </Typography>
                  <FinanceV2Table
                    headers={[legacy('category'), legacy('amount')]}
                    rows={expenses.map((item) => ({
                      id: item.categoryId,
                      cells: [
                        <Button
                          size="small"
                          onClick={() =>
                            drill('entries', {
                              kind: 'expense',
                              currency,
                              ledgerId: filter.ledgerId,
                              categoryId: item.categoryId,
                            })
                          }
                        >
                          {item.name}
                        </Button>,
                        money(item.expensesMinor, currency),
                      ],
                    }))}
                    empty={legacy('empty')}
                  />
                </Paper>
              </div>
            )}
          </section>
        );
      })}
      <Typography variant="h6" component="h3">
        {text('movementBalance')}
      </Typography>
      <FinanceV2Table
        headers={[legacy('account'), legacy('type'), text('balance')]}
        rows={ledgers.map((account) => ({
          id: account.id,
          cells: [
            <Button
              size="small"
              onClick={() => drill('entries', { currency: account.currency, ledgerId: account.id })}
            >
              {account.name}
            </Button>,
            legacy(account.kind),
            money(account.balance, account.currency),
          ],
        }))}
        empty={legacy('empty')}
      />
    </div>
  );
}

function FinanceV2Settings({
  setup,
  copy,
  busy,
  onAccount,
  onEmployee,
  onCategory,
  onToggleCategory,
  onRouting,
  onOpening,
}: {
  setup: Setup;
  copy: Copy;
  busy: boolean;
  onAccount: () => void;
  onEmployee: () => void;
  onCategory: (category?: FinanceV2Category) => void;
  onToggleCategory: (category: FinanceV2Category) => void;
  onRouting: (routes: Routes[]) => void;
  onOpening: () => void;
}) {
  const { text, legacy } = copy;
  const currencies = [...new Set(setup.accounts.map((account) => account.currency))].sort();
  const [currencySelection, setCurrency] = useState('');
  const currency = currencySelection || currencies[0] || '';
  const [editedRoute, setRoute] = useState<Routes>();
  const storedRoute = setup.routing.routes.find((item) => item.currency === currency);
  const route =
    editedRoute?.currency === currency
      ? editedRoute
      : (storedRoute ?? {
          currency,
          companyAccountId: '',
          paymobPendingAccountId: '',
          paymobBankAccountId: '',
        });
  const accountList = setup.accounts.filter((account) => account.currency === currency);
  const routeFields = [
    ['companyAccountId', 'companyAccount'],
    ['paymobPendingAccountId', 'pendingAccount'],
    ['paymobBankAccountId', 'paymobBank'],
  ] as const;
  const routingDisabled = setup.routing.state === 'opening';
  const paymentMethods = route.paymentMethods ?? [];
  const invalidMethods =
    paymentMethods.some((item) => !item.method.trim() || !item.accountId) ||
    new Set(paymentMethods.map((item) => item.method.trim().toLowerCase())).size !==
      paymentMethods.length;
  const updatePaymentMethod = (index: number, value: Partial<(typeof paymentMethods)[number]>) => {
    setRoute({
      ...route,
      paymentMethods: paymentMethods.map((item, position) =>
        position === index ? { ...item, ...value } : item,
      ),
    });
  };
  return (
    <div className="finance-v2__overview">
      <Paper variant="outlined" className="finance-v2__panel">
        <div className="finance-v2__section-heading">
          <Typography variant="h6" component="h2">
            {text('accounts')}
          </Typography>
          <Button
            startIcon={<AddRounded />}
            variant="outlined"
            onClick={onAccount}
            disabled={busy || routingDisabled}
          >
            {legacy('newAccount')}
          </Button>
        </div>
        <FinanceV2Table
          headers={[legacy('account'), legacy('type'), legacy('currency')]}
          rows={setup.accounts.map((account) => ({
            id: account.id,
            cells: [account.name, legacy(account.kind), <bdi>{account.currency}</bdi>],
          }))}
          empty={legacy('empty')}
        />
      </Paper>
      <Paper
        variant="outlined"
        component="form"
        className="finance-v2__panel"
        onSubmit={(event) => {
          event.preventDefault();
          onRouting([
            ...setup.routing.routes.filter((item) => item.currency !== route.currency),
            {
              ...route,
              paymentMethods: paymentMethods.map((item) => ({
                ...item,
                method: item.method.trim(),
              })),
            },
          ]);
        }}
      >
        <Typography variant="h6" component="h2">
          {text('routing')}
        </Typography>
        <Typography variant="body2" color="text.secondary">
          {text('routingHelp')}
        </Typography>
        <div className="finance-v2__fields">
          <TextField
            select
            size="small"
            label={legacy('currency')}
            value={currency}
            onChange={(event) => setCurrency(event.target.value)}
            disabled={!currencies.length || routingDisabled}
          >
            {!currencies.length && <MenuItem value="">{legacy('empty')}</MenuItem>}
            {currencies.map((item) => (
              <MenuItem key={item} value={item}>
                {item}
              </MenuItem>
            ))}
          </TextField>
          {routeFields.map(([key, label]) => (
            <TextField
              key={key}
              select
              size="small"
              label={text(label)}
              value={route[key]}
              onChange={(event) => setRoute({ ...route, [key]: event.target.value })}
              required
              disabled={!accountList.length || routingDisabled}
            >
              <MenuItem value="">—</MenuItem>
              {accountList
                .filter(
                  (account) =>
                    key === 'companyAccountId' ||
                    account.kind === (key === 'paymobPendingAccountId' ? 'wallet' : 'bank'),
                )
                .map((account) => (
                  <MenuItem key={account.id} value={account.id}>
                    {account.name}
                  </MenuItem>
                ))}
            </TextField>
          ))}
        </div>
        <div className="finance-v2__form">
          <Typography variant="subtitle2">{text('paymentRoutes')}</Typography>
          <Typography variant="body2" color="text.secondary">
            {text('paymentRouteHelp')}
          </Typography>
          {paymentMethods.map((method, index) => (
            <div className="finance-v2__line finance-v2__line--routing" key={index}>
              <TextField
                size="small"
                required
                label={text('paymentMethodId')}
                value={method.method}
                disabled={routingDisabled}
                onChange={(event) => updatePaymentMethod(index, { method: event.target.value })}
                slotProps={{ htmlInput: { dir: 'ltr', maxLength: 100 } }}
              />
              <TextField
                size="small"
                select
                required
                label={legacy('account')}
                value={method.accountId}
                disabled={routingDisabled}
                onChange={(event) => updatePaymentMethod(index, { accountId: event.target.value })}
              >
                <MenuItem value="">?</MenuItem>
                {accountList
                  .filter((item) => item.id !== route.paymobPendingAccountId)
                  .map((item) => (
                    <MenuItem key={item.id} value={item.id}>
                      {item.name}
                    </MenuItem>
                  ))}
              </TextField>
              <Button
                size="small"
                disabled={routingDisabled}
                onClick={() =>
                  setRoute({
                    ...route,
                    paymentMethods: paymentMethods.filter((_, position) => index !== position),
                  })
                }
              >
                {text('removePaymentRule')}
              </Button>
            </div>
          ))}
          <Button
            size="small"
            startIcon={<AddRounded />}
            disabled={routingDisabled || !accountList.length}
            onClick={() =>
              setRoute({
                ...route,
                paymentMethods: [...paymentMethods, { method: '', accountId: '' }],
              })
            }
          >
            {text('addPaymentRule')}
          </Button>
        </div>
        <div className="finance-v2__actions">
          <Button
            variant="contained"
            type="submit"
            disabled={
              busy ||
              routingDisabled ||
              invalidMethods ||
              !route.companyAccountId ||
              !route.paymobPendingAccountId ||
              !route.paymobBankAccountId ||
              new Set(routeFields.map(([key]) => route[key])).size !== 3
            }
          >
            {text('saveRouting')}
          </Button>
        </div>
      </Paper>
      <Paper variant="outlined" className="finance-v2__panel">
        <div className="finance-v2__section-heading">
          <Typography variant="h6" component="h2">
            {text('opening')}
          </Typography>
          {setup.routing.state === 'active' ? (
            <Chip color="success" size="small" label={text('openingReady')} />
          ) : (
            <Button onClick={onOpening} variant="outlined" disabled={busy || routingDisabled}>
              {text('openingPreview')}
            </Button>
          )}
        </div>
        {setup.routing.cutoff && (
          <Typography color="text.secondary">
            <bdi>{setup.routing.cutoff.slice(0, 10)}</bdi>
          </Typography>
        )}
        {setup.routing.state !== 'active' && (
          <Typography variant="body2" color="text.secondary">
            {text('openingHint')}
          </Typography>
        )}
      </Paper>
      <div className="finance-v2__split">
        <Paper variant="outlined" className="finance-v2__panel">
          <div className="finance-v2__section-heading">
            <Typography variant="h6" component="h2">
              {text('categories')}
            </Typography>
            <Button startIcon={<AddRounded />} onClick={() => onCategory()} disabled={busy}>
              {text('newCategory')}
            </Button>
          </div>
          {setup.categories.length ? (
            setup.categories.map((category) => (
              <div key={category.id} className="finance-v2__row">
                <div>
                  <Typography>{category.name}</Typography>
                  <Typography variant="body2" color="text.secondary">
                    {category.kind === 'both' ? text('both') : legacy(category.kind)}
                    {' · '}
                    {text(category.active ? 'active' : 'inactive')}
                  </Typography>
                </div>
                <div className="finance-v2__actions">
                  <Button size="small" onClick={() => onCategory(category)} disabled={busy}>
                    {text('editCategory')}
                  </Button>
                  <Button size="small" onClick={() => onToggleCategory(category)} disabled={busy}>
                    {text(category.active ? 'archiveCategory' : 'activateCategory')}
                  </Button>
                </div>
              </div>
            ))
          ) : (
            <Typography color="text.secondary">{legacy('empty')}</Typography>
          )}
        </Paper>
        <Paper variant="outlined" className="finance-v2__panel">
          <div className="finance-v2__section-heading">
            <Typography variant="h6" component="h2">
              {text('employees')}
            </Typography>
            <Button startIcon={<AddRounded />} onClick={onEmployee} disabled={busy}>
              {legacy('newEmployee')}
            </Button>
          </div>
          {setup.employees.length ? (
            setup.employees.map((employee) => (
              <div key={employee.id} className="finance-v2__row">
                <Typography>{employee.name}</Typography>
                <bdi>{employee.externalRef}</bdi>
              </div>
            ))
          ) : (
            <Typography color="text.secondary">{legacy('empty')}</Typography>
          )}
        </Paper>
      </div>
    </div>
  );
}

function FinanceV2SetupForm({
  copy,
  editor,
  category,
  busy,
  error,
  onClose,
  onSave,
}: {
  copy: Copy;
  editor: 'account' | 'employee' | 'category';
  category: FinanceV2Category | undefined;
  busy: boolean;
  error: ReactNode;
  onClose: () => void;
  onSave: (body: object) => void;
}) {
  const { text, legacy } = copy;
  const [name, setName] = useState(category?.name ?? '');
  const [kind, setKind] = useState<string>(
    editor === 'account' ? 'cash' : (category?.kind ?? 'expense'),
  );
  const [currency, setCurrency] = useState('EGP');
  const [employeeRef, setEmployeeRef] = useState('');
  const dialogTitle =
    editor === 'account'
      ? legacy('newAccount')
      : editor === 'employee'
        ? legacy('newEmployee')
        : text(category ? 'editCategory' : 'newCategory');
  return (
    <FinanceV2Dialog
      copy={copy}
      title={dialogTitle}
      busy={busy}
      onClose={onClose}
      actions={
        <Button type="submit" form="finance-v2-setup-form" variant="contained" disabled={busy}>
          {legacy('save')}
        </Button>
      }
    >
      {error}
      <form
        className="finance-v2__form"
        id="finance-v2-setup-form"
        onSubmit={(event) => {
          event.preventDefault();
          const common = { name: name.trim() };
          onSave(
            editor === 'account'
              ? { ...common, kind, currency }
              : editor === 'employee'
                ? { ...common, externalRef: employeeRef.trim() }
                : category
                  ? common
                  : { ...common, kind },
          );
        }}
      >
        <TextField
          required
          label={legacy('name')}
          value={name}
          onChange={(event) => setName(event.target.value)}
          slotProps={{ htmlInput: { maxLength: editor === 'employee' ? 120 : 100 } }}
        />
        {editor === 'account' && (
          <>
            <TextField
              select
              required
              label={legacy('type')}
              value={kind}
              onChange={(event) => setKind(event.target.value)}
            >
              {(['cash', 'bank', 'wallet'] as const).map((item) => (
                <MenuItem key={item} value={item}>
                  {legacy(item)}
                </MenuItem>
              ))}
            </TextField>
            <TextField
              required
              label={legacy('currency')}
              value={currency}
              onChange={(event) =>
                setCurrency(
                  event.target.value
                    .toUpperCase()
                    .replace(/[^A-Z]/gu, '')
                    .slice(0, 3),
                )
              }
              slotProps={{ htmlInput: { pattern: '[A-Z]{3}', dir: 'ltr' } }}
            />
          </>
        )}
        {editor === 'employee' && (
          <TextField
            required
            label={legacy('employeeRef')}
            value={employeeRef}
            onChange={(event) => setEmployeeRef(event.target.value)}
            slotProps={{ htmlInput: { maxLength: 80 } }}
          />
        )}
        {editor === 'category' && !category && (
          <TextField
            select
            required
            label={text('categoryKind')}
            value={kind}
            onChange={(event) => setKind(event.target.value)}
          >
            <MenuItem value="expense">{legacy('expense')}</MenuItem>
            <MenuItem value="income">{legacy('income')}</MenuItem>
            <MenuItem value="both">{text('both')}</MenuItem>
          </TextField>
        )}
      </form>
    </FinanceV2Dialog>
  );
}

function FinanceV2OrderSearch({
  copy,
  eligible,
  onSelect,
  onExpired,
  searchFilter,
}: {
  copy: Copy;
  eligible: (sale: Sale) => boolean;
  onSelect: (sale: Sale) => void;
  onExpired: () => void;
  searchFilter?: object | undefined;
}) {
  const [search, setSearch] = useState('');
  const [choices, setChoices] = useState<Sale[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<unknown>();
  const suffix = query({ ...searchFilter, search: search.trim(), limit: 20 });
  useEffect(() => {
    if (!search.trim()) {
      setChoices([]);
      setError(undefined);
      setLoading(false);
      return;
    }
    const controller = new AbortController();
    setLoading(true);
    setError(undefined);
    setChoices([]);
    const timer = window.setTimeout(() => {
      void request<Page<Sale>>('sales?' + suffix, undefined, controller.signal)
        .then((page) => {
          if (!controller.signal.aborted) setChoices(page.items);
        })
        .catch((failure: unknown) => {
          if (controller.signal.aborted) return;
          if (isLocked(failure)) onExpired();
          else setError(failure);
        })
        .finally(() => {
          if (!controller.signal.aborted) setLoading(false);
        });
    }, 250);
    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [suffix, search]);
  const matches = choices.filter(eligible);
  return (
    <div className="finance-v2__form">
      <TextField
        size="small"
        label={copy.text('chooseOrder')}
        value={search}
        onChange={(event) => setSearch(event.target.value)}
      />
      {loading && <LinearProgress aria-label={copy.legacy('loading')} />}
      {Boolean(error) && <Alert severity="error">{errorMessage(copy, error)}</Alert>}
      {!error && !loading && search.trim() && !matches.length && (
        <Typography variant="body2" color="text.secondary">
          {copy.text('noOrderMatches')}
        </Typography>
      )}
      {matches.length > 0 && (
        <div className="finance-v2__choices">
          {matches.map((sale) => (
            <Button
              key={sale.id}
              variant="outlined"
              size="small"
              onClick={() => {
                onSelect(sale);
                setSearch('');
                setChoices([]);
              }}
            >
              <bdi>#{sale.orderNumber}</bdi> · {sourceLabel(copy, sale.source)} ·{' '}
              {money(sale.grossMinor, sale.currency)}
            </Button>
          ))}
        </div>
      )}
    </div>
  );
}

type EditLine = { id: string; label: string; kind: FinanceV2LineKind; amount: string };
const newLine = (kind: FinanceV2LineKind): EditLine => ({
  id: crypto.randomUUID(),
  label: '',
  kind,
  amount: '',
});

function FinanceV2Movement({
  copy,
  setup,
  editor,
  onClose,
  onSaved,
  onRead,
  onExpired,
}: {
  copy: Copy;
  setup: Setup;
  editor: Extract<Editor, object>;
  onClose: () => void;
  onSaved: () => void;
  onRead: () => void;
  onExpired: () => void;
}) {
  const { text, legacy } = copy;
  const initialRoute = setup.routing.routes.find(
    (route) => route.currency === (editor.allocation?.currency ?? editor.order?.currency),
  );
  const [kind, setKind] = useState(editor.kind);
  const [date, setDate] = useState(ymd());
  const [ledgerId, setLedger] = useState(
    editor.allocation
      ? (initialRoute?.paymobPendingAccountId ?? '')
      : (editor.order?.ledgerId ?? ''),
  );
  const [targetLedgerId, setTarget] = useState(
    editor.allocation ? (initialRoute?.paymobBankAccountId ?? '') : '',
  );
  const [amount, setAmount] = useState(
    editor.order ? decimalInput(editor.order.refundOutstandingMinor) : '',
  );
  const [categoryId, setCategory] = useState('');
  const [newCategoryName, setNewCategoryName] = useState('');
  const [addingCategory, setAddingCategory] = useState(false);
  const [addedCategories, setAddedCategories] = useState<FinanceV2Category[]>([]);
  const [reference, setReference] = useState('');
  const [notes, setNotes] = useState('');
  const [paymentMethod, setPaymentMethod] = useState('');
  const [employeeId, setEmployee] = useState('');
  const [period, setPeriod] = useState(ymd().slice(0, 7));
  const [order, setOrder] = useState(editor.order);
  const [refundId, setRefundId] = useState(editor.refundId);
  const [picked, setPicked] = useState<{ sale: Sale; value: string }[]>(
    editor.allocation
      ? [{ sale: editor.allocation, value: decimalInput(editor.allocation.pendingMinor) }]
      : [],
  );
  const [lines, setLines] = useState<EditLine[]>(() =>
    editor.kind === 'payroll' ? [newLine('earning')] : [],
  );
  const [attachment, setAttachment] = useState<File>();
  const [attachmentSaved, setAttachmentSaved] = useState(false);
  const [review, setReview] = useState<{ input: FinanceV2Draft; impact: Preview }>();
  const [created, setCreated] = useState<string>();
  const [overdraftReason, setOverdraft] = useState('');
  const [overdraftRequired, setOverdraftRequired] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>();
  const key = useRef(crypto.randomUUID());
  const isSettlement = kind === 'settlement';
  const isRefund = kind === 'refund-payout';
  const isPayroll = kind === 'payroll';
  const isAdjustment = kind === 'adjustment';
  const isReclassification = kind === 'paymob-reclassification';
  const multipleAccounts = kind === 'transfer' || isSettlement || isReclassification;
  const orderSearchNeeded = isRefund || isReclassification || isSettlement;
  const account = setup.accounts.find((item) => item.id === ledgerId);
  const clearing = new Set(setup.routing.routes.map((route) => route.paymobPendingAccountId));
  const accounts = setup.accounts.filter(
    (item) =>
      (!order || item.currency === order.currency) &&
      (isSettlement || isRefund || isReclassification || !clearing.has(item.id)),
  );
  const categories = [...setup.categories, ...addedCategories].filter(
    (item) => item.active && (item.kind === kind || item.kind === 'both'),
  );
  const requiresCategory = kind === 'income' || kind === 'expense';
  const activeRoute = setup.routing.routes.find((route) => route.currency === account?.currency);
  const lineKinds: FinanceV2LineKind[] = isPayroll
    ? ['earning', 'deduction']
    : isSettlement
      ? ['adjustment', 'fee', 'shipping', 'return']
      : ['adjustment'];
  const editableLines = isPayroll || isSettlement || isAdjustment;
  const caption = isRefund
    ? text('newRefund')
    : isSettlement
      ? legacy('newSettlement')
      : isPayroll
        ? legacy('newPayroll')
        : isReclassification
          ? text('newReclassification')
          : text('newMovement');
  const routeAccounts = (currency: string) =>
    setup.routing.routes.find((route) => route.currency === currency);
  const changeLedger = (id: string) => {
    setLedger(id);
    const currency = setup.accounts.find((item) => item.id === id)?.currency;
    const route = currency ? routeAccounts(currency) : undefined;
    if (isSettlement || isReclassification)
      setTarget(
        isSettlement ? (route?.paymobBankAccountId ?? '') : (route?.paymobPendingAccountId ?? ''),
      );
    else setTarget('');
    setPicked((current) => current.filter(({ sale }) => sale.currency === currency));
  };
  const selectOrder = (sale: Sale) => {
    if (isSettlement) {
      if (!ledgerId) {
        const route = routeAccounts(sale.currency);
        setLedger(route?.paymobPendingAccountId ?? '');
        setTarget(route?.paymobBankAccountId ?? '');
      }
      setPicked((current) => [...current, { sale, value: decimalInput(sale.pendingMinor) }]);
    } else {
      setOrder(sale);
      setRefundId(undefined);
      if (isRefund) {
        setLedger(sale.ledgerId ?? '');
        setAmount(decimalInput(sale.refundOutstandingMinor));
      } else {
        const route = routeAccounts(sale.currency);
        setLedger(route?.paymobBankAccountId ?? '');
        setTarget(route?.paymobPendingAccountId ?? '');
      }
    }
  };
  const run = async (operation: () => Promise<void>) => {
    if (busy) return;
    setBusy(true);
    setError(undefined);
    try {
      await operation();
      onRead();
    } catch (failure) {
      if (isLocked(failure)) onExpired();
      else {
        setError(failure);
        if (
          failure instanceof Error &&
          failure.message === 'FINANCE_NEGATIVE_BALANCE_CONFIRM_REQUIRED'
        )
          setOverdraftRequired(true);
      }
    } finally {
      setBusy(false);
    }
  };
  const submit = (event: FormEvent) => {
    event.preventDefault();
    void run(async () => {
      const body: FinanceV2Draft = {
        requestId: key.current,
        kind,
        date,
        ledgerId,
        ...(multipleAccounts ? { targetLedgerId } : {}),
        ...(!isPayroll && !isSettlement && (amount.trim() || !isAdjustment)
          ? { amountMinor: toMinor(amount) }
          : {}),
        ...(requiresCategory ? { categoryId } : {}),
        ...(reference.trim() ? { reference: reference.trim() } : {}),
        ...(notes.trim() ? { notes: notes.trim() } : {}),
        ...(paymentMethod.trim() ? { paymentMethod: paymentMethod.trim() } : {}),
        ...(order ? { orderId: order.id } : {}),
        ...(isRefund && refundId ? { refundId } : {}),
        ...(isSettlement
          ? {
              allocations: picked.map(({ sale, value }) => {
                const amountMinor = toMinor(value);
                if (BigInt(amountMinor) <= 0n || BigInt(amountMinor) > BigInt(sale.pendingMinor))
                  throw new Error('FINANCE_ALLOCATION_CONFLICT');
                return { orderId: sale.id, amountMinor };
              }),
            }
          : {}),
        ...(isPayroll ? { employeeId, period } : {}),
        ...(editableLines
          ? {
              lines: lines.map((line) => {
                const minor = toMinor(line.amount);
                const value = BigInt(minor);
                return {
                  amountMinor: line.kind === 'deduction' && value > 0n ? String(-value) : minor,
                  label: line.label.trim(),
                  kind: line.kind,
                };
              }),
            }
          : {}),
      };
      if (body.amountMinor && !isAdjustment && BigInt(body.amountMinor) <= 0n)
        throw new Error('FINANCE_AMOUNT_INVALID');
      setReview({ input: body, impact: await request<Preview>('entries/preview', body) });
    });
  };
  const save = (post: boolean) =>
    void run(async () => {
      if (!review) return;
      let id = created;
      if (!id) {
        const entry = await request<FinanceV2Entry>('entries', review.input);
        id = entry.id;
        setCreated(id);
      }
      if (attachment && !attachmentSaved) {
        await request('entries/' + id + '/attachment', attachment);
        setAttachmentSaved(true);
      }
      if (post)
        await request('entries/' + id, {
          action: 'post',
          ...(overdraftReason.trim() ? { overdraftReason: overdraftReason.trim() } : {}),
        });
      onSaved();
    });
  const sourceAccounts = accounts.filter((item) => {
    const route = routeAccounts(item.currency);
    return isSettlement
      ? route?.paymobPendingAccountId === item.id
      : isReclassification
        ? route?.paymobBankAccountId === item.id
        : true;
  });
  const title = review ? text('previewTitle') : caption;
  const cannotReview =
    !ledgerId ||
    (multipleAccounts && !targetLedgerId) ||
    (requiresCategory && !categoryId) ||
    (isSettlement && !picked.length) ||
    ((isReclassification || isRefund) && !order);
  const negative = Boolean(review?.impact.negativeBalance || overdraftRequired);
  return (
    <FinanceV2Dialog
      copy={copy}
      title={title}
      busy={busy}
      onClose={onClose}
      actions={
        review ? (
          <>
            {!created && (
              <Button
                disabled={busy}
                onClick={() => {
                  setReview(undefined);
                  setError(undefined);
                  setOverdraft('');
                  setOverdraftRequired(false);
                }}
              >
                {text('editMovement')}
              </Button>
            )}
            <Button variant="outlined" disabled={busy} onClick={() => save(false)}>
              {text('saveDraft')}
            </Button>
            <Button
              variant="contained"
              disabled={busy || (negative && !overdraftReason.trim())}
              onClick={() => save(true)}
            >
              {text('confirmPost')}
            </Button>
          </>
        ) : (
          <Button
            variant="contained"
            type="submit"
            form="finance-v2-movement-form"
            disabled={busy || cannotReview}
          >
            {text('preview')}
          </Button>
        )
      }
    >
      {Boolean(error) && <Alert severity="error">{errorMessage(copy, error)}</Alert>}
      {busy && <LinearProgress aria-label={legacy('loading')} />}
      {review ? (
        <>
          <FinanceV2Table
            headers={[legacy('account'), text('before'), text('change'), text('after')]}
            rows={review.impact.balances.map((item) => ({
              id: item.ledgerId,
              cells: [
                setup.accounts.find((current) => current.id === item.ledgerId)?.name ??
                  item.ledgerId,
                money(item.beforeMinor, account?.currency ?? ''),
                money(item.changeMinor, account?.currency ?? '', true),
                money(item.afterMinor, account?.currency ?? ''),
              ],
            }))}
            empty={legacy('empty')}
          />
          {negative && (
            <>
              <Alert severity="warning">{text('overdraftHint')}</Alert>
              <TextField
                label={text('overdraftReason')}
                value={overdraftReason}
                onChange={(event) => setOverdraft(event.target.value)}
                slotProps={{ htmlInput: { maxLength: 500 } }}
              />
            </>
          )}
        </>
      ) : (
        <form id="finance-v2-movement-form" className="finance-v2__form" onSubmit={submit}>
          {movementKinds.includes(editor.kind) && (
            <TextField
              select
              label={legacy('type')}
              value={kind}
              onChange={(event) => {
                setKind(event.target.value as FinanceV2DraftKind);
                setCategory('');
                setTarget('');
                setLines([]);
              }}
            >
              {movementKinds.map((item) => (
                <MenuItem key={item} value={item}>
                  {kindLabel(copy, item)}
                </MenuItem>
              ))}
            </TextField>
          )}
          {orderSearchNeeded && (
            <>
              {isSettlement && (
                <Typography variant="body2" color="text.secondary">
                  {text('collectionsHint')}
                </Typography>
              )}
              <FinanceV2OrderSearch
                copy={copy}
                onExpired={onExpired}
                onSelect={selectOrder}
                searchFilter={
                  isSettlement
                    ? { pendingOnly: true, ...(account ? { currency: account.currency } : {}) }
                    : undefined
                }
                eligible={(sale) =>
                  isSettlement
                    ? BigInt(sale.pendingMinor) > 0n &&
                      !picked.some((item) => item.sale.id === sale.id)
                    : isRefund
                      ? BigInt(sale.refundOutstandingMinor) > 0n
                      : sale.paymentRoute === 'paymob-bank'
                }
              />
              {order && (
                <Chip
                  className="finance-v2__order-chip"
                  onDelete={() => {
                    setOrder(undefined);
                    setRefundId(undefined);
                  }}
                  label={<bdi>#{order.orderNumber}</bdi>}
                />
              )}
            </>
          )}
          {picked.length > 0 && isSettlement && (
            <div className="finance-v2__form">
              {picked.map((item) => (
                <div key={item.sale.id} className="finance-v2__row">
                  <Chip
                    label={<bdi>#{item.sale.orderNumber}</bdi>}
                    onDelete={() =>
                      setPicked((current) => current.filter((row) => row.sale.id !== item.sale.id))
                    }
                  />
                  <TextField
                    size="small"
                    required
                    label={legacy('amount')}
                    value={item.value}
                    helperText={money(item.sale.pendingMinor, item.sale.currency)}
                    slotProps={{ htmlInput: { inputMode: 'decimal', dir: 'ltr' } }}
                    onChange={(event) =>
                      setPicked((current) =>
                        current.map((row) =>
                          row.sale.id === item.sale.id
                            ? { ...row, value: event.target.value }
                            : row,
                        ),
                      )
                    }
                  />
                </div>
              ))}
            </div>
          )}
          <div className="finance-v2__fields">
            <TextField
              size="small"
              type="date"
              required
              label={legacy('date')}
              value={date}
              onChange={(event) => setDate(event.target.value)}
              slotProps={{ inputLabel: { shrink: true } }}
            />
            <TextField
              size="small"
              select
              required
              label={
                isSettlement
                  ? text('clearingAccount')
                  : isRefund
                    ? text('payoutAccount')
                    : legacy('account')
              }
              value={sourceAccounts.some((item) => item.id === ledgerId) ? ledgerId : ''}
              onChange={(event) => changeLedger(event.target.value)}
            >
              <MenuItem value="">—</MenuItem>
              {sourceAccounts.map((item) => (
                <MenuItem key={item.id} value={item.id}>
                  {item.name} · {item.currency}
                </MenuItem>
              ))}
            </TextField>
            {multipleAccounts && (
              <TextField
                size="small"
                select
                required
                label={isSettlement ? text('settlementBank') : legacy('target')}
                value={targetLedgerId}
                disabled={isSettlement || isReclassification}
                onChange={(event) => setTarget(event.target.value)}
              >
                <MenuItem value="">—</MenuItem>
                {setup.accounts
                  .filter(
                    (item) =>
                      item.id !== ledgerId &&
                      item.currency === account?.currency &&
                      (isReclassification || !clearing.has(item.id)) &&
                      (isSettlement
                        ? item.id === activeRoute?.paymobBankAccountId
                        : !isReclassification || item.id === activeRoute?.paymobPendingAccountId),
                  )
                  .map((item) => (
                    <MenuItem key={item.id} value={item.id}>
                      {item.name}
                    </MenuItem>
                  ))}
              </TextField>
            )}
            {!isPayroll && !isSettlement && (
              <TextField
                size="small"
                required={!isAdjustment || lines.length === 0}
                label={isAdjustment ? text('lineAmount') : legacy('amount')}
                value={amount}
                helperText={isAdjustment ? text('signedHint') : account?.currency}
                slotProps={{ htmlInput: { inputMode: 'decimal', dir: 'ltr' } }}
                onChange={(event) => setAmount(event.target.value)}
              />
            )}
            {requiresCategory && (
              <TextField
                size="small"
                select
                required
                label={legacy('category')}
                value={categoryId}
                onChange={(event) => setCategory(event.target.value)}
              >
                <MenuItem value="">—</MenuItem>
                {categories.map((item) => (
                  <MenuItem key={item.id} value={item.id}>
                    {item.name}
                  </MenuItem>
                ))}
              </TextField>
            )}
            {isPayroll && (
              <>
                <TextField
                  size="small"
                  select
                  required
                  label={legacy('employee')}
                  value={employeeId}
                  onChange={(event) => setEmployee(event.target.value)}
                >
                  <MenuItem value="">—</MenuItem>
                  {setup.employees.map((person) => (
                    <MenuItem key={person.id} value={person.id}>
                      {person.name}
                    </MenuItem>
                  ))}
                </TextField>
                <TextField
                  size="small"
                  type="month"
                  required
                  label={legacy('period')}
                  value={period}
                  onChange={(event) => setPeriod(event.target.value)}
                  slotProps={{ inputLabel: { shrink: true } }}
                />
              </>
            )}
            <TextField
              size="small"
              label={legacy('reference')}
              required={isSettlement}
              value={reference}
              onChange={(event) => setReference(event.target.value)}
              slotProps={{ htmlInput: { maxLength: 140 } }}
            />
            <TextField
              size="small"
              label={legacy('paymentMethod')}
              value={paymentMethod}
              onChange={(event) => setPaymentMethod(event.target.value)}
              slotProps={{ htmlInput: { maxLength: 80 } }}
            />
          </div>
          {requiresCategory && (
            <div className="finance-v2__actions">
              {addingCategory && (
                <TextField
                  size="small"
                  label={legacy('name')}
                  value={newCategoryName}
                  onChange={(event) => setNewCategoryName(event.target.value)}
                  slotProps={{ htmlInput: { maxLength: 100 } }}
                />
              )}
              <Button
                type="button"
                disabled={busy || (addingCategory && !newCategoryName.trim())}
                onClick={() => {
                  if (!addingCategory) {
                    setAddingCategory(true);
                    return;
                  }
                  void run(async () => {
                    const category = await request<FinanceV2Category>('categories', {
                      kind,
                      name: newCategoryName.trim(),
                    });
                    setAddedCategories((current) => [...current, category]);
                    setCategory(category.id);
                    setAddingCategory(false);
                    setNewCategoryName('');
                  });
                }}
              >
                {text(addingCategory ? 'saveCategory' : 'newCategory')}
              </Button>
            </div>
          )}
          {editableLines && (
            <div className="finance-v2__form">
              {lines.map((line) => (
                <div className="finance-v2__line" key={line.id}>
                  <TextField
                    size="small"
                    label={text('lineLabel')}
                    required
                    value={line.label}
                    onChange={(event) =>
                      setLines((current) =>
                        current.map((item) =>
                          item.id === line.id ? { ...item, label: event.target.value } : item,
                        ),
                      )
                    }
                  />
                  <TextField
                    size="small"
                    select
                    label={text('lineKind')}
                    value={line.kind}
                    onChange={(event) =>
                      setLines((current) =>
                        current.map((item) =>
                          item.id === line.id
                            ? { ...item, kind: event.target.value as FinanceV2LineKind }
                            : item,
                        ),
                      )
                    }
                  >
                    {lineKinds.map((value) => (
                      <MenuItem key={value} value={value}>
                        {lineLabel(copy, value)}
                      </MenuItem>
                    ))}
                  </TextField>
                  <TextField
                    size="small"
                    label={isPayroll ? legacy('amount') : text('lineAmount')}
                    required
                    value={line.amount}
                    slotProps={{ htmlInput: { inputMode: 'decimal', dir: 'ltr' } }}
                    onChange={(event) =>
                      setLines((current) =>
                        current.map((item) =>
                          item.id === line.id ? { ...item, amount: event.target.value } : item,
                        ),
                      )
                    }
                  />
                  <Button
                    color="error"
                    size="small"
                    onClick={() =>
                      setLines((current) => current.filter((item) => item.id !== line.id))
                    }
                  >
                    {text('removeLine')}
                  </Button>
                </div>
              ))}
              {!isPayroll && (
                <Typography variant="caption" color="text.secondary">
                  {text('signedHint')}
                </Typography>
              )}
              <Button
                startIcon={<AddRounded />}
                onClick={() => setLines((current) => [...current, newLine(lineKinds[0]!)])}
              >
                {text('addLine')}
              </Button>
            </div>
          )}
          <TextField
            size="small"
            label={legacy('notes')}
            value={notes}
            multiline
            minRows={2}
            onChange={(event) => setNotes(event.target.value)}
            slotProps={{ htmlInput: { maxLength: 1000 } }}
          />
          <label className="finance-v2__file">
            <span>{legacy('attachment')}</span>
            <input
              type="file"
              accept="application/pdf,image/png,image/jpeg"
              onChange={(event) => setAttachment(event.target.files?.[0])}
            />
            <span>{legacy('attachmentHint')}</span>
          </label>
        </form>
      )}
    </FinanceV2Dialog>
  );
}

function FinanceV2Opening({
  copy,
  setup,
  onClose,
  onStarted,
  onExpired,
}: {
  copy: Copy;
  setup: Setup;
  onClose: () => void;
  onStarted: () => void;
  onExpired: () => void;
}) {
  const { text, legacy } = copy;
  const [preview, setPreview] = useState<OpeningPreview>();
  const [confirmed, setConfirmed] = useState(false);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState<unknown>();
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    setBusy(true);
    setError(undefined);
    void request<OpeningPreview>('opening/preview', {}, controller.signal)
      .then((result) => {
        if (!controller.signal.aborted) setPreview(result);
      })
      .catch((failure: unknown) => {
        if (controller.signal.aborted) return;
        if (isLocked(failure)) onExpired();
        else setError(failure);
      })
      .finally(() => {
        if (!controller.signal.aborted) setBusy(false);
      });
    return () => controller.abort();
  }, [revision]);
  const start = async () => {
    setBusy(true);
    setError(undefined);
    try {
      await request('opening/start', {});
      onStarted();
    } catch (failure) {
      if (isLocked(failure)) onExpired();
      else setError(failure);
    } finally {
      setBusy(false);
    }
  };
  const canStart = Boolean(
    preview && setup.routing.state === 'inactive' && !preview.unroutedOrders,
  );
  return (
    <FinanceV2Dialog
      copy={copy}
      title={text('openingPreview')}
      busy={busy}
      onClose={onClose}
      actions={
        <Button
          variant="contained"
          onClick={() => void start()}
          disabled={busy || !canStart || !confirmed}
        >
          {text('openingStart')}
        </Button>
      }
    >
      <Typography color="text.secondary">{text('openingHint')}</Typography>
      {Boolean(error) && (
        <Alert
          severity="error"
          action={
            <Button onClick={() => setRevision((value) => value + 1)}>{text('retry')}</Button>
          }
        >
          {errorMessage(copy, error)}
        </Alert>
      )}
      {busy && <LinearProgress aria-label={legacy('loading')} />}
      {preview && (
        <>
          <div className="finance-v2__row">
            <Typography>{text('openingRows')}</Typography>
            <bdi>{preview.eligibleOrders.toLocaleString('en-US')}</bdi>
          </div>
          {preview.unroutedOrders > 0 && (
            <Alert severity="warning">
              {text('unroutedOrders')} <bdi>{preview.unroutedOrders}</bdi>
            </Alert>
          )}
          <FinanceV2Table
            headers={[
              legacy('currency'),
              legacy('account'),
              legacy('amount'),
              legacy('refunds'),
              text('netSales'),
            ]}
            rows={preview.totals.map((row) => {
              const route = preview.routes.find((value) => value.currency === row.currency);
              const accountId =
                row.ledgerId ??
                (row.route === 'company' ? route?.companyAccountId : route?.paymobBankAccountId);
              const account = setup.accounts.find((item) => item.id === accountId);
              return {
                id: row.currency + '-' + row.route + '-' + (row.ledgerId ?? ''),
                cells: [
                  row.currency,
                  account?.name ?? '—',
                  money(row.grossMinor, row.currency),
                  money(row.refundMinor, row.currency),
                  money(row.netMinor, row.currency),
                ],
              };
            })}
            empty={legacy('empty')}
          />
          <label className="finance-v2__check">
            <input
              type="checkbox"
              checked={confirmed}
              disabled={!canStart || busy}
              onChange={(event) => setConfirmed(event.target.checked)}
            />
            {text('openingConfirm')}
          </label>
        </>
      )}
    </FinanceV2Dialog>
  );
}

function FinanceV2ManualRefund({
  copy,
  setup,
  onClose,
  onSaved,
  onExpired,
}: {
  copy: Copy;
  setup: Setup;
  onClose: () => void;
  onSaved: () => void;
  onExpired: () => void;
}) {
  const { text, legacy } = copy;
  const [sale, setSale] = useState<Sale>();
  const [date, setDate] = useState(ymd());
  const [amount, setAmount] = useState('');
  const [reason, setReason] = useState('');
  const [payNow, setPayNow] = useState(false);
  const [ledgerId, setLedgerId] = useState('');
  const [overdraftReason, setOverdraftReason] = useState('');
  const [requiresReason, setRequiresReason] = useState(false);
  const clearing = new Set(setup.routing.routes.map((route) => route.paymobPendingAccountId));
  const payoutAccounts = setup.accounts.filter(
    (account) => account.currency === sale?.currency && !clearing.has(account.id),
  );
  const payoutAccount = payoutAccounts.find((account) => account.id === ledgerId);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>();
  const id = useRef(crypto.randomUUID());
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!sale || busy || (payNow && !payoutAccount)) return;
    setBusy(true);
    setError(undefined);
    try {
      const amountMinor = toMinor(amount);
      if (BigInt(amountMinor) <= 0n) throw new Error('FINANCE_AMOUNT_INVALID');
      await request('refunds', {
        requestId: id.current,
        orderId: sale.id,
        date,
        amountMinor,
        reason: reason.trim(),
        ...(payNow && payoutAccount
          ? {
              payout: {
                ledgerId: payoutAccount.id,
                ...(overdraftReason.trim() ? { overdraftReason: overdraftReason.trim() } : {}),
              },
            }
          : {}),
      });
      onSaved();
    } catch (failure) {
      if (isLocked(failure)) onExpired();
      else {
        setError(failure);
        if (
          failure instanceof Error &&
          failure.message === 'FINANCE_NEGATIVE_BALANCE_CONFIRM_REQUIRED'
        ) {
          setRequiresReason(true);
        }
      }
    } finally {
      setBusy(false);
    }
  };
  return (
    <FinanceV2Dialog
      copy={copy}
      busy={busy}
      title={text('manualRefund')}
      onClose={onClose}
      actions={
        <Button
          type="submit"
          form="finance-v2-manual-refund"
          variant="contained"
          disabled={
            !sale ||
            busy ||
            (payNow && (!payoutAccount || (requiresReason && !overdraftReason.trim())))
          }
        >
          {legacy('save')}
        </Button>
      }
    >
      <Typography color="text.secondary">{text('manualRefundHint')}</Typography>
      {Boolean(error) && <Alert severity="error">{errorMessage(copy, error)}</Alert>}
      <FinanceV2OrderSearch
        copy={copy}
        onSelect={(order) => {
          setSale(order);
          setLedgerId(order.ledgerId && !clearing.has(order.ledgerId) ? order.ledgerId : '');
          setRequiresReason(false);
        }}
        onExpired={onExpired}
        searchFilter={{ source: 'manual' }}
        eligible={(order) =>
          order.source === 'manual' && BigInt(order.grossMinor) > BigInt(order.refundMinor)
        }
      />
      {sale && (
        <Chip
          className="finance-v2__order-chip"
          onDelete={() => setSale(undefined)}
          label={<bdi>#{sale.orderNumber}</bdi>}
        />
      )}
      <form
        className="finance-v2__form"
        id="finance-v2-manual-refund"
        onSubmit={(event) => void submit(event)}
      >
        <div className="finance-v2__fields">
          <TextField
            type="date"
            required
            label={legacy('date')}
            value={date}
            onChange={(event) => setDate(event.target.value)}
            slotProps={{ inputLabel: { shrink: true } }}
          />
          <TextField
            required
            label={legacy('amount')}
            value={amount}
            onChange={(event) => setAmount(event.target.value)}
            helperText={sale?.currency}
            slotProps={{ htmlInput: { inputMode: 'decimal', dir: 'ltr' } }}
          />
        </div>
        <TextField
          label={text('refundReason')}
          required
          value={reason}
          onChange={(event) => setReason(event.target.value)}
          slotProps={{ htmlInput: { maxLength: 500 } }}
        />
        <label className="finance-v2__check">
          <input
            type="checkbox"
            checked={payNow}
            onChange={(event) => setPayNow(event.target.checked)}
          />
          {text('payRefundNow')}
        </label>
        {payNow && (
          <TextField
            select
            required
            label={text('payoutAccount')}
            value={payoutAccount?.id ?? ''}
            onChange={(event) => {
              setLedgerId(event.target.value);
              setRequiresReason(false);
            }}
          >
            <MenuItem value="">—</MenuItem>
            {payoutAccounts.map((account) => (
              <MenuItem key={account.id} value={account.id}>
                {account.name}
              </MenuItem>
            ))}
          </TextField>
        )}
        {payNow && requiresReason && (
          <TextField
            required
            label={text('overdraftReason')}
            value={overdraftReason}
            onChange={(event) => setOverdraftReason(event.target.value)}
            slotProps={{ htmlInput: { maxLength: 500 } }}
          />
        )}
      </form>
    </FinanceV2Dialog>
  );
}

function FinanceV2Detail({
  copy,
  entry,
  setup,
  onClose,
  onSaved,
  onOpenOrder,
  onRead,
  onExpired,
}: {
  copy: Copy;
  entry: FinanceV2Entry;
  setup: Setup;
  onClose: () => void;
  onSaved: () => void;
  onOpenOrder: (id: string) => void;
  onRead: () => void;
  onExpired: () => void;
}) {
  const { text, legacy } = copy;
  const [reason, setReason] = useState('');
  const [date, setDate] = useState(ymd());
  const [overdraftReason, setOverdraft] = useState('');
  const [requiresOverdraft, setRequiresOverdraft] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>();
  const canReverse =
    entry.status === 'posted' &&
    !(['opening', 'sale', 'refund'] as FinanceV2Kind[]).includes(entry.kind) &&
    !entry.reversesId;
  const act = async (action: 'post' | 'discard' | 'reverse') => {
    setBusy(true);
    setError(undefined);
    try {
      await request('entries/' + encodeURIComponent(entry.id), {
        action,
        ...(action === 'reverse' ? { date, reason: reason.trim() } : {}),
        ...(overdraftReason.trim() ? { overdraftReason: overdraftReason.trim() } : {}),
      });
      onRead();
      onSaved();
    } catch (failure) {
      if (isLocked(failure)) onExpired();
      else {
        setError(failure);
        if (
          failure instanceof Error &&
          failure.message === 'FINANCE_NEGATIVE_BALANCE_CONFIRM_REQUIRED'
        )
          setRequiresOverdraft(true);
      }
    } finally {
      setBusy(false);
    }
  };
  const accountName = (id?: string) =>
    setup.accounts.find((account) => account.id === id)?.name ?? '—';
  const relevantEmployee = setup.employees.find((employee) => employee.id === entry.employeeId);
  const hasAttachment = entry.hasAttachment;
  return (
    <FinanceV2Dialog
      copy={copy}
      title={kindLabel(copy, entry.kind)}
      busy={busy}
      onClose={onClose}
      actions={
        <>
          {entry.status === 'draft' && (
            <>
              <Button color="error" disabled={busy} onClick={() => void act('discard')}>
                {legacy('discard')}
              </Button>
              <Button
                variant="contained"
                disabled={busy || (requiresOverdraft && !overdraftReason.trim())}
                onClick={() => void act('post')}
              >
                {legacy('post')}
              </Button>
            </>
          )}
          {canReverse && (
            <Button
              color="error"
              variant="outlined"
              onClick={() => void act('reverse')}
              disabled={
                busy || !date || !reason.trim() || (requiresOverdraft && !overdraftReason.trim())
              }
            >
              {legacy('reverse')}
            </Button>
          )}
        </>
      }
    >
      {Boolean(error) && <Alert severity="error">{errorMessage(copy, error)}</Alert>}
      <div className="finance-v2__row">
        {statusLabel(copy, entry.status)}
        <bdi>{entry.date}</bdi>
        {money(entry.amountMinor, entry.currency)}
      </div>
      <dl className="finance-v2__values">
        <div className="finance-v2__row">
          <dt>{legacy('account')}</dt>
          <dd>{accountName(entry.ledgerId)}</dd>
        </div>
        {entry.targetLedgerId && (
          <div className="finance-v2__row">
            <dt>{legacy('target')}</dt>
            <dd>{accountName(entry.targetLedgerId)}</dd>
          </div>
        )}
        {entry.categoryName && (
          <div className="finance-v2__row">
            <dt>{legacy('category')}</dt>
            <dd>{entry.categoryName}</dd>
          </div>
        )}
        {entry.reference && (
          <div className="finance-v2__row">
            <dt>{legacy('reference')}</dt>
            <dd>
              <bdi>{entry.reference}</bdi>
            </dd>
          </div>
        )}
        {entry.paymentMethod && (
          <div className="finance-v2__row">
            <dt>{legacy('paymentMethod')}</dt>
            <dd>{entry.paymentMethod}</dd>
          </div>
        )}
        {relevantEmployee && (
          <div className="finance-v2__row">
            <dt>{relevantEmployee.name}</dt>
            <dd>
              <bdi>{entry.period}</bdi>
            </dd>
          </div>
        )}
      </dl>
      {entry.notes && <Typography>{entry.notes}</Typography>}
      {entry.orderId && (
        <Button variant="outlined" onClick={() => onOpenOrder(entry.orderId!)}>
          {text('openOrder')}
        </Button>
      )}
      {entry.allocations?.map((item, index) => (
        <div className="finance-v2__row" key={item.orderId}>
          <Button onClick={() => onOpenOrder(item.orderId)}>
            {text('openOrder')} <bdi>{index + 1}</bdi>
          </Button>
          {money(item.amountMinor, entry.currency)}
        </div>
      ))}
      {entry.lines?.map((line, index) => (
        <div className="finance-v2__row" key={index}>
          <Typography>
            {line.label} · {lineLabel(copy, line.kind)}
          </Typography>
          {money(line.amountMinor, entry.currency, true)}
        </div>
      ))}
      {entry.legs.map((leg) => (
        <div className="finance-v2__row" key={leg.ledgerId}>
          <Typography>{accountName(leg.ledgerId)}</Typography>
          {money(leg.amountMinor, entry.currency, true)}
        </div>
      ))}
      {entry.reversalReason && (
        <Typography>
          {legacy('reason')} · {entry.reversalReason}
        </Typography>
      )}
      {entry.overdraftReason && (
        <Typography>
          {text('overdraftReason')} · {entry.overdraftReason}
        </Typography>
      )}
      {hasAttachment && (
        <Button
          component="a"
          download
          href={v2Url + 'entries/' + encodeURIComponent(entry.id) + '/attachment'}
        >
          {legacy('downloadAttachment')}
        </Button>
      )}
      {canReverse && (
        <div className="finance-v2__fields">
          <TextField
            type="date"
            label={legacy('date')}
            value={date}
            required
            onChange={(event) => setDate(event.target.value)}
            slotProps={{ inputLabel: { shrink: true } }}
          />
          <TextField
            label={legacy('reason')}
            required
            value={reason}
            onChange={(event) => setReason(event.target.value)}
            slotProps={{ htmlInput: { maxLength: 500 } }}
          />
        </div>
      )}
      {requiresOverdraft && (
        <TextField
          label={text('overdraftReason')}
          value={overdraftReason}
          onChange={(event) => setOverdraft(event.target.value)}
          slotProps={{ htmlInput: { maxLength: 500 } }}
        />
      )}
    </FinanceV2Dialog>
  );
}
