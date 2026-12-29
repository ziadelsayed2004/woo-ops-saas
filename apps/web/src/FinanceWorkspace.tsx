import './FinanceWorkspace.css';
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import {
  Alert,
  Box,
  Button,
  ButtonBase,
  Chip,
  CircularProgress,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  MenuItem,
  Paper,
  Tab,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableRow,
  Tabs,
  TextField,
  Typography,
} from '@mui/material';
import AccountBalanceWalletOutlined from '@mui/icons-material/AccountBalanceWalletOutlined';
import Add from '@mui/icons-material/Add';
import ArrowDownward from '@mui/icons-material/ArrowDownward';
import ArrowUpward from '@mui/icons-material/ArrowUpward';
import ChevronRight from '@mui/icons-material/ChevronRight';
import CreditCardOutlined from '@mui/icons-material/CreditCardOutlined';
import ExpandMore from '@mui/icons-material/ExpandMore';
import LockOutlined from '@mui/icons-material/LockOutlined';
import ReceiptLongOutlined from '@mui/icons-material/ReceiptLongOutlined';
import SwapHoriz from '@mui/icons-material/SwapHoriz';
import {
  FINANCE_KINDS,
  type FinanceAccount,
  type FinanceContribution,
  type FinanceContributionMetric,
  type FinanceEmployee,
  type FinanceEntry,
  type FinanceKind,
  type FinanceLine,
  type FinanceOrder,
  type FinanceOrderMetric,
  type FinanceSalesBalance,
  type FinanceSummary,
} from '@woo-ops/domain';
import { getFinanceAccessCopy, translate, type AppLocale } from './i18n';
import { manualStatusLabel } from './manualOrderStatus';
import { FinancePin, FinancePlansDialog } from './FinanceAccess';
import { getFinancePreview } from './financePreview';

type Key = keyof (typeof import('./locales/en.json'))['finance'];
type Label = (key: Key) => string;
type TabId = 'overview' | 'entries' | 'orders' | 'settlements' | 'payroll';
type Editor = 'account' | 'employee' | 'entry';
type CollectibleOrder = FinanceOrder & { outstanding: string };
type Page<T> = { rows: T[]; nextCursor: string | null };
type SalesBalances = { balances: FinanceSalesBalance[] };
const emptyPage = { rows: [], nextCursor: null };
const blankFilters = { from: '', to: '', currency: '', source: '', ledgerId: '', category: '' };
const primaryMetrics = ['income', 'expenses', 'outstanding', 'collected'] as const;
const breakdownMetrics = [
  'wooSales',
  'manualSales',
  'refunds',
  'fees',
  'variance',
  'payroll',
] as const;
type SummaryMetric = (typeof primaryMetrics)[number] | (typeof breakdownMetrics)[number];
const groupedAmount = new Intl.NumberFormat('en-US');
type ContributionReport = {
  metric: FinanceContributionMetric;
  currency: string;
  amount: string;
  ledgerId: string;
  from: string;
  to: string;
  category?: string;
};
type CategoryTotal = {
  category: string;
  currency: string;
  kind: 'income' | 'expense';
  amount: string;
};
const csrf = () => document.cookie.match(/(?:^|;\s*)woo_ops_csrf=([^;]+)/u)?.[1] ?? '';
const dateNow = () => new Date().toISOString().slice(0, 10);
const parseMinor = (value: string, maxWholeDigits = 11) => {
  const match = /^(\d{1,17})(?:\.(\d{1,2}))?$/u.exec(value.trim());
  if (!match || match[1]!.length > maxWholeDigits) return null;
  return String(BigInt(match[1]!) * 100n + BigInt((match[2] ?? '').padEnd(2, '0')));
};
const toMinor = (value: string) => {
  const result = parseMinor(value);
  if (result === null) throw new Error('FINANCE_AMOUNT_INVALID');
  return result;
};
const decimal = (amount: string, grouped = false) => {
  const minor = BigInt(amount);
  const abs = minor < 0n ? -minor : minor;
  const whole = grouped ? groupedAmount.format(abs / 100n) : String(abs / 100n);
  return (minor < 0n ? '-' : '') + whole + '.' + String(abs % 100n).padStart(2, '0');
};
const money = (amount: string, currency: string) => (
  <bdi dir="ltr" className="finance-amount">
    {decimal(amount, true)} {currency}
  </bdi>
);
const isCollectibleOrder = (order: FinanceOrder): order is CollectibleOrder =>
  order.outstanding !== null && BigInt(order.outstanding) > 0n;

async function api(path: string, body?: object, signal?: AbortSignal): Promise<Response> {
  const response = await fetch('/api/v1/finance/' + path, {
    credentials: 'same-origin',
    ...(signal ? { signal } : {}),
    ...(body
      ? {
          method: 'POST',
          headers: {
            'Content-Type': body instanceof File ? body.type : 'application/json',
            'x-csrf-token': csrf(),
          },
          body: body instanceof File ? body : JSON.stringify(body),
        }
      : {}),
  });
  if (!response.ok) {
    const failure = (await response.json().catch(() => null)) as {
      error?: { code?: string };
    } | null;
    throw new Error(failure?.error?.code ?? 'FINANCE_UNAVAILABLE');
  }
  return response;
}
const needsUnlock = (failure: unknown) =>
  failure instanceof Error &&
  ['FINANCE_LOCKED', 'FINANCE_PERMISSION_DENIED', 'AUTH_UNAUTHENTICATED'].includes(failure.message);
const errorKey = (error: unknown): Key => {
  switch (error instanceof Error ? error.message : '') {
    case 'FINANCE_PIN_INVALID':
      return 'invalidPin';
    case 'FINANCE_PIN_THROTTLED':
      return 'throttled';
    case 'FINANCE_PIN_NOT_CONFIGURED':
      return 'configuration';
    case 'FINANCE_AMOUNT_INVALID':
      return 'invalidAmount';
    case 'FINANCE_ALLOCATION_CONFLICT':
      return 'allocationConflict';
    case 'FINANCE_GATEWAY_LIMIT':
      return 'gatewayLimit';
    case 'FINANCE_CONFLICT':
      return 'conflict';
    case 'FINANCE_REPORT_LIMIT':
      return 'reportLimit';
    case 'FINANCE_DATE_INVALID':
      return 'invalidDate';
    case 'FINANCE_TRANSFER_INVALID':
      return 'invalidTransfer';
    case 'FINANCE_SETTLEMENT_INVALID':
      return 'invalidSettlement';
    case 'FINANCE_PAYROLL_INVALID':
      return 'invalidPayroll';
    case 'FINANCE_INPUT_INVALID':
      return 'invalidInput';
    case 'FINANCE_ATTACHMENT_INVALID':
    case 'REQUEST_BODY_TOO_LARGE':
      return 'attachmentInvalid';
    case 'FINANCE_ATTACHMENT_LIMIT':
      return 'attachmentLimit';
    default:
      return 'error';
  }
};

export function FinanceWorkspace({
  locale,
  onOpenOrder,
}: {
  locale: AppLocale;
  onOpenOrder: (id: string) => Promise<void>;
}) {
  const t: Label = (key) => translate(locale, ('finance.' + key) as `finance.${Key}`);
  const [locked, setLocked] = useState(true);
  const [accessChecking, setAccessChecking] = useState(true);
  const [trial, setTrial] = useState(
    () => new URLSearchParams(window.location.search).get('preview') === '1',
  );
  const [plansOpen, setPlansOpen] = useState(false);
  const preview = locked && trial && !accessChecking;
  const accessCopy = getFinanceAccessCopy(locale);
  const [configured, setConfigured] = useState(true);
  const [pin, setPin] = useState('');
  const [tab, setTab] = useState<TabId>('overview');
  const [orderMetric, setOrderMetric] = useState<FinanceOrderMetric | null>(null);
  const [filter, setFilter] = useState(blankFilters);
  const [applied, setApplied] = useState(blankFilters);
  const [revision, refresh] = useState(0);
  const [busy, setBusy] = useState(false);
  const [liveLoading, setLoading] = useState(false);
  const [liveSetupLoading, setSetupLoading] = useState(true);
  const [error, setError] = useState<Key | null>(null);
  const [liveAccounts, setAccounts] = useState<FinanceAccount[]>([]);
  const [liveSalesBalances, setSalesBalances] = useState<FinanceSalesBalance[] | null>(null);
  const [balancesUnavailable, setBalancesUnavailable] = useState(false);
  const [balanceRetry, retryBalances] = useState(0);
  const [gatewayCurrency, setGatewayCurrency] = useState<string | null>(null);
  const [liveEmployees, setEmployees] = useState<FinanceEmployee[]>([]);
  const [liveSummary, setSummary] = useState<FinanceSummary[]>([]);
  const [liveCategories, setCategories] = useState<CategoryTotal[]>([]);
  const [categoriesOpen, setCategoriesOpen] = useState(false);
  const [categoriesLoading, setCategoriesLoading] = useState(false);
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [liveEntries, setEntries] = useState<Page<FinanceEntry>>(emptyPage);
  const [liveOrders, setOrders] = useState<Page<FinanceOrder>>(emptyPage);
  const [selection, setSelection] = useState<CollectibleOrder[]>([]);
  const [editor, setEditor] = useState<Editor | null>(null);
  const [draftKind, setDraftKind] = useState<FinanceKind>('income');
  const [detail, setDetail] = useState<FinanceEntry | null>(null);
  const [contribution, setContribution] = useState<ContributionReport | null>(null);
  const [reason, setReason] = useState('');
  const idle = useRef<number | undefined>(undefined);
  const idleMs = useRef(15 * 60_000);
  const gatewayRequest = useRef<AbortController | null>(null);
  const sample = preview ? getFinancePreview(accessCopy.sample) : null;
  const loading = !preview && liveLoading;
  const setupLoading = !preview && liveSetupLoading;
  const accounts = sample?.accounts ?? liveAccounts;
  const employees = sample?.employees ?? liveEmployees;
  const salesBalances = sample?.balances ?? liveSalesBalances;
  const summary = sample?.summary ?? liveSummary;
  const categories = sample?.categories ?? liveCategories;
  const entries = sample
    ? {
        rows: sample.entries.filter((entry) =>
          tab === 'payroll' || tab === 'settlements'
            ? entry.kind === (tab === 'payroll' ? 'payroll' : 'settlement')
            : true,
        ),
        nextCursor: null,
      }
    : liveEntries;
  const orders = sample
    ? {
        rows: sample.orders.filter(
          (order) =>
            (!applied.source || order.source === applied.source) &&
            (orderMetric !== 'refunds' || BigInt(order.refund) > 0n) &&
            (orderMetric !== 'outstanding' || isCollectibleOrder(order)),
        ),
        nextCursor: null,
      }
    : liveOrders;

  const exitPreview = () => {
    const url = new URL(window.location.href);
    if (url.searchParams.has('preview')) {
      url.searchParams.delete('preview');
      window.history.replaceState(window.history.state, '', url);
    }
    setTrial(false);
    setPlansOpen(false);
    setTab('overview');
    setOrderMetric(null);
    setFilter(blankFilters);
    setApplied(blankFilters);
    setSelection([]);
    setDetailsOpen(false);
    setCategoriesOpen(false);
  };
  const hasFinanceAccess = () => {
    if (!preview) return true;
    setPlansOpen(true);
    return false;
  };
  const lockScreen = () => {
    window.clearTimeout(idle.current);
    setLocked(true);
    setPin('');
    setAccounts([]);
    setSalesBalances(null);
    setBalancesUnavailable(false);
    setGatewayCurrency(null);
    gatewayRequest.current?.abort();
    setSetupLoading(true);
    setEmployees([]);
    setEntries(emptyPage);
    setOrders(emptyPage);
    setSummary([]);
    setCategories([]);
    setCategoriesOpen(false);
    setDetailsOpen(false);
    setSelection([]);
    setEditor(null);
    setDetail(null);
    setContribution(null);
    setReason('');
    setError(null);
  };
  const touch = () => {
    window.clearTimeout(idle.current);
    idle.current = window.setTimeout(lockScreen, idleMs.current);
  };
  const failed = (failure: unknown) => {
    if (needsUnlock(failure)) lockScreen();
    else setError(errorKey(failure));
  };
  useEffect(() => {
    const controller = new AbortController();
    void api('status', undefined, controller.signal)
      .then(async (response) => {
        const status = (await response.json()) as {
          unlocked: boolean;
          configured: boolean;
          idleMs: number;
        };
        if (controller.signal.aborted) return;
        setConfigured(status.configured);
        idleMs.current = status.idleMs;
        setLocked(!status.unlocked);
        if (status.unlocked) {
          if (trial) exitPreview();
          touch();
        }
      })
      .catch((failure: unknown) => {
        if (!controller.signal.aborted) failed(failure);
      })
      .finally(() => {
        if (!controller.signal.aborted) setAccessChecking(false);
      });
    return () => {
      controller.abort();
      gatewayRequest.current?.abort();
      window.clearTimeout(idle.current);
    };
  }, []);
  const params = (cursor?: string) => {
    const { from, to, currency, source, ledgerId, category } = applied;
    const query = new URLSearchParams();
    const fields = {
      from,
      to,
      currency,
      source: tab === 'orders' || tab === 'overview' ? source : '',
      ledgerId: tab !== 'orders' ? ledgerId : '',
      category: tab === 'entries' ? category : '',
    };
    for (const [key, value] of Object.entries(fields)) if (value) query.set(key, value);
    if (tab === 'orders' && orderMetric) query.set('orderMetric', orderMetric);
    if (tab === 'settlements') query.set('kind', 'settlement');
    if (tab === 'payroll') query.set('kind', 'payroll');
    if (cursor) query.set('cursor', cursor);
    return query;
  };
  useEffect(() => {
    if (locked) return;
    const controller = new AbortController();
    const { signal } = controller;
    void api('setup', undefined, signal)
      .then(
        (response) =>
          response.json() as Promise<{ accounts: FinanceAccount[]; employees: FinanceEmployee[] }>,
      )
      .then((setup) => {
        if (signal.aborted) return;
        setAccounts(setup.accounts);
        setEmployees(setup.employees);
        touch();
      })
      .catch((failure: unknown) => {
        if (!signal.aborted) failed(failure);
      })
      .finally(() => {
        if (!signal.aborted) setSetupLoading(false);
      });
    return () => controller.abort();
  }, [locked, revision]);

  useEffect(() => {
    if (locked) return;
    const controller = new AbortController();
    const { signal } = controller;
    setBalancesUnavailable(false);
    void api('balances', undefined, signal)
      .then((response) => response.json() as Promise<SalesBalances>)
      .then(({ balances: result }) => {
        if (signal.aborted) return;
        setSalesBalances(result);
        touch();
      })
      .catch((failure: unknown) => {
        if (signal.aborted) return;
        if (needsUnlock(failure)) lockScreen();
        else setBalancesUnavailable(true);
      });
    return () => controller.abort();
  }, [locked, revision, balanceRetry]);

  useEffect(() => {
    if (locked) return;
    const controller = new AbortController();
    const { signal } = controller;
    const resource = tab === 'orders' ? 'orders' : tab === 'overview' ? 'summary' : 'entries';
    setLoading(true);
    setError(null);
    setEntries(emptyPage);
    setOrders(emptyPage);
    if (tab === 'overview') setSummary([]);
    void api(resource + '?' + params(), undefined, signal)
      .then((response) => response.json())
      .then((result: unknown) => {
        if (signal.aborted) return;
        if (tab === 'orders') setOrders(result as Page<FinanceOrder>);
        else if (tab === 'overview') setSummary(result as FinanceSummary[]);
        else setEntries(result as Page<FinanceEntry>);
        touch();
      })
      .catch((failure: unknown) => {
        if (!signal.aborted) failed(failure);
      })
      .finally(() => {
        if (!signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [locked, tab, applied, orderMetric, revision]);

  useEffect(() => {
    if (locked || tab !== 'overview' || !categoriesOpen) return;
    const controller = new AbortController();
    const { signal } = controller;
    setCategoriesLoading(true);
    setCategories([]);
    void api('categories?' + params(), undefined, signal)
      .then((response) => response.json() as Promise<CategoryTotal[]>)
      .then((result) => {
        if (signal.aborted) return;
        setCategories(result);
        touch();
      })
      .catch((failure: unknown) => {
        if (!signal.aborted) failed(failure);
      })
      .finally(() => {
        if (!signal.aborted) setCategoriesLoading(false);
      });
    return () => controller.abort();
  }, [locked, tab, applied, revision, categoriesOpen]);
  const run = async (operation: () => Promise<void>) => {
    if (busy || !hasFinanceAccess()) return;
    setBusy(true);
    setError(null);
    try {
      await operation();
    } catch (failure) {
      failed(failure);
    } finally {
      setBusy(false);
    }
  };
  const unlock = (event: FormEvent) => {
    event.preventDefault();
    if (accessChecking || !configured || !/^\d{6}$/u.test(pin)) return;
    void run(async () => {
      await api('unlock', { pin });
      setPin('');
      setLocked(false);
      touch();
    });
  };
  const loadMore = () =>
    void run(async () => {
      if (tab === 'orders' && orders.nextCursor) {
        const next = (await (
          await api('orders?' + params(orders.nextCursor))
        ).json()) as Page<FinanceOrder>;
        setOrders({ rows: [...orders.rows, ...next.rows], nextCursor: next.nextCursor });
      } else if (entries.nextCursor) {
        const next = (await (
          await api('entries?' + params(entries.nextCursor))
        ).json()) as Page<FinanceEntry>;
        setEntries({ rows: [...entries.rows, ...next.rows], nextCursor: next.nextCursor });
      }
      touch();
    });
  const download = () =>
    void run(async () => {
      const response = await api((tab === 'orders' ? 'orders.xlsx?' : 'report.xlsx?') + params());
      const href = URL.createObjectURL(await response.blob());
      const anchor = document.createElement('a');
      anchor.href = href;
      anchor.download = tab === 'orders' ? 'finance-orders.xlsx' : 'finance-entries.xlsx';
      anchor.click();
      window.setTimeout(() => URL.revokeObjectURL(href), 1000);
      touch();
    });
  const title = (
    <Typography variant="h4" component="h1">
      {t('title')}
    </Typography>
  );
  const plansDialog = (
    <FinancePlansDialog locale={locale} open={plansOpen} onClose={() => setPlansOpen(false)} />
  );
  if (locked && !preview) {
    return (
      <>
        <FinancePin
          locale={locale}
          pin={pin}
          invalid={error === 'invalidPin'}
          checking={accessChecking}
          busy={busy}
          configured={configured}
          error={error ? t(error) : undefined}
          onPinChange={(next) => {
            setPin(next);
            if (error === 'invalidPin') setError(null);
          }}
          onUnlock={unlock}
          onPlans={() => setPlansOpen(true)}
          onTrial={() => {
            setPin('');
            setError(null);
            setTrial(true);
          }}
        />
        {plansDialog}
      </>
    );
  }

  const accountName = (id: string) => accounts.find((account) => account.id === id)?.name ?? id;
  const employeeName = (id: string) => employees.find((employee) => employee.id === id)?.name ?? id;
  const openEditor = (next: Editor, kind: FinanceKind = 'income') => {
    if (!hasFinanceAccess()) return;
    setError(null);
    setDraftKind(kind);
    setEditor(next);
  };
  const saveGateway = (currency: string, amount: string) =>
    void run(async () => {
      const controller = new AbortController();
      gatewayRequest.current = controller;
      try {
        const response = await api('payment-gateway', { currency, amount }, controller.signal);
        const result = (await response.json()) as SalesBalances;
        if (controller.signal.aborted) return;
        setSalesBalances(result.balances);
        setGatewayCurrency(null);
        touch();
      } catch (failure) {
        if (controller.signal.aborted) return;
        if (errorKey(failure) === 'gatewayLimit') retryBalances((value) => value + 1);
        throw failure;
      } finally {
        gatewayRequest.current = null;
      }
    });
  const transition = (id: string, action: 'post' | 'discard' | 'reverse') =>
    void run(async () => {
      await api('entries/' + encodeURIComponent(id), {
        action,
        ...(action === 'reverse' ? { reason: reason.trim() } : {}),
      });
      setDetail(null);
      setReason('');
      refresh((value) => value + 1);
    });
  const inspectContributions = (
    metric: FinanceContributionMetric,
    currency: string,
    amount: string,
    ledgerId = applied.ledgerId,
    category?: string,
  ) => {
    if (!hasFinanceAccess()) return;
    setError(null);
    setContribution({
      metric,
      currency,
      amount,
      ledgerId,
      from: metric === 'balance' ? '' : applied.from,
      to: metric === 'balance' ? '' : applied.to,
      ...(category === undefined ? {} : { category }),
    });
  };
  const openMetric = (key: SummaryMetric, total: FinanceSummary) => {
    if (key === 'wooSales' || key === 'manualSales' || key === 'refunds' || key === 'outstanding') {
      const next = {
        ...applied,
        currency: total.currency,
        source: key === 'wooSales' ? 'woo' : key === 'manualSales' ? 'manual' : applied.source,
      };
      setApplied(next);
      setFilter(next);
      setOrderMetric(key === 'refunds' || key === 'outstanding' ? key : 'sales');
      setTab('orders');
    } else {
      inspectContributions(key, total.currency, total[key]);
    }
  };
  const displayedAccounts = accounts.filter(
    (account) =>
      (!applied.ledgerId || account.id === applied.ledgerId) &&
      (!applied.currency || account.currency === applied.currency),
  );
  const accountBalances = new Map<string, bigint>();
  for (const account of displayedAccounts) {
    const currencyBalance = accountBalances.get(account.currency) ?? 0n;
    accountBalances.set(account.currency, currencyBalance + BigInt(account.balance));
  }
  if (tab === 'overview' && !loading && !applied.ledgerId) {
    for (const total of summary) {
      if (
        (!applied.currency || total.currency === applied.currency) &&
        !accountBalances.has(total.currency)
      )
        accountBalances.set(total.currency, BigInt(total.balance));
    }
  }
  const editingGateway = salesBalances?.find((row) => row.currency === gatewayCurrency);
  const hasTransferAccounts =
    new Set(accounts.map((account) => account.currency)).size < accounts.length;
  const renderMetrics = (keys: readonly SummaryMetric[], total: FinanceSummary) => (
    <Box className="finance-metrics">
      {keys.map((key) => (
        <ButtonBase
          className="finance-metric"
          key={key}
          aria-label={t(key)}
          aria-describedby={'finance-metric-' + key + '-' + total.currency}
          onClick={() => openMetric(key, total)}
        >
          <span className="finance-metric__label">{t(key)}</span>
          <strong id={'finance-metric-' + key + '-' + total.currency}>
            {money(total[key], total.currency)}
          </strong>
        </ButtonBase>
      ))}
    </Box>
  );
  return (
    <Box
      className={preview ? 'finance-workspace finance-workspace--preview' : 'finance-workspace'}
      data-testid="finance-workspace"
    >
      <Box className="finance-toolbar finance-heading">
        {title}
        <Button
          variant="outlined"
          startIcon={<LockOutlined />}
          disabled={busy}
          onClick={() => {
            if (preview) exitPreview();
            else {
              void run(async () => {
                await api('lock', {});
                lockScreen();
              });
            }
          }}
        >
          {preview ? accessCopy.backToPin : t('lock')}
        </Button>
      </Box>
      {preview && (
        <Paper className="finance-preview-banner finance-surface" variant="outlined">
          <Typography variant="body2">{accessCopy.demoNotice}</Typography>
          <Button variant="contained" onClick={() => setPlansOpen(true)}>
            {accessCopy.viewPlans}
          </Button>
        </Paper>
      )}
      <Box className="finance-overview-header" data-testid="finance-overview-header">
        <FinanceBalanceCards
          t={t}
          balances={salesBalances}
          unavailable={balancesUnavailable}
          busy={busy}
          onRetry={() => retryBalances((value) => value + 1)}
          onRecord={(currency) => {
            if (!hasFinanceAccess()) return;
            setError(null);
            setGatewayCurrency(currency);
          }}
        />
        <Paper
          className="finance-quick-panel finance-surface"
          variant="outlined"
          component="section"
          aria-labelledby="finance-quick-title"
          data-testid="finance-quick-actions"
        >
          <Typography id="finance-quick-title" variant="h6" component="h2">
            {t('quickActions')}
          </Typography>
          <Box className="finance-quick-actions">
            <Button
              variant="outlined"
              startIcon={<Add />}
              disabled={busy}
              onClick={() => openEditor('account')}
            >
              {t('newAccount')}
            </Button>
            <Button
              variant="outlined"
              startIcon={<ArrowDownward />}
              disabled={busy || !accounts.length}
              onClick={() => openEditor('entry', 'income')}
            >
              {t('recordIncome')}
            </Button>
            <Button
              variant="outlined"
              startIcon={<ArrowUpward />}
              disabled={busy || !accounts.length}
              onClick={() => openEditor('entry', 'expense')}
            >
              {t('recordExpense')}
            </Button>
            <Button
              variant="outlined"
              startIcon={<SwapHoriz />}
              disabled={busy || !hasTransferAccounts}
              onClick={() => openEditor('entry', 'transfer')}
            >
              {t('transfer')}
            </Button>
            <Button
              variant="outlined"
              startIcon={<ReceiptLongOutlined />}
              disabled={busy}
              onClick={() => {
                setTab('orders');
                setOrderMetric('outstanding');
              }}
            >
              {t('reviewCollections')}
            </Button>
          </Box>
        </Paper>
      </Box>
      <Paper className="finance-tabs finance-surface" variant="outlined" data-testid="finance-tabs">
        <Tabs
          value={tab}
          onChange={(_event, value: TabId) => {
            setTab(value);
            setOrderMetric(null);
          }}
          variant="scrollable"
          scrollButtons="auto"
          allowScrollButtonsMobile
          aria-label={t('title')}
        >
          {(['overview', 'entries', 'orders', 'settlements', 'payroll'] as const).map((id) => (
            <Tab key={id} label={t(id)} value={id} />
          ))}
        </Tabs>
      </Paper>
      {error && !editor && !detail && !editingGateway && <Alert severity="error">{t(error)}</Alert>}
      <Paper
        className="finance-panel finance-surface"
        variant="outlined"
        component="form"
        aria-label={t('filters')}
        data-testid="finance-filters"
        onSubmit={(event) => {
          event.preventDefault();
          if (hasFinanceAccess()) setApplied({ ...filter });
        }}
      >
        <Box className="finance-fields">
          <TextField
            type="date"
            label={t('from')}
            slotProps={{ inputLabel: { shrink: true } }}
            value={filter.from}
            onChange={(event) => setFilter({ ...filter, from: event.target.value })}
          />
          <TextField
            type="date"
            label={t('to')}
            slotProps={{ inputLabel: { shrink: true } }}
            value={filter.to}
            onChange={(event) => setFilter({ ...filter, to: event.target.value })}
          />
          <TextField
            label={t('currency')}
            value={filter.currency}
            onChange={(event) =>
              setFilter({ ...filter, currency: event.target.value.toUpperCase().slice(0, 3) })
            }
          />
          {(tab === 'orders' || tab === 'overview') && (
            <TextField
              select
              label={t('source')}
              value={filter.source}
              onChange={(event) => setFilter({ ...filter, source: event.target.value })}
            >
              <MenuItem value="">{t('all')}</MenuItem>
              <MenuItem value="woo">WooCommerce</MenuItem>
              <MenuItem value="manual">{t('manual')}</MenuItem>
            </TextField>
          )}
          {tab !== 'orders' && (
            <TextField
              select
              label={t('account')}
              value={filter.ledgerId}
              onChange={(event) => setFilter({ ...filter, ledgerId: event.target.value })}
            >
              <MenuItem value="">{t('all')}</MenuItem>
              {accounts.map((account) => (
                <MenuItem key={account.id} value={account.id}>
                  {account.name}
                </MenuItem>
              ))}
            </TextField>
          )}
          {tab === 'entries' && (
            <TextField
              label={t('category')}
              value={filter.category}
              onChange={(event) => setFilter({ ...filter, category: event.target.value })}
            />
          )}
          <Button type="submit" variant="contained">
            {t('apply')}
          </Button>
        </Box>
      </Paper>
      {tab !== 'overview' && (
        <Box className="finance-toolbar">
          {tab === 'entries' && (
            <Button
              variant="contained"
              disabled={!accounts.length}
              onClick={() => openEditor('entry')}
            >
              {t('newEntry')}
            </Button>
          )}
          {tab === 'payroll' && (
            <>
              <Button variant="outlined" onClick={() => openEditor('employee')}>
                {t('newEmployee')}
              </Button>
              <Button
                variant="contained"
                disabled={!accounts.length || !employees.length}
                onClick={() => openEditor('entry', 'payroll')}
              >
                {t('newPayroll')}
              </Button>
            </>
          )}
          {(tab === 'orders' || tab === 'settlements') && (
            <Button
              variant="contained"
              disabled={!preview && (!selection.length || !accounts.length)}
              onClick={() => openEditor('entry', 'settlement')}
            >
              {t('newSettlement')}{' '}
              <span className="finance-preview-count">({selection.length})</span>
            </Button>
          )}
          <Button variant="outlined" disabled={busy || loading} onClick={download}>
            {t('excel')}
          </Button>
        </Box>
      )}
      {loading && <CircularProgress size={24} aria-label={t('loading')} />}
      {tab === 'overview' && !loading && (
        <>
          {summary.length > 0 ? (
            <Paper
              className="finance-panel finance-surface finance-results"
              component="section"
              variant="outlined"
              aria-labelledby="finance-period-title"
            >
              <Typography id="finance-period-title" variant="h6" component="h2">
                {t('periodSnapshot')}
              </Typography>
              <Typography variant="body2" color="text.secondary">
                {t('summaryHint')} {t('outstandingHint')}
              </Typography>
              {summary.map((total) => (
                <Box className="finance-currency-metrics" key={total.currency}>
                  <Typography component="h3" variant="subtitle2">
                    <bdi>{total.currency}</bdi>
                  </Typography>
                  {renderMetrics(primaryMetrics, total)}
                </Box>
              ))}
            </Paper>
          ) : (
            <Alert severity="info">{t('empty')}</Alert>
          )}
          {summary.length > 0 && (
            <Paper
              className="finance-disclosure finance-surface"
              component="details"
              variant="outlined"
              open={detailsOpen}
              onToggle={(event) => setDetailsOpen(event.currentTarget.open)}
              data-testid="finance-detail-metrics"
            >
              <summary className="finance-disclosure__toggle">
                {t('financialBreakdown')}
                <ExpandMore aria-hidden="true" />
              </summary>
              <Box className="finance-disclosure__content">
                {summary.map((total) => (
                  <Box className="finance-currency-metrics" key={total.currency}>
                    <Typography component="h3" variant="subtitle2">
                      <bdi>{total.currency}</bdi>
                    </Typography>
                    {renderMetrics(breakdownMetrics, total)}
                  </Box>
                ))}
              </Box>
            </Paper>
          )}
          {accountBalances.size > 0 && !setupLoading && (
            <Paper
              className="finance-disclosure finance-surface"
              component="details"
              variant="outlined"
              open
              data-testid="finance-account-balances"
            >
              <summary className="finance-disclosure__toggle">
                {t('accountBalances')}
                <ExpandMore aria-hidden="true" />
              </summary>
              <Box className="finance-disclosure__content">
                <Typography color="text.secondary" variant="body2">
                  {t('postedBalanceHint')}
                </Typography>
                <Box className="finance-balance-values">
                  {Array.from(accountBalances, ([currency, amount]) => (
                    <ButtonBase
                      key={currency}
                      className="finance-balance-value"
                      onClick={() => inspectContributions('balance', currency, String(amount))}
                    >
                      <strong>{money(String(amount), currency)}</strong>
                      <ChevronRight fontSize="small" aria-hidden="true" />
                    </ButtonBase>
                  ))}
                </Box>
                {displayedAccounts.length > 0 && (
                  <FinanceTable
                    compact
                    headers={[t('account'), t('type'), t('accountBalance')]}
                    rows={displayedAccounts.map((account) => [
                      <Button
                        onClick={() =>
                          inspectContributions(
                            'balance',
                            account.currency,
                            account.balance,
                            account.id,
                          )
                        }
                      >
                        {account.name}
                      </Button>,
                      t(account.kind),
                      money(account.balance, account.currency),
                    ])}
                    empty={t('empty')}
                  />
                )}
              </Box>
            </Paper>
          )}
          <Paper
            className="finance-disclosure finance-surface"
            component="details"
            variant="outlined"
            open={categoriesOpen}
            onToggle={(event) => setCategoriesOpen(event.currentTarget.open)}
            data-testid="finance-category-breakdown"
          >
            <summary className="finance-disclosure__toggle">
              {t('categoryBreakdown')}
              <ExpandMore aria-hidden="true" />
            </summary>
            <Box className="finance-disclosure__content">
              {categoriesLoading ? (
                <CircularProgress size={20} aria-label={t('loading')} />
              ) : (
                <FinanceTable
                  compact
                  headers={[t('category'), t('type'), t('amount')]}
                  rows={categories.map((row) => [
                    <Button
                      onClick={() =>
                        inspectContributions(
                          row.kind === 'income' ? 'income' : 'expenses',
                          row.currency,
                          row.amount,
                          applied.ledgerId,
                          row.category,
                        )
                      }
                    >
                      {row.category}
                    </Button>,
                    t(row.kind),
                    money(row.amount, row.currency),
                  ])}
                  empty={t('empty')}
                />
              )}
            </Box>
          </Paper>
        </>
      )}
      {tab === 'orders' && !loading && (
        <>
          <Typography variant="body2" color="text.secondary">
            {!orderMetric && <>{t('ordersHint')} </>}
            {t('outstandingHint')}
          </Typography>
          {orderMetric && (
            <Box className="finance-toolbar">
              <Chip label={t(orderMetric)} onDelete={() => setOrderMetric(null)} />
            </Box>
          )}
          <FinanceTable
            headers={[
              t('reference'),
              t('source'),
              t('status'),
              t('date'),
              t('amount'),
              t('discount'),
              t('tax'),
              t('shipping'),
              t('refunds'),
              t('allocated'),
              t('outstanding'),
              t('collectionStatus'),
              t('actions'),
            ]}
            rows={orders.rows.map((order) => {
              const picked = selection.some((item) => item.id === order.id);
              return [
                <Button onClick={() => void run(() => onOpenOrder(order.id))}>
                  {order.orderNumber}
                </Button>,
                order.source === 'woo' ? 'WooCommerce' : t('manual'),
                order.source === 'manual' ? manualStatusLabel(order.status, locale) : order.status,
                <bdi>{order.date}</bdi>,
                ...[
                  order.total,
                  order.discount,
                  order.tax,
                  order.shipping,
                  order.refund,
                  order.collected,
                ].map((amount) => money(amount, order.currency)),
                order.outstanding === null ? '—' : money(order.outstanding, order.currency),
                order.collectionState ? (
                  <Chip
                    size="small"
                    color={order.collectionState === 'settled' ? 'success' : 'default'}
                    label={t(order.collectionState)}
                  />
                ) : (
                  '—'
                ),
                <Button
                  disabled={
                    !picked &&
                    (!isCollectibleOrder(order) ||
                      selection.length >= 100 ||
                      (selection.length > 0 && selection[0]?.currency !== order.currency))
                  }
                  onClick={() => {
                    if (picked) setSelection(selection.filter((item) => item.id !== order.id));
                    else if (isCollectibleOrder(order)) setSelection([...selection, order]);
                  }}
                >
                  {t(picked ? 'remove' : 'select')}
                </Button>,
              ];
            })}
            empty={t('empty')}
          />
        </>
      )}
      {tab !== 'overview' && tab !== 'orders' && !loading && (
        <FinanceTable
          headers={[
            t('date'),
            t('type'),
            t('account'),
            t('category'),
            t('reference'),
            t('amount'),
            t('status'),
            t('actions'),
          ]}
          rows={entries.rows.map((entry) => [
            <bdi>{entry.date}</bdi>,
            t(entry.kind),
            accountName(entry.accountId),
            entry.employeeId
              ? employeeName(entry.employeeId) + ' · ' + entry.period
              : entry.category,
            entry.reference || '—',
            money(entry.amount, entry.currency),
            <Chip
              size="small"
              color={entry.status === 'posted' ? 'success' : 'default'}
              label={t(entry.status)}
            />,
            <Button
              onClick={() => {
                if (!hasFinanceAccess()) return;
                setError(null);
                setDetail(entry);
                setReason('');
              }}
            >
              {t('details')}
            </Button>,
          ])}
          empty={t('empty')}
        />
      )}
      {(tab === 'orders' ? orders.nextCursor : entries.nextCursor) && !loading && (
        <Button disabled={busy} onClick={loadMore}>
          {t('more')}
        </Button>
      )}
      {preview && plansDialog}
      {!preview && editingGateway && (
        <FinanceGatewayDialog
          key={editingGateway.currency}
          t={t}
          balance={editingGateway}
          busy={busy}
          error={error}
          onClose={() => {
            setGatewayCurrency(null);
            setError(null);
          }}
          onEdit={() => setError(null)}
          onSave={(amount) => saveGateway(editingGateway.currency, amount)}
        />
      )}
      {!preview && editor && (
        <FinanceEditor
          t={t}
          editor={editor}
          defaultKind={draftKind}
          accounts={accounts}
          employees={employees}
          selection={selection}
          busy={busy}
          error={error}
          onClose={() => setEditor(null)}
          onSave={(resource, getBody, attachment) =>
            void run(async () => {
              const response = await api(resource, getBody());
              if (resource === 'entries' && attachment) {
                const result = (await response.json()) as { id: string };
                await api('entries/' + encodeURIComponent(result.id) + '/attachment', attachment);
              }
              setEditor(null);
              setSelection([]);
              refresh((value) => value + 1);
              if (resource === 'entries' && tab === 'orders') setTab('settlements');
            })
          }
        />
      )}
      {!preview && contribution && (
        <FinanceContributionDialog
          report={contribution}
          accountName={accountName}
          t={t}
          onClose={() => setContribution(null)}
          onRead={touch}
          onLocked={lockScreen}
          onEntry={(entry) => {
            setContribution(null);
            setDetail(entry);
            setReason('');
            setError(null);
          }}
        />
      )}
      {!preview && detail && (
        <Dialog
          open
          fullWidth
          onClose={() => !busy && setDetail(null)}
          aria-labelledby="finance-detail-title"
          className="finance-detail-dialog"
        >
          <DialogTitle id="finance-detail-title">
            {t(detail.kind)} · {t(detail.status)}
          </DialogTitle>
          <DialogContent className="finance-dialog">
            {error && <Alert severity="error">{t(error)}</Alert>}
            <Typography>
              {accountName(detail.accountId)}
              {detail.targetAccountId ? ' → ' + accountName(detail.targetAccountId) : ''} ·{' '}
              {money(detail.amount, detail.currency)}
            </Typography>
            <Typography>
              {detail.category} · <bdi>{detail.date}</bdi>{' '}
              {detail.reference && <bdi>{detail.reference}</bdi>}
            </Typography>
            {detail.notes && <Typography>{detail.notes}</Typography>}
            {detail.paymentMethod && (
              <Typography>
                {t('paymentMethod')} · {detail.paymentMethod}
              </Typography>
            )}
            {detail.hasAttachment && (
              <Button
                component="a"
                href={'/api/v1/finance/entries/' + encodeURIComponent(detail.id) + '/attachment'}
                download
              >
                {t('downloadAttachment')}
              </Button>
            )}
            {detail.employeeId && (
              <Typography>
                {employeeName(detail.employeeId)} · <bdi>{detail.period}</bdi>
              </Typography>
            )}
            {detail.kind === 'settlement' && (
              <Typography>
                {t('fees')} {money(detail.fee, detail.currency)} · {t('received')}{' '}
                {money(detail.received ?? '0', detail.currency)} · {t('variance')}{' '}
                {money(
                  String(
                    BigInt(detail.received ?? '0') - BigInt(detail.amount) + BigInt(detail.fee),
                  ),
                  detail.currency,
                )}
              </Typography>
            )}
            {detail.allocations.map((item) => (
              <Typography key={item.orderId}>
                <Button
                  onClick={() =>
                    void run(async () => {
                      await onOpenOrder(item.orderId);
                      setDetail(null);
                    })
                  }
                >
                  {item.orderNumber}
                </Button>{' '}
                {money(item.amount, detail.currency)}
              </Typography>
            ))}
            {detail.lines.map((line, index) => (
              <Typography key={index}>
                {line.label} · {t(line.kind)} · {money(line.amount, detail.currency)}
              </Typography>
            ))}
            {detail.reversedAt && (
              <Typography>
                <bdi>{detail.reversedAt.slice(0, 10)}</bdi> · {detail.reversalReason}
              </Typography>
            )}
            {detail.status === 'posted' && (
              <TextField
                label={t('reason')}
                value={reason}
                onChange={(event) => setReason(event.target.value)}
                slotProps={{ htmlInput: { maxLength: 500 } }}
              />
            )}
          </DialogContent>
          <DialogActions>
            <Button onClick={() => setDetail(null)} disabled={busy}>
              {t('close')}
            </Button>
            {detail.status === 'draft' && (
              <>
                <Button
                  color="error"
                  disabled={busy}
                  onClick={() => transition(detail.id, 'discard')}
                >
                  {t('discard')}
                </Button>
                <Button
                  variant="contained"
                  disabled={busy}
                  onClick={() => transition(detail.id, 'post')}
                >
                  {t('post')}
                </Button>
              </>
            )}
            {detail.status === 'posted' && (
              <Button
                color="error"
                disabled={busy || !reason.trim()}
                onClick={() => transition(detail.id, 'reverse')}
              >
                {t('reverse')}
              </Button>
            )}
          </DialogActions>
        </Dialog>
      )}
    </Box>
  );
}

function FinanceBalanceCards({
  t,
  balances,
  unavailable,
  busy,
  onRetry,
  onRecord,
}: {
  t: Label;
  balances: FinanceSalesBalance[] | null;
  unavailable: boolean;
  busy: boolean;
  onRetry: () => void;
  onRecord: (currency: string) => void;
}) {
  const gatewayBalances = balances?.filter(
    ({ wooSales, gatewayRecorded }) => BigInt(wooSales) > 0n || BigInt(gatewayRecorded) > 0n,
  );
  return (
    <>
      <Paper
        className="finance-balance-panel finance-surface"
        variant="outlined"
        component="section"
        aria-labelledby="finance-balance-title"
        data-testid="finance-balances"
      >
        <Box className="finance-card-heading">
          <span className="finance-heading-icon">
            <AccountBalanceWalletOutlined fontSize="small" />
          </span>
          <Typography id="finance-balance-title" variant="h6" component="h2">
            {t('balance')}
          </Typography>
        </Box>
        <Typography color="text.secondary" variant="body2">
          {t('salesBalanceHint')}
        </Typography>
        {unavailable ? (
          <Box className="finance-toolbar">
            <Alert severity="error">{t('balanceUnavailable')}</Alert>
            <Button onClick={onRetry}>{t('retry')}</Button>
          </Box>
        ) : balances === null ? (
          <CircularProgress size={20} aria-label={t('loading')} />
        ) : balances.length === 0 ? (
          <Typography color="text.secondary" variant="body2">
            {t('salesBalanceEmpty')}
          </Typography>
        ) : (
          balances.map(({ currency, balance, wooSales, manualSales, spent }) => (
            <Box
              className="finance-sales-balance"
              key={currency}
              data-testid={'finance-operating-balance-' + currency}
            >
              <strong className="finance-sales-balance__total">{money(balance, currency)}</strong>
              <dl className="finance-amount-breakdown">
                <div>
                  <dt>{t('wooSales')}</dt>
                  <dd>{money(wooSales, currency)}</dd>
                </div>
                <div>
                  <dt>{t('manualSales')}</dt>
                  <dd>{money(manualSales, currency)}</dd>
                </div>
                <div>
                  <dt>{t('spent')}</dt>
                  <dd>{money(spent, currency)}</dd>
                </div>
              </dl>
            </Box>
          ))
        )}
      </Paper>
      <Paper
        className="finance-balance-panel finance-surface"
        variant="outlined"
        component="section"
        aria-labelledby="finance-gateway-title"
        data-testid="finance-gateway"
      >
        <Box className="finance-card-heading">
          <span className="finance-heading-icon">
            <CreditCardOutlined fontSize="small" />
          </span>
          <Typography id="finance-gateway-title" variant="h6" component="h2">
            {t('gatewayCollections')}
          </Typography>
        </Box>
        <Typography color="text.secondary" variant="body2">
          {t('gatewayHint')}
        </Typography>
        {!unavailable && gatewayBalances?.length === 0 && (
          <Typography color="text.secondary" variant="body2">
            {t('gatewayEmpty')}
          </Typography>
        )}
        {!unavailable &&
          gatewayBalances?.map(({ currency, wooSales, gatewayCollected, gatewayRecorded }) => (
            <Box
              className="finance-sales-balance"
              key={currency}
              data-testid={'finance-gateway-' + currency}
            >
              <Box className="finance-gateway-balance__header">
                <strong className="finance-sales-balance__total">
                  {money(gatewayCollected, currency)}
                </strong>
                <Button variant="outlined" disabled={busy} onClick={() => onRecord(currency)}>
                  {t('gatewayRecord')}
                </Button>
              </Box>
              <dl className="finance-amount-breakdown">
                <div>
                  <dt>{t('gatewayMax')}</dt>
                  <dd>{money(wooSales, currency)}</dd>
                </div>
              </dl>
              {BigInt(gatewayRecorded) > BigInt(gatewayCollected) && (
                <Alert severity="warning">
                  {t('gatewayOverage')} {money(gatewayRecorded, currency)}
                </Alert>
              )}
            </Box>
          ))}
      </Paper>
    </>
  );
}

function FinanceGatewayDialog({
  t,
  balance,
  busy,
  error,
  onClose,
  onEdit,
  onSave,
}: {
  t: Label;
  balance: FinanceSalesBalance;
  busy: boolean;
  error: Key | null;
  onClose: () => void;
  onEdit: () => void;
  onSave: (amount: string) => void;
}) {
  const [draft, setDraft] = useState(() => decimal(balance.gatewayRecorded));
  const amount = parseMinor(draft, 17);
  const ceiling = balance.wooSales;
  const exceedsCeiling = amount !== null && BigInt(amount) > BigInt(ceiling);
  const fieldError = exceedsCeiling
    ? 'gatewayLimit'
    : draft.trim() && amount === null
      ? 'gatewayInvalidAmount'
      : error === 'gatewayLimit'
        ? error
        : null;
  return (
    <Dialog
      open
      fullWidth
      className="finance-editor"
      data-testid="finance-gateway-dialog"
      aria-labelledby="finance-gateway-editor-title"
      onClose={() => !busy && onClose()}
    >
      <Box
        component="form"
        className="finance-dialog-form"
        onSubmit={(event) => {
          event.preventDefault();
          if (amount !== null && !exceedsCeiling && !busy) onSave(amount);
        }}
      >
        <DialogTitle id="finance-gateway-editor-title">{t('gatewayRecord')}</DialogTitle>
        <DialogContent className="finance-dialog">
          {error && error !== 'gatewayLimit' && <Alert severity="error">{t(error)}</Alert>}
          <TextField
            autoFocus
            required
            label={t('gatewayAmount')}
            value={draft}
            disabled={busy}
            error={Boolean(fieldError)}
            helperText={fieldError && t(fieldError)}
            onChange={(event) => {
              setDraft(event.target.value);
              onEdit();
            }}
            slotProps={{ htmlInput: { inputMode: 'decimal', dir: 'ltr', autoComplete: 'off' } }}
          />
          <Typography color="text.secondary" variant="body2">
            {t('gatewayMax')} {money(ceiling, balance.currency)}
          </Typography>
        </DialogContent>
        <DialogActions>
          <Button onClick={onClose} disabled={busy}>
            {t('close')}
          </Button>
          <Button
            variant="contained"
            type="submit"
            disabled={busy || amount === null || exceedsCeiling}
          >
            {t('save')}
          </Button>
        </DialogActions>
      </Box>
    </Dialog>
  );
}

function FinanceContributionDialog({
  report,
  accountName,
  t,
  onClose,
  onRead,
  onLocked,
  onEntry,
}: {
  report: ContributionReport;
  accountName: (id: string) => string;
  t: Label;
  onClose: () => void;
  onRead: () => void;
  onLocked: () => void;
  onEntry: (entry: FinanceEntry) => void;
}) {
  const [page, setPage] = useState<Page<FinanceContribution>>(emptyPage);
  const [cursor, setCursor] = useState('');
  const [loading, setLoading] = useState(true);
  const [opening, setOpening] = useState(false);
  const [error, setError] = useState<Key | null>(null);
  const entryRequest = useRef<AbortController | null>(null);
  const handleError = (failure: unknown) => {
    if (needsUnlock(failure)) onLocked();
    else setError(errorKey(failure));
  };

  useEffect(() => () => entryRequest.current?.abort(), []);
  useEffect(() => {
    const { metric, currency, ledgerId, from, to, category } = report;
    const query = new URLSearchParams({ metric, currency });
    for (const [key, value] of Object.entries({ ledgerId, from, to, category, cursor })) {
      if (value) query.set(key, value);
    }
    const controller = new AbortController();
    const { signal } = controller;
    void api('contributions?' + query, undefined, signal)
      .then((response) => response.json() as Promise<Page<FinanceContribution>>)
      .then((result) => {
        if (signal.aborted) return;
        setPage((previous) => ({
          rows: cursor ? [...previous.rows, ...result.rows] : result.rows,
          nextCursor: result.nextCursor,
        }));
        onRead();
      })
      .catch((failure: unknown) => {
        if (!signal.aborted) handleError(failure);
      })
      .finally(() => {
        if (!signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [report, cursor]);

  const openEntry = async (entryId: string) => {
    if (entryRequest.current) return;
    const controller = new AbortController();
    entryRequest.current = controller;
    setOpening(true);
    setError(null);
    try {
      const response = await api(
        'entries/' + encodeURIComponent(entryId),
        undefined,
        controller.signal,
      );
      const original = (await response.json()) as FinanceEntry;
      if (!controller.signal.aborted) {
        onRead();
        onEntry(original);
      }
    } catch (failure) {
      if (!controller.signal.aborted) handleError(failure);
    } finally {
      entryRequest.current = null;
      if (!controller.signal.aborted) setOpening(false);
    }
  };

  return (
    <Dialog
      open
      fullWidth
      className="finance-contribution-dialog"
      onClose={onClose}
      aria-labelledby="finance-contribution-title"
    >
      <DialogTitle id="finance-contribution-title">
        {t('contributions')} · {t(report.metric === 'balance' ? 'accountBalance' : report.metric)}
      </DialogTitle>
      <DialogContent className="finance-dialog">
        <Box className="finance-toolbar">
          <Typography variant="h6">{money(report.amount, report.currency)}</Typography>
          {report.category && <Chip label={report.category} />}
          {report.ledgerId && <Chip label={accountName(report.ledgerId)} />}
          {report.from && (
            <Chip
              label={
                <>
                  {t('from')} <bdi>{report.from}</bdi>
                </>
              }
            />
          )}
          {report.to && (
            <Chip
              label={
                <>
                  {t('to')} <bdi>{report.to}</bdi>
                </>
              }
            />
          )}
        </Box>
        {error && <Alert severity="error">{t(error)}</Alert>}
        {(!loading || page.rows.length > 0) && (
          <FinanceTable
            headers={[
              t('date'),
              t('type'),
              t('account'),
              t('category'),
              t('reference'),
              t('contributionAmount'),
              t('actions'),
            ]}
            rows={page.rows.map((row) => [
              <bdi>{row.date}</bdi>,
              <Box className="finance-contribution-kind">
                {t(row.kind)}
                {row.reversal && <Chip label={t('reversal')} size="small" />}
              </Box>,
              accountName(row.accountId),
              row.category,
              row.reference ? <bdi>{row.reference}</bdi> : '—',
              money(row.amount, row.currency),
              <Button disabled={opening} onClick={() => void openEntry(row.entryId)}>
                {t('details')}
              </Button>,
            ])}
            rowKeys={page.rows.map((row) => row.id)}
            empty={t('empty')}
          />
        )}
        {loading && <CircularProgress size={24} aria-label={t('loading')} />}
      </DialogContent>
      <DialogActions>
        {page.nextCursor && (
          <Button
            disabled={loading || page.nextCursor === cursor}
            onClick={() => {
              if (!page.nextCursor) return;
              setError(null);
              setLoading(true);
              setCursor(page.nextCursor);
            }}
          >
            {t('more')}
          </Button>
        )}
        <Button onClick={onClose}>{t('close')}</Button>
      </DialogActions>
    </Dialog>
  );
}

function FinanceTable({
  headers,
  rows,
  empty,
  rowKeys,
  compact = false,
}: {
  headers: string[];
  rows: ReactNode[][];
  empty: string;
  rowKeys?: string[];
  compact?: boolean;
}) {
  if (!rows.length) return <Alert severity="info">{empty}</Alert>;
  return (
    <TableContainer
      className={compact ? 'finance-table finance-table--compact' : 'finance-table'}
      component={Paper}
      variant="outlined"
    >
      <Table size="small">
        <TableHead>
          <TableRow>
            {headers.map((header) => (
              <TableCell key={header} scope="col">
                {header}
              </TableCell>
            ))}
          </TableRow>
        </TableHead>
        <TableBody>
          {rows.map((row, index) => (
            <TableRow key={rowKeys?.[index] ?? index}>
              {row.map((cell, column) => (
                <TableCell key={column}>{cell}</TableCell>
              ))}
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </TableContainer>
  );
}

function FinanceEditor({
  t,
  editor,
  defaultKind,
  accounts,
  employees,
  selection,
  busy,
  error,
  onClose,
  onSave,
}: {
  t: Label;
  editor: Editor;
  defaultKind: FinanceKind;
  accounts: FinanceAccount[];
  employees: FinanceEmployee[];
  selection: CollectibleOrder[];
  busy: boolean;
  error: Key | null;
  onClose: () => void;
  onSave: (resource: string, body: () => object, attachment?: File) => void;
}) {
  const [kind, setKind] = useState(defaultKind);
  const [ledger, setLedger] = useState('');
  const requestId = useRef(crypto.randomUUID());
  const [allocations, setAllocations] = useState(() =>
    selection.map((item) => ({ orderId: item.id, amount: decimal(item.outstanding) })),
  );
  const [parts, setParts] = useState([
    { label: '', kind: 'earning' as FinanceLine['kind'], amount: '' },
  ]);
  const ledgerCurrency = accounts.find((account) => account.id === ledger)?.currency;
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const file = data.get('attachment');
    const value = (name: string) => String(data.get(name) ?? '');
    const optionalAmount = (key: string) => (value(key) ? toMinor(value(key)) : undefined);
    if (editor === 'account')
      onSave('accounts', () => ({
        name: value('name'),
        kind: value('accountKind'),
        currency: value('currency').toUpperCase(),
      }));
    else if (editor === 'employee')
      onSave('employees', () => ({ name: value('name'), externalRef: value('reference') }));
    else
      onSave(
        'entries',
        () => ({
          requestId: requestId.current,
          kind,
          date: value('date'),
          ledgerId: ledger,
          category: value('category'),
          reference: value('reference'),
          notes: value('notes'),
          paymentMethod: value('paymentMethod'),
          ...(kind === 'settlement'
            ? {
                fee: optionalAmount('fee'),
                received: optionalAmount('received'),
                allocations: allocations.map((item) => ({ ...item, amount: toMinor(item.amount) })),
              }
            : kind === 'payroll'
              ? {
                  employeeId: value('employee'),
                  period: value('period'),
                  lines: parts.map((line) => ({ ...line, amount: toMinor(line.amount) })),
                }
              : { amount: toMinor(value('amount')) }),
          ...(kind === 'transfer' ? { targetLedgerId: value('target') } : {}),
          ...(kind === 'adjustment' ? { direction: value('direction') } : {}),
        }),
        file instanceof File && file.name ? file : undefined,
      );
  };
  return (
    <Dialog
      open
      fullWidth
      className="finance-editor"
      onClose={() => !busy && onClose()}
      aria-labelledby="finance-editor-title"
    >
      <Box className="finance-dialog-form" component="form" onSubmit={submit}>
        <DialogTitle id="finance-editor-title">
          {t(
            editor === 'account'
              ? 'newAccount'
              : editor === 'employee'
                ? 'newEmployee'
                : 'newEntry',
          )}
        </DialogTitle>
        <DialogContent className="finance-dialog">
          {error && <Alert severity="error">{t(error)}</Alert>}
          {editor !== 'entry' && <TextField name="name" label={t('name')} required />}
          {editor === 'account' && (
            <>
              <TextField select name="accountKind" label={t('type')} defaultValue="cash">
                {(['cash', 'bank', 'wallet'] as const).map((item) => (
                  <MenuItem value={item} key={item}>
                    {t(item)}
                  </MenuItem>
                ))}
              </TextField>
              <TextField
                name="currency"
                label={t('currency')}
                defaultValue="EGP"
                required
                slotProps={{ htmlInput: { maxLength: 3, pattern: '[A-Za-z]{3}' } }}
              />
            </>
          )}
          {editor === 'employee' && (
            <TextField name="reference" label={t('employeeRef')} required />
          )}
          {editor === 'entry' && (
            <>
              <TextField
                select
                label={t('type')}
                value={kind}
                onChange={(event) => setKind(event.target.value as FinanceKind)}
              >
                {(defaultKind === 'settlement' || defaultKind === 'payroll'
                  ? [defaultKind]
                  : FINANCE_KINDS.filter((item) => item !== 'settlement' && item !== 'payroll')
                ).map((item) => (
                  <MenuItem key={item} value={item}>
                    {t(item)}
                  </MenuItem>
                ))}
              </TextField>
              <TextField
                name="date"
                label={t('date')}
                type="date"
                defaultValue={dateNow()}
                required
                slotProps={{ inputLabel: { shrink: true } }}
              />
              <TextField
                select
                label={t('account')}
                value={ledger}
                onChange={(event) => setLedger(event.target.value)}
                required
              >
                {accounts
                  .filter(
                    (item) => kind !== 'settlement' || item.currency === selection[0]?.currency,
                  )
                  .map((item) => (
                    <MenuItem key={item.id} value={item.id}>
                      {item.name} ({item.currency})
                    </MenuItem>
                  ))}
              </TextField>
              {kind === 'transfer' && (
                <TextField
                  key={ledger}
                  select
                  name="target"
                  label={t('target')}
                  defaultValue=""
                  required
                >
                  {accounts
                    .filter((item) => item.id !== ledger && item.currency === ledgerCurrency)
                    .map((item) => (
                      <MenuItem key={item.id} value={item.id}>
                        {item.name}
                      </MenuItem>
                    ))}
                </TextField>
              )}
              {kind === 'adjustment' && (
                <TextField select name="direction" label={t('direction')} defaultValue="in">
                  <MenuItem value="in">{t('in')}</MenuItem>
                  <MenuItem value="out">{t('out')}</MenuItem>
                </TextField>
              )}
              {kind !== 'settlement' && kind !== 'payroll' && (
                <TextField
                  label={t('amount')}
                  name="amount"
                  required
                  slotProps={{ htmlInput: { inputMode: 'decimal' } }}
                />
              )}
              {kind === 'settlement' && (
                <>
                  {allocations.map((allocation, index) => (
                    <TextField
                      key={allocation.orderId}
                      label={t('amount') + ' · ' + selection[index]?.orderNumber}
                      value={allocation.amount}
                      onChange={(event) =>
                        setAllocations(
                          allocations.map((item, i) =>
                            i === index ? { ...item, amount: event.target.value } : item,
                          ),
                        )
                      }
                      required
                      slotProps={{ htmlInput: { inputMode: 'decimal' } }}
                    />
                  ))}
                  <TextField
                    label={t('fees')}
                    name="fee"
                    slotProps={{ htmlInput: { inputMode: 'decimal' } }}
                  />
                  <TextField
                    label={t('received')}
                    name="received"
                    helperText={t('receivedHint')}
                    slotProps={{ htmlInput: { inputMode: 'decimal' } }}
                  />
                </>
              )}
              {kind === 'payroll' && (
                <>
                  <TextField select name="employee" label={t('employee')} defaultValue="" required>
                    {employees.map((employee) => (
                      <MenuItem key={employee.id} value={employee.id}>
                        {employee.name} · {employee.externalRef}
                      </MenuItem>
                    ))}
                  </TextField>
                  <TextField
                    name="period"
                    label={t('period')}
                    type="month"
                    defaultValue={dateNow().slice(0, 7)}
                    required
                    slotProps={{ inputLabel: { shrink: true } }}
                  />
                  {parts.map((part, index) => {
                    const update = (patch: Partial<FinanceLine>) =>
                      setParts(
                        parts.map((line, i) => (i === index ? { ...line, ...patch } : line)),
                      );
                    return (
                      <Box className="finance-fields" key={index}>
                        <TextField
                          label={t('category')}
                          value={part.label}
                          onChange={(event) => update({ label: event.target.value })}
                          required
                        />
                        <TextField
                          select
                          label={t('type')}
                          value={part.kind}
                          onChange={(event) =>
                            update({ kind: event.target.value as FinanceLine['kind'] })
                          }
                        >
                          <MenuItem value="earning">{t('earning')}</MenuItem>
                          <MenuItem value="deduction">{t('deduction')}</MenuItem>
                        </TextField>
                        <TextField
                          label={t('amount')}
                          value={part.amount}
                          onChange={(event) => update({ amount: event.target.value })}
                          required
                          slotProps={{ htmlInput: { inputMode: 'decimal' } }}
                        />
                        {parts.length > 1 && (
                          <Button onClick={() => setParts(parts.filter((_item, i) => i !== index))}>
                            {t('remove')}
                          </Button>
                        )}
                      </Box>
                    );
                  })}
                  <Button
                    disabled={parts.length >= 50}
                    onClick={() => setParts([...parts, { label: '', amount: '', kind: 'earning' }])}
                  >
                    {t('addLine')}
                  </Button>
                </>
              )}
              <TextField
                name="category"
                label={t('category')}
                required
                defaultValue={
                  defaultKind === 'payroll'
                    ? t('payroll')
                    : defaultKind === 'settlement'
                      ? t('settlements')
                      : ''
                }
              />
              <TextField name="reference" label={t('reference')} required={kind === 'settlement'} />
              <TextField name="notes" label={t('notes')} multiline minRows={2} />
              <TextField name="paymentMethod" label={t('paymentMethod')} />
              <TextField
                name="attachment"
                label={t('attachment')}
                type="file"
                helperText={t('attachmentHint')}
                slotProps={{
                  inputLabel: { shrink: true },
                  htmlInput: { accept: 'application/pdf,image/png,image/jpeg' },
                }}
              />
            </>
          )}
        </DialogContent>
        <DialogActions>
          <Button onClick={onClose} disabled={busy}>
            {t('close')}
          </Button>
          <Button type="submit" disabled={busy} variant="contained">
            {t(editor === 'entry' ? 'saveDraft' : 'save')}
          </Button>
        </DialogActions>
      </Box>
    </Dialog>
  );
}
