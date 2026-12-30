import './App.css';
import {
  Suspense,
  lazy,
  type FormEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import {
  Alert,
  Autocomplete,
  Box,
  Button,
  Card,
  CardContent,
  Checkbox,
  Chip,
  CircularProgress,
  Divider,
  Dialog,
  DialogActions,
  DialogContent,
  DialogContentText,
  DialogTitle,
  Drawer,
  FormControl,
  FormHelperText,
  IconButton,
  InputLabel,
  LinearProgress,
  MenuItem,
  Paper,
  Select,
  Stack,
  Tab,
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableRow,
  TableContainer,
  Tabs,
  TextField,
  Tooltip,
  Typography,
} from '@mui/material';
import type { AdminSection, AuthenticatedUser } from './AdminWorkspaces';
import { adminLabel, sessionExpiredLabel } from './adminLabels';
import { BookSales, loadBreakdown } from './BookSales';
import { LoginScreen } from './LoginScreen';
import { WorkspaceShell } from './WorkspaceShell';
import { CodzHubBoot } from './CodzHubBrand';
import {
  normalizeManualPhone,
  validManualQuantity,
  validateManualOrderForm,
  validateManualProof,
  type ManualField,
} from './manualOrderValidation';
import { manualStatusLabel } from './manualOrderStatus';
import { InventoryConnectionCard, type InventoryConnectionStatus } from './InventoryConnectionCard';
import {
  inventoryApiError,
  fetchStoreInventory,
  type StoreInventoryAccess,
  isInventoryAccessDenied,
  useInventoryAccess,
} from './inventoryAccessSession';
import {
  InventoryHistoryDialog,
  InventoryMovementDialog,
  type InventoryKind,
} from './InventoryMovements';
import { SpreadsheetHistoryDialog } from './SpreadsheetHistoryDialog';
import { ProductThumbnail } from './ProductThumbnail';
import { downloadWhenSpreadsheetReady } from './exportDownloads';
import { getAppCopy, translate as tr, type TranslationKey } from './i18n';
import {
  getWooVisibleExport,
  isWooVisibleOrderColumn,
  wooOrderExportColumns,
  wooShippingExportColumns,
  wooVisibleOrderColumns,
} from './wooExportColumns';
import { hasAdminPermission, type AdminPermission } from '@woo-ops/domain';
import {
  EGYPTIAN_GOVERNORATES,
  MANUAL_ORDER_STATUSES,
  egyptianGovernorate,
  egyptianGovernorateName,
} from '@woo-ops/domain';

const AdminWorkspace = lazy(() =>
  import('./AdminWorkspaces').then(({ AdminWorkspace }) => ({ default: AdminWorkspace })),
);
const InventoryPinDialog = lazy(() =>
  import('./InventoryAccess').then(({ InventoryPinDialog }) => ({ default: InventoryPinDialog })),
);
const InventoryPlansDialog = lazy(() =>
  import('./InventoryAccess').then(({ InventoryPlansDialog }) => ({
    default: InventoryPlansDialog,
  })),
);
const OrderOutputDialog = lazy(() =>
  import('./OrderOutputDialog').then(({ OrderOutputDialog }) => ({ default: OrderOutputDialog })),
);
const ManualOrderImport = lazy(() =>
  import('./ManualOrderImport').then(({ ManualOrderImport }) => ({ default: ManualOrderImport })),
);

const WooPlusWorkspace = lazy(() => import('./WooPlusWorkspace'));
const CustomerAccess = lazy(() => import('./CustomerAccess'));
const FinanceWorkspace = lazy(() =>
  import('./FinanceWorkspace').then(({ FinanceWorkspace }) => ({ default: FinanceWorkspace })),
);

type Locale = 'ar' | 'en';
type Direction = 'rtl' | 'ltr';
type JsonRecord = Record<string, unknown>;
type CachedJson = { expiresAt: number; value: unknown };
const readCache = new Map<string, CachedJson>();
const inflightReads = new Map<string, { request: Promise<unknown>; controller: AbortController }>();
const activeReadControllers = new Set<AbortController>();
const maximumCachedReads = 64;

function clearReadCache() {
  readCache.clear();
  for (const controller of activeReadControllers) controller.abort();
  activeReadControllers.clear();
  inflightReads.clear();
}

async function cachedGetJson<T>(url: string, ttlMs = 30_000, force = false): Promise<T> {
  const cached = readCache.get(url);
  if (!force && cached && cached.expiresAt > Date.now()) return cached.value as T;
  const inflight = inflightReads.get(url);
  if (!force && inflight) return inflight.request as Promise<T>;

  const controller = new AbortController();
  activeReadControllers.add(controller);
  const request = fetch(url, { credentials: 'include', signal: controller.signal })
    .then(async (response) => {
      if (!response.ok) throw new Error('READ_FAILED:' + response.status);
      const value = (await response.json()) as T;
      if (inflightReads.get(url)?.controller === controller && !controller.signal.aborted) {
        readCache.delete(url);
        readCache.set(url, { value, expiresAt: Date.now() + ttlMs });
        if (readCache.size > maximumCachedReads) {
          const oldest = readCache.keys().next().value;
          if (oldest !== undefined) readCache.delete(oldest);
        }
      }
      return value;
    })
    .finally(() => {
      activeReadControllers.delete(controller);
      if (inflightReads.get(url)?.controller === controller) inflightReads.delete(url);
    });
  inflightReads.set(url, { request, controller });
  return request;
}
type Order = JsonRecord & {
  id: string;
  orderNumber?: string;
  externalOrderId?: string;
  origin?: string;
  remoteStatus?: string;
  localStatus?: string;
  version?: number;
  hasPaymentProof?: boolean;
  exportState?: string;
  remoteExportStatus?: string;
  currency?: string;
  grandTotalMinor?: string;
  billing?: JsonRecord;
  shipping?: JsonRecord;
  lines?: readonly JsonRecord[];
  refunds?: readonly JsonRecord[];
};
type QueryResponse = {
  items: Order[];
  nextCursor: string | null;
  hasMore: boolean;
  totalCount?: number;
  facets?: readonly { field: string; values: readonly { value: string; count: number }[] }[];
};
type OrderResponse = { order: Order };
type CatalogItemView = {
  id: string;
  connectionId: string;
  kind: 'product' | 'variation' | 'category';
  externalId: string;
  parentExternalId: string | null;
  name: string;
  sku: string | null;
  price: string | null;
  regularPrice: string | null;
  salePrice: string | null;
  stockStatus: string | null;
  imageUrl?: string | null;
  stockQuantity: number | null;
  manageStock: boolean;
  backorders: string | null;
  backordersAllowed: boolean;
  backordered: boolean;
  catalogVisibility: string | null;
  productStatus: string | null;
  productType: string | null;
  categories: readonly { id: string; name: string }[];
};
type ManualOrderConfig = {
  taxes: {
    status: 'ready' | 'unavailable';
    enabled: boolean | null;
    pricesIncludeTax: boolean | null;
    syncedAt: string | null;
    policyHash: string | null;
    error: string | null;
  };
  currency: string;
  rates: readonly {
    governorate: string;
    amountMinor: string;
    title: string;
    methodId: string;
    source: 'woocommerce' | 'environment';
  }[];
  ratesSource: 'woocommerce' | 'environment' | 'none';
  proofTypes: readonly string[];
  proofMaxBytes: number;
};
type DocumentTemplate = {
  id: string;
  name: string;
  format: 'a4' | 'a5' | 'thermal-80mm' | 'label-100x150mm';
  locale: 'ar-EG' | 'en-US';
  direction: Direction;
  version: number;
  body: string;
  companyName: string;
  companyAddress: string | null;
  footerText: string | null;
  active: boolean;
};
type DocumentBatchSummary = {
  id: string;
  action: 'generate-invoice' | 'generate-thermal' | 'generate-label' | 'print-documents';
  format: DocumentTemplate['format'];
  status: 'queued' | 'running' | 'completed' | 'partial' | 'failed' | 'cancelled';
  totalCount: number;
  processedCount: number;
  succeededCount: number;
  failedCount: number;
  attemptCount: number;
  jobId: string | null;
  error?: string | null;
  createdAt: string;
  completedAt: string | null;
};
type ExportHistoryTab = 'spreadsheets' | 'documents';

const exportHistoryTabFromLocation = (): ExportHistoryTab => {
  if (typeof window === 'undefined') return 'spreadsheets';
  return new URLSearchParams(window.location.search).get('history') === 'documents'
    ? 'documents'
    : 'spreadsheets';
};
type DocumentArtifactSummary = {
  id: string;
  kind: 'order-pdf' | 'merged-pdf' | 'zip' | 'manifest';
  filename: string;
  mimeType: string;
  byteSize: number;
  checksum: string;
};
type DocumentBatchDetails = {
  batch: DocumentBatchSummary;
  artifacts: DocumentArtifactSummary[];
};

const analyticsMetricKeys = [
  'grossSalesMinor',
  'discountMinor',
  'netMerchandiseMinor',
  'shippingCollectedMinor',
  'taxMinor',
  'refundsMinor',
  'collectedRevenueMinor',
  'cogsMinor',
  'actualShippingCostMinor',
  'paymentFeesMinor',
  'returnCostMinor',
  'contributionProfitMinor',
] as const;
type AnalyticsMetricKey = (typeof analyticsMetricKeys)[number];
type AnalyticsSource = 'woo' | 'manual' | 'combined';
type AnalyticsFilterState = {
  source: AnalyticsSource;
  currency: string;
  from: string;
  to: string;
  store: string;
  status: string;
  shippingMethod: string;
  product: string;
  category: string;
  author: string;
};
type AnalyticsTotals = Record<AnalyticsMetricKey, string>;
type AnalyticsDefinition = {
  key: AnalyticsMetricKey;
  label: string;
  formula: string;
  excludedStatuses: string[];
};
type AnalyticsCurrency = {
  currency: string;
  orderCount: number;
  lineCount: number;
  totals: AnalyticsTotals;
};
type AnalyticsSummary = {
  source: AnalyticsSource;
  from: string | null;
  to: string | null;
  excludedStatuses: string[];
  metricsVersion: number;
  definitions: AnalyticsDefinition[];
  currencies: AnalyticsCurrency[];
  freshness?: {
    lastRebuiltAt: string | null;
    jobId?: string;
    status?: AnalyticsRebuildJob['status'];
    progress?: number;
    error?: string | null;
    updatedAt?: string;
  };
  costCoverage?: {
    coveredLines: number;
    totalLines: number;
    percentage: number | null;
    scope?: 'account';
  };
};
type AnalyticsTimeseriesItem = {
  date: string;
  currency: string;
  source: Exclude<AnalyticsSource, 'combined'>;
  orderCount: number;
  lineCount: number;
  totals: AnalyticsTotals;
};
type AnalyticsBreakdownItem = {
  sku?: string;
  key: string;
  label?: string;
  currency: string;
  orderCount: number;
  lineCount: number;
  totals: AnalyticsTotals;
};
type AnalyticsData = {
  summary: AnalyticsSummary;
  timeseries: AnalyticsTimeseriesItem[];
  books: AnalyticsBreakdownItem[];
  query: Record<string, string>;
};
type AnalyticsRebuildJob = {
  id: string;
  status: 'queued' | 'running' | 'succeeded' | 'failed' | 'dead-lettered';
  progress: number;
  lastError: string | null;
};

const copy = { ar: getAppCopy('ar'), en: getAppCopy('en') } as const;

const columns = [
  'orderNumber',
  'source',
  'remoteStatus',
  'localStatus',
  'total',
  'exportState',
  'remoteExportStatus',
  'customerName',
  'customerEmail',
  'customerPhone',
  'paymentMethod',
  'shippingMethod',
  'posLocation',
  'quantityTotal',
  'createdAt',
  'updatedAt',
] as const;
const wooExtraColumns = [
  'shippingAddress',
  'shippingGovernorate',
  'shippingCity',
  'shippingAmount',
  'itemName',
  'sku',
  'itemQuantity',
] as const;
const productStockStatuses = ['instock', 'onbackorder'] as const;
type ProductStockStatus = (typeof productStockStatuses)[number];
const standardWooOrderStatuses = [
  'pending',
  'processing',
  'on-hold',
  'completed',
  'cancelled',
  'refunded',
  'failed',
  'checkout-draft',
] as const;
const defaultOrderColumns: readonly (typeof columns)[number][] = [
  'orderNumber',
  'remoteStatus',
  'remoteExportStatus',
  'exportState',
  'customerName',
  'total',
  'paymentMethod',
  'shippingMethod',
  'createdAt',
];
const defaultManualOrderColumns: readonly (typeof columns)[number][] = [
  'orderNumber',
  'localStatus',
  'exportState',
  'customerName',
  'total',
  'paymentMethod',
  'shippingMethod',
  'createdAt',
];

type OrderFilters = {
  source: string;
  exportState: string;
  paymentMethod: string;
  shippingMethod: string;
  governorate: string;
  posLocation: string;
  product: string;
  productStockStatus: ProductStockStatus | '';
  category: string;
  author: string;
  from: string;
  to: string;
};

const emptyOrderFilters = (): OrderFilters => ({
  source: '',
  exportState: '',
  paymentMethod: '',
  shippingMethod: '',
  governorate: '',
  posLocation: '',
  product: '',
  productStockStatus: '',
  category: '',
  author: '',
  from: '',
  to: '',
});

const scopeQueryToOrderSource = (query: JsonRecord, source: 'woo' | 'manual'): JsonRecord => {
  const sourceFilter: JsonRecord = { field: 'source', operator: 'equals', value: source };
  const filter = query.filter;
  return {
    ...query,
    filter: filter === undefined ? sourceFilter : { op: 'and', children: [sourceFilter, filter] },
  };
};

const readProductStockFilter = (filter: unknown): ProductStockStatus | '' => {
  const node = asRecord(filter);
  if (
    node.field === 'productStockStatus' &&
    node.operator === 'equals' &&
    (node.value === 'instock' || node.value === 'onbackorder')
  ) {
    return node.value;
  }
  if (node.op === 'and' && Array.isArray(node.children)) {
    for (const child of node.children) {
      const status = readProductStockFilter(child);
      if (status) return status;
    }
  }
  return '';
};

const normalizeSavedManualStatus = (filter: unknown): unknown => {
  const node = asRecord(filter);
  if (node.op === 'and' && Array.isArray(node.children)) {
    return { ...node, children: node.children.map(normalizeSavedManualStatus) };
  }
  if (
    node.field === 'localStatus' &&
    node.operator === 'equals' &&
    (node.value === 'new' || node.value === 'awaiting-payment-proof')
  ) {
    return { ...node, value: 'confirmed' };
  }
  return filter;
};

const queryMatchesOrderSource = (query: JsonRecord, source: 'woo' | 'manual'): boolean => {
  const matches = (value: unknown): boolean => {
    const filter = asRecord(value);
    if ((filter.field === 'source' || filter.field === 'origin') && filter.operator === 'equals')
      return filter.value === source;
    return !Array.isArray(filter.children) || filter.children.every(matches);
  };
  return matches(query.filter);
};

type SavedOrderView = {
  id: string;
  name: string;
  query: JsonRecord;
  sort: { field: string; direction: 'asc' | 'desc' } | null;
  columns: string[];
};

const asRecord = (value: unknown): JsonRecord =>
  value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as JsonRecord) : {};

const asList = (value: unknown): readonly JsonRecord[] =>
  Array.isArray(value) ? value.map(asRecord) : [];

const latinDigits = (value: string): string =>
  value
    .replace(/[٠-٩]/gu, (digit) => String(digit.charCodeAt(0) - 0x0660))
    .replace(/[۰-۹]/gu, (digit) => String(digit.charCodeAt(0) - 0x06f0));

const valueText = (value: unknown, fallback = '—'): string =>
  typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean'
    ? latinDigits(String(value))
    : fallback;

const dateText = (value: unknown, locale: Locale): string => {
  if (typeof value !== 'string' || value.length === 0) return '—';
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? '—'
    : date.toLocaleString(locale === 'ar' ? 'ar-EG-u-nu-latn' : 'en-US-u-nu-latn', {
        dateStyle: 'medium',
        timeStyle: 'short',
      });
};

const formatMinor = (value: unknown, currency: string, locale: Locale): string => {
  try {
    const minor = BigInt(valueText(value, '0'));
    const negative = minor < 0n;
    const absolute = negative ? -minor : minor;
    const whole = absolute / 100n;
    const fraction = (absolute % 100n).toString().padStart(2, '0');
    return `${negative ? '-' : ''}${whole.toLocaleString('en-US-u-nu-latn')}.${fraction} ${currency}`;
  } catch {
    return `— ${currency}`;
  }
};

function MoneyValue({
  value,
  currency,
  locale,
  fontWeight,
}: {
  value: unknown;
  currency: string;
  locale: Locale;
  fontWeight?: number;
}) {
  return (
    <Box
      component="span"
      dir="ltr"
      className={`app-directional-money ${fontWeight ? 'app-directional-money--strong' : ''}`}
    >
      {formatMinor(value, currency, locale)}
    </Box>
  );
}

const orderCustomerName = (order: Order): string => {
  const billing = asRecord(order.billing);
  return `${valueText(billing.first_name, '')} ${valueText(billing.last_name, '')}`.trim() || '—';
};

const paymentMethodLabel = (value: unknown, locale: Locale): string => {
  const raw = valueText(value, '').trim();
  const normalized = raw.toLowerCase().replace(/[\s_-]+/gu, ' ');
  const labels: Record<string, TranslationKey> = {
    'mobile wallets': 'labels.paymentMethod.mobileWallets',
    'paymob wallet': 'labels.paymentMethod.paymobWallet',
    'pay with paymob': 'labels.paymentMethod.paymob',
    bacs: 'labels.paymentMethod.bankTransfer',
    'bank transfer': 'labels.paymentMethod.bankTransfer',
    cod: 'labels.paymentMethod.cashOnDelivery',
    cheque: 'labels.paymentMethod.cheque',
  };
  const matched = labels[normalized];
  return matched ? tr(locale, matched) : raw || '—';
};

const shippingMethodLabel = (value: unknown, locale: Locale): string => {
  const raw = valueText(value, '').trim();
  const normalized = raw.toLowerCase().replace(/[\s_-]+/gu, ' ');
  if (!raw) return '—';
  if (normalized === 'flat rate') return tr(locale, 'inline.app.flatRate');
  if (normalized === 'free shipping') return tr(locale, 'inline.app.freeShipping');
  if (normalized === 'local pickup') return tr(locale, 'inline.app.localPickup');
  if (/فاتورتك/u.test(raw)) return tr(locale, 'inline.app.fatortakShipping');
  return raw;
};

const addressLines = (addressValue: unknown, locale: Locale = 'ar'): string[] => {
  const address = asRecord(addressValue);
  return [
    ['first_name', 'last_name']
      .map((key) => valueText(address[key], ''))
      .join(' ')
      .trim(),
    valueText(address.company, ''),
    valueText(address.address_1, ''),
    valueText(address.address_2, ''),
    [
      address.city,
      address.governorateNameAr ??
        address.governorateNameEn ??
        egyptianGovernorateName(address.stateCode ?? address.state, locale),
      address.postcode,
    ]
      .map((value) => valueText(value, ''))
      .filter(Boolean)
      .join(', '),
    valueText(address.country, ''),
  ].filter(Boolean);
};

const emptyAnalyticsFilters = (): AnalyticsFilterState => ({
  source: 'woo',
  currency: '',
  from: '',
  to: '',
  store: '',
  status: '',
  shippingMethod: '',
  product: '',
  category: '',
  author: '',
});

type AnalyticsDimension =
  | 'remoteStatus'
  | 'localStatus'
  | 'governorate'
  | 'customer'
  | 'shippingMethod'
  | 'paymentMethod'
  | 'product'
  | 'category';

const analyticsMetricLabel = (key: AnalyticsMetricKey, t: (typeof copy)[Locale]): string =>
  ({
    grossSalesMinor: t.subtotal,
    discountMinor: t.discount,
    netMerchandiseMinor: t.merchandise,
    shippingCollectedMinor: t.shippingCollected,
    taxMinor: t.tax,
    refundsMinor: t.refund,
    collectedRevenueMinor: t.revenue,
    cogsMinor: t.costCoverage,
    actualShippingCostMinor: t.actualShipping,
    paymentFeesMinor: t.fees,
    returnCostMinor: t.refund,
    contributionProfitMinor: t.profit,
  })[key];

const analyticsSourceLabel = (source: AnalyticsSource, t: (typeof copy)[Locale]): string =>
  source === 'woo' ? t.sourceWoo : source === 'manual' ? t.sourceManual : t.sourceCombined;

function AnalyticsWorkspace({
  locale,
  t,
  canRebuild = true,
}: {
  locale: Locale;
  t: (typeof copy)[Locale];
  canRebuild?: boolean;
}) {
  const initialFilters = () => ({
    ...emptyAnalyticsFilters(),
    source:
      new URLSearchParams(window.location.search).get('source') === 'manual'
        ? ('manual' as const)
        : ('woo' as const),
  });
  const [filters, setFilters] = useState<AnalyticsFilterState>(initialFilters);
  const [appliedFilters, setAppliedFilters] = useState<AnalyticsFilterState>(initialFilters);
  const [revision, setRevision] = useState(0);
  const analyticsSource = useRef(filters.source);
  const [dimension, setDimension] = useState<AnalyticsDimension>('product');
  const [data, setData] = useState<AnalyticsData | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(false);
  const [rebuildJob, setRebuildJob] = useState<AnalyticsRebuildJob | null>(null);

  const [otherBreakdown, setOtherBreakdown] = useState<AnalyticsBreakdownItem[] | null>(null);
  const [breakdownError, setBreakdownError] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    const query = Object.fromEntries(
      Object.entries(appliedFilters).filter(([, value]) => value !== ''),
    );
    const request = async <Result,>(path: string): Promise<Result> => {
      const response = await fetch(`/api/v1/analytics/${path}`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(query),
        signal,
      });
      if (!response.ok) throw new Error('ANALYTICS_LOAD_FAILED');
      return response.json();
    };
    setLoading(true);
    setError(false);
    setData(null);
    void Promise.all([
      request<{ summary: AnalyticsSummary }>('summary'),
      request<{ timeseries: { items: AnalyticsTimeseriesItem[] } }>('timeseries'),
      loadBreakdown<AnalyticsBreakdownItem>({ ...query, dimension: 'product' }, signal),
    ])
      .then(([{ summary }, { timeseries }, books]) => {
        if (!signal.aborted) setData({ summary, timeseries: timeseries.items, books, query });
      })
      .catch(() => {
        if (!signal.aborted) setError(true);
      })
      .finally(() => {
        if (!signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [appliedFilters, revision]);

  // Other dimensions do not change the summary, the trend or the available books.
  useEffect(() => {
    setOtherBreakdown(null);
    setBreakdownError(false);
    if (!data || dimension === 'product') return;
    const controller = new AbortController();
    const { signal } = controller;
    void loadBreakdown<AnalyticsBreakdownItem>({ ...data.query, dimension }, signal)
      .then((items) => {
        if (!signal.aborted) setOtherBreakdown(items);
      })
      .catch(() => {
        if (!signal.aborted) setBreakdownError(true);
      });
    return () => controller.abort();
  }, [data, dimension]);

  const rebuildAnalytics = async () => {
    const source = appliedFilters.source;
    const payload = {
      ...(appliedFilters.source === 'combined' ? {} : { source: appliedFilters.source }),
      ...(appliedFilters.currency ? { currency: appliedFilters.currency } : {}),
      ...(appliedFilters.from ? { from: appliedFilters.from } : {}),
      ...(appliedFilters.to ? { to: appliedFilters.to } : {}),
      ...(appliedFilters.store ? { store: appliedFilters.store } : {}),
      ...(appliedFilters.status ? { status: appliedFilters.status } : {}),
      ...(appliedFilters.shippingMethod ? { shippingMethod: appliedFilters.shippingMethod } : {}),
      ...(appliedFilters.product ? { product: appliedFilters.product } : {}),
      ...(appliedFilters.category ? { category: appliedFilters.category } : {}),
      ...(appliedFilters.author ? { author: appliedFilters.author } : {}),
      idempotencyKey: crypto.randomUUID(),
    };
    try {
      const response = await fetch('/api/v1/analytics/rebuilds', {
        method: 'POST',
        credentials: 'include',
        headers: { 'content-type': 'application/json', 'x-csrf-token': csrfToken() },
        body: JSON.stringify(payload),
      });
      if (!response.ok) throw new Error('ANALYTICS_REBUILD_FAILED');
      const body = (await response.json()) as {
        job: {
          id: string;
          status: AnalyticsRebuildJob['status'];
          progress: number;
          lastError: string | null;
        };
      };
      if (source !== analyticsSource.current) return;
      setRebuildJob(body.job);
      for (let attempt = 0; attempt < 60; attempt += 1) {
        if (body.job.status === 'succeeded' || body.job.status === 'failed') break;
        await new Promise((resolve) => setTimeout(resolve, 500));
        const statusResponse = await fetch(
          `/api/v1/analytics/rebuilds/${encodeURIComponent(body.job.id)}`,
          { credentials: 'include' },
        );
        if (!statusResponse.ok) break;
        const statusBody = (await statusResponse.json()) as { job: AnalyticsRebuildJob };
        if (source !== analyticsSource.current) return;
        setRebuildJob(statusBody.job);
        if (['succeeded', 'failed', 'dead-lettered'].includes(statusBody.job.status)) {
          if (statusBody.job.status === 'succeeded') setRevision((value) => value + 1);
          break;
        }
      }
    } catch {
      if (source !== analyticsSource.current) return;
      setRebuildJob({
        id: 'local-error',
        status: 'failed',
        progress: 0,
        lastError: 'ANALYTICS_REBUILD_FAILED',
      });
    }
  };

  const summary = data?.summary;
  const maxRevenue =
    data?.timeseries.reduce((maximum, item) => {
      try {
        const value = BigInt(item.totals.collectedRevenueMinor);
        return value > maximum ? value : maximum;
      } catch {
        return maximum;
      }
    }, 0n) ?? 0n;
  const freshnessInfo = summary?.freshness;
  const freshness = freshnessInfo?.lastRebuiltAt ?? null;
  const coverage = summary?.costCoverage;

  const updateFilter = <K extends keyof AnalyticsFilterState>(
    key: K,
    value: AnalyticsFilterState[K],
  ) => setFilters((current) => ({ ...current, [key]: value }));
  const changeSource = (source: 'woo' | 'manual') => {
    analyticsSource.current = source;
    const next = { ...emptyAnalyticsFilters(), source };
    setFilters(next);
    setAppliedFilters(next);
    setData(null);
    setRebuildJob(null);
    if (dimension === 'remoteStatus' || dimension === 'localStatus')
      setDimension(source === 'manual' ? 'localStatus' : 'remoteStatus');
    const url = new URL(window.location.href);
    url.searchParams.set('source', source);
    window.history.replaceState(
      window.history.state,
      '',
      `${url.pathname}${url.search}${url.hash}`,
    );
  };

  return (
    <Stack data-testid="analytics-workspace" className="app-l676c5">
      <Paper variant="outlined">
        <Tabs
          value={appliedFilters.source}
          onChange={(_event, value: 'woo' | 'manual') => changeSource(value)}
          variant="fullWidth"
          aria-label={tr(locale, 'manualImport.analyticsSources')}
        >
          <Tab value="woo" label={t.sourceWoo} />
          <Tab value="manual" label={t.sourceManual} />
        </Tabs>
      </Paper>
      <Box>
        <Stack className="app-l678c9">
          <Box>
            <Typography variant="h4" component="h1" className="app-l680c13">
              {t.analyticsTitle}
            </Typography>
            <Typography className="app-l683c13">
              {appliedFilters.source === 'manual'
                ? tr(locale, 'manualImport.manualAnalyticsHint')
                : t.analyticsSubtitle}
            </Typography>
          </Box>
          <Button
            variant="outlined"
            onClick={() => void rebuildAnalytics()}
            disabled={
              !canRebuild ||
              loading ||
              rebuildJob?.status === 'queued' ||
              rebuildJob?.status === 'running'
            }
          >
            {rebuildJob?.status === 'queued' || rebuildJob?.status === 'running'
              ? `${t.rebuildQueued} (${rebuildJob.progress}%)`
              : t.rebuildAnalytics}
          </Button>
        </Stack>
      </Box>

      {rebuildJob?.status === 'failed' || rebuildJob?.status === 'dead-lettered' ? (
        <Alert severity="error" data-testid="analytics-rebuild-error">
          {t.rebuildFailed}: {rebuildJob.lastError ?? 'unknown'}
        </Alert>
      ) : rebuildJob ? (
        <Alert severity="info" data-testid="analytics-rebuild-status">
          {t.rebuildQueued} · {rebuildJob.progress}%
        </Alert>
      ) : null}

      <Paper
        component="form"
        variant="outlined"
        data-testid="analytics-filters"
        onSubmit={(event) => {
          event.preventDefault();
          setAppliedFilters({ ...filters });
        }}
        className="app-l709c7"
      >
        <Stack className="app-l719c9">
          <Stack className="app-l720c11">
            <Chip
              label={
                appliedFilters.source === 'manual'
                  ? t.sourceManual
                  : tr(locale, 'inline.app.woocommerceData')
              }
            />
            <Typography variant="body2" className="app-l722c13">
              {t.currencySeparated}
            </Typography>
          </Stack>
          <Box className="app-l726c11">
            <TextField
              size="small"
              label={t.currencyFilter}
              value={filters.currency}
              onChange={(event) => updateFilter('currency', event.target.value.toUpperCase())}
              inputProps={{ maxLength: 3 }}
            />
            <TextField
              size="small"
              type="date"
              label={t.fromDate}
              value={filters.from}
              onChange={(event) => updateFilter('from', event.target.value)}
              InputLabelProps={{ shrink: true }}
            />
            <TextField
              size="small"
              type="date"
              label={t.toDate}
              value={filters.to}
              onChange={(event) => updateFilter('to', event.target.value)}
              InputLabelProps={{ shrink: true }}
            />
            <FormControl size="small">
              <InputLabel id="analytics-status-label">{t.statusFilter}</InputLabel>
              <Select
                labelId="analytics-status-label"
                value={filters.status}
                label={t.statusFilter}
                onChange={(event) => updateFilter('status', event.target.value)}
              >
                <MenuItem value="">{t.all}</MenuItem>
                {appliedFilters.source === 'manual'
                  ? MANUAL_ORDER_STATUSES.map((status) => (
                      <MenuItem key={status} value={status}>
                        {manualStatusLabel(status, locale)}
                      </MenuItem>
                    ))
                  : [
                      <MenuItem key="processing" value="processing">
                        {t.processing}
                      </MenuItem>,
                      <MenuItem key="completed" value="completed">
                        {t.completed}
                      </MenuItem>,
                    ]}
                <MenuItem value="cancelled">cancelled</MenuItem>
              </Select>
            </FormControl>
          </Box>
          <Stack className="app-l776c11">
            <Button type="submit" variant="contained" disabled={loading} className="app-l777c13">
              {loading ? <CircularProgress size={18} aria-label={t.loading} /> : t.applyFilters}
            </Button>
            <Button
              type="button"
              variant="text"
              onClick={() => {
                const next = { ...emptyAnalyticsFilters(), source: appliedFilters.source };
                setFilters(next);
                setAppliedFilters(next);
              }}
              disabled={loading}
            >
              {t.resetFilters}
            </Button>
          </Stack>
        </Stack>
      </Paper>

      {error && <Alert severity="error">{t.analyticsError}</Alert>}
      {loading && <LinearProgress aria-label={t.loading} />}
      {!loading && data && data.summary.currencies.length === 0 && (
        <Alert severity="info" data-testid="analytics-empty">
          {t.noAnalytics}
        </Alert>
      )}

      <BookSales
        key={appliedFilters.source}
        locale={locale}
        items={data?.books ?? []}
        query={data?.query}
        formatMoney={formatMinor}
      />
      {summary && summary.currencies.length > 0 && (
        <>
          <Stack className="app-l806c11">
            {summary.currencies.map((currency) => (
              <Card
                key={currency.currency}
                variant="outlined"
                data-testid={`analytics-currency-${currency.currency}`}
                className="app-l808c15"
              >
                <CardContent>
                  <Stack className="app-l815c19">
                    <Stack className="app-l816c21">
                      <Typography variant="h6" component="h2" className="app-l817c23">
                        {currency.currency}
                      </Typography>
                      <Chip size="small" label={analyticsSourceLabel(summary.source, t)} />
                    </Stack>
                    <Box className="app-l822c21">
                      <Box data-testid="analytics-revenue">
                        <Typography variant="caption" className="app-l830c25">
                          {t.revenue}
                        </Typography>
                        <Typography variant="h5" component="div" className="app-l833c25">
                          <MoneyValue
                            value={currency.totals.collectedRevenueMinor}
                            currency={currency.currency}
                            locale={locale}
                          />
                        </Typography>
                      </Box>
                      <Box>
                        <Typography variant="caption" className="app-l842c25">
                          {tr(locale, 'inline.app.netSales')}
                        </Typography>
                        <Typography variant="h6" component="div" className="app-l845c25">
                          <MoneyValue
                            value={(
                              BigInt(currency.totals.netMerchandiseMinor) -
                              BigInt(currency.totals.refundsMinor)
                            ).toString()}
                            currency={currency.currency}
                            locale={locale}
                          />
                        </Typography>
                      </Box>
                      <Box>
                        <Typography variant="caption" className="app-l857c25">
                          {tr(locale, 'inline.app.totalSales')}
                        </Typography>
                        <Typography variant="h6" component="div" className="app-l860c25">
                          <MoneyValue
                            value={(
                              BigInt(currency.totals.netMerchandiseMinor) -
                              BigInt(currency.totals.refundsMinor) +
                              BigInt(currency.totals.shippingCollectedMinor) +
                              BigInt(currency.totals.taxMinor)
                            ).toString()}
                            currency={currency.currency}
                            locale={locale}
                          />
                        </Typography>
                      </Box>
                      <Box>
                        <Typography variant="caption" className="app-l874c25">
                          {t.ordersCount}
                        </Typography>
                        <Typography variant="h6" component="div" className="app-l877c25">
                          {currency.orderCount}
                        </Typography>
                      </Box>
                      <Box>
                        <Typography variant="caption" className="app-l882c25">
                          {tr(locale, 'inline.app.averageOrderValue')}
                        </Typography>
                        <Typography variant="h6" component="div" className="app-l885c25">
                          <MoneyValue
                            value={
                              currency.orderCount > 0
                                ? (
                                    (BigInt(currency.totals.netMerchandiseMinor) -
                                      BigInt(currency.totals.refundsMinor)) /
                                    BigInt(currency.orderCount)
                                  ).toString()
                                : '0'
                            }
                            currency={currency.currency}
                            locale={locale}
                          />
                        </Typography>
                      </Box>
                      {(
                        [
                          ['grossSalesMinor', tr(locale, 'inline.app.grossSales')],
                          ['discountMinor', t.discount],
                          ['refundsMinor', t.refund],
                          ['shippingCollectedMinor', t.shippingCollected],
                          ['taxMinor', t.tax],
                          ['contributionProfitMinor', t.profit],
                        ] as const
                      ).map(([key, label]) => (
                        <Box
                          key={key}
                          data-testid={
                            key === 'contributionProfitMinor' ? 'analytics-profit' : undefined
                          }
                        >
                          <Typography variant="caption" className="app-l917c27">
                            {label}
                          </Typography>
                          <Typography className="app-l920c27">
                            <MoneyValue
                              value={currency.totals[key]}
                              currency={currency.currency}
                              locale={locale}
                            />
                          </Typography>
                        </Box>
                      ))}
                    </Box>
                  </Stack>
                </CardContent>
              </Card>
            ))}
          </Stack>

          <Typography variant="caption" className="app-l936c11">
            {appliedFilters.source === 'manual'
              ? tr(locale, 'manualImport.manualAnalyticsBasis')
              : tr(
                  locale,
                  'inline.app.calculatedFromReadOnlyWoocommerceOrderSnapshotsRefundsAreAttribu',
                )}
          </Typography>

          <Stack className="app-l943c11">
            <Paper variant="outlined" className="app-l944c13">
              <Typography variant="h6" component="h2" gutterBottom className="app-l945c15">
                {t.freshness}
              </Typography>
              <Typography variant="body2">
                {t.lastRebuilt}: {freshness ? dateText(freshness, locale) : t.coverageUnavailable}
              </Typography>
              {freshnessInfo?.status && (
                <Typography
                  variant="body2"
                  data-testid="analytics-freshness-job"
                  className="app-l952c17"
                >
                  {t.rebuildState}: {freshnessInfo.status} · {freshnessInfo.progress ?? 0}%
                </Typography>
              )}
              {freshnessInfo?.error && (
                <Typography variant="body2" color="error">
                  {t.rebuildError}: {freshnessInfo.error}
                </Typography>
              )}
              <Typography variant="body2" className="app-l961c15">
                {t.costCoverage} ({t.coverageScope}):{' '}
                {coverage?.percentage === null || coverage === undefined
                  ? t.coverageUnavailable
                  : `${coverage.percentage}% (${coverage.coveredLines}/${coverage.totalLines})`}
              </Typography>
            </Paper>
            <Paper variant="outlined" className="app-l968c13">
              <Typography variant="h6" component="h2" gutterBottom className="app-l969c15">
                {t.trend}
              </Typography>
              <TableContainer data-testid="analytics-trend">
                <Table size="small" aria-label={t.trend}>
                  <caption className="app-l974c19">{t.trend}</caption>
                  <TableHead>
                    <TableRow>
                      <TableCell>{t.created}</TableCell>
                      <TableCell>{t.revenue}</TableCell>
                      <TableCell>{t.profit}</TableCell>
                      <TableCell>{t.ordersCount}</TableCell>
                    </TableRow>
                  </TableHead>
                  <TableBody>
                    {data.timeseries.map((item) => {
                      let revenueMinor = 0n;
                      try {
                        revenueMinor = BigInt(item.totals.collectedRevenueMinor);
                      } catch {
                        revenueMinor = 0n;
                      }
                      const width =
                        maxRevenue > 0n ? Number((revenueMinor * 100n) / maxRevenue) : 0;
                      return (
                        <TableRow key={`${item.date}-${item.currency}-${item.source}`}>
                          <TableCell dir="ltr">{item.date}</TableCell>
                          <TableCell>
                            <Stack className="app-l1007c29">
                              <MoneyValue
                                value={item.totals.collectedRevenueMinor}
                                currency={item.currency}
                                locale={locale}
                              />
                              <LinearProgress
                                variant="determinate"
                                value={Math.min(width, 100)}
                                aria-label={t.revenue}
                              />
                            </Stack>
                          </TableCell>
                          <TableCell>
                            <MoneyValue
                              value={item.totals.contributionProfitMinor}
                              currency={item.currency}
                              locale={locale}
                            />
                          </TableCell>
                          <TableCell>{item.orderCount}</TableCell>
                        </TableRow>
                      );
                    })}
                  </TableBody>
                </Table>
              </TableContainer>
            </Paper>
          </Stack>

          <Paper
            variant="outlined"
            data-testid="analytics-breakdown"
            className="app-l1037c11 analytics-breakdown"
          >
            <Stack className="app-l1038c13">
              <Typography variant="h6" component="h2" className="app-l1045c15">
                {t.breakdown}
              </Typography>
            </Stack>
            <Tabs
              value={dimension}
              onChange={(_event, value: AnalyticsDimension) => setDimension(value)}
              variant="scrollable"
              scrollButtons="auto"
              allowScrollButtonsMobile
              aria-label={t.breakdownDimension}
              className="app-l1049c13"
            >
              <Tab value="product" label={t.dimensionProduct} />
              <Tab value="category" label={t.dimensionCategory} />
              <Tab value="customer" label={t.dimensionCustomer} />
              <Tab
                value={appliedFilters.source === 'manual' ? 'localStatus' : 'remoteStatus'}
                label={appliedFilters.source === 'manual' ? t.localStatus : t.dimensionRemoteStatus}
              />
              <Tab value="governorate" label={t.dimensionGovernorate} />
              <Tab value="shippingMethod" label={t.dimensionShipping} />
              <Tab value="paymentMethod" label={t.payment} />
            </Tabs>
            {dimension !== 'product' &&
              !otherBreakdown &&
              (breakdownError ? (
                <Alert severity="error">{t.analyticsError}</Alert>
              ) : (
                <LinearProgress aria-label={t.loading} />
              ))}
            <TableContainer
              className="analytics-breakdown__scroll"
              data-testid="analytics-breakdown-scroll"
            >
              <Table size="small" aria-label={t.breakdown}>
                <TableHead>
                  <TableRow>
                    <TableCell>{t.breakdownDimension}</TableCell>
                    <TableCell>{t.currency}</TableCell>
                    <TableCell>
                      {dimension === 'product' || dimension === 'category'
                        ? tr(locale, 'inline.app.itemSalesAfterDiscountsBeforeReturns')
                        : t.revenue}
                    </TableCell>
                    <TableCell>
                      {dimension === 'product' || dimension === 'category'
                        ? tr(locale, 'inline.app.itemsSold')
                        : t.profit}
                    </TableCell>
                    <TableCell>{t.ordersCount}</TableCell>
                  </TableRow>
                </TableHead>
                <TableBody>
                  {(dimension === 'product' ? data.books : (otherBreakdown ?? [])).map((item) => (
                    <TableRow key={`${item.key}-${item.currency}`}>
                      <TableCell>
                        {dimension === 'governorate'
                          ? `${egyptianGovernorateName(item.key, locale)} (${item.key})`
                          : dimension === 'localStatus'
                            ? manualStatusLabel(item.key, locale)
                            : (item.label ?? item.key)}
                      </TableCell>
                      <TableCell>{item.currency}</TableCell>
                      <TableCell>
                        <MoneyValue
                          value={
                            dimension === 'product' || dimension === 'category'
                              ? item.totals.netMerchandiseMinor
                              : item.totals.collectedRevenueMinor
                          }
                          currency={item.currency}
                          locale={locale}
                        />
                      </TableCell>
                      <TableCell>
                        {dimension === 'product' || dimension === 'category' ? (
                          item.lineCount
                        ) : (
                          <MoneyValue
                            value={item.totals.contributionProfitMinor}
                            currency={item.currency}
                            locale={locale}
                          />
                        )}
                      </TableCell>
                      <TableCell>{item.orderCount}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </TableContainer>
          </Paper>

          <Paper component="details" variant="outlined" className="app-l1122c11">
            <Typography variant="h6" component="summary" gutterBottom className="app-l1127c13">
              {t.formulas}
            </Typography>
            <Typography variant="body2" gutterBottom className="app-l1130c13">
              {t.excludedStatuses}: {summary.excludedStatuses.join(', ')} · v
              {summary.metricsVersion}
            </Typography>
            <Alert severity="info" data-testid="analytics-metric-sources" className="app-l1134c13">
              {t.metricScopeNote}
            </Alert>
            <Table size="small" aria-label={t.formulas}>
              <TableHead>
                <TableRow>
                  <TableCell>{t.metrics}</TableCell>
                  <TableCell>{t.formula}</TableCell>
                  <TableCell>{t.excludedStatuses}</TableCell>
                </TableRow>
              </TableHead>
              <TableBody>
                {summary.definitions.map((definition) => (
                  <TableRow key={definition.key}>
                    <TableCell>{analyticsMetricLabel(definition.key, t)}</TableCell>
                    <TableCell>{definition.formula}</TableCell>
                    <TableCell>{definition.excludedStatuses.join(', ')}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </Paper>
        </>
      )}
    </Stack>
  );
}

function Fact({ label, value }: { label: string; value: string }) {
  return (
    <Stack className="order-detail__fact">
      <Typography variant="body2" className="order-detail__fact-label">
        {label}
      </Typography>
      <Typography variant="body2" dir="auto" className="order-detail__fact-value">
        {value}
      </Typography>
    </Stack>
  );
}

function Section({
  title,
  children,
  heading = 'h6',
}: {
  title: string;
  children: ReactNode;
  heading?: 'h2' | 'h6';
}) {
  return (
    <Box className="app-section">
      <Typography
        variant="subtitle1"
        component={heading}
        gutterBottom
        className="app-section__title"
      >
        {title}
      </Typography>
      {children}
    </Box>
  );
}

function EmptyValue({ label }: { label: string }) {
  return <Typography className="order-detail__empty">{label}</Typography>;
}

function Address({
  title,
  value,
  empty,
  locale,
}: {
  title: string;
  value: unknown;
  empty: string;
  locale: Locale;
}) {
  const lines = addressLines(value, locale);
  return (
    <Section title={title}>
      {lines.length === 0 ? (
        <EmptyValue label={empty} />
      ) : (
        lines.map((line, index) => (
          <Typography key={`${line}-${index}`} dir="auto">
            {line}
          </Typography>
        ))
      )}
    </Section>
  );
}

function HistoryList({
  title,
  entries,
  empty,
}: {
  title: string;
  entries: readonly JsonRecord[];
  empty: string;
}) {
  return (
    <Section title={title}>
      {entries.length === 0 ? (
        <EmptyValue label={empty} />
      ) : (
        entries.map((entry, index) => (
          <Paper
            key={String(entry.id ?? index)}
            variant="outlined"
            className="order-detail__history-entry"
          >
            <Typography variant="body2">
              {valueText(entry.action ?? entry.type ?? entry.status)}
            </Typography>
            <Typography variant="caption" className="order-detail__history-date">
              {valueText(entry.createdAt ?? entry.created_at)}
            </Typography>
          </Paper>
        ))
      )}
    </Section>
  );
}

function OrderDetail({
  order,
  locale,
  t,
  onClose,
  onUpdated,
  canResync = true,
  canCancelManual = false,
}: {
  order: Order;
  locale: Locale;
  t: (typeof copy)[Locale];
  onClose: () => void;
  onUpdated?: (order: Order) => void;
  canResync?: boolean;
  canCancelManual?: boolean;
}) {
  const [tab, setTab] = useState(0);
  const [workflowMessage, setWorkflowMessage] = useState('');
  const [cancellation, setCancellation] = useState<'closed' | 'open' | 'saving' | 'failed'>(
    'closed',
  );
  const [timeline, setTimeline] = useState<JsonRecord[] | null>(null);
  const [historyVisited, setHistoryVisited] = useState(false);
  const currency = valueText(order.currency, '');
  const amounts = asRecord(order.amounts);
  const payment = asRecord(order.payment);
  const shippingMethod = asRecord(order.shippingMethod);
  const syncEvents = asList(order.syncEvents ?? order.syncTimeline);
  const auditEvents = asList(order.auditHistory ?? order.auditEvents);
  const exports = asList(order.exports ?? order.exportHistory);
  const documents = asList(order.documents ?? order.documentHistory);
  const tabLabels = [t.summary, t.items, t.customer, t.finance, t.history, t.raw];

  useEffect(() => {
    if (!historyVisited) return;
    const controller = new AbortController();
    const { signal } = controller;
    void fetch(`/api/v1/orders/${encodeURIComponent(order.id)}/timeline`, {
      credentials: 'include',
      signal,
    })
      .then(async (response) =>
        response.ok
          ? (((await response.json()) as { timeline?: { items?: JsonRecord[] } }).timeline?.items ??
            [])
          : [],
      )
      .then((items) => {
        if (!signal.aborted) setTimeline(items);
      })
      .catch(() => {
        if (!signal.aborted) setTimeline([]);
      });
    return () => controller.abort();
  }, [order.id, historyVisited]);

  const requestResync = async () => {
    try {
      const response = await fetch(`/api/v1/orders/${encodeURIComponent(order.id)}/resync`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'content-type': 'application/json', 'x-csrf-token': csrfToken() },
        body: '{}',
      });
      if (!response.ok) throw new Error('ORDER_RESYNC_FAILED');
      setWorkflowMessage(t.resyncQueued);
    } catch {
      setWorkflowMessage(t.errors);
    }
  };

  const cancelManualOrder = async () => {
    if (order.version === undefined || cancellation === 'saving') return;
    setCancellation('saving');
    try {
      const response = await fetch('/api/v1/manual-orders/' + encodeURIComponent(order.id), {
        method: 'PATCH',
        credentials: 'include',
        headers: { 'content-type': 'application/json', 'x-csrf-token': csrfToken() },
        body: JSON.stringify({ version: order.version, localStatus: 'cancelled' }),
      });
      if (response.status === 409) {
        const current = await fetch('/api/v1/orders/' + encodeURIComponent(order.id), {
          credentials: 'include',
        });
        if (current.ok) {
          const { order: refreshed } = (await current.json()) as OrderResponse;
          onUpdated?.(refreshed);
          if (refreshed.localStatus === 'cancelled') {
            setCancellation('closed');
            return;
          }
        }
      }
      if (!response.ok) throw new Error('MANUAL_ORDER_CANCEL_FAILED');
      const { order: updated } = (await response.json()) as OrderResponse;
      onUpdated?.({ ...order, ...updated });
      setCancellation('closed');
    } catch {
      setCancellation('failed');
    }
  };

  return (
    <Stack role="document" aria-labelledby="order-detail-title" className="order-detail">
      <Stack className="order-detail__header">
        <Typography id="order-detail-title" variant="h5" className="order-detail__title">
          {t.details} <span dir="ltr">#{valueText(order.orderNumber)}</span>
        </Typography>
        <Tooltip title={t.close}>
          <IconButton onClick={onClose} aria-label={t.close}>
            ×
          </IconButton>
        </Tooltip>
      </Stack>
      <Stack className="order-detail__badges">
        <Chip label={order.origin === 'manual' ? t.originManual : t.originWoo} />
        <Chip
          label={
            order.origin === 'manual'
              ? manualStatusLabel(order.localStatus, locale)
              : valueText(order.remoteStatus)
          }
          variant="outlined"
        />
        <Chip
          label={
            valueText(order.exportState) === 'never-exported'
              ? t.never
              : valueText(order.exportState)
          }
          variant="outlined"
        />
      </Stack>
      <Tabs
        value={tab}
        onChange={(_event, nextTab: number) => {
          setTab(nextTab);
          if (nextTab === 4) setHistoryVisited(true);
        }}
        variant="scrollable"
        scrollButtons="auto"
        aria-label={t.details}
        className="order-detail__tabs"
      >
        {tabLabels.map((label, index) => (
          <Tab
            key={label}
            label={label}
            id={`order-tab-${index}`}
            aria-controls={`order-tabpanel-${index}`}
          />
        ))}
      </Tabs>
      <Box
        role="tabpanel"
        id={`order-tabpanel-${tab}`}
        aria-labelledby={`order-tab-${tab}`}
        className="order-detail__panel"
      >
        {tab === 0 && (
          <Stack className="order-detail__panel-sections">
            <Section title={order.origin === 'manual' ? t.originManual : t.remote}>
              <Fact label={t.orderNumber} value={valueText(order.orderNumber)} />
              {order.origin !== 'manual' && (
                <>
                  <Fact label={t.sourceId} value={valueText(order.externalOrderId)} />
                  <Fact label={t.store} value={valueText(order.connectionId)} />
                </>
              )}
              <Fact
                label={order.origin === 'manual' ? t.localStatus : t.remoteStatus}
                value={
                  order.origin === 'manual'
                    ? manualStatusLabel(order.localStatus, locale)
                    : valueText(order.remoteStatus)
                }
              />
              <Fact label={t.total} value={formatMinor(order.grandTotalMinor, currency, locale)} />
              <Fact label={t.channel} value={valueText(order.channel ?? order.createdVia)} />
              <Fact label={t.pos} value={valueText(order.posLocation ?? order.pos)} />
              <Fact
                label={t.created}
                value={dateText(order.createdAt ?? order.remoteCreatedAt, locale)}
              />
              <Fact
                label={t.updated}
                value={dateText(order.modifiedAt ?? order.updatedAt, locale)}
              />
            </Section>
            <Alert severity="info">
              {order.origin === 'manual' ? t.localOnly : t.platformOnly}
            </Alert>
            {canCancelManual && order.origin === 'manual' && order.localStatus === 'confirmed' && (
              <Button
                variant="outlined"
                color="error"
                disabled={order.version === undefined || order.hasPaymentProof === undefined}
                onClick={() => setCancellation('open')}
                className="order-detail__action"
              >
                {tr(locale, 'inline.app.cancelManualOrder')}
              </Button>
            )}
            <Section title={t.items}>
              {asList(order.lines).length === 0 ? (
                <EmptyValue label={t.noData} />
              ) : (
                asList(order.lines).map((line, index) => (
                  <Typography key={valueText(line.externalLineId, String(index))} dir="auto">
                    {valueText(line.name)}
                  </Typography>
                ))
              )}
            </Section>
          </Stack>
        )}
        {tab === 1 && (
          <Section title={t.items}>
            {asList(order.lines).length === 0 ? (
              <EmptyValue label={t.noData} />
            ) : (
              <Table size="small" aria-label={t.items}>
                <TableHead>
                  <TableRow>
                    <TableCell>{t.items}</TableCell>
                    <TableCell>{t.sku}</TableCell>
                    <TableCell>{t.quantity}</TableCell>
                    <TableCell>{t.subtotal}</TableCell>
                    <TableCell>{t.lineTotal}</TableCell>
                  </TableRow>
                </TableHead>
                <TableBody>
                  {asList(order.lines).map((line, index) => (
                    <TableRow key={valueText(line.externalLineId, String(index))}>
                      <TableCell>{valueText(line.name)}</TableCell>
                      <TableCell dir="ltr">{valueText(line.sku)}</TableCell>
                      <TableCell>{valueText(line.quantity)}</TableCell>
                      <TableCell>{formatMinor(line.subtotalMinor, currency, locale)}</TableCell>
                      <TableCell>{formatMinor(line.totalMinor, currency, locale)}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            )}
          </Section>
        )}
        {tab === 2 && (
          <Stack className="order-detail__panel-sections">
            <Section title={t.customer}>
              <Fact label={t.externalCustomer} value={valueText(order.externalCustomerId)} />
              <Fact label={t.customer} value={orderCustomerName(order)} />
              <Fact label={t.email} value={valueText(asRecord(order.billing).email)} />
              <Fact label={t.phone} value={valueText(asRecord(order.billing).phone)} />
            </Section>
            <Address title={t.billing} value={order.billing} empty={t.noData} locale={locale} />
            <Address
              title={t.shippingAddress}
              value={order.shipping}
              empty={t.noData}
              locale={locale}
            />
          </Stack>
        )}
        {tab === 3 && (
          <Stack className="order-detail__panel-sections">
            <Section title={t.payment}>
              {order.origin === 'manual' && order.hasPaymentProof === true && (
                <Button
                  size="small"
                  variant="outlined"
                  href={`/api/v1/manual-orders/${encodeURIComponent(order.id)}/payment-proof`}
                >
                  {tr(locale, 'inline.app.transferProof')}
                </Button>
              )}
              <Fact
                label={t.method}
                value={valueText(
                  paymentMethodLabel(
                    payment.title ??
                      payment.methodTitle ??
                      order.paymentMethodTitle ??
                      order.paymentMethod,
                    locale,
                  ),
                )}
              />
              <Fact
                label={t.paymentStatus}
                value={valueText(payment.status ?? order.paymentStatus)}
              />
              <Fact
                label={t.collected}
                value={formatMinor(
                  amounts.collectedMinor ?? order.collectedMinor,
                  currency,
                  locale,
                )}
              />
            </Section>
            <Section title={t.shippingMethod}>
              <Fact
                label={t.method}
                value={shippingMethodLabel(
                  shippingMethod.title ?? order.shippingMethodTitle,
                  locale,
                )}
              />
              <Fact
                label={t.shippingCollected}
                value={formatMinor(
                  amounts.shippingCollectedMinor ?? order.shippingCollectedMinor,
                  currency,
                  locale,
                )}
              />
              <Fact
                label={t.actualShipping}
                value={formatMinor(
                  shippingMethod.actualCostMinor ?? order.actualShippingCostMinor,
                  currency,
                  locale,
                )}
              />
            </Section>
            <Section title={t.taxes}>
              <Fact
                label={t.merchandise}
                value={formatMinor(
                  amounts.merchandiseNetMinor ?? order.merchandiseNetMinor,
                  currency,
                  locale,
                )}
              />
              <Fact
                label={t.discount}
                value={formatMinor(amounts.discountMinor ?? order.discountMinor, currency, locale)}
              />
              <Fact
                label={t.tax}
                value={formatMinor(amounts.taxMinor ?? order.taxMinor, currency, locale)}
              />
              <Fact
                label={t.fees}
                value={formatMinor(amounts.feesMinor ?? order.feesMinor, currency, locale)}
              />
              <Fact
                label={t.refund}
                value={formatMinor(amounts.refundMinor ?? order.refundMinor, currency, locale)}
              />
            </Section>
            <Section title={t.refunds}>
              {asList(order.refunds).length === 0 ? (
                <EmptyValue label={t.noData} />
              ) : (
                asList(order.refunds).map((refund, index) => (
                  <Fact
                    key={valueText(refund.externalRefundId, String(index))}
                    label={valueText(refund.reason, t.refunds)}
                    value={formatMinor(refund.amountMinor, currency, locale)}
                  />
                ))
              )}
            </Section>
          </Stack>
        )}
        {tab === 4 && (
          <Stack className="order-detail__panel-sections">
            {workflowMessage && <Alert severity="success">{workflowMessage}</Alert>}
            {order.origin === 'woo' && (
              <Button
                variant="outlined"
                onClick={() => void requestResync()}
                disabled={!canResync}
                className="order-detail__action"
              >
                {t.resync}
              </Button>
            )}
            <HistoryList title={t.syncEvents} entries={syncEvents} empty={t.noData} />
            <HistoryList title={t.exports} entries={exports} empty={t.noData} />
            <HistoryList title={t.documents} entries={documents} empty={t.noData} />
            <HistoryList title={t.audit} entries={auditEvents} empty={t.noData} />
            {timeline === null ? (
              <CircularProgress size={22} aria-label={t.loading} />
            ) : (
              <HistoryList title={t.timeline} entries={timeline} empty={t.noData} />
            )}
          </Stack>
        )}
        {tab === 5 && <Alert severity="warning">{t.restricted}</Alert>}
      </Box>
      <Dialog
        open={cancellation !== 'closed'}
        onClose={() => cancellation !== 'saving' && setCancellation('closed')}
        aria-labelledby="cancel-manual-order-title"
        aria-describedby="cancel-manual-order-description"
        dir={locale === 'ar' ? 'rtl' : 'ltr'}
      >
        <DialogTitle id="cancel-manual-order-title">
          {tr(locale, 'inline.app.cancelManualOrder')}
        </DialogTitle>
        <DialogContent>
          <DialogContentText id="cancel-manual-order-description">
            {tr(locale, 'inline.app.cancelManualOrderDescription')}
          </DialogContentText>
          {cancellation === 'failed' && (
            <Alert severity="error">{tr(locale, 'inline.app.cancelManualOrderFailed')}</Alert>
          )}
        </DialogContent>
        <DialogActions>
          <Button
            disabled={cancellation === 'saving'}
            onClick={() => setCancellation('closed')}
            autoFocus
          >
            {t.close}
          </Button>
          <Button
            color="error"
            variant="contained"
            disabled={cancellation === 'saving'}
            onClick={() => void cancelManualOrder()}
          >
            {tr(locale, 'inline.app.confirmManualCancellation')}
          </Button>
        </DialogActions>
      </Dialog>
    </Stack>
  );
}

function csrfToken(): string {
  return (
    document.cookie
      .split(';')
      .map((item) => item.trim())
      .find((item) => item.startsWith('woo_ops_csrf='))
      ?.slice('woo_ops_csrf='.length) ?? ''
  );
}

const uniqueById = <Item extends { id: string }>(items: readonly Item[]): Item[] => [
  ...new Map(items.map((item) => [item.id, item])).values(),
];

async function fetchCatalogPages(
  initial: URLSearchParams,
  signal: AbortSignal,
  selection?: { connectionId: string; limit: number },
  catalogFetch: typeof fetch = fetch,
): Promise<CatalogItemView[]> {
  const items = new Map<string, CatalogItemView>();
  const seenCursors = new Set<string>();
  const query = new URLSearchParams(initial);
  for (let page = 0; page < 100; page += 1) {
    const response = await catalogFetch(`/api/v1/catalog?${query}`, {
      credentials: 'include',
      signal,
    });
    if (!response.ok) throw await inventoryApiError(response);
    const body = (await response.json()) as {
      items: CatalogItemView[];
      nextCursor: string | null;
      hasMore: boolean;
    };
    const kind = initial.get('kind');
    for (const item of body.items) {
      if (item.kind === kind && (!selection || item.connectionId === selection.connectionId)) {
        items.set(item.id, item);
      }
    }
    if ((selection && items.size >= selection.limit) || !body.hasMore || !body.nextCursor) break;
    if (seenCursors.has(body.nextCursor)) throw new Error('CATALOG_CURSOR_REPEATED');
    seenCursors.add(body.nextCursor);
    query.set('cursor', body.nextCursor);
  }
  return [...items.values()].slice(0, selection?.limit);
}

async function searchInventoryProducts(
  search: string,
  connectionId: string,
  signal: AbortSignal,
  catalogFetch: typeof fetch,
) {
  const products = new URLSearchParams({
    limit: '100',
    kind: 'product',
    search,
    includeImages: '1',
  });
  const variations = new URLSearchParams(products);
  variations.set('kind', 'variation');
  const selection = { connectionId, limit: 100 };
  const [matchingProducts, matchingVariations] = await Promise.all([
    fetchCatalogPages(products, signal, selection, catalogFetch),
    fetchCatalogPages(variations, signal, selection, catalogFetch),
  ]);
  return uniqueById([...matchingProducts, ...matchingVariations]);
}

function CatalogWorkspace({
  locale,
  onSync,
  canMoveStock,
  bundle,
}: {
  bundle?: StoreInventoryAccess;
  locale: Locale;
  onSync: () => void;
  canMoveStock: boolean;
}) {
  const [items, setItems] = useState<CatalogItemView[]>([]);
  const [categories, setCategories] = useState<CatalogItemView[]>([]);
  const [search, setSearch] = useState('');
  const [categoryIds, setCategoryIds] = useState<string[]>([]);
  const [stockStatus, setStockStatus] = useState('');
  const [backorders, setBackorders] = useState('');
  const [visibility, setVisibility] = useState('');
  const [hasAppliedFilters, setHasAppliedFilters] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);
  const activeCatalogRequest = useRef<AbortController | null>(null);
  const appliedCatalogFilters = useRef(new URLSearchParams());
  const stockAccess = useInventoryAccess(canMoveStock && !bundle, csrfToken);
  const access = bundle?.grant ?? stockAccess.access;
  const inventoryUnlocked = canMoveStock && access.status === 'unlocked';
  const inventoryFetch = bundle ? fetchStoreInventory : fetch;
  const searchStock = useCallback(
    (text: string, connectionId: string, signal: AbortSignal) =>
      searchInventoryProducts(text, connectionId, signal, inventoryFetch),
    [inventoryFetch],
  );
  const [inventoryAccessDialog, setInventoryAccessDialog] = useState<'pin' | 'plans' | null>(null);
  const [pinError, setPinError] = useState<'invalidPin' | 'rateLimited' | 'unavailable' | null>(
    null,
  );
  const [lockFailed, setLockFailed] = useState(false);
  const expireInventoryAccess = bundle?.onLocked ?? stockAccess.expire;
  const unlockInventory = async (pin: string) => {
    setPinError(null);
    const failure = await stockAccess.unlock(pin);
    setPinError(failure);
    if (!failure) setInventoryAccessDialog(null);
  };
  const lockInventory = async () => {
    setLockFailed(false);
    setLockFailed(!(await stockAccess.lock()));
  };
  const [inventoryConnection, setInventoryConnection] = useState<InventoryConnectionStatus | null>(
    null,
  );
  const inventoryConnectionId = inventoryConnection?.ready
    ? inventoryConnection.connectionId
    : null;
  const [inventoryChecking, setInventoryChecking] = useState(true);
  const [inventoryCheck, checkInventory] = useState(0);
  const [inventoryHistoryOpen, setInventoryHistoryOpen] = useState(false);
  const [stockMovement, setStockMovement] = useState<{
    kind: InventoryKind;
    connectionId: string;
  } | null>(null);
  const [inventoryApplied, setInventoryApplied] = useState(false);
  const updateInventoryStatus = () => {
    setInventoryChecking(true);
    checkInventory((value) => value + 1);
  };
  useEffect(() => {
    if (!inventoryUnlocked) {
      setInventoryConnection(null);
      setInventoryChecking(true);
      setStockMovement(null);
      setInventoryHistoryOpen(false);
      setInventoryApplied(false);
      return;
    }
    const controller = new AbortController();
    const { signal } = controller;
    void inventoryFetch('/api/v1/inventory/status', {
      credentials: 'same-origin',
      signal: AbortSignal.any([signal, AbortSignal.timeout(5_000)]),
    })
      .then(async (response) => {
        if (!response.ok) throw await inventoryApiError(response);
        const body = (await response.json()) as {
          ready?: boolean;
          connectionId?: string;
          reason?: string;
          detail?: string;
        } | null;
        if (signal.aborted) return;
        if (body?.ready === true && typeof body.connectionId === 'string') {
          setInventoryConnection({ ready: true, connectionId: body.connectionId });
        } else {
          setInventoryConnection({
            ready: false,
            reason: typeof body?.reason === 'string' ? body.reason : 'remote_unavailable',
            ...(typeof body?.detail === 'string' ? { detail: body.detail } : {}),
          });
        }
      })
      .catch((error: unknown) => {
        if (signal.aborted) return;
        if (isInventoryAccessDenied(error)) expireInventoryAccess();
        else setInventoryConnection({ ready: false, reason: 'remote_unavailable' });
      })
      .finally(() => {
        if (!signal.aborted) setInventoryChecking(false);
      });
    return () => controller.abort();
  }, [inventoryUnlocked, inventoryCheck, expireInventoryAccess, inventoryFetch]);
  const openMovement = (kind: InventoryKind) => {
    if (!inventoryUnlocked || !inventoryConnectionId) return;
    setInventoryApplied(false);
    setStockMovement({ kind, connectionId: inventoryConnectionId });
  };
  const load = useCallback(async () => {
    activeCatalogRequest.current?.abort();
    const controller = new AbortController();
    activeCatalogRequest.current = controller;
    const { signal } = controller;
    setLoading(true);
    setError(false);
    try {
      const filters = appliedCatalogFilters.current;
      const query = new URLSearchParams(filters);
      query.set('limit', '100');
      query.set('kind', 'product');
      if (inventoryUnlocked) query.set('includeImages', '1');
      const variationQuery = new URLSearchParams(query);
      variationQuery.set('kind', 'variation');
      const [products, variations, categoryItems] = await Promise.all([
        fetchCatalogPages(query, signal, undefined, inventoryFetch),
        fetchCatalogPages(variationQuery, signal, undefined, inventoryFetch),
        fetchCatalogPages(
          new URLSearchParams({ limit: '100', kind: 'category' }),
          signal,
          undefined,
          inventoryFetch,
        ),
      ]);
      if (signal.aborted) return;
      setItems(uniqueById([...products, ...variations]));
      setCategories(categoryItems);
      setHasAppliedFilters(filters.size > 0);
    } catch (error) {
      if (signal.aborted) return;
      if (isInventoryAccessDenied(error)) expireInventoryAccess();
      else setError(true);
    } finally {
      if (!signal.aborted) setLoading(false);
    }
  }, [inventoryUnlocked, inventoryFetch, expireInventoryAccess]);
  useEffect(() => {
    void load();
    return () => activeCatalogRequest.current?.abort();
  }, [load]);
  const applyCatalogFilters = (event: FormEvent) => {
    event.preventDefault();
    const filters = new URLSearchParams();
    if (search.trim()) filters.set('search', search.trim());
    for (const id of categoryIds) filters.append('categoryId', id);
    if (stockStatus) filters.set('stockStatus', stockStatus);
    if (backorders) filters.set('backorders', backorders);
    if (visibility) filters.set('visibility', visibility);
    appliedCatalogFilters.current = filters;
    void load();
  };
  return (
    <Stack data-testid="catalog-workspace" className="app-l1621c5">
      {!bundle && (
        <Box>
          <Typography variant="h4" component="h1" className="app-l1623c9">
            {tr(locale, 'inline.app.productsStockCatalog')}
          </Typography>
          <Typography className="app-l1626c9">{tr(locale, 'inventory.catalogSnapshot')}</Typography>
        </Box>
      )}
      {canMoveStock && (
        <InventoryConnectionCard
          locale={locale}
          access={access}
          accessBusy={stockAccess.busy}
          connection={inventoryConnection}
          checking={inventoryChecking}
          onCheck={updateInventoryStatus}
          onMovement={openMovement}
          onHistory={() => setInventoryHistoryOpen(true)}
          onUnlock={() => {
            setPinError(null);
            setInventoryAccessDialog('pin');
          }}
          onLock={bundle ? undefined : () => void lockInventory()}
          onPlans={() => setInventoryAccessDialog('plans')}
          onCheckAccess={stockAccess.check}
        />
      )}
      {inventoryUnlocked && lockFailed && (
        <Alert severity="error">{tr(locale, 'inventoryAccess.unavailable')}</Alert>
      )}
      {inventoryUnlocked && inventoryApplied && (
        <Alert severity="success">{tr(locale, 'inventory.appliedNotice')}</Alert>
      )}
      <Paper
        component="form"
        variant="outlined"
        onSubmit={applyCatalogFilters}
        className="app-l1630c7"
      >
        <Box className="app-l1639c9">
          <TextField
            fullWidth
            size="small"
            label={tr(locale, 'inline.app.searchProductName')}
            value={search}
            onChange={(event) => setSearch(event.target.value)}
          />
          <Autocomplete
            multiple
            fullWidth
            size="small"
            options={categories}
            getOptionLabel={(option) => option.name}
            isOptionEqualToValue={(option, value) => option.id === value.id}
            value={categories.filter((item) => categoryIds.includes(item.externalId))}
            onChange={(_event, value) => setCategoryIds(value.map((item) => item.externalId))}
            className="catalog-category-filter"
            renderInput={(params) => (
              <TextField
                {...params}
                label={tr(locale, 'inline.app.categoriesMatchAll')}
                helperText={tr(locale, 'inline.app.categoriesMatchAllHint')}
              />
            )}
          />
          <TextField
            select
            fullWidth
            size="small"
            label={tr(locale, 'inline.app.stockStatus')}
            value={stockStatus}
            onChange={(event) => setStockStatus(event.target.value)}
          >
            <MenuItem value="">{tr(locale, 'inline.app.allStatuses')}</MenuItem>
            <MenuItem value="instock">{tr(locale, 'inline.app.inStock')}</MenuItem>
            <MenuItem value="outofstock">{tr(locale, 'inline.app.outOfStock')}</MenuItem>
            <MenuItem value="onbackorder">{tr(locale, 'inline.app.onBackorder')}</MenuItem>
          </TextField>
          <TextField
            select
            fullWidth
            size="small"
            label={tr(locale, 'inline.app.backorders')}
            value={backorders}
            onChange={(event) => setBackorders(event.target.value)}
          >
            <MenuItem value="">{tr(locale, 'inline.app.all')}</MenuItem>
            <MenuItem value="no">{tr(locale, 'inline.app.notAllowed')}</MenuItem>
            <MenuItem value="notify">{tr(locale, 'inline.app.allowedWithNotice')}</MenuItem>
            <MenuItem value="yes">{tr(locale, 'inline.app.allowed')}</MenuItem>
          </TextField>
          <TextField
            select
            fullWidth
            size="small"
            label={tr(locale, 'inline.app.catalogVisibility')}
            value={visibility}
            onChange={(event) => setVisibility(event.target.value)}
          >
            <MenuItem value="">{tr(locale, 'inline.app.all')}</MenuItem>
            <MenuItem value="visible">{tr(locale, 'inline.app.shopAndSearch')}</MenuItem>
            <MenuItem value="catalog">{tr(locale, 'inline.app.shopOnly')}</MenuItem>
            <MenuItem value="search">{tr(locale, 'inline.app.searchOnly')}</MenuItem>
            <MenuItem value="hidden">{tr(locale, 'inline.app.hidden')}</MenuItem>
          </TextField>
          <Button type="submit" variant="contained">
            {tr(locale, 'inline.app.apply')}
          </Button>
        </Box>
      </Paper>
      {error && <Alert severity="error">{tr(locale, 'inline.app.catalogCouldNotBeLoaded')}</Alert>}
      <Paper variant="outlined" className="catalog-table-card">
        <TableContainer
          className="catalog-table-scroll"
          role="region"
          aria-label={tr(locale, 'inline.app.productCatalog')}
          tabIndex={0}
        >
          <Table
            className="catalog-table"
            size="small"
            aria-label={tr(locale, 'inline.app.productCatalog')}
          >
            <TableHead>
              <TableRow>
                <TableCell>{tr(locale, 'inline.app.product')}</TableCell>
                <TableCell>{tr(locale, 'app.sku')}</TableCell>
                <TableCell>{tr(locale, 'inline.app.categories')}</TableCell>
                <TableCell>{tr(locale, 'inline.app.price')}</TableCell>
                <TableCell>{tr(locale, 'inline.app.stock')}</TableCell>
                <TableCell>{tr(locale, 'inline.app.backorders')}</TableCell>
                <TableCell>{tr(locale, 'inline.app.visibility')}</TableCell>
              </TableRow>
            </TableHead>
            <TableBody>
              {items.map((item) => (
                <TableRow key={item.id}>
                  <TableCell>
                    {inventoryUnlocked && item.imageUrl !== undefined ? (
                      <Box className="product-thumbnail-label">
                        <ProductThumbnail src={item.imageUrl} />
                        <span>{item.name}</span>
                      </Box>
                    ) : (
                      item.name
                    )}
                  </TableCell>
                  <TableCell>
                    <bdi dir="ltr">{item.sku || '—'}</bdi>
                  </TableCell>
                  <TableCell>
                    {item.categories.map((entry) => entry.name).join(', ') || '—'}
                  </TableCell>
                  <TableCell>
                    <Box component="bdi" dir="ltr">
                      {item.price ?? '—'}
                    </Box>
                  </TableCell>
                  <TableCell>
                    <Chip
                      size="small"
                      color={item.stockStatus === 'instock' ? 'success' : 'default'}
                      label={
                        <Box
                          component="span"
                          dir="ltr"
                          className="app-l1744c25"
                        >{`${item.stockStatus ?? 'unknown'}${item.stockQuantity === null ? '' : ` · ${item.stockQuantity}`}`}</Box>
                      }
                    />
                  </TableCell>
                  <TableCell>
                    {item.backorders === 'notify'
                      ? tr(locale, 'inline.app.allowedWithNotice')
                      : item.backorders === 'yes'
                        ? tr(locale, 'inline.app.allowed')
                        : tr(locale, 'inline.app.notAllowed')}
                  </TableCell>
                  <TableCell>{item.catalogVisibility ?? '—'}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </TableContainer>
        {loading && <LinearProgress />}
        {!loading && items.length === 0 && hasAppliedFilters && (
          <Typography className="catalog-empty-filtered">
            {tr(locale, 'inline.app.noProductsMatchFilters')}
          </Typography>
        )}
        {!loading && items.length === 0 && !hasAppliedFilters && (
          <Stack className="app-l1767c11">
            <Typography className="app-l1768c13">
              {tr(locale, 'inline.app.noWoocommerceProductsHaveBeenSynchronizedYet')}
            </Typography>
            <Typography className="app-l1771c13">
              {tr(locale, 'inline.app.openTheWoocommerceConnectionVerifyItThenRunTheInitialSync')}
            </Typography>
            <Button variant="contained" onClick={onSync}>
              {tr(locale, 'inline.app.openConnectionSync')}
            </Button>
          </Stack>
        )}
      </Paper>
      {canMoveStock && inventoryAccessDialog !== null && (
        <Suspense fallback={null}>
          {inventoryAccessDialog === 'pin' && stockAccess.access.status === 'locked' && (
            <InventoryPinDialog
              open
              locale={locale}
              busy={stockAccess.busy}
              configured={stockAccess.access.configured}
              error={pinError ? tr(locale, `inventoryAccess.${pinError}`) : undefined}
              invalid={pinError === 'invalidPin'}
              onUnlock={(pin) => void unlockInventory(pin)}
              onClose={() => setInventoryAccessDialog(null)}
            />
          )}
          {inventoryAccessDialog === 'plans' && (
            <InventoryPlansDialog
              open
              locale={locale}
              onClose={() => setInventoryAccessDialog(null)}
            />
          )}
        </Suspense>
      )}
      {inventoryUnlocked && stockMovement && (
        <InventoryMovementDialog
          inventoryFetch={inventoryFetch}
          kind={stockMovement.kind}
          productPicker={{
            connectionId: stockMovement.connectionId,
            options: items.filter((item) => item.connectionId === stockMovement.connectionId),
            search: searchStock,
          }}
          locale={locale}
          csrf={csrfToken}
          onLocked={expireInventoryAccess}
          onClose={() => setStockMovement(null)}
          onApplied={() => {
            setStockMovement(null);
            setInventoryApplied(true);
            void load();
          }}
        />
      )}
      {inventoryUnlocked && inventoryHistoryOpen && (
        <InventoryHistoryDialog
          inventoryFetch={inventoryFetch}
          locale={locale}
          csrf={csrfToken}
          onLocked={expireInventoryAccess}
          onClose={() => setInventoryHistoryOpen(false)}
          onRecordReceipt={
            inventoryConnectionId
              ? () => {
                  setInventoryHistoryOpen(false);
                  openMovement('receipt');
                }
              : undefined
          }
          onApplied={() => {
            setInventoryApplied(true);
            void load();
          }}
        />
      )}
    </Stack>
  );
}

function ManualOrderForm({
  locale,
  t,
  onSaved,
  onCancel,
}: {
  locale: Locale;
  t: (typeof copy)[Locale];
  onSaved: (order: Order) => void;
  onCancel: () => void;
}) {
  const [customerName, setCustomerName] = useState('');
  const [customerEmail, setCustomerEmail] = useState('');
  const [customerPhone, setCustomerPhone] = useState('');
  const [address, setAddress] = useState('');
  const [city, setCity] = useState('');
  const [postcode, setPostcode] = useState('');
  const [governorate, setGovernorate] = useState('');
  const [shippingRateKey, setShippingRateKey] = useState('');
  const [currency, setCurrency] = useState('EGP');
  const [catalog, setCatalog] = useState<CatalogItemView[]>([]);
  const [selectedCatalogId, setSelectedCatalogId] = useState('');
  const [manualLines, setManualLines] = useState<
    Array<{
      catalogId: string;
      name: string;
      sku?: string;
      productId: string;
      variationId?: string;
      quantity: number;
      unitPriceMinor: string;
    }>
  >([]);
  const [config, setConfig] = useState<ManualOrderConfig | null>(null);
  const [paymentProof, setPaymentProof] = useState<File | null>(null);
  const [productName, setProductName] = useState('');
  const [productSku, setProductSku] = useState('');
  const [quantity, setQuantity] = useState('1');
  const [unitPriceMinor, setUnitPriceMinor] = useState('0');
  const [shippingMinor, setShippingMinor] = useState('0');
  const [discountMinor, setDiscountMinor] = useState('0');
  const [taxPreview, setTaxPreview] = useState<{
    key: string;
    amounts: Record<string, string>;
    policyHash: string;
  } | null>(null);
  const [taxPreviewError, setTaxPreviewError] = useState('');
  const [feesMinor, setFeesMinor] = useState('0');
  const [tags, setTags] = useState('manual');
  const [notes, setNotes] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [submitted, setSubmitted] = useState(false);
  const [touched, setTouched] = useState<Partial<Record<ManualField, boolean>>>({});
  const [createdOrder, setCreatedOrder] = useState<Order | null>(null);
  const submitLock = useRef(false);
  const validationSummary = useRef<HTMLDivElement>(null);
  const proofInput = useRef<HTMLInputElement>(null);
  const [saved, setSaved] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    void Promise.all([
      fetchCatalogPages(new URLSearchParams({ limit: '100', kind: 'product' }), signal),
      fetchCatalogPages(new URLSearchParams({ limit: '100', kind: 'variation' }), signal),
      fetch('/api/v1/manual-orders/config', { credentials: 'include', signal }).then(
        async (response) => {
          if (!response.ok) throw new Error('CONFIG_FAILED');
          return (await response.json()) as ManualOrderConfig;
        },
      ),
    ])
      .then(([products, variations, configResponse]) => {
        if (signal.aborted) return;
        setCatalog(
          uniqueById([...products, ...variations]).filter((item) =>
            /^\d+(?:\.\d{1,2})?$/u.test(item.price ?? ''),
          ),
        );
        setConfig(configResponse);
        setCurrency(configResponse.currency);
      })
      .catch(() => {
        if (!signal.aborted) setError('CONFIG_FAILED');
      });
    return () => controller.abort();
  }, []);
  const selectCatalogProduct = (id: string) => {
    setSelectedCatalogId(id);
    const item = catalog.find((candidate) => candidate.id === id);
    if (!item) {
      setProductName('');
      setProductSku('');
      setUnitPriceMinor('0');
      return;
    }
    setProductName(item.name);
    setProductSku(item.sku ?? '');
    const match = /^(\d+)(?:\.(\d{1,2}))?$/u.exec(item.price ?? '');
    if (match)
      setUnitPriceMinor(`${match[1]}${(match[2] ?? '').padEnd(2, '0')}`.replace(/^0+(?=\d)/u, ''));
  };
  const selectGovernorate = (value: string) => {
    setGovernorate(value);
    const rate = config?.rates.find(
      (candidate) => egyptianGovernorate(candidate.governorate)?.code === value,
    );
    setShippingRateKey(rate ? `${rate.governorate}:${rate.methodId}:${rate.amountMinor}` : '');
    setShippingMinor(rate?.amountMinor ?? '0');
  };
  const selectedShippingRate =
    config?.rates.find(
      (rate) => `${rate.governorate}:${rate.methodId}:${rate.amountMinor}` === shippingRateKey,
    ) ?? null;
  const governorateRates = EGYPTIAN_GOVERNORATES.map((governorate) => ({
    ...governorate,
    rate: config?.rates.find(
      (candidate) => egyptianGovernorate(candidate.governorate)?.code === governorate.code,
    ),
  }));
  const currentManualLine = () => {
    const item = catalog.find((candidate) => candidate.id === selectedCatalogId);
    const parsedQuantity = Number(quantity);
    if (!item || !validManualQuantity(quantity)) return null;
    return {
      catalogId: item.id,
      name: productName,
      ...(productSku ? { sku: productSku } : {}),
      productId: item.parentExternalId ?? item.externalId,
      ...(item.kind === 'variation' ? { variationId: item.externalId } : {}),
      quantity: parsedQuantity,
      unitPriceMinor,
    };
  };
  const addCurrentLine = () => {
    setTouched((current) => ({ ...current, product: true, quantity: true }));
    const line = currentManualLine();
    if (!line || manualLines.length >= 500) return;
    setManualLines((current) => [...current, line]);
    selectCatalogProduct('');
    setQuantity('1');
  };
  const pendingTaxLine = currentManualLine();
  const taxLines = [...manualLines, ...(pendingTaxLine ? [pendingTaxLine] : [])];
  const taxPreviewKey = JSON.stringify({
    currency,
    taxMode: 'store',
    billing: { country: 'EG', state: governorate, city, postcode },
    shipping: { country: 'EG', state: governorate, city, postcode },
    shippingMethod: { methodId: selectedShippingRate?.methodId ?? 'configured-rate' },
    lines: taxLines.map(({ catalogId: _catalogId, ...line }) => line),
    shippingCollectedMinor: shippingMinor || '0',
    discountMinor: discountMinor || '0',
    feesMinor: feesMinor || '0',
  });
  const taxSettingsReady = config?.taxes?.status === 'ready';
  const financeValid =
    /^\d{0,18}$/u.test(discountMinor) &&
    /^\d{0,18}$/u.test(feesMinor) &&
    BigInt(discountMinor || '0') <=
      taxLines.reduce((sum, line) => sum + BigInt(line.unitPriceMinor) * BigInt(line.quantity), 0n);
  const responseCode = async (response: Response, fallback: string): Promise<string> => {
    const body = (await response.json().catch(() => null)) as { error?: { code?: string } } | null;
    return body?.error?.code ?? fallback;
  };
  useEffect(() => {
    setTaxPreview(null);
    setTaxPreviewError('');
    if (!taxSettingsReady || !taxLines.length || !governorate || !financeValid) return;
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      void fetch('/api/v1/manual-orders/tax-preview', {
        method: 'POST',
        credentials: 'include',
        signal: controller.signal,
        headers: { 'content-type': 'application/json', 'x-csrf-token': csrfToken() },
        body: taxPreviewKey,
      })
        .then(async (response) => {
          if (!response.ok)
            throw new Error(await responseCode(response, 'STORE_TAX_PREVIEW_FAILED'));
          const body = (await response.json()) as {
            amounts: Record<string, string>;
            policyHash: string;
          };
          if (!controller.signal.aborted) setTaxPreview({ key: taxPreviewKey, ...body });
        })
        .catch((failure: unknown) => {
          if (!controller.signal.aborted)
            setTaxPreviewError(
              failure instanceof Error ? failure.message : 'STORE_TAX_PREVIEW_FAILED',
            );
        });
    }, 300);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [taxPreviewKey, taxSettingsReady, financeValid]);
  const taxPreviewReady = taxPreview?.key === taxPreviewKey;
  const totalMinor = taxPreviewReady ? (taxPreview.amounts.grandTotalMinor ?? '0') : '0';
  const taxMinor = taxPreviewReady ? (taxPreview.amounts.taxMinor ?? '0') : '';
  const shippingRatesConfigured = (config?.rates.length ?? 0) > 0;
  const selectedCatalogItem =
    catalog.find((candidate) => candidate.id === selectedCatalogId) ?? null;

  const validationText = (key: keyof (typeof import('./locales/en.json'))['manualValidation']) =>
    tr(locale, `manualValidation.${key}`);
  const issues = validateManualOrderForm({
    name: customerName,
    email: customerEmail,
    phone: customerPhone,
    address,
    city,
    postcode,
    governorate,
    shippingSelected: Boolean(selectedShippingRate),
    selectedProduct: Boolean(selectedCatalogItem),
    quantity,
    lines: taxLines,
    discount: discountMinor,
    fees: feesMinor,
    notes,
    tags,
    proof: paymentProof,
    ...(config ? { proofTypes: config.proofTypes, proofMaxBytes: config.proofMaxBytes } : {}),
    taxReady: taxPreviewReady,
    taxSettingsReady,
    taxError: Boolean(taxPreviewError),
  });
  const fieldError = (field: ManualField) =>
    submitted || touched[field] ? issues.find((issue) => issue.field === field) : undefined;
  const fieldProps = (field: ManualField) => ({
    id: `manual-field-${field}`,
    disabled: saving,
    error: Boolean(fieldError(field)),
    helperText: fieldError(field) ? validationText(fieldError(field)!.message) : undefined,
    onBlur: () => setTouched((current) => ({ ...current, [field]: true })),
  });
  const serverErrorText = (code: string) => {
    if (code.includes('CONFIG') || code.includes('CATALOG_FAILED'))
      return validationText('loadFailed');
    if (code.includes('CATALOG_PRICE') || code.includes('CATALOG_ITEM'))
      return validationText('priceChanged');
    if (code.includes('SHIPPING')) return validationText('shippingChanged');
    if (code.includes('TAX')) return validationText('taxFailed');
    if (code.includes('PROOF')) return validationText('proofUploadFailed');
    if (
      code.includes('FORBIDDEN') ||
      code.includes('PERMISSION') ||
      code.includes('CSRF') ||
      code.includes('AUTH')
    )
      return validationText('permission');
    return validationText('saveFailed');
  };

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (submitLock.current) return;
    setSubmitted(true);
    const pendingLine = currentManualLine();
    const lines = [...manualLines, ...(pendingLine ? [pendingLine] : [])];
    if (!createdOrder && (issues.length || !config || !taxPreview)) {
      window.requestAnimationFrame(() => {
        validationSummary.current?.focus({ preventScroll: true });
        validationSummary.current?.scrollIntoView({ block: 'start' });
      });
      return;
    }
    if (
      createdOrder &&
      validateManualProof(paymentProof, config?.proofTypes, config?.proofMaxBytes)
    ) {
      setError('PAYMENT_PROOF_INVALID');
      return;
    }
    submitLock.current = true;
    setSaving(true);
    setError('');
    let failureStage = 'MANUAL_ORDER_CREATE_FAILED';
    try {
      let savedOrder = createdOrder;
      if (!savedOrder) {
        const response = await fetch('/api/v1/manual-orders', {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-csrf-token': csrfToken() },
          credentials: 'include',
          body: JSON.stringify({
            currency: currency.trim().toUpperCase(),
            taxMode: 'store',
            taxPolicyHash: taxPreview!.policyHash,
            customer: {
              name: customerName.trim(),
              email: customerEmail.trim(),
              phone: normalizeManualPhone(customerPhone),
            },
            billing: {
              first_name: customerName.trim(),
              email: customerEmail.trim(),
              phone: normalizeManualPhone(customerPhone),
              country: 'EG',
              state: governorate,
              city,
              postcode,
              address_1: address.trim(),
            },
            shipping: {
              first_name: customerName.trim(),
              address_1: address.trim(),
              state: governorate,
              country: 'EG',
              city,
              postcode,
            },
            payment: { method: 'bank-transfer', title: 'Bank transfer' },
            shippingMethod: {
              methodId: selectedShippingRate?.methodId ?? 'configured-rate',
              title: selectedShippingRate?.title ?? governorate,
            },
            lines: lines.map((line) => ({
              name: line.name,
              ...(line.sku ? { sku: line.sku } : {}),
              productId: line.productId,
              ...(line.variationId ? { variationId: line.variationId } : {}),
              quantity: line.quantity,
              unitPriceMinor: line.unitPriceMinor,
            })),
            shippingCollectedMinor: shippingMinor,
            discountMinor: discountMinor || '0',
            feesMinor: feesMinor || '0',
            tags: tags
              .split(',')
              .map((tag) => tag.trim())
              .filter(Boolean),
            ...(notes.trim() ? { notes: notes.trim() } : {}),
          }),
        });
        if (!response.ok)
          throw new Error(await responseCode(response, 'MANUAL_ORDER_CREATE_FAILED'));
        const body = (await response.json()) as OrderResponse;
        savedOrder = body.order;
        setCreatedOrder(savedOrder);
      }
      if (paymentProof) {
        failureStage = 'PAYMENT_PROOF_UPLOAD_FAILED';
        const proofResponse = await fetch(
          `/api/v1/manual-orders/${encodeURIComponent(savedOrder.id)}/payment-proof`,
          {
            method: 'POST',
            credentials: 'include',
            headers: {
              'content-type': paymentProof.type,
              'x-file-name': encodeURIComponent(paymentProof.name),
              'x-file-name-encoding': 'uri-component',
              'x-csrf-token': csrfToken(),
            },
            body: paymentProof,
          },
        );
        if (!proofResponse.ok) {
          const code = await responseCode(proofResponse, 'PAYMENT_PROOF_UPLOAD_FAILED');
          if (code !== 'PAYMENT_PROOF_CONFLICT') throw new Error(code);
        }
        savedOrder = { ...savedOrder, hasPaymentProof: true };
      }
      setSaved(true);
      onSaved(savedOrder);
    } catch (failure: unknown) {
      setError(
        failure instanceof Error && !(failure instanceof TypeError)
          ? failure.message
          : failureStage,
      );
    } finally {
      submitLock.current = false;
      setSaving(false);
    }
  };

  const proofPicker = (
    <Box>
      <Button
        type="button"
        onClick={() => proofInput.current?.click()}
        variant="outlined"
        color={fieldError('proof') ? 'error' : 'primary'}
        className="app-l2408c11"
        disabled={saving}
      >
        {paymentProof ? paymentProof.name : tr(locale, 'inline.app.uploadTransferProof')}
      </Button>
      {paymentProof && (
        <Button
          type="button"
          disabled={saving}
          onClick={() => {
            setPaymentProof(null);
            setError('');
            if (proofInput.current) proofInput.current.value = '';
          }}
        >
          {tr(locale, 'inline.app.removeTransferProof')}
        </Button>
      )}
      <input
        ref={proofInput}
        hidden
        type="file"
        accept="image/jpeg,image/png,application/pdf"
        aria-label={tr(locale, 'inline.app.uploadTransferProof')}
        aria-describedby="manual-proof-help"
        onChange={(event) => {
          setPaymentProof(event.target.files?.[0] ?? null);
          setTouched((current) => ({ ...current, proof: true }));
          setError('');
        }}
      />
      <FormHelperText id="manual-proof-help" error={Boolean(fieldError('proof'))}>
        {fieldError('proof')
          ? validationText(fieldError('proof')!.message)
          : tr(locale, 'inline.app.jpgPngOrPdfUpTo5Mb')}
      </FormHelperText>
      {paymentProof && !fieldError('proof') && (
        <Alert severity="success" data-testid="payment-proof-selected" className="app-l2418c13">
          {tr(locale, 'inline.app.transferProofSelected')} <bdi>{paymentProof.name}</bdi>
        </Alert>
      )}
    </Box>
  );

  if (createdOrder)
    return (
      <Paper
        component="form"
        noValidate
        onSubmit={submit}
        variant="outlined"
        className="app-l2142c5"
      >
        <Stack className="app-l2143c7">
          <Typography variant="h4" component="h1">
            {validationText('finishTitle')}
          </Typography>
          <Alert severity="info">
            {tr(locale, 'manualValidation.savedPending', {
              number: createdOrder.orderNumber ?? createdOrder.id,
            })}
          </Alert>
          {error && <Alert severity="error">{serverErrorText(error)}</Alert>}
          {proofPicker}
          <Stack className="app-l2452c9">
            <Button disabled={saving} onClick={() => onSaved(createdOrder)}>
              {validationText('viewSaved')}
            </Button>
            <Button type="submit" variant="contained" disabled={saving || !paymentProof}>
              {saving ? t.loading : validationText('retryFinish')}
            </Button>
          </Stack>
        </Stack>
      </Paper>
    );

  return (
    <Paper component="form" noValidate onSubmit={submit} variant="outlined" className="app-l2142c5">
      <Stack className="app-l2143c7">
        <Box>
          <Typography variant="h4" component="h1" className="app-l2145c11">
            {t.manualTitle}
          </Typography>
          <Typography className="app-l2148c11">{t.localOnly}</Typography>
        </Box>
        <Alert severity="info">{t.localOnly}</Alert>
        {error && <Alert severity="error">{serverErrorText(error)}</Alert>}
        {submitted && issues.length > 0 && (
          <Alert
            severity="error"
            ref={validationSummary}
            className="manual-order-validation-summary"
            tabIndex={-1}
            data-testid="manual-validation-summary"
          >
            {validationText('summary')}
            <ul>
              {issues.map((issue) => (
                <li key={issue.field}>{validationText(issue.message)}</li>
              ))}
            </ul>
          </Alert>
        )}
        {issues.length === 0 && !saving && (
          <Alert
            severity="success"
            className="manual-order-validation-summary"
            data-testid="manual-validation-ready"
          >
            {validationText('ready')}
          </Alert>
        )}
        {saved && <Alert severity="success">{t.createdManual}</Alert>}
        <Section title={t.customer} heading="h2">
          <Box className="app-l2154c11">
            <TextField
              required
              fullWidth
              label={t.customerName}
              {...fieldProps('name')}
              value={customerName}
              onChange={(event) => setCustomerName(event.target.value)}
            />
            <TextField
              fullWidth
              label={t.customerEmail}
              {...fieldProps('email')}
              type="email"
              inputProps={{ dir: 'ltr' }}
              value={customerEmail}
              onChange={(event) => setCustomerEmail(event.target.value)}
            />
            <TextField
              required
              fullWidth
              label={t.customerPhone}
              {...fieldProps('phone')}
              type="tel"
              autoComplete="tel"
              inputProps={{ dir: 'ltr' }}
              value={customerPhone}
              onChange={(event) => setCustomerPhone(normalizeManualPhone(event.target.value))}
            />
          </Box>
          <Box className="app-l2183c11">
            <TextField
              required
              fullWidth
              label={t.address}
              {...fieldProps('address')}
              value={address}
              onChange={(event) => setAddress(event.target.value)}
            />
            <FormControl
              required
              fullWidth
              disabled={saving || !shippingRatesConfigured}
              error={Boolean(fieldError('governorate'))}
            >
              <InputLabel id="manual-governorate-label">
                {tr(locale, 'inline.app.governorate')}
              </InputLabel>
              <Select
                labelId="manual-governorate-label"
                label={tr(locale, 'inline.app.governorate')}
                value={governorate}
                onBlur={() => setTouched((current) => ({ ...current, governorate: true }))}
                inputProps={{ 'aria-describedby': 'manual-governorate-help' }}
                onChange={(event) => selectGovernorate(event.target.value)}
              >
                {governorateRates.map(({ code, rate }) => (
                  <MenuItem key={code} value={code} disabled={!rate}>
                    <Stack className="app-l2211c21">
                      <span>{egyptianGovernorateName(code, locale)}</span>
                      {rate ? (
                        <MoneyValue value={rate.amountMinor} currency={currency} locale={locale} />
                      ) : (
                        <span>{tr(locale, 'inline.app.shippingUnavailable')}</span>
                      )}
                    </Stack>
                  </MenuItem>
                ))}
              </Select>
              {fieldError('governorate') && (
                <FormHelperText id="manual-governorate-help">
                  {validationText(fieldError('governorate')!.message)}
                </FormHelperText>
              )}
            </FormControl>
          </Box>
          {config && !shippingRatesConfigured && (
            <Alert severity="warning" data-testid="shipping-rates-empty" className="app-l2231c13">
              {tr(
                locale,
                'inline.app.noWoocommerceShippingRatesMappedToEgyptianGovernoratesWereFoundR',
              )}
            </Alert>
          )}
          <Box className="manual-order-tax-address">
            <TextField
              fullWidth
              label={tr(locale, 'inline.app.manualCity')}
              {...fieldProps('city')}
              value={city}
              onChange={(event) => setCity(event.target.value)}
              inputProps={{ maxLength: 120 }}
            />
            <TextField
              fullWidth
              label={tr(locale, 'inline.app.manualPostcode')}
              {...fieldProps('postcode')}
              value={postcode}
              onChange={(event) => setPostcode(event.target.value)}
              inputProps={{ maxLength: 40 }}
            />
          </Box>
        </Section>
        <Section title={t.items} heading="h2">
          {catalog.length === 0 && config && (
            <Alert severity="warning" data-testid="manual-catalog-empty" className="app-l2241c13">
              {tr(
                locale,
                'inline.app.noPricedProductsAreAvailableRunWoocommerceSyncThenReopenTheManua',
              )}
            </Alert>
          )}
          <Autocomplete
            fullWidth
            options={catalog}
            disabled={saving}
            value={selectedCatalogItem}
            getOptionLabel={(item) => item.name}
            isOptionEqualToValue={(option, value) => option.id === value.id}
            getOptionDisabled={(item) => item.stockStatus === 'outofstock'}
            onChange={(_event, item) => selectCatalogProduct(item?.id ?? '')}
            noOptionsText={tr(locale, 'inline.app.noMatchingProducts')}
            renderOption={(props, item) => (
              <Box component="li" {...props} key={item.id}>
                <Stack className="app-l2259c17">
                  <Typography className="app-l2260c19">{item.name}</Typography>
                  <Stack className="app-l2261c19">
                    <Typography variant="caption" className="app-l2262c21">
                      {item.stockStatus || 'unknown'}
                    </Typography>
                    <Typography variant="caption" className="app-l2265c21">
                      {item.price} {currency}
                    </Typography>
                  </Stack>
                </Stack>
              </Box>
            )}
            renderInput={(params) => (
              <TextField
                {...params}
                required={manualLines.length === 0}
                label={t.productName}
                error={Boolean(fieldError('product'))}
                helperText={fieldProps('product').helperText}
                onBlur={fieldProps('product').onBlur}
              />
            )}
          />
          <Box className="app-l2276c11">
            <TextField
              required
              label={t.quantity}
              {...fieldProps('quantity')}
              type="number"
              inputProps={{ min: 1, max: 100000, step: 1 }}
              value={quantity}
              onChange={(event) => setQuantity(event.target.value)}
            />
            <TextField
              required
              label={t.unitPriceMinor}
              type="number"
              inputProps={{ min: 0, step: 1 }}
              value={unitPriceMinor}
              InputProps={{ readOnly: true }}
            />
          </Box>
          <Stack className="app-l2301c11">
            <Button
              type="button"
              variant="outlined"
              disabled={saving || !selectedCatalogId}
              onClick={addCurrentLine}
            >
              {tr(locale, 'inline.app.addAnotherProduct')}
            </Button>
          </Stack>
          {manualLines.length > 0 && (
            <TableContainer component={Paper} variant="outlined" className="app-l2312c13">
              <Table size="small" aria-label={tr(locale, 'inline.app.orderProducts')}>
                <TableHead>
                  <TableRow>
                    <TableCell>{t.productName}</TableCell>
                    <TableCell>{t.quantity}</TableCell>
                    <TableCell>{t.total}</TableCell>
                    <TableCell />
                  </TableRow>
                </TableHead>
                <TableBody>
                  {manualLines.map((line, index) => (
                    <TableRow key={`${line.catalogId}:${index}`}>
                      <TableCell>{line.name}</TableCell>
                      <TableCell dir="ltr">{line.quantity}</TableCell>
                      <TableCell>
                        <MoneyValue
                          value={(BigInt(line.unitPriceMinor) * BigInt(line.quantity)).toString()}
                          currency={currency}
                          locale={locale}
                        />
                      </TableCell>
                      <TableCell>
                        <Button
                          type="button"
                          color="error"
                          disabled={saving}
                          onClick={() =>
                            setManualLines((current) =>
                              current.filter((_item, itemIndex) => itemIndex !== index),
                            )
                          }
                        >
                          {tr(locale, 'inline.app.remove')}
                        </Button>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </TableContainer>
          )}
        </Section>
        <Section title={t.finance} heading="h2">
          <Box className="app-l2355c11">
            <TextField label={t.currency} value={currency} InputProps={{ readOnly: true }} />
            <TextField
              label={t.shippingMinor}
              type="number"
              inputProps={{ min: 0, step: 1 }}
              value={shippingMinor}
              InputProps={{ readOnly: true }}
            />
            <TextField
              label={t.discountMinor}
              {...fieldProps('discount')}
              type="number"
              inputProps={{ min: 0, step: 1 }}
              value={discountMinor}
              onChange={(event) => setDiscountMinor(event.target.value)}
            />
            <TextField
              label={t.taxMinor}
              type="number"
              inputProps={{ min: 0, step: 1 }}
              value={taxMinor}
              InputProps={{ readOnly: true }}
              helperText={tr(locale, 'inline.app.taxCalculatedFromStore')}
            />
            <TextField
              label={t.feesMinor}
              {...fieldProps('fees')}
              type="number"
              inputProps={{ min: 0, step: 1 }}
              value={feesMinor}
              onChange={(event) => setFeesMinor(event.target.value)}
            />
          </Box>
          <Paper variant="outlined" className="app-l2396c11">
            <Typography className="app-l2400c13">{t.total}</Typography>
            {taxPreviewReady ? (
              <MoneyValue
                value={totalMinor}
                currency={currency.toUpperCase()}
                locale={locale}
                fontWeight={700}
              />
            ) : (
              <Typography>
                {taxLines.length && governorate && taxSettingsReady && !taxPreviewError
                  ? tr(locale, 'inline.app.calculatingStoreTax')
                  : '—'}
              </Typography>
            )}
          </Paper>
          {config && !taxSettingsReady && (
            <Alert severity="warning" data-testid="manual-tax-unavailable">
              {tr(locale, 'inline.app.storeTaxUnavailable')}
              <Button href="/connections">{tr(locale, 'inline.app.openConnectionSync')}</Button>
            </Alert>
          )}
          {taxSettingsReady && (
            <Alert severity="info" data-testid="manual-tax-policy">
              {config.taxes.enabled
                ? tr(
                    locale,
                    config.taxes.pricesIncludeTax
                      ? 'inline.app.storePricesIncludeTax'
                      : 'inline.app.storePricesExcludeTax',
                  )
                : tr(locale, 'inline.app.storeTaxesDisabled')}
            </Alert>
          )}
          {taxPreviewError && (
            <Alert severity="error" data-testid="manual-tax-preview-error">
              {serverErrorText(taxPreviewError)}
            </Alert>
          )}
          {proofPicker}
        </Section>
        <Section title={t.workflow} heading="h2">
          <Box className="app-l2430c11">
            <TextField
              fullWidth
              label={t.tagsInput}
              {...fieldProps('tags')}
              value={tags}
              onChange={(event) => setTags(event.target.value)}
            />
            <TextField
              fullWidth
              label={t.notesInput}
              {...fieldProps('notes')}
              value={notes}
              onChange={(event) => setNotes(event.target.value)}
            />
          </Box>
        </Section>
        <Stack className="app-l2452c9">
          <Button type="button" onClick={onCancel} disabled={saving}>
            {t.cancel}
          </Button>
          <Button
            type="submit"
            variant="contained"
            disabled={
              saving ||
              !shippingRatesConfigured ||
              catalog.length === 0 ||
              !taxSettingsReady ||
              (taxLines.length > 0 &&
                Boolean(governorate) &&
                financeValid &&
                !taxPreviewReady &&
                !taxPreviewError)
            }
          >
            {saving ? <CircularProgress size={18} aria-label={t.loading} /> : t.saveManual}
          </Button>
        </Stack>
      </Stack>
    </Paper>
  );
}

function DocumentsWorkspace({ direction, t }: { direction: Direction; t: (typeof copy)[Locale] }) {
  const defaultBody =
    '{{order.number}}\n{{customer.name}}\n{{shipping.address}}\n{{order.totalMinor}}';
  const [templates, setTemplates] = useState<DocumentTemplate[]>([]);
  const [templateId, setTemplateId] = useState('');
  const [name, setName] = useState('Default invoice');
  const [companyName, setCompanyName] = useState('Woo Ops');
  const [body, setBody] = useState(defaultBody);
  const [format, setFormat] = useState<DocumentTemplate['format']>('a4');
  const [previewUrl, setPreviewUrl] = useState('');
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [batches, setBatches] = useState<DocumentBatchSummary[]>([]);
  const [batchDetails, setBatchDetails] = useState<Record<string, DocumentBatchDetails>>({});
  const [expandedBatchId, setExpandedBatchId] = useState('');
  const [batchesLoading, setBatchesLoading] = useState(true);
  const [batchActionId, setBatchActionId] = useState('');
  const [batchError, setBatchError] = useState('');

  useEffect(() => {
    let active = true;
    void fetch('/api/v1/document-templates', { credentials: 'include' })
      .then(async (response) => {
        if (!response.ok) throw new Error('DOCUMENT_TEMPLATES_LOAD_FAILED');
        return (await response.json()) as { items: DocumentTemplate[] };
      })
      .then((result) => {
        if (!active) return;
        setTemplates(result.items);
        const first = result.items[0];
        if (first) {
          setTemplateId(first.id);
          setName(first.name);
          setCompanyName(first.companyName);
          setBody(first.body);
          setFormat(first.format);
        }
      })
      .catch(() => {
        if (active) setError('DOCUMENT_TEMPLATES_LOAD_FAILED');
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  const loadBatches = async () => {
    const response = await fetch('/api/v1/document-jobs?limit=20', { credentials: 'include' });
    if (!response.ok) throw new Error('DOCUMENT_BATCHES_LOAD_FAILED');
    const result = (await response.json()) as { items?: DocumentBatchSummary[] };
    setBatches(result.items ?? []);
  };

  const loadBatchDetails = async (batchId: string) => {
    setBatchActionId(batchId);
    setBatchError('');
    try {
      const response = await fetch(`/api/v1/document-jobs/${encodeURIComponent(batchId)}`, {
        credentials: 'include',
      });
      if (!response.ok) throw new Error('DOCUMENT_BATCH_DETAILS_LOAD_FAILED');
      const result = (await response.json()) as DocumentBatchDetails & { items?: unknown[] };
      setBatchDetails((current) => ({ ...current, [batchId]: result }));
      setExpandedBatchId(batchId);
    } catch {
      setBatchError('DOCUMENT_BATCH_DETAILS_LOAD_FAILED');
    } finally {
      setBatchActionId('');
    }
  };

  const retryBatch = async (batchId: string) => {
    setBatchActionId(batchId);
    setBatchError('');
    try {
      const response = await fetch(
        `/api/v1/document-jobs/${encodeURIComponent(batchId)}/retry-failures`,
        {
          method: 'POST',
          credentials: 'include',
          headers: { 'content-type': 'application/json', 'x-csrf-token': csrfToken() },
        },
      );
      if (!response.ok) throw new Error('DOCUMENT_BATCH_RETRY_FAILED');
      await loadBatches();
      await loadBatchDetails(batchId);
    } catch {
      setBatchError('DOCUMENT_BATCH_RETRY_FAILED');
    } finally {
      setBatchActionId('');
    }
  };

  useEffect(() => {
    void loadBatches()
      .catch(() => setBatchError('DOCUMENT_BATCHES_LOAD_FAILED'))
      .finally(() => setBatchesLoading(false));
  }, []);

  useEffect(
    () => () => {
      if (previewUrl) URL.revokeObjectURL(previewUrl);
    },
    [previewUrl],
  );

  const csrfToken = () => document.cookie.match(/(?:^|;\s*)woo_ops_csrf=([^;]+)/u)?.[1] ?? '';
  const save = async () => {
    setSaving(true);
    setError('');
    try {
      const payload = {
        name,
        format,
        direction,
        locale: direction === 'rtl' ? 'ar-EG' : 'en-US',
        body,
        companyName,
      };
      const response = await fetch(
        templateId
          ? `/api/v1/document-templates/${encodeURIComponent(templateId)}`
          : '/api/v1/document-templates',
        {
          method: templateId ? 'PATCH' : 'POST',
          credentials: 'include',
          headers: {
            'content-type': 'application/json',
            ...(csrfToken() ? { 'x-csrf-token': csrfToken() } : {}),
          },
          body: JSON.stringify(payload),
        },
      );
      if (!response.ok) throw new Error('DOCUMENT_TEMPLATE_SAVE_FAILED');
      const result = (await response.json()) as { template: DocumentTemplate };
      setTemplates((current) =>
        templateId
          ? current.map((item) => (item.id === result.template.id ? result.template : item))
          : [result.template, ...current],
      );
      setTemplateId(result.template.id);
    } catch {
      setError('DOCUMENT_TEMPLATE_SAVE_FAILED');
    } finally {
      setSaving(false);
    }
  };
  const preview = async () => {
    if (!templateId) {
      setError('DOCUMENT_TEMPLATE_SAVE_FIRST');
      return;
    }
    setError('');
    try {
      const response = await fetch(
        `/api/v1/document-templates/${encodeURIComponent(templateId)}/preview`,
        {
          method: 'POST',
          credentials: 'include',
          headers: {
            'content-type': 'application/json',
            ...(csrfToken() ? { 'x-csrf-token': csrfToken() } : {}),
          },
          body: JSON.stringify({
            format,
            order: {
              id: 'preview-order',
              orderNumber: 'PREVIEW-001',
              currency: 'EGP',
              grandTotalMinor: '12500',
              billing: { first_name: 'Preview customer', phone: '01000000000' },
              shipping: { address_1: 'Preview street', city: 'Cairo' },
            },
          }),
        },
      );
      if (!response.ok) throw new Error('DOCUMENT_PREVIEW_FAILED');
      const nextUrl = URL.createObjectURL(await response.blob());
      setPreviewUrl((current) => {
        if (current) URL.revokeObjectURL(current);
        return nextUrl;
      });
    } catch {
      setError('DOCUMENT_PREVIEW_FAILED');
    }
  };

  return (
    <Stack data-testid="documents-workspace" className="app-l2661c5">
      <Box>
        <Typography variant="h4" component="h1" className="app-l2663c9">
          {t.documentsTitle}
        </Typography>
        <Typography className="app-l2666c9">{t.templateSafety}</Typography>
        <Typography variant="caption" dir="ltr" className="app-l2667c9">
          {t.templateTokens}
        </Typography>
      </Box>
      {error && <Alert severity="error">{error}</Alert>}
      {loading ? (
        <CircularProgress aria-label={t.loading} />
      ) : (
        <Stack className="app-l2675c9">
          <Paper variant="outlined" className="app-l2676c11">
            <Stack className="app-l2677c13">
              {templates.length > 0 && (
                <FormControl size="small">
                  <InputLabel id="document-template-label">{t.documentTemplateName}</InputLabel>
                  <Select
                    labelId="document-template-label"
                    value={templateId}
                    label={t.documentTemplateName}
                    onChange={(event) => {
                      const selectedTemplate = templates.find(
                        (item) => item.id === event.target.value,
                      );
                      setTemplateId(event.target.value);
                      if (selectedTemplate) {
                        setName(selectedTemplate.name);
                        setCompanyName(selectedTemplate.companyName);
                        setBody(selectedTemplate.body);
                        setFormat(selectedTemplate.format);
                      }
                    }}
                  >
                    {templates.map((item) => (
                      <MenuItem key={item.id} value={item.id}>
                        {item.name} v{item.version}
                      </MenuItem>
                    ))}
                  </Select>
                </FormControl>
              )}
              <TextField
                label={t.documentTemplateName}
                value={name}
                onChange={(event) => setName(event.target.value)}
                required
              />
              <TextField
                label={t.documentCompany}
                value={companyName}
                onChange={(event) => setCompanyName(event.target.value)}
                required
              />
              <FormControl size="small">
                <InputLabel id="document-format-label">{t.documentFormat}</InputLabel>
                <Select
                  labelId="document-format-label"
                  value={format}
                  label={t.documentFormat}
                  onChange={(event) => setFormat(event.target.value as DocumentTemplate['format'])}
                >
                  <MenuItem value="a4">A4</MenuItem>
                  <MenuItem value="a5">A5</MenuItem>
                  <MenuItem value="thermal-80mm">80mm</MenuItem>
                  <MenuItem value="label-100x150mm">80mm shipping roll</MenuItem>
                </Select>
              </FormControl>
              <TextField
                label={t.documentBody}
                value={body}
                onChange={(event) => setBody(event.target.value)}
                multiline
                minRows={8}
                inputProps={{ 'aria-label': t.documentBody }}
                helperText={t.templateTokens}
              />
              <Stack className="app-l2741c15">
                <Button variant="contained" onClick={() => void save()} disabled={saving}>
                  {saving ? <CircularProgress size={18} aria-label={t.loading} /> : t.saveTemplate}
                </Button>
                <Button
                  variant="outlined"
                  onClick={() => void preview()}
                  disabled={!templateId || saving}
                >
                  {t.previewDocument}
                </Button>
                <Button variant="text" onClick={() => window.print()} disabled={!previewUrl}>
                  {t.printDocument}
                </Button>
              </Stack>
            </Stack>
          </Paper>
          <Paper variant="outlined" className="app-l2758c11">
            {previewUrl ? (
              <Box
                component="iframe"
                title={t.previewDocument}
                src={previewUrl}
                className="app-l2760c15"
              />
            ) : (
              <Box className="app-l2769c15">
                <Typography className="app-l2770c17">{t.noTemplates}</Typography>
              </Box>
            )}
          </Paper>
        </Stack>
      )}
      <Paper variant="outlined" data-testid="document-batches" className="app-l2776c7">
        <Stack className="app-l2777c9">
          <Typography variant="h5" component="h2" className="app-l2778c11">
            {t.documentBatches}
          </Typography>
          {batchError && <Alert severity="error">{t.documentBatchesLoadFailed}</Alert>}
          {batchesLoading ? (
            <CircularProgress aria-label={t.loading} />
          ) : batches.length === 0 ? (
            <Typography className="app-l2785c13">{t.noDocumentBatches}</Typography>
          ) : (
            <TableContainer>
              <Table size="small">
                <TableHead>
                  <TableRow>
                    <TableCell>{t.documentBatchStatus}</TableCell>
                    <TableCell>{t.documentBatchProgress}</TableCell>
                    <TableCell>{t.documentBatchFormat}</TableCell>
                    <TableCell>{t.actions}</TableCell>
                  </TableRow>
                </TableHead>
                <TableBody>
                  {batches.map((batch) => (
                    <TableRow key={batch.id}>
                      <TableCell>
                        <Stack className="app-l2801c25">
                          <Chip label={batch.status} size="small" />
                          <Typography variant="caption" dir="ltr">
                            {batch.id}
                          </Typography>
                        </Stack>
                      </TableCell>
                      <TableCell dir="ltr">
                        {batch.processedCount}/{batch.totalCount} ({batch.succeededCount}{' '}
                        {batch.failedCount > 0 ? `+ ${batch.failedCount}` : ''})
                      </TableCell>
                      <TableCell dir="ltr">{batch.format}</TableCell>
                      <TableCell>
                        <Stack className="app-l2814c25">
                          <Button
                            size="small"
                            onClick={() => void loadBatchDetails(batch.id)}
                            disabled={batchActionId === batch.id}
                          >
                            {t.documentBatchDetails}
                          </Button>
                          {(batch.status === 'partial' || batch.status === 'failed') && (
                            <Button
                              size="small"
                              color="warning"
                              onClick={() => void retryBatch(batch.id)}
                              disabled={batchActionId === batch.id}
                            >
                              {t.retryDocumentBatch}
                            </Button>
                          )}
                        </Stack>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </TableContainer>
          )}
          {expandedBatchId && batchDetails[expandedBatchId] && (
            <Box>
              <Typography variant="subtitle1" className="app-l2842c15">
                {t.documentBatchDetails}: {expandedBatchId}
              </Typography>
              <Stack className="app-l2845c15">
                {batchDetails[expandedBatchId].artifacts.map((artifact) => (
                  <Button
                    key={artifact.id}
                    size="small"
                    variant="outlined"
                    component="a"
                    href={`/api/v1/document-artifacts/${encodeURIComponent(artifact.id)}?download=1`}
                    target="_blank"
                    rel="noreferrer"
                  >
                    {t.documentArtifactDownload}: {artifact.filename}
                  </Button>
                ))}
              </Stack>
            </Box>
          )}
        </Stack>
      </Paper>
    </Stack>
  );
}

type ExportProfileSummary = {
  id: string;
  name: string;
  description: string | null;
  active: boolean;
};
type ExportVersionSummary = {
  id: string;
  profileId: string;
  version: number;
  format: 'csv' | 'xlsx';
  rowMode: 'order' | 'line' | 'package' | 'carrier';
  columns: { key: string; label: string; type?: string }[];
  filenameTemplate: string;
};
type ExportBatchSummary = {
  id: string;
  status: 'queued' | 'running' | 'completed' | 'failed';
  format: 'csv' | 'xlsx';
  rowMode: string;
  orderCount: number;
  rowCount: number;
  filename: string | null;
  error: string | null;
  jobId: string | null;
  job?: { progress: number; status: string } | null;
};

const exportJobStatusLabel = (status: string, direction: Direction): string => {
  const labels: Record<string, TranslationKey> = {
    queued: 'labels.exportStatus.queued',
    running: 'labels.exportStatus.running',
    completed: 'labels.exportStatus.completed',
    partial: 'labels.exportStatus.partial',
    failed: 'labels.exportStatus.failed',
    cancelled: 'labels.exportStatus.cancelled',
  };
  const key = labels[status];
  return key ? tr(direction === 'rtl' ? 'ar' : 'en', key) : status;
};

const documentFormatLabel = (format: DocumentTemplate['format'], direction: Direction): string => {
  const labels: Record<DocumentTemplate['format'], TranslationKey> = {
    a4: 'labels.documentFormat.a4',
    a5: 'labels.documentFormat.a5',
    'thermal-80mm': 'labels.documentFormat.thermal80mm',
    'label-100x150mm': 'labels.documentFormat.shippingLabel80mm',
  };
  return tr(direction === 'rtl' ? 'ar' : 'en', labels[format]);
};

const documentArtifactLabel = (artifact: DocumentArtifactSummary, direction: Direction): string => {
  const labels: Record<DocumentArtifactSummary['kind'], TranslationKey> = {
    'merged-pdf': 'labels.documentArtifact.mergedPdf',
    zip: 'labels.documentArtifact.zip',
    'order-pdf': 'labels.documentArtifact.orderPdf',
    manifest: 'labels.documentArtifact.manifest',
  };
  return tr(direction === 'rtl' ? 'ar' : 'en', labels[artifact.kind]);
};

const documentBatchErrorLabel = (error: string, direction: Direction): string => {
  if (error === 'DOCUMENT_RENDERER_UNAVAILABLE')
    return tr(direction === 'rtl' ? 'ar' : 'en', 'inline.app.documentRendererUnavailable');
  if (error === 'DOCUMENT_BATCH_ALL_ITEMS_FAILED')
    return tr(direction === 'rtl' ? 'ar' : 'en', 'inline.app.documentBatchAllItemsFailed');
  return error;
};

function ExportsWorkspace({
  direction,
  t,
  savedViews,
  currentOrderQuery,
  historyOnly = false,
  canDeleteHistory = false,
  canReadExcel = true,
  canWriteExcel = true,
  canReadDocuments = true,
  canWriteDocuments = true,
}: {
  direction: Direction;
  t: (typeof copy)[Locale];
  savedViews: SavedOrderView[];
  currentOrderQuery: JsonRecord;
  historyOnly?: boolean;
  canDeleteHistory?: boolean;
  canReadExcel?: boolean;
  canWriteExcel?: boolean;
  canReadDocuments?: boolean;
  canWriteDocuments?: boolean;
}) {
  const [profileId, setProfileId] = useState('');
  const [versionId, setVersionId] = useState('');
  const [selectionSource, setSelectionSource] = useState('current');
  const [documentBatches, setDocumentBatches] = useState<DocumentBatchSummary[]>([]);
  const [documentArtifacts, setDocumentArtifacts] = useState<
    Record<string, DocumentArtifactSummary[]>
  >({});
  const [documentFilesBatchId, setDocumentFilesBatchId] = useState<string | null>(null);
  const [documentFileSearch, setDocumentFileSearch] = useState('');
  const [documentFilePage, setDocumentFilePage] = useState(0);
  const [loading, setLoading] = useState(false);
  const [message, setMessage] = useState('');
  const [historyTab, setHistoryTab] = useState<ExportHistoryTab>(exportHistoryTabFromLocation);
  const activeHistoryTab =
    historyTab === 'documents' && canReadDocuments
      ? 'documents'
      : canReadExcel
        ? 'spreadsheets'
        : 'documents';
  const [spreadsheetHistoryOpen, setSpreadsheetHistoryOpen] = useState(false);
  const spreadsheetLocale = direction === 'rtl' ? 'ar' : 'en';
  const visibleDocumentArtifacts = documentFilesBatchId
    ? (documentArtifacts[documentFilesBatchId] ?? [])
    : [];
  const individualDocumentArtifacts = visibleDocumentArtifacts.filter(
    (artifact) =>
      artifact.kind === 'order-pdf' &&
      artifact.filename.toLocaleLowerCase().includes(documentFileSearch.trim().toLocaleLowerCase()),
  );
  const documentFilePageSize = 20;
  const documentFilePageCount = Math.max(
    1,
    Math.ceil(individualDocumentArtifacts.length / documentFilePageSize),
  );
  const pagedDocumentArtifacts = individualDocumentArtifacts.slice(
    documentFilePage * documentFilePageSize,
    (documentFilePage + 1) * documentFilePageSize,
  );

  const selectHistoryTab = (value: ExportHistoryTab) => {
    setHistoryTab(value);
    const url = new URL(window.location.href);
    if (value === 'documents') url.searchParams.set('history', 'documents');
    else url.searchParams.delete('history');
    window.history.replaceState(
      window.history.state,
      '',
      `${url.pathname}${url.search}${url.hash}`,
    );
  };

  const loadDocumentBatches = async (force = false) => {
    const body = await cachedGetJson<{ items?: DocumentBatchSummary[] }>(
      '/api/v1/document-jobs?limit=30',
      15_000,
      force,
    );
    setDocumentBatches(body.items ?? []);
  };

  const loadProfiles = async () => {
    const body = await cachedGetJson<{ items?: ExportProfileSummary[] }>(
      '/api/v1/export-profiles',
      60_000,
    );
    const items = body.items ?? [];
    let nextProfile =
      items.find((item) => item.name === 'Woo Ops Orders') ??
      items.find((item) => item.active) ??
      items[0];
    if (!nextProfile) {
      const response = await fetch('/api/v1/export-profiles', {
        method: 'POST',
        credentials: 'include',
        headers: { 'content-type': 'application/json', 'x-csrf-token': csrfToken() },
        body: JSON.stringify({
          name: 'Woo Ops Orders',
          description: 'Ready-made operational order spreadsheet',
        }),
      });
      if (!response.ok) throw new Error('EXPORT_PROFILE_CREATE_FAILED');
      nextProfile = ((await response.json()) as { profile: ExportProfileSummary }).profile;
    }
    setProfileId(nextProfile.id);
  };

  const loadVersions = async (nextProfileId: string) => {
    if (!nextProfileId) {
      setVersionId('');
      return;
    }
    const body = await cachedGetJson<{ items?: ExportVersionSummary[] }>(
      `/api/v1/export-profiles/${encodeURIComponent(nextProfileId)}/versions`,
      60_000,
    );
    const items = body.items ?? [];
    let version = items.find((item) => item.format === 'xlsx' && item.rowMode === 'order');
    if (!version) {
      const response = await fetch(
        `/api/v1/export-profiles/${encodeURIComponent(nextProfileId)}/versions`,
        {
          method: 'POST',
          credentials: 'include',
          headers: { 'content-type': 'application/json', 'x-csrf-token': csrfToken() },
          body: JSON.stringify({
            format: 'xlsx',
            rowMode: 'order',
            columns: [
              { key: 'orderNumber', label: t.orderNumber, type: 'text' },
              { key: 'customerName', label: t.customer, type: 'text' },
              { key: 'customerPhone', label: t.phone, type: 'text' },
              { key: 'shipping.address_1', label: t.address, type: 'text' },
              { key: 'shipping.state', label: t.governorateFilter, type: 'text' },
              { key: 'shippingMethodTitle', label: t.shippingMethod, type: 'text' },
              { key: 'paymentMethodTitle', label: t.payment, type: 'text' },
              { key: 'remoteStatus', label: t.remoteStatus, type: 'text' },
              {
                key: 'remoteExportStatus',
                label: tr(direction === 'rtl' ? 'ar' : 'en', 'inline.app.wooExportStatus'),
                type: 'text',
              },
              { key: 'exportState', label: t.exportState, type: 'text' },
              { key: 'grandTotalMinor', label: t.total, type: 'money' },
              { key: 'createdAt', label: t.created, type: 'date' },
            ],
            filenameTemplate: 'woo-orders-{date}-{format}',
            config: { required: ['orderNumber', 'customerName', 'customerPhone'] },
          }),
        },
      );
      if (!response.ok) throw new Error('EXPORT_VERSION_CREATE_FAILED');
      version = ((await response.json()) as { version: ExportVersionSummary }).version;
    }
    setVersionId(version.id);
  };

  useEffect(() => {
    setLoading(true);
    void Promise.all([
      ...(historyOnly || !canWriteExcel ? [] : [loadProfiles()]),
      ...(canReadDocuments ? [loadDocumentBatches(true)] : []),
    ])
      .catch(() => setMessage('EXPORT_LOAD_FAILED'))
      .finally(() => setLoading(false));
  }, []);

  useEffect(() => {
    void loadVersions(profileId).catch(() => setMessage('EXPORT_VERSIONS_LOAD_FAILED'));
  }, [profileId]);

  const createSelectionFromSource = async (): Promise<string> => {
    const saved = savedViews.find((item) => item.id === selectionSource.replace(/^saved:/u, ''));
    const query =
      selectionSource === 'all'
        ? { sort: { field: 'remoteCreatedAt', direction: 'desc' } }
        : saved
          ? { ...saved.query, ...(saved.sort ? { sort: saved.sort } : {}) }
          : currentOrderQuery;
    const response = await fetch('/api/v1/selections', {
      method: 'POST',
      credentials: 'include',
      headers: { 'content-type': 'application/json', 'x-csrf-token': csrfToken() },
      body: JSON.stringify({ mode: 'query', query }),
    });
    if (!response.ok) throw new Error('SELECTION_CREATE_FAILED');
    const body = (await response.json()) as { selection: { id: string } };
    return body.selection.id;
  };

  const createBatch = async () => {
    if (!versionId) return;
    setLoading(true);
    try {
      const nextSelectionId = await createSelectionFromSource();
      const response = await fetch('/api/v1/export-batches', {
        method: 'POST',
        credentials: 'include',
        headers: { 'content-type': 'application/json', 'x-csrf-token': csrfToken() },
        body: JSON.stringify({
          selectionId: nextSelectionId,
          profileVersionId: versionId,
          idempotencyKey: `web-export-${Date.now()}`,
        }),
      });
      if (!response.ok) throw new Error('EXPORT_CREATE_FAILED');
      const body = (await response.json()) as { batch: ExportBatchSummary };
      setMessage(tr(spreadsheetLocale, 'spreadsheetHistory.preparing'));
      await downloadWhenSpreadsheetReady(body.batch.id);
      setMessage(tr(spreadsheetLocale, 'spreadsheetHistory.ready'));
    } catch (error) {
      setMessage(
        error instanceof Error && error.message === 'EXPORT_DOWNLOAD_TIMEOUT'
          ? tr(spreadsheetLocale, 'spreadsheetHistory.timeout')
          : 'EXPORT_CREATE_FAILED',
      );
    } finally {
      setLoading(false);
    }
  };

  const retryDocumentBatch = async (batchId: string) => {
    setLoading(true);
    try {
      const response = await fetch(
        `/api/v1/document-jobs/${encodeURIComponent(batchId)}/retry-failures`,
        {
          method: 'POST',
          credentials: 'include',
          headers: { 'content-type': 'application/json', 'x-csrf-token': csrfToken() },
        },
      );
      if (!response.ok) throw new Error('DOCUMENT_RETRY_FAILED');
      await loadDocumentBatches(true);
      setMessage(tr(direction === 'rtl' ? 'ar' : 'en', 'inline.app.failedFilesQueuedAgain'));
    } catch {
      setMessage('DOCUMENT_RETRY_FAILED');
    } finally {
      setLoading(false);
    }
  };

  return (
    <Stack data-testid="exports-workspace" dir={direction} className="app-l3209c5">
      <Box>
        <Typography
          variant={historyOnly ? 'h6' : 'h4'}
          component={historyOnly ? 'h2' : 'h1'}
          className="app-l3211c9"
        >
          {historyOnly
            ? tr(direction === 'rtl' ? 'ar' : 'en', 'inline.app.exportAndPrintCommands')
            : t.exportsTitle}
        </Typography>
        <Typography className="app-l3220c9">
          {historyOnly
            ? tr(
                direction === 'rtl' ? 'ar' : 'en',
                'inline.app.trackJobsAndDownloadExcelPdfInvoicesThermalReceiptsOrShippingLab',
              )
            : t.exportsSubtitle}
        </Typography>
      </Box>
      {message && <Alert severity={message.endsWith('FAILED') ? 'error' : 'info'}>{message}</Alert>}
      <Paper variant="outlined" className="app-l3230c7">
        <Tabs
          value={activeHistoryTab}
          onChange={(_event, value: ExportHistoryTab) => selectHistoryTab(value)}
          variant="scrollable"
          scrollButtons="auto"
          aria-label={tr(direction === 'rtl' ? 'ar' : 'en', 'inline.app.exportCommandTypes')}
        >
          <Tab value="spreadsheets" label="Excel" disabled={!canReadExcel} />
          <Tab
            value="documents"
            disabled={!canReadDocuments}
            label={tr(direction === 'rtl' ? 'ar' : 'en', 'inline.app.invoicesPrint')}
          />
        </Tabs>
      </Paper>
      {!historyOnly && canReadExcel && (
        <Paper variant="outlined" className="app-l3246c9">
          <Stack className="app-l3247c11">
            <Typography variant="h6" component="h2" className="app-l3248c13">
              {t.createExport}
            </Typography>
            <Stack className="app-l3251c13">
              <FormControl size="small" className="app-l3252c15">
                <InputLabel id="export-source-label">
                  {tr(direction === 'rtl' ? 'ar' : 'en', 'inline.app.ordersToExport')}
                </InputLabel>
                <Select
                  labelId="export-source-label"
                  label={tr(direction === 'rtl' ? 'ar' : 'en', 'inline.app.ordersToExport')}
                  value={selectionSource}
                  onChange={(event) => setSelectionSource(event.target.value)}
                >
                  <MenuItem value="current">
                    {tr(direction === 'rtl' ? 'ar' : 'en', 'inline.app.currentOrdersFilter')}
                  </MenuItem>
                  <MenuItem value="all">
                    {tr(direction === 'rtl' ? 'ar' : 'en', 'inline.app.allOrders')}
                  </MenuItem>
                  {savedViews.map((saved) => (
                    <MenuItem key={saved.id} value={`saved:${saved.id}`}>
                      {tr(direction === 'rtl' ? 'ar' : 'en', 'inline.app.savedFilter')}
                      {saved.name}
                    </MenuItem>
                  ))}
                </Select>
              </FormControl>
              <Button
                variant="contained"
                onClick={() => void createBatch()}
                disabled={loading || !versionId || !canWriteExcel}
              >
                {loading ? (
                  <CircularProgress size={18} aria-label={t.loading} />
                ) : (
                  tr(direction === 'rtl' ? 'ar' : 'en', 'inline.app.exportExcel')
                )}
              </Button>
              <Button
                variant="outlined"
                className="spreadsheet-history__trigger"
                onClick={() => setSpreadsheetHistoryOpen(true)}
              >
                {tr(spreadsheetLocale, 'spreadsheetHistory.button')}
              </Button>
            </Stack>
          </Stack>
        </Paper>
      )}
      <SpreadsheetHistoryDialog
        open={spreadsheetHistoryOpen}
        locale={spreadsheetLocale}
        canDelete={canDeleteHistory}
        onClose={() => setSpreadsheetHistoryOpen(false)}
      />
      <Paper
        variant="outlined"
        hidden={activeHistoryTab !== 'documents'}
        className="app-export-history-panel"
        data-testid="export-document-jobs"
      >
        <Stack className="app-l3378c9">
          <Box>
            <Typography variant="h6" component="h2" className="app-l3380c13">
              {tr(direction === 'rtl' ? 'ar' : 'en', 'inline.app.invoiceAndPrintCommands')}
            </Typography>
            <Typography variant="body2" className="app-l3383c13">
              {tr(
                direction === 'rtl' ? 'ar' : 'en',
                'inline.app.thermalReceiptsShippingLabelsAndPdfJobsCreatedFromOrders',
              )}
            </Typography>
          </Box>
          <Button size="small" onClick={() => void loadDocumentBatches(true)} disabled={loading}>
            {t.refresh}
          </Button>
        </Stack>
        <TableContainer>
          <Table
            size="small"
            aria-label={tr(direction === 'rtl' ? 'ar' : 'en', 'inline.app.documentJobs')}
          >
            <TableHead>
              <TableRow>
                <TableCell>{t.status}</TableCell>
                <TableCell>{t.format}</TableCell>
                <TableCell>{t.total}</TableCell>
                <TableCell>{t.actions}</TableCell>
              </TableRow>
            </TableHead>
            <TableBody>
              {documentBatches.map((batch) => (
                <TableRow key={batch.id}>
                  <TableCell>
                    <Stack className="app-l3411c21">
                      <Chip
                        size="small"
                        label={exportJobStatusLabel(batch.status, direction)}
                        color={
                          batch.status === 'completed'
                            ? 'success'
                            : batch.status === 'failed'
                              ? 'error'
                              : batch.status === 'partial'
                                ? 'warning'
                                : 'default'
                        }
                      />
                      {batch.status === 'failed' && batch.error && (
                        <Typography variant="caption" color="error">
                          {documentBatchErrorLabel(batch.error, direction)}
                        </Typography>
                      )}
                    </Stack>
                  </TableCell>
                  <TableCell>{documentFormatLabel(batch.format, direction)}</TableCell>
                  <TableCell dir="ltr">
                    {batch.succeededCount}/{batch.totalCount}
                  </TableCell>
                  <TableCell>
                    <Stack className="app-l3437c21">
                      <Button
                        size="small"
                        onClick={() =>
                          void fetch(`/api/v1/document-jobs/${encodeURIComponent(batch.id)}`, {
                            credentials: 'include',
                          })
                            .then(async (response) => {
                              if (!response.ok) throw new Error('DOCUMENT_JOB_LOAD_FAILED');
                              const body = (await response.json()) as DocumentBatchDetails;
                              setDocumentArtifacts((current) => ({
                                ...current,
                                [batch.id]: body.artifacts ?? [],
                              }));
                              setDocumentFileSearch('');
                              setDocumentFilePage(0);
                              setDocumentFilesBatchId(batch.id);
                            })
                            .catch(() => setMessage('DOCUMENT_JOB_LOAD_FAILED'))
                        }
                      >
                        {tr(direction === 'rtl' ? 'ar' : 'en', 'inline.app.showFiles')}
                      </Button>
                      {(batch.status === 'partial' || batch.status === 'failed') && (
                        <Button
                          size="small"
                          color="warning"
                          onClick={() => void retryDocumentBatch(batch.id)}
                          disabled={loading || !canWriteDocuments}
                        >
                          {t.retryDocumentBatch}
                        </Button>
                      )}
                    </Stack>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </TableContainer>
        {documentBatches.length === 0 && (
          <Typography className="app-l3478c11">{t.noData}</Typography>
        )}
      </Paper>
      <Dialog
        open={documentFilesBatchId !== null}
        onClose={() => setDocumentFilesBatchId(null)}
        fullWidth
        PaperProps={{
          dir: direction,
          className: 'document-files-dialog__paper',
        }}
      >
        <DialogTitle className="document-files-dialog__title">
          {tr(direction === 'rtl' ? 'ar' : 'en', 'inline.app.documentFiles')}
        </DialogTitle>
        <DialogContent className="document-files-dialog__content">
          <Box className="document-files-dialog__primary-actions">
            {visibleDocumentArtifacts
              .filter((artifact) => artifact.kind === 'zip' || artifact.kind === 'merged-pdf')
              .sort((left, right) => (left.kind === 'zip' ? -1 : right.kind === 'zip' ? 1 : 0))
              .map((artifact) => (
                <Button
                  key={artifact.id}
                  variant={artifact.kind === 'zip' ? 'contained' : 'outlined'}
                  component="a"
                  href={`/api/v1/document-artifacts/${encodeURIComponent(artifact.id)}?download=1`}
                  target="_blank"
                  rel="noreferrer"
                >
                  {documentArtifactLabel(artifact, direction)}
                </Button>
              ))}
          </Box>
          <Typography variant="subtitle2" className="document-files-dialog__section-title">
            {tr(direction === 'rtl' ? 'ar' : 'en', 'inline.app.individualFiles', {
              count: individualDocumentArtifacts.length,
            })}
          </Typography>
          <TextField
            fullWidth
            size="small"
            value={documentFileSearch}
            onChange={(event) => {
              setDocumentFileSearch(event.target.value);
              setDocumentFilePage(0);
            }}
            placeholder={tr(direction === 'rtl' ? 'ar' : 'en', 'inline.app.searchDocumentFiles')}
            className="document-files-dialog__search"
          />
          <TableContainer
            component={Paper}
            variant="outlined"
            className="document-files-dialog__table"
          >
            <Table size="small">
              <TableBody>
                {pagedDocumentArtifacts.map((artifact) => (
                  <TableRow key={artifact.id}>
                    <TableCell dir="ltr" className="document-files-dialog__filename">
                      {artifact.filename}
                    </TableCell>
                    <TableCell className="document-files-dialog__download">
                      <Button
                        size="small"
                        component="a"
                        href={`/api/v1/document-artifacts/${encodeURIComponent(artifact.id)}?download=1`}
                        target="_blank"
                        rel="noreferrer"
                      >
                        {tr(direction === 'rtl' ? 'ar' : 'en', 'inline.app.download')}
                      </Button>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </TableContainer>
          {pagedDocumentArtifacts.length === 0 && (
            <Typography className="document-files-dialog__empty">
              {tr(direction === 'rtl' ? 'ar' : 'en', 'inline.app.noMatchingDocumentFiles')}
            </Typography>
          )}
          {documentFilePageCount > 1 && (
            <Stack className="document-files-dialog__pagination">
              <Button
                size="small"
                disabled={documentFilePage === 0}
                onClick={() => setDocumentFilePage((page) => Math.max(0, page - 1))}
              >
                {tr(direction === 'rtl' ? 'ar' : 'en', 'inline.app.previousPage')}
              </Button>
              <Typography variant="body2" dir="ltr">
                {documentFilePage + 1} / {documentFilePageCount}
              </Typography>
              <Button
                size="small"
                disabled={documentFilePage + 1 >= documentFilePageCount}
                onClick={() =>
                  setDocumentFilePage((page) => Math.min(documentFilePageCount - 1, page + 1))
                }
              >
                {tr(direction === 'rtl' ? 'ar' : 'en', 'inline.app.nextPage')}
              </Button>
            </Stack>
          )}
        </DialogContent>
        <DialogActions className="document-files-dialog__actions">
          <Button onClick={() => setDocumentFilesBatchId(null)}>{t.close}</Button>
        </DialogActions>
      </Dialog>
    </Stack>
  );
}

type AppView =
  | 'orders'
  | 'catalog'
  | 'manual'
  | 'manual-create'
  | 'analytics'
  | 'exports'
  | 'finance'
  | 'crm'
  | 'woo-plus'
  | AdminSection;
type AuthStatus = 'checking' | 'authenticated' | 'unauthenticated';

const viewFromPath = (path: string): AppView => {
  if (path.startsWith('/connections/woocommerce/callback')) return 'connections';
  const value = path.replace(/^\//u, '').split('/')[0];
  const supported: AppView[] = [
    'orders',
    'catalog',
    'manual',
    'manual-create',
    'finance',
    'crm',
    'woo-plus',
    'analytics',
    'exports',
    'overview',
    'connections',
    'field-mappings',
    'settings',
    'members',
    'operations',
    'users',
  ];
  return supported.includes(value as AppView) ? (value as AppView) : 'orders';
};

const pathForView = (view: AppView): string => (view === 'orders' ? '/' : `/${view}`);

const initialUserView = (user: AuthenticatedUser): AppView => {
  const candidates: readonly [AppView, AdminPermission][] = [
    ['orders', 'orders:read'],
    ['catalog', 'catalog:read'],
    ['members', 'customers:read'],
    ['overview', 'analytics:read'],
    ['exports', 'exports:read'],
    ['exports', 'documents:read'],
    ['connections', 'connections:read'],
    ['settings', 'settings:read'],
    ['operations', 'operations:read'],
  ];
  return candidates.find(([, permission]) => hasAdminPermission(user, permission))?.[0] ?? 'orders';
};

export function App({
  locale,
  direction,
  onToggleLocale,
  onLocaleChange,
}: {
  locale: Locale;
  direction: Direction;
  onToggleLocale: () => void;
  onLocaleChange: (locale: Locale) => void;
}) {
  const t = copy[locale];
  const [authStatus, setAuthStatus] = useState<AuthStatus>('checking');
  const [authUser, setAuthUser] = useState<AuthenticatedUser | null>(null);
  const [sessionMessage, setSessionMessage] = useState('');
  const [search, setSearch] = useState('');
  const [status, setStatus] = useState(() =>
    viewFromPath(window.location.pathname) === 'manual' ? '' : 'processing',
  );
  const [filters, setFilters] = useState<OrderFilters>(emptyOrderFilters);
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [savedFiltersOpen, setSavedFiltersOpen] = useState(false);
  const [orders, setOrders] = useState<Order[]>([]);
  const [orderFacets, setOrderFacets] = useState<NonNullable<QueryResponse['facets']>>([]);
  const [catalogOptions, setCatalogOptions] = useState<CatalogItemView[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [hasMore, setHasMore] = useState(false);
  const [totalCount, setTotalCount] = useState(0);
  const [selected, setSelected] = useState<Order | null>(null);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set());
  const [selectAllMatching, setSelectAllMatching] = useState(false);
  const [selectionMessage, setSelectionMessage] = useState('');
  const [outputDialogOpen, setOutputDialogOpen] = useState(false);
  const [manualImportOpen, setManualImportOpen] = useState(false);
  const [spreadsheetHistoryOpen, setSpreadsheetHistoryOpen] = useState(false);
  const [selectionError, setSelectionError] = useState(false);
  const [exportHistoryRevision, setExportHistoryRevision] = useState(0);
  const [viewName, setViewName] = useState('');
  const [savedViews, setSavedViews] = useState<SavedOrderView[]>([]);
  const [selectedSavedViewId, setSelectedSavedViewId] = useState('');
  const [activeSavedQuery, setActiveSavedQuery] = useState<JsonRecord | null>(null);
  const [appliedOrderQuery, setAppliedOrderQuery] = useState<JsonRecord | null>(null);
  const [visibleColumns, setVisibleColumns] = useState<string[]>(() =>
    viewFromPath(window.location.pathname) === 'manual'
      ? [...defaultManualOrderColumns]
      : [...defaultOrderColumns],
  );
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(false);
  const [authRequired, setAuthRequired] = useState(false);
  const [view, setViewState] = useState<AppView>(() => viewFromPath(window.location.pathname));
  const [orderSource, setOrderSource] = useState<'woo' | 'manual'>(() =>
    viewFromPath(window.location.pathname) === 'manual' ? 'manual' : 'woo',
  );
  const orderRequestSequence = useRef(0);
  const [connectionNotice, setConnectionNotice] = useState(() => {
    if (!window.location.pathname.startsWith('/connections/woocommerce/callback')) return '';
    return new URLSearchParams(window.location.search).get('success') === '1'
      ? 'success'
      : 'denied';
  });
  useEffect(() => {
    if (window.location.pathname.startsWith('/connections/woocommerce/callback'))
      window.history.replaceState({}, '', '/connections');
  }, []);

  const resetOrderWorkspace = (source: 'woo' | 'manual') => {
    orderRequestSequence.current += 1;
    setOrderSource(source);
    setStatus(source === 'woo' ? 'processing' : '');
    setSearch('');
    setFilters(emptyOrderFilters());
    setActiveSavedQuery(null);
    setAppliedOrderQuery(null);
    setSelectedSavedViewId('');
    setVisibleColumns(
      source === 'manual' ? [...defaultManualOrderColumns] : [...defaultOrderColumns],
    );
    setSelectedIds(new Set());
    setSelectAllMatching(false);
    setSelectionMessage('');
    setSelectionError(false);
    setOutputDialogOpen(false);
    setSelected(null);
    setOrders([]);
    setOrderFacets([]);
    setTotalCount(0);
    setCursor(null);
    setHasMore(false);
  };

  const setView = (next: AppView, search = '') => {
    if (
      (next === 'orders' || next === 'manual') &&
      (next === 'manual' ? 'manual' : 'woo') !== orderSource
    )
      resetOrderWorkspace(next === 'manual' ? 'manual' : 'woo');
    setViewState(next);
    const nextPath = pathForView(next);
    if (window.location.pathname !== nextPath || search)
      window.history.pushState({}, '', nextPath + search);
  };

  useEffect(() => {
    const onPopState = () => {
      const next = viewFromPath(window.location.pathname);
      if (next === 'orders' || next === 'manual')
        resetOrderWorkspace(next === 'manual' ? 'manual' : 'woo');
      setViewState(next);
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  useEffect(() => {
    let active = true;
    void fetch('/api/v1/auth/session', { credentials: 'include' })
      .then(async (response) => {
        if (!active) return;
        if (!response.ok) {
          setAuthStatus('unauthenticated');
          return;
        }
        const body = (await response.json()) as { user: AuthenticatedUser };
        setAuthUser(body.user);
        setAuthStatus('authenticated');
        if (window.location.pathname === '/' && !hasAdminPermission(body.user, 'orders:read'))
          setView(initialUserView(body.user));
      })
      .catch(() => {
        if (active) setAuthStatus('unauthenticated');
      });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    if (authStatus !== 'authenticated') return;
    const timer = window.setInterval(
      () => {
        void fetch('/api/v1/auth/session', { credentials: 'include' })
          .then(async (response) => {
            if (response.status === 401) expireSession();
            else if (response.ok)
              setAuthUser(((await response.json()) as { user: AuthenticatedUser }).user);
          })
          .catch(() => undefined);
      },
      5 * 60 * 1000,
    );
    return () => window.clearInterval(timer);
  }, [authStatus, locale]);

  const expireSession = () => {
    clearReadCache();
    setAuthUser(null);
    setAuthStatus('unauthenticated');
    setSessionMessage(sessionExpiredLabel(locale));
  };

  const logout = async () => {
    try {
      await fetch('/api/v1/auth/logout', {
        method: 'POST',
        credentials: 'include',
        headers: { 'content-type': 'application/json', 'x-csrf-token': csrfToken() },
        body: '{}',
      });
    } finally {
      clearReadCache();
      setAuthUser(null);
      setAuthStatus('unauthenticated');
    }
  };

  const orderFilter = useMemo(() => {
    const leaves: JsonRecord[] = [];
    if (status)
      leaves.push({
        field: orderSource === 'manual' ? 'localStatus' : 'remoteStatus',
        operator: 'equals',
        value: status,
      });
    if (filters.source) leaves.push({ field: 'source', operator: 'equals', value: filters.source });
    if (filters.exportState)
      leaves.push({ field: 'exportState', operator: 'equals', value: filters.exportState });
    if (filters.paymentMethod)
      leaves.push({ field: 'paymentMethod', operator: 'contains', value: filters.paymentMethod });
    if (filters.shippingMethod)
      leaves.push({ field: 'shippingMethod', operator: 'contains', value: filters.shippingMethod });
    if (filters.governorate)
      leaves.push({ field: 'governorate', operator: 'contains', value: filters.governorate });
    if (filters.posLocation)
      leaves.push({ field: 'posLocation', operator: 'contains', value: filters.posLocation });
    if (filters.product)
      leaves.push({ field: 'product', operator: 'contains', value: filters.product });
    if (orderSource === 'woo' && filters.productStockStatus)
      leaves.push({
        field: 'productStockStatus',
        operator: 'equals',
        value: filters.productStockStatus,
      });
    if (filters.category)
      leaves.push({ field: 'category', operator: 'contains-any', value: [filters.category] });
    if (filters.author)
      leaves.push({ field: 'author', operator: 'contains-any', value: [filters.author] });
    if (filters.from || filters.to) {
      const from = filters.from ? `${filters.from}T00:00:00.000Z` : '1970-01-01T00:00:00.000Z';
      const to = filters.to ? `${filters.to}T23:59:59.999Z` : '9999-12-31T23:59:59.999Z';
      leaves.push({
        field: orderSource === 'manual' ? 'createdAt' : 'remoteCreatedAt',
        operator: 'between',
        value: [from, to],
      });
    }
    if (leaves.length === 0) return undefined;
    return leaves.length === 1 ? leaves[0] : { op: 'and', children: leaves };
  }, [filters, status, orderSource]);
  const orderSort = {
    field: orderSource === 'manual' ? 'createdAt' : 'remoteCreatedAt',
    direction: 'desc',
  };
  const draftOrderQuery = { search: search || undefined, filter: orderFilter };
  const currentOrderQuery =
    appliedOrderQuery ??
    scopeQueryToOrderSource({ ...draftOrderQuery, sort: orderSort }, orderSource);

  const loadOrders = async (append = false, queryOverride?: JsonRecord) => {
    const requestSequence = ++orderRequestSequence.current;
    const source = orderSource;
    const query = queryOverride
      ? scopeQueryToOrderSource({ ...queryOverride, sort: orderSort }, source)
      : currentOrderQuery;
    setLoading(true);
    setError(false);
    setAuthRequired(false);
    try {
      const response = await fetch('/api/v1/orders/query', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({
          search: query.search,
          filter: query.filter,
          includeFacets: !append,
          cursor: append ? cursor : null,
          limit: 50,
          sort: query.sort,
        }),
      });
      if (!response.ok) {
        if (response.status === 401) setAuthRequired(true);
        throw new Error('ORDER_QUERY_FAILED');
      }
      const body = (await response.json()) as QueryResponse;
      if (requestSequence !== orderRequestSequence.current) return;
      setOrders((previous) => uniqueById(append ? [...previous, ...body.items] : body.items));
      setCursor(body.nextCursor);
      setHasMore(
        body.hasMore && Boolean(body.nextCursor) && (!append || cursor !== body.nextCursor),
      );
      setTotalCount(body.totalCount ?? body.items.length);
      if (!append) {
        setAppliedOrderQuery(query);
        setOrderFacets(body.facets ?? []);
        setSelectedIds(new Set());
        setSelectAllMatching(false);
        setSelectionMessage('');
      }
    } catch {
      if (requestSequence !== orderRequestSequence.current) return;
      setError(true);
      if (!append) setOrders([]);
    } finally {
      if (requestSequence === orderRequestSequence.current) setLoading(false);
    }
  };

  const loadSavedViews = async () => {
    try {
      const response = await fetch('/api/v1/saved-views', { credentials: 'include' });
      if (!response.ok) return;
      const body = (await response.json()) as { items: SavedOrderView[] };
      setSavedViews(body.items ?? []);
    } catch {
      // Saved views are optional and never prevent the order workspace from loading.
    }
  };

  const facetValues = (field: string): string[] =>
    orderFacets.find((facet) => facet.field === field)?.values.map((item) => item.value) ?? [];

  const needsOrderFilters = view === 'orders' || view === 'manual';
  const needsSavedViews = needsOrderFilters || view === 'exports';
  useEffect(() => {
    if (authStatus !== 'authenticated' || !needsOrderFilters) return;
    const controller = new AbortController();
    void fetch('/api/v1/catalog?limit=100&kind=product', {
      credentials: 'include',
      signal: controller.signal,
    })
      .then(async (response) => {
        if (!response.ok) return;
        const body = (await response.json()) as { items: CatalogItemView[] };
        setCatalogOptions(body.items ?? []);
      })
      .catch(() => undefined);
    return () => controller.abort();
  }, [authStatus, needsOrderFilters]);

  const saveCurrentView = async () => {
    if (!viewName.trim()) return;
    try {
      const response = await fetch('/api/v1/saved-views', {
        method: 'POST',
        credentials: 'include',
        headers: { 'content-type': 'application/json', 'x-csrf-token': csrfToken() },
        body: JSON.stringify({
          name: viewName.trim(),
          query: scopeQueryToOrderSource(
            { search: search || undefined, filter: orderFilter },
            orderSource,
          ),
          sort: {
            field: orderSource === 'manual' ? 'createdAt' : 'remoteCreatedAt',
            direction: 'desc',
          },
          columns: visibleColumns,
          pageSize: 50,
          visibility: 'private',
        }),
      });
      if (!response.ok) throw new Error('SAVED_VIEW_FAILED');
      const body = (await response.json()) as { view: SavedOrderView };
      setSavedViews((current) => [
        body.view,
        ...current.filter((item) => item.id !== body.view.id),
      ]);
      setViewName('');
      setSelectedSavedViewId(body.view.id);
      setActiveSavedQuery(body.view.query);
      setSelectionMessage(body.view.name);
    } catch {
      setSelectionMessage('SAVED_VIEW_FAILED');
    }
  };

  const applySavedView = (viewId: string) => {
    setSelectedSavedViewId(viewId);
    const saved = savedViews.find((item) => item.id === viewId);
    if (!saved) {
      setActiveSavedQuery(null);
      void loadOrders(false, draftOrderQuery);
      return;
    }
    const query =
      orderSource === 'manual'
        ? { ...saved.query, filter: normalizeSavedManualStatus(saved.query.filter) }
        : saved.query;
    setActiveSavedQuery(query);
    setSearch(typeof query.search === 'string' ? query.search : '');
    setFilters((current) => ({
      ...current,
      productStockStatus: readProductStockFilter(query.filter),
    }));
    const savedColumns = availableColumns.filter((column) => saved.columns.includes(column));
    const fallback = orderSource === 'woo' ? defaultOrderColumns : availableColumns;
    setVisibleColumns(savedColumns.length ? savedColumns : [...fallback]);
    void loadOrders(false, query);
  };

  const deleteSavedView = async () => {
    if (!selectedSavedViewId) return;
    try {
      const response = await fetch(
        `/api/v1/saved-views/${encodeURIComponent(selectedSavedViewId)}`,
        {
          method: 'DELETE',
          credentials: 'include',
          headers: { 'x-csrf-token': csrfToken() },
        },
      );
      if (!response.ok) throw new Error('SAVED_VIEW_DELETE_FAILED');
      setSavedViews((current) => current.filter((item) => item.id !== selectedSavedViewId));
      setSelectedSavedViewId('');
      setActiveSavedQuery(null);
      setSelectionMessage(tr(locale, 'inline.app.savedFilterDeleted'));
    } catch {
      setSelectionMessage('SAVED_VIEW_DELETE_FAILED');
    }
  };

  const toggleOrderSelection = (orderId: string) => {
    setSelectAllMatching(false);
    setSelectedIds((current) => {
      const next = new Set(current);
      if (next.has(orderId)) next.delete(orderId);
      else next.add(orderId);
      return next;
    });
  };

  const toggleVisibleSelection = () => {
    const allVisibleSelected =
      orders.length > 0 && orders.every((order) => selectedIds.has(order.id));
    setSelectAllMatching(false);
    setSelectedIds((current) => {
      const next = new Set(current);
      for (const order of orders) {
        if (allVisibleSelected) next.delete(order.id);
        else next.add(order.id);
      }
      return next;
    });
  };

  const clearOrderSelection = () => {
    setSelectedIds(new Set());
    setSelectAllMatching(false);
    setSelectionMessage('');
  };

  const createSelectionSnapshot = async (): Promise<string | null> => {
    const body = selectAllMatching
      ? {
          mode: 'query',
          query: currentOrderQuery,
        }
      : { mode: 'explicit', orderIds: [...selectedIds] };
    try {
      const response = await fetch('/api/v1/selections', {
        method: 'POST',
        credentials: 'include',
        headers: { 'content-type': 'application/json', 'x-csrf-token': csrfToken() },
        body: JSON.stringify(body),
      });
      if (!response.ok) throw new Error('SELECTION_FAILED');
      const result = (await response.json()) as {
        selection: { id: string; estimatedCount: number };
      };
      setSelectionMessage(String(result.selection.estimatedCount));
      return result.selection.id;
    } catch {
      setSelectionMessage('SELECTION_FAILED');
      return null;
    }
  };

  const ensureOrderExportVersion = async (
    format: 'xlsx',
    preset: 'orders' | 'shipping' = 'orders',
  ): Promise<ExportVersionSummary> => {
    const isWoo = orderSource === 'woo';
    const isShipping = preset === 'shipping';
    const { columns: exportColumns, rowMode } = isWoo
      ? getWooVisibleExport(renderedColumns)
      : {
          columns: isShipping ? wooShippingExportColumns : wooOrderExportColumns,
          rowMode: 'line',
        };
    const filenameTemplate =
      (isWoo ? '' : 'manual-') + (isShipping ? 'shipping-' : '') + 'orders-{date}-{format}';
    const failed = async (response: Response, fallback: string): Promise<never> => {
      const body = (await response.json().catch(() => null)) as {
        error?: { code?: string };
      } | null;
      throw new Error(body?.error?.code ?? `${fallback} (${response.status})`);
    };
    const profilesResponse = await fetch('/api/v1/export-profiles', { credentials: 'include' });
    if (!profilesResponse.ok) return failed(profilesResponse, 'EXPORT_PROFILES_LOAD_FAILED');
    const profiles =
      ((await profilesResponse.json()) as { items?: ExportProfileSummary[] }).items ?? [];
    const profileName = isWoo
      ? isShipping
        ? 'شحن WooCommerce بالأعمدة الظاهرة'
        : 'طلبات WooCommerce بالأعمدة الظاهرة'
      : tr(
          locale,
          isShipping
            ? 'labels.exportProfile.manualShippingOrders'
            : 'labels.exportProfile.manualOrders',
          { format: format.toUpperCase() },
        );
    let profile = profiles.find((item) => item.name === profileName);
    if (!profile) {
      const createProfileResponse = await fetch('/api/v1/export-profiles', {
        method: 'POST',
        credentials: 'include',
        headers: { 'content-type': 'application/json', 'x-csrf-token': csrfToken() },
        body: JSON.stringify({
          name: profileName,
          description: isWoo
            ? 'Columns selected in the WooCommerce order workspace'
            : isShipping
              ? 'Ready-to-use shipping order sheet'
              : 'Compact operational order sheet with readable addresses',
        }),
      });
      if (!createProfileResponse.ok)
        return failed(createProfileResponse, 'EXPORT_PROFILE_CREATE_FAILED');
      profile = ((await createProfileResponse.json()) as { profile: ExportProfileSummary }).profile;
    }
    const versionsResponse = await fetch(
      `/api/v1/export-profiles/${encodeURIComponent(profile.id)}/versions`,
      { credentials: 'include' },
    );
    if (!versionsResponse.ok) return failed(versionsResponse, 'EXPORT_VERSIONS_LOAD_FAILED');
    const versions =
      ((await versionsResponse.json()) as { items?: ExportVersionSummary[] }).items ?? [];
    const existing = versions.find(
      (item) =>
        item.format === format &&
        item.rowMode === rowMode &&
        (!isWoo || item.filenameTemplate === filenameTemplate) &&
        item.columns?.length === exportColumns.length &&
        item.columns.every(
          (column, index) =>
            column.key === exportColumns[index]?.key &&
            column.label === exportColumns[index]?.label &&
            (column.type ?? 'text') === (exportColumns[index]?.type ?? 'text'),
        ),
    );
    if (existing) return existing;
    const createVersionResponse = await fetch(
      `/api/v1/export-profiles/${encodeURIComponent(profile.id)}/versions`,
      {
        method: 'POST',
        credentials: 'include',
        headers: { 'content-type': 'application/json', 'x-csrf-token': csrfToken() },
        body: JSON.stringify({
          format,
          rowMode,
          columns: exportColumns,
          filenameTemplate,
          config: { required: ['woo.orderNumber'] },
        }),
      },
    );
    if (!createVersionResponse.ok)
      return failed(createVersionResponse, 'EXPORT_VERSION_CREATE_FAILED');
    return ((await createVersionResponse.json()) as { version: ExportVersionSummary }).version;
  };

  const downloadCompletedExport = async (batchId: string): Promise<void> => {
    await downloadWhenSpreadsheetReady(batchId);
  };

  const createSelectionExport = async (
    format: 'xlsx',
    preset: 'orders' | 'shipping' = 'orders',
  ) => {
    const selectionId = await createSelectionSnapshot();
    if (!selectionId) return;
    try {
      const version = await ensureOrderExportVersion(format, preset);
      const response = await fetch('/api/v1/export-batches', {
        method: 'POST',
        credentials: 'include',
        headers: { 'content-type': 'application/json', 'x-csrf-token': csrfToken() },
        body: JSON.stringify({
          selectionId,
          profileVersionId: version.id,
          idempotencyKey: `orders-${format}:${selectionId}:${crypto.randomUUID()}`,
        }),
      });
      if (!response.ok) {
        const errorBody = (await response.json().catch(() => null)) as {
          error?: { code?: string };
          code?: string;
        } | null;
        throw new Error(
          errorBody?.error?.code ?? errorBody?.code ?? `EXPORT_HTTP_${response.status}`,
        );
      }
      const created = (await response.json()) as { batch: ExportBatchSummary };
      setSelectionError(false);
      setSelectionMessage(
        tr(locale, 'inline.app.exportCommandAddedAndWillDownloadAutomaticallyItAlsoRemainsInExp'),
      );
      setExportHistoryRevision((value) => value + 1);
      await downloadCompletedExport(created.batch.id);
    } catch (error) {
      setSelectionError(true);
      setSelectionMessage(error instanceof Error ? error.message : 'EXPORT_CREATE_FAILED');
    }
  };

  const unexportSelectedOrder = async () => {
    const orderId = [...selectedIds][0];
    if (!orderId || selectedIds.size !== 1 || selectAllMatching) return;
    const reason = window.prompt(tr(locale, 'inline.app.reasonForReversingExportState'));
    if (!reason?.trim()) return;
    try {
      const response = await fetch(
        `/api/v1/orders/${encodeURIComponent(orderId)}/export-state/unexport`,
        {
          method: 'POST',
          credentials: 'include',
          headers: { 'content-type': 'application/json', 'x-csrf-token': csrfToken() },
          body: JSON.stringify({ reason: reason.trim() }),
        },
      );
      if (!response.ok) throw new Error('EXPORT_UNEXPORT_FAILED');
      clearOrderSelection();
      await loadOrders();
      setSelectionMessage(tr(locale, 'inline.app.localExportStateReversed'));
    } catch {
      setSelectionMessage('EXPORT_UNEXPORT_FAILED');
    }
  };

  const createSelectionDocuments = async (
    action: 'generate-invoice' | 'generate-thermal' | 'generate-label',
    printAfterGeneration = false,
  ) => {
    const printWindow = printAfterGeneration ? window.open('', '_blank') : null;
    if (printAfterGeneration && !printWindow) {
      setSelectionError(true);
      setSelectionMessage(tr(locale, 'inline.app.allowThePrintPopupInYourBrowserThenTryAgain'));
      return;
    }
    if (printWindow) {
      printWindow.opener = null;
      printWindow.document.title = tr(locale, 'inline.app.preparingPrint');
      printWindow.document.body.textContent = tr(locale, 'inline.app.preparingDocument');
    }
    const selectionId = await createSelectionSnapshot();
    if (!selectionId) {
      printWindow?.close();
      return;
    }
    try {
      const templatesResponse = await fetch('/api/v1/document-templates', {
        credentials: 'include',
      });
      if (!templatesResponse.ok) throw new Error('DOCUMENT_TEMPLATES_LOAD_FAILED');
      const templatesBody = (await templatesResponse.json()) as { items: DocumentTemplate[] };
      const format =
        action === 'generate-thermal'
          ? 'thermal-80mm'
          : action === 'generate-label'
            ? 'label-100x150mm'
            : 'a4';
      let template = templatesBody.items.find((item) => item.active && item.format === format);
      template ??= templatesBody.items.find((item) => item.format === format);
      if (!template) {
        const templateResponse = await fetch('/api/v1/document-templates', {
          method: 'POST',
          credentials: 'include',
          headers: { 'content-type': 'application/json', 'x-csrf-token': csrfToken() },
          body: JSON.stringify({
            name:
              format === 'thermal-80mm'
                ? tr(locale, 'labels.documentFormat.thermal80mm')
                : format === 'label-100x150mm'
                  ? tr(locale, 'labels.documentFormat.shippingLabel80mm')
                  : tr(locale, 'labels.documentFormat.a4'),
            format,
            locale: locale === 'ar' ? 'ar-EG' : 'en-US',
            direction: locale === 'ar' ? 'rtl' : 'ltr',
            companyName: 'Wasat Al Balad',
            body: '{{order.number}}\n{{customer.name}}\n{{customer.phone}}\n{{shipping.address}}\n{{order.totalMinor}}',
            footerText: tr(locale, 'inline.app.thankYouForYourOrder'),
          }),
        });
        if (!templateResponse.ok) throw new Error('DOCUMENT_TEMPLATE_CREATE_FAILED');
        template = ((await templateResponse.json()) as { template: DocumentTemplate }).template;
      }
      const response = await fetch('/api/v1/document-jobs', {
        method: 'POST',
        credentials: 'include',
        headers: { 'content-type': 'application/json', 'x-csrf-token': csrfToken() },
        body: JSON.stringify({
          selectionId,
          action,
          format,
          templateId: template.id,
          idempotencyKey: `orders-${action}:${selectionId}:${crypto.randomUUID()}`,
        }),
      });
      if (!response.ok) {
        const errorBody = (await response.json().catch(() => null)) as {
          error?: { code?: string };
          code?: string;
        } | null;
        throw new Error(
          errorBody?.error?.code ?? errorBody?.code ?? `DOCUMENT_JOB_HTTP_${response.status}`,
        );
      }
      const created = (await response.json()) as { batch: DocumentBatchSummary };
      setExportHistoryRevision((value) => value + 1);
      for (let attempt = 0; attempt < 45; attempt += 1) {
        const detailsResponse = await fetch(
          `/api/v1/document-jobs/${encodeURIComponent(created.batch.id)}`,
          { credentials: 'include' },
        );
        if (detailsResponse.ok) {
          const details = (await detailsResponse.json()) as DocumentBatchDetails;
          if (details.batch.status === 'completed' || details.batch.status === 'partial') {
            const artifact =
              details.artifacts.find((item) => item.kind === 'merged-pdf') ??
              details.artifacts.find((item) => item.kind === 'order-pdf') ??
              details.artifacts.find((item) => item.kind === 'zip');
            if (artifact) {
              const artifactUrl = `/api/v1/document-artifacts/${encodeURIComponent(artifact.id)}`;
              if (printAfterGeneration && printWindow) {
                const fileResponse = await fetch(artifactUrl, { credentials: 'include' });
                if (!fileResponse.ok) throw new Error('DOCUMENT_PRINT_LOAD_FAILED');
                const objectUrl = URL.createObjectURL(await fileResponse.blob());
                printWindow.document.body.replaceChildren();
                printWindow.document.body.style.margin = '0';
                const frame = printWindow.document.createElement('iframe');
                frame.title = artifact.filename;
                frame.style.width = '100vw';
                frame.style.height = '100vh';
                frame.style.border = '0';
                frame.src = objectUrl;
                frame.addEventListener('load', () => {
                  window.setTimeout(() => {
                    frame.contentWindow?.focus();
                    frame.contentWindow?.print();
                    window.setTimeout(() => URL.revokeObjectURL(objectUrl), 60_000);
                  }, 250);
                });
                printWindow.document.body.append(frame);
              } else {
                const anchor = document.createElement('a');
                anchor.href = `${artifactUrl}?download=1`;
                anchor.download = artifact.filename;
                document.body.append(anchor);
                anchor.click();
                anchor.remove();
              }
            }
            break;
          }
          if (details.batch.status === 'failed')
            throw new Error(details.batch.error ?? 'DOCUMENT_JOB_FAILED');
        }
        await new Promise((resolve) => window.setTimeout(resolve, 1_000));
      }
    } catch (error) {
      printWindow?.close();
      setSelectionError(true);
      setSelectionMessage(error instanceof Error ? error.message : 'DOCUMENT_JOB_FAILED');
    }
  };

  const openOrder = async (order: Order) => {
    setSelected(order);
    try {
      const response = await fetch(`/api/v1/orders/${encodeURIComponent(order.id)}`, {
        credentials: 'include',
      });
      if (response.ok) {
        const body = (await response.json()) as OrderResponse;
        setSelected((current) => {
          if (current?.id !== order.id) return current;
          return (current.version ?? 0) > (body.order.version ?? 0) ? current : body.order;
        });
      }
    } catch {
      // The list response remains a usable preview when detail loading fails.
    }
  };

  const openCustomerOrder = async (orderId: string) => {
    const response = await fetch(`/api/v1/orders/${encodeURIComponent(orderId)}`, {
      credentials: 'include',
    });
    if (!response.ok) throw new Error('ORDER_DETAIL_UNAVAILABLE');
    const body = (await response.json()) as OrderResponse;
    setSelected(body.order);
  };

  useEffect(() => {
    if (authStatus !== 'authenticated' || (view !== 'orders' && view !== 'manual')) return;
    void loadOrders(false, activeSavedQuery ?? draftOrderQuery);
    return () => {
      orderRequestSequence.current += 1;
    };
  }, [status, authStatus, view, orderSource]);

  useEffect(() => {
    if (authStatus !== 'authenticated' || !needsSavedViews) return;
    void loadSavedViews();
  }, [authStatus, needsSavedViews]);

  const availableColumns = useMemo(
    () =>
      orderSource === 'woo'
        ? [...columns.filter((column) => column !== 'localStatus'), ...wooExtraColumns]
        : columns.filter((column) => column !== 'remoteStatus' && column !== 'remoteExportStatus'),
    [orderSource],
  );
  const renderedColumns = useMemo(
    () => availableColumns.filter((column) => visibleColumns.includes(column)),
    [availableColumns, visibleColumns],
  );
  const sourceSavedViews = savedViews.filter((saved) =>
    queryMatchesOrderSource(saved.query, orderSource),
  );
  const remoteStatusOptions = useMemo(
    () => [
      ...new Set([
        ...standardWooOrderStatuses,
        ...(orderFacets
          .find((facet) => facet.field === 'remoteStatus')
          ?.values.map((item) => item.value) ?? []),
      ]),
    ],
    [orderFacets],
  );
  const labelFor = (column: string) => {
    if (orderSource === 'woo' && locale === 'ar' && isWooVisibleOrderColumn(column))
      return wooVisibleOrderColumns[column].label;
    return (
      {
        orderNumber: t.orderNumber,
        source: t.source,
        remoteStatus: t.remoteStatus,
        localStatus: t.localStatus,
        total: t.total,
        exportState: t.exportState,
        remoteExportStatus: tr(locale, 'inline.app.wooExportStatus'),
        customerName: t.customerName,
        customerEmail: t.email,
        customerPhone: t.phone,
        paymentMethod: t.payment,
        shippingMethod: t.shippingMethod,
        posLocation: t.pos,
        quantityTotal: t.quantity,
        createdAt: t.created,
        updatedAt: t.updated,
        shippingAddress: t.shippingAddress,
        shippingGovernorate: t.governorateFilter,
        shippingCity: t.shippingCity,
        shippingAmount: t.shippingCost,
        itemName: t.productFilterOrders,
        sku: t.productSku,
        itemQuantity: t.itemQuantity,
      }[column] ?? column
    );
  };
  const display = (order: Order, column: string): string => {
    switch (column) {
      case 'shippingAddress': {
        const shipping = asRecord(order.shipping);
        const address = [shipping.address_1, shipping.address_2]
          .map((part) => valueText(part, '').trim())
          .filter(Boolean)
          .join(' ');
        return valueText(address);
      }
      case 'shippingGovernorate':
        return valueText(egyptianGovernorateName(asRecord(order.shipping).state, locale));
      case 'shippingCity':
        return valueText(asRecord(order.shipping).city);
      case 'shippingAmount':
        return formatMinor(
          asRecord(order.amounts).shippingCollectedMinor,
          valueText(order.currency, ''),
          locale,
        );
      case 'itemName':
      case 'sku':
      case 'itemQuantity': {
        const field =
          column === 'itemName' ? 'name' : column === 'itemQuantity' ? 'quantity' : 'sku';
        return valueText(order.lines?.map((line) => valueText(line[field])).join(' · '));
      }
    }
    return column === 'localStatus'
      ? manualStatusLabel(order.localStatus, locale)
      : column === 'source'
        ? order.origin === 'manual'
          ? t.originManual
          : t.originWoo
        : column === 'total'
          ? formatMinor(order.grandTotalMinor, valueText(order.currency, ''), locale)
          : column === 'remoteExportStatus'
            ? order.remoteExportStatus == null
              ? tr(locale, 'inline.app.wooStatusUnavailable')
              : order.remoteExportStatus === 'exported'
                ? tr(locale, 'inline.app.exportedInWoocommerce')
                : order.remoteExportStatus === 'not_exported'
                  ? tr(locale, 'inline.app.notExportedInWoocommerce')
                  : tr(locale, 'inline.app.wooStatusUnavailable')
            : column === 'customerName'
              ? valueText(order.customerName ?? orderCustomerName(order))
              : column === 'customerEmail'
                ? valueText(order.customerEmail ?? asRecord(order.billing).email)
                : column === 'customerPhone'
                  ? valueText(order.customerPhone ?? asRecord(order.billing).phone)
                  : column === 'paymentMethod'
                    ? paymentMethodLabel(
                        order.paymentMethodTitle ?? asRecord(order.payment).title,
                        locale,
                      )
                    : column === 'shippingMethod'
                      ? shippingMethodLabel(
                          order.shippingMethodTitle ?? asRecord(order.shippingMethod).title,
                          locale,
                        )
                      : column === 'posLocation'
                        ? valueText(order.posLocation ?? order.pos)
                        : column === 'quantityTotal'
                          ? valueText(order.quantityTotal)
                          : column === 'createdAt'
                            ? dateText(order.createdAt ?? order.remoteCreatedAt, locale)
                            : column === 'updatedAt'
                              ? dateText(order.updatedAt, locale)
                              : column === 'exportState'
                                ? order.exportState === 'never-exported'
                                  ? t.never
                                  : order.exportState === 'exported'
                                    ? t.exported
                                    : order.exportState === 'changed-after-export'
                                      ? t.changedAfterExport
                                      : valueText(order.exportState)
                                : valueText(order[column]);
  };

  if (authStatus === 'checking') return <CodzHubBoot label={t.loading} />;
  if (!authUser || authStatus === 'unauthenticated')
    return (
      <LoginScreen
        locale={locale}
        direction={direction}
        message={sessionMessage}
        onAuthenticated={(user) => {
          setAuthUser(user);
          setAuthStatus('authenticated');
          if (!hasAdminPermission(user, 'orders:read')) setView(initialUserView(user));
          setSessionMessage('');
        }}
      />
    );

  const navigation: readonly { view: AppView; label: string }[] = [
    { view: 'overview', label: adminLabel('overview', locale) },
    { view: 'orders', label: t.orders },
    {
      view: 'catalog',
      label: tr(locale, 'inline.app.productsStock'),
    },
    {
      view: 'exports',
      label: tr(locale, 'inline.app.exports'),
    },
    { view: 'analytics', label: t.analyticsNav },
    { view: 'connections', label: adminLabel('connections', locale) },
    { view: 'settings', label: adminLabel('settings', locale) },
    { view: 'members', label: adminLabel('members', locale) },
    { view: 'crm', label: locale === 'ar' ? 'إدارة العملاء CRM' : 'Customer CRM' },
    { view: 'operations', label: adminLabel('operations', locale) },
    ...(authUser.role === 'owner'
      ? [
          { view: 'woo-plus' as const, label: tr(locale, 'wooPlus.title') },
          { view: 'finance' as const, label: tr(locale, 'finance.title') },
          { view: 'users' as const, label: tr(locale, 'userManagement.title') },
        ]
      : []),
  ];
  const viewPermission = (candidate: AppView): AdminPermission | null =>
    ({
      overview: 'analytics:read',
      analytics: 'analytics:read',
      orders: 'orders:read',
      manual: 'orders:read',
      'manual-create': 'orders:write',
      catalog: 'catalog:read',
      exports: 'exports:read',
      connections: 'connections:read',
      'field-mappings': 'connections:read',
      settings: 'settings:read',
      members: 'customers:read',
      crm: 'customers:read',
      operations: 'operations:read',
      users: null,
      finance: null,
      'woo-plus': null,
    })[candidate] as AdminPermission | null;
  const canView = (candidate: AppView) =>
    candidate === 'users' || candidate === 'finance' || candidate === 'woo-plus'
      ? authUser.role === 'owner'
      : candidate === 'exports'
        ? hasAdminPermission(authUser, 'exports:read') ||
          hasAdminPermission(authUser, 'documents:read')
        : hasAdminPermission(authUser, viewPermission(candidate)!);
  const isAdminView = [
    'overview',
    'connections',
    'field-mappings',
    'settings',
    'members',
    'operations',
    'users',
  ].includes(view);

  return (
    <>
      <WorkspaceShell
        direction={direction}
        locale={locale}
        userEmail={authUser.email}
        active={view === 'manual' || view === 'manual-create' ? 'orders' : view}
        view={view}
        navigation={navigation
          .filter((item) => canView(item.view))
          .map((item) => ({
            id: item.view,
            label: item.label,
            group: ['overview', 'orders', 'catalog', 'exports', 'analytics'].includes(item.view)
              ? ('workspace' as const)
              : ('management' as const),
          }))}
        onNavigate={(id) => setView(id as AppView)}
        onToggleLocale={onToggleLocale}
        onLogout={() => void logout()}
        onCreateManual={() => setView('manual-create')}
        canCreateManual={authUser.role !== 'viewer' && hasAdminPermission(authUser, 'orders:write')}
      >
        {connectionNotice && view === 'connections' && (
          <Alert
            severity={connectionNotice === 'success' ? 'success' : 'warning'}
            onClose={() => setConnectionNotice('')}
            className="app-l4451c11"
          >
            {connectionNotice === 'success'
              ? tr(
                  locale,
                  'inline.app.woocommerceApprovedAccessWaitForTheStoreToAppearThenStartTheInit',
                )
              : tr(locale, 'inline.app.woocommerceAuthorizationWasNotApproved')}
          </Alert>
        )}
        {(view === 'orders' || view === 'manual') && (
          <Paper variant="outlined" className="app-l4465c11">
            <Tabs
              value={view === 'manual' ? 'manual' : 'woo'}
              onChange={(_event, value: 'woo' | 'manual') =>
                setView(value === 'manual' ? 'manual' : 'orders')
              }
              aria-label={tr(locale, 'inline.app.orderSourceTabs')}
              variant="fullWidth"
            >
              <Tab
                value="woo"
                label={tr(locale, 'inline.app.woocommerceOrders')}
                data-testid="orders-tab-woo"
              />
              <Tab
                value="manual"
                label={tr(locale, 'inline.app.manualOrders')}
                data-testid="orders-tab-manual"
              />
            </Tabs>
          </Paper>
        )}
        {!canView(view) ? (
          <Alert severity="warning">{tr(locale, 'userManagement.denied')}</Alert>
        ) : isAdminView ? (
          <Suspense fallback={<LinearProgress aria-label={t.loading} />}>
            {' '}
            <AdminWorkspace
              section={view as AdminSection}
              canExport={
                authUser.role !== 'viewer' && hasAdminPermission(authUser, 'customers:write')
              }
              locale={locale}
              onLocaleChange={onLocaleChange}
              onSessionExpired={expireSession}
              onOpenOrder={openCustomerOrder}
              orderPreviewOpen={selected !== null}
              onPreviewFinance={
                canView('finance') ? () => setView('finance', '?preview=1') : undefined
              }
            />
          </Suspense>
        ) : view === 'exports' ? (
          <ExportsWorkspace
            key={exportHistoryRevision}
            direction={direction}
            t={t}
            savedViews={savedViews}
            currentOrderQuery={currentOrderQuery}
            canDeleteHistory={
              authUser.role !== 'viewer' && hasAdminPermission(authUser, 'exports:write')
            }
            canReadExcel={hasAdminPermission(authUser, 'exports:read')}
            canWriteExcel={
              authUser.role !== 'viewer' &&
              hasAdminPermission(authUser, 'exports:write') &&
              hasAdminPermission(authUser, 'orders:read')
            }
            canReadDocuments={hasAdminPermission(authUser, 'documents:read')}
            canWriteDocuments={
              authUser.role !== 'viewer' && hasAdminPermission(authUser, 'documents:write')
            }
          />
        ) : view === 'crm' ? (
          <Suspense fallback={<LinearProgress aria-label={t.loading} />}>
            <CustomerAccess
              key={authUser.accountId + ':' + authUser.id}
              locale={locale}
              userId={authUser.id}
              csrfToken={csrfToken}
              onOpenOrder={
                hasAdminPermission(authUser, 'orders:read') ? openCustomerOrder : undefined
              }
              canManage={authUser.role === 'owner'}
              canWrite={
                authUser.role !== 'viewer' && hasAdminPermission(authUser, 'customers:write')
              }
              canExport={
                authUser.role !== 'viewer' && hasAdminPermission(authUser, 'exports:write')
              }
            />
          </Suspense>
        ) : view === 'woo-plus' ? (
          <Suspense fallback={<LinearProgress aria-label={t.loading} />}>
            <WooPlusWorkspace
              locale={locale}
              csrfToken={csrfToken}
              onOpenOrder={openCustomerOrder}
              onNavigate={setView}
              renderInventory={(bundle) => (
                <CatalogWorkspace
                  locale={locale}
                  onSync={() => setView('connections')}
                  canMoveStock={authUser.role === 'owner'}
                  bundle={bundle}
                />
              )}
            />
          </Suspense>
        ) : view === 'finance' ? (
          <Suspense fallback={<LinearProgress aria-label={t.loading} />}>
            <FinanceWorkspace locale={locale} onOpenOrder={openCustomerOrder} />
          </Suspense>
        ) : view === 'analytics' ? (
          <AnalyticsWorkspace
            locale={locale}
            t={t}
            canRebuild={
              authUser.role !== 'viewer' && hasAdminPermission(authUser, 'analytics:write')
            }
          />
        ) : view === 'catalog' ? (
          <CatalogWorkspace
            locale={locale}
            onSync={() => setView('connections')}
            canMoveStock={authUser.role === 'owner'}
          />
        ) : view === 'manual-create' ? (
          <ManualOrderForm
            locale={locale}
            t={t}
            onCancel={() => setView('manual')}
            onSaved={(order) => {
              setOrders((previous) => [order, ...previous.filter((item) => item.id !== order.id)]);
              setView('manual');
            }}
          />
        ) : (
          <Box data-testid={view === 'manual' ? 'manual-orders-workspace' : 'woo-orders-workspace'}>
            <Stack className="app-l4520c13">
              <Box>
                <Typography variant="h4" component="h1" className="app-l4528c17">
                  {view === 'manual' ? tr(locale, 'inline.app.manualOrderOperations') : t.orders}
                </Typography>
                <Typography className="app-l4531c17">
                  {view === 'manual'
                    ? tr(locale, 'inline.app.manualOrdersWorkspaceHint')
                    : t.subtitle}
                </Typography>
                <Typography variant="body2" className="app-l4532c17">
                  {t.totalResults}: {totalCount}
                </Typography>
              </Box>
              <Stack className="app-l4536c15">
                {view === 'manual' && (
                  <Button
                    variant="contained"
                    onClick={() => setView('manual-create')}
                    disabled={
                      authUser.role === 'viewer' || !hasAdminPermission(authUser, 'orders:write')
                    }
                  >
                    {tr(locale, 'inline.app.newManualOrder')}
                  </Button>
                )}
                {view === 'manual' && (
                  <>
                    <Button
                      variant="outlined"
                      onClick={() => setManualImportOpen(true)}
                      disabled={
                        authUser.role === 'viewer' || !hasAdminPermission(authUser, 'orders:write')
                      }
                    >
                      {tr(locale, 'manualImport.title')}
                    </Button>
                    <Button
                      variant="text"
                      disabled={!hasAdminPermission(authUser, 'analytics:read')}
                      onClick={() => {
                        setView('analytics');
                        const url = new URL(window.location.href);
                        url.searchParams.set('source', 'manual');
                        window.history.replaceState(
                          window.history.state,
                          '',
                          `${url.pathname}${url.search}`,
                        );
                      }}
                    >
                      {tr(locale, 'manualImport.manualAnalytics')}
                    </Button>
                  </>
                )}
                <Button variant="outlined" onClick={() => void loadOrders()} disabled={loading}>
                  {loading ? <CircularProgress size={18} aria-label={t.loading} /> : t.refresh}
                </Button>
                <Button
                  variant="outlined"
                  onClick={() => setSpreadsheetHistoryOpen(true)}
                  disabled={!hasAdminPermission(authUser, 'exports:read')}
                >
                  {tr(locale, 'spreadsheetHistory.button')}
                </Button>
                <FormControl size="small" className="app-l4540c17">
                  <InputLabel id="orders-columns-label">{t.columns}</InputLabel>
                  <Select
                    multiple
                    value={renderedColumns}
                    labelId="orders-columns-label"
                    label={t.columns}
                    onChange={(event) => {
                      const next = event.target.value;
                      if (Array.isArray(next) && (next.length || orderSource === 'manual'))
                        setVisibleColumns(next);
                    }}
                    renderValue={() => `${renderedColumns.length}/${availableColumns.length}`}
                  >
                    {availableColumns.map((column) => (
                      <MenuItem
                        key={column}
                        value={column}
                        disabled={
                          orderSource === 'woo' &&
                          renderedColumns.length === 1 &&
                          renderedColumns[0] === column
                        }
                      >
                        {labelFor(column)}
                      </MenuItem>
                    ))}
                  </Select>
                </FormControl>
              </Stack>
            </Stack>
            <Paper
              variant="outlined"
              component="form"
              onSubmit={(event) => {
                event.preventDefault();
                setSelectedSavedViewId('');
                setActiveSavedQuery(null);
                void loadOrders(false, draftOrderQuery);
              }}
              className="app-l4559c13"
            >
              <Box className="app-l4570c15">
                <TextField
                  fullWidth
                  size="small"
                  value={search}
                  onChange={(event) => setSearch(event.target.value)}
                  placeholder={t.search}
                  inputProps={{ 'aria-label': t.search }}
                />
                <FormControl size="small" className="app-l4591c17">
                  <InputLabel id="orders-status-label">{t.status}</InputLabel>
                  <Select
                    value={status}
                    labelId="orders-status-label"
                    label={t.status}
                    onChange={(event) => {
                      setSelectedSavedViewId('');
                      setActiveSavedQuery(null);
                      setStatus(event.target.value);
                    }}
                  >
                    <MenuItem value="">{t.all}</MenuItem>
                    {(view === 'manual' ? MANUAL_ORDER_STATUSES : remoteStatusOptions).map(
                      (value) => (
                        <MenuItem key={value} value={value}>
                          {view === 'manual'
                            ? manualStatusLabel(value, locale)
                            : ((
                                {
                                  pending: t.pending,
                                  processing: t.processing,
                                  'on-hold': t.onHold,
                                  completed: t.completed,
                                  cancelled: t.cancelled,
                                  refunded: t.refunded,
                                  failed: t.failed,
                                  'checkout-draft': t.checkoutDraft,
                                } as Record<string, string>
                              )[value] ?? value)}
                        </MenuItem>
                      ),
                    )}
                  </Select>
                </FormControl>
                <Autocomplete
                  size="small"
                  options={facetValues('governorate')}
                  value={filters.governorate || null}
                  getOptionLabel={(option) => egyptianGovernorateName(option, locale)}
                  onChange={(_event, value) =>
                    setFilters((current) => ({ ...current, governorate: value ?? '' }))
                  }
                  renderInput={(params) => <TextField {...params} label={t.governorateFilter} />}
                />
                <Autocomplete
                  size="small"
                  options={catalogOptions
                    .filter((item) => item.kind === 'product' || item.kind === 'variation')
                    .map((item) => item.name)
                    .filter((value, index, values) => values.indexOf(value) === index)}
                  value={filters.product || null}
                  onChange={(_event, value) =>
                    setFilters((current) => ({ ...current, product: value ?? '' }))
                  }
                  renderInput={(params) => <TextField {...params} label={t.productFilterOrders} />}
                />
                {orderSource === 'woo' && (
                  <FormControl className="order-product-stock" size="small">
                    <InputLabel id="orders-product-stock-label">{t.productStockStatus}</InputLabel>
                    <Select<ProductStockStatus | ''>
                      value={filters.productStockStatus}
                      labelId="orders-product-stock-label"
                      label={t.productStockStatus}
                      SelectDisplayProps={{ 'aria-describedby': 'orders-product-stock-hint' }}
                      onChange={(event) =>
                        setFilters((current) => ({
                          ...current,
                          productStockStatus: event.target.value,
                        }))
                      }
                    >
                      <MenuItem value="">{t.all}</MenuItem>
                      {productStockStatuses.map((value) => (
                        <MenuItem key={value} value={value}>
                          {tr(
                            locale,
                            value === 'instock' ? 'inline.app.inStock' : 'inline.app.onBackorder',
                          )}
                        </MenuItem>
                      ))}
                    </Select>
                    <FormHelperText id="orders-product-stock-hint">
                      {t.productStockStatusHint}
                    </FormHelperText>
                  </FormControl>
                )}
                <FormControl size="small">
                  <InputLabel id="orders-export-quick-label">{t.exportFilter}</InputLabel>
                  <Select
                    value={filters.exportState}
                    labelId="orders-export-quick-label"
                    label={t.exportFilter}
                    onChange={(event) =>
                      setFilters((current) => ({ ...current, exportState: event.target.value }))
                    }
                  >
                    <MenuItem value="">{t.all}</MenuItem>
                    <MenuItem value="never-exported">{t.never}</MenuItem>
                    <MenuItem value="exported">{t.exported}</MenuItem>
                    <MenuItem value="changed-after-export">{t.changedAfterExport}</MenuItem>
                  </Select>
                </FormControl>
                <Button type="submit" variant="contained">
                  {t.searchButton}
                </Button>
              </Box>
              <Stack className="app-l4664c15">
                <Button
                  type="button"
                  size="small"
                  variant={advancedOpen ? 'contained' : 'text'}
                  onClick={() => setAdvancedOpen((current) => !current)}
                >
                  {advancedOpen ? t.hideFilters : t.advancedFilters}
                </Button>
                <Button
                  type="button"
                  size="small"
                  variant={savedFiltersOpen ? 'contained' : 'outlined'}
                  onClick={() => setSavedFiltersOpen((current) => !current)}
                  aria-expanded={savedFiltersOpen}
                  aria-controls="saved-order-filters"
                >
                  {t.savedViews}
                  {sourceSavedViews.length > 0 ? ` (${sourceSavedViews.length})` : ''}
                </Button>
              </Stack>
              {savedFiltersOpen && (
                <Paper
                  id="saved-order-filters"
                  data-testid="saved-order-filters"
                  variant="outlined"
                  className="app-l4686c17"
                >
                  <Stack className="app-l4692c19">
                    <FormControl size="small" className="app-l4697c21">
                      <InputLabel id="orders-saved-view-label">{t.savedViews}</InputLabel>
                      <Select
                        value={selectedSavedViewId}
                        labelId="orders-saved-view-label"
                        label={t.savedViews}
                        onChange={(event) => applySavedView(event.target.value)}
                      >
                        {sourceSavedViews.map((saved) => (
                          <MenuItem key={saved.id} value={saved.id}>
                            {saved.name}
                          </MenuItem>
                        ))}
                      </Select>
                    </FormControl>
                    <Button
                      type="button"
                      size="small"
                      color="error"
                      variant="outlined"
                      onClick={() => void deleteSavedView()}
                      disabled={!selectedSavedViewId}
                    >
                      {tr(locale, 'inline.app.deleteFilter')}
                    </Button>
                    <TextField
                      size="small"
                      label={t.viewName}
                      value={viewName}
                      onChange={(event) => setViewName(event.target.value)}
                      className="app-l4722c21"
                    />
                    <Button
                      type="button"
                      size="small"
                      variant="contained"
                      onClick={() => void saveCurrentView()}
                      disabled={!viewName.trim()}
                    >
                      {t.saveView}
                    </Button>
                  </Stack>
                </Paper>
              )}
              {advancedOpen && (
                <Box data-testid="advanced-order-filters" className="app-l4742c17">
                  {(
                    [
                      ['paymentMethod', t.paymentFilter],
                      ['shippingMethod', t.shippingFilterOrders],
                    ] as const
                  ).map(([field, label]) => (
                    <Autocomplete
                      key={field}
                      size="small"
                      options={facetValues(field)}
                      value={filters[field] || null}
                      getOptionLabel={(option) => option}
                      onChange={(_event, value) =>
                        setFilters((current) => ({ ...current, [field]: value ?? '' }))
                      }
                      renderInput={(params) => <TextField {...params} label={label} />}
                    />
                  ))}
                  <TextField
                    size="small"
                    type="date"
                    label={t.created}
                    value={filters.from}
                    onChange={(event) =>
                      setFilters((current) => ({ ...current, from: event.target.value }))
                    }
                    InputLabelProps={{ shrink: true }}
                  />
                  <TextField
                    size="small"
                    type="date"
                    label={t.updated}
                    value={filters.to}
                    onChange={(event) =>
                      setFilters((current) => ({ ...current, to: event.target.value }))
                    }
                    InputLabelProps={{ shrink: true }}
                  />
                  <Button type="button" onClick={() => setFilters(emptyOrderFilters())}>
                    {t.clearFilters}
                  </Button>
                </Box>
              )}
            </Paper>
            {(selectedIds.size > 0 || selectAllMatching) && (
              <Paper variant="outlined" className="app-l4802c15">
                <Stack className="app-l4803c17">
                  <Typography className="app-l4808c19">
                    {selectAllMatching ? totalCount : selectedIds.size} {t.selected}
                  </Typography>
                  {!selectAllMatching && totalCount > orders.length && (
                    <Button size="small" onClick={() => setSelectAllMatching(true)}>
                      {t.selectAllMatching} ({totalCount})
                    </Button>
                  )}
                  <Button
                    size="small"
                    variant="contained"
                    onClick={() => setOutputDialogOpen(true)}
                  >
                    {tr(locale, 'inline.app.exportPrint')}
                  </Button>
                  {!selectAllMatching && selectedIds.size === 1 && (
                    <Button
                      size="small"
                      color="warning"
                      disabled={!hasAdminPermission(authUser, 'exports:write')}
                      onClick={() => void unexportSelectedOrder()}
                    >
                      {tr(locale, 'inline.app.reverseExportState')}
                    </Button>
                  )}
                  <Button size="small" onClick={clearOrderSelection}>
                    {t.clearSelection}
                  </Button>
                </Stack>
              </Paper>
            )}

            {outputDialogOpen && (
              <Suspense fallback={null}>
                {' '}
                <OrderOutputDialog
                  open={outputDialogOpen}
                  exportVisibleColumns={orderSource === 'woo'}
                  canExport={
                    authUser.role !== 'viewer' && hasAdminPermission(authUser, 'exports:write')
                  }
                  canPrint={
                    authUser.role !== 'viewer' && hasAdminPermission(authUser, 'documents:write')
                  }
                  canReadHistory={hasAdminPermission(authUser, 'exports:read')}
                  locale={locale}
                  count={selectAllMatching ? totalCount : selectedIds.size}
                  onClose={() => setOutputDialogOpen(false)}
                  onExcel={(shipping) =>
                    void createSelectionExport('xlsx', shipping ? 'shipping' : 'orders')
                  }
                  onDocument={(action, print) => void createSelectionDocuments(action, print)}
                  onHistory={() => {
                    setOutputDialogOpen(false);
                    setSpreadsheetHistoryOpen(true);
                  }}
                />
              </Suspense>
            )}

            {manualImportOpen && (
              <Suspense fallback={null}>
                {' '}
                <ManualOrderImport
                  open={manualImportOpen}
                  onClose={() => setManualImportOpen(false)}
                  locale={locale}
                  accountId={authUser.accountId}
                  onImported={() => {
                    void loadOrders();
                  }}
                />
              </Suspense>
            )}
            <SpreadsheetHistoryDialog
              open={spreadsheetHistoryOpen}
              locale={locale}
              canDelete={
                authUser.role !== 'viewer' && hasAdminPermission(authUser, 'exports:write')
              }
              onClose={() => setSpreadsheetHistoryOpen(false)}
            />
            {selectionMessage && (
              <Alert
                severity={
                  selectionError || selectionMessage.endsWith('_FAILED') ? 'error' : 'success'
                }
                className="app-l4849c15"
              >
                {selectionMessage}
              </Alert>
            )}
            {error && (
              <Alert
                severity="warning"
                action={
                  <Button color="inherit" size="small" onClick={() => void loadOrders()}>
                    {t.retry}
                  </Button>
                }
                className="app-l4859c15"
              >
                {authRequired ? t.authenticationRequired : t.errors}
              </Alert>
            )}
            <Paper variant="outlined" className="app-l4871c13">
              <TableContainer
                data-testid="orders-table-scroll"
                tabIndex={0}
                aria-label={`${t.orders} — ${tr(locale, 'inline.app.scrollHorizontallyToViewAllColumns')}`}
                className="app-orders-table-scroll"
              >
                <Table
                  stickyHeader
                  size="small"
                  aria-label={t.orders}
                  data-testid="orders-table"
                  className="app-l4888c17"
                >
                  <caption className="app-l4895c19">{t.orders}</caption>
                  <TableHead>
                    <TableRow>
                      <TableCell padding="checkbox" className="app-l4908c23">
                        <Checkbox
                          inputProps={{ 'aria-label': t.selectAllMatching }}
                          checked={
                            selectAllMatching ||
                            (orders.length > 0 &&
                              orders.every((order) => selectedIds.has(order.id)))
                          }
                          indeterminate={
                            !selectAllMatching &&
                            selectedIds.size > 0 &&
                            selectedIds.size < orders.length
                          }
                          onChange={toggleVisibleSelection}
                        />
                      </TableCell>
                      {renderedColumns.map((column) => (
                        <TableCell key={column} className="app-l4933c25">
                          {labelFor(column)}
                        </TableCell>
                      ))}
                    </TableRow>
                  </TableHead>
                  <TableBody>
                    {orders.map((order) => (
                      <TableRow
                        key={order.id}
                        hover
                        selected={selectedIds.has(order.id)}
                        tabIndex={0}
                        data-testid={`order-row-${order.id}`}
                        onClick={() => void openOrder(order)}
                        onKeyDown={(event) => {
                          if (event.key === 'Enter' || event.key === ' ') {
                            event.preventDefault();
                            void openOrder(order);
                          }
                        }}
                        className="app-l4941c23"
                      >
                        <TableCell
                          padding="checkbox"
                          onClick={(event) => event.stopPropagation()}
                          className="app-l4956c25"
                        >
                          <Checkbox
                            checked={selectedIds.has(order.id) || selectAllMatching}
                            onChange={() => toggleOrderSelection(order.id)}
                            inputProps={{
                              'aria-label': `${t.orderNumber} ${valueText(order.orderNumber)}`,
                            }}
                          />
                        </TableCell>
                        {renderedColumns.map((column) => (
                          <TableCell key={column}>
                            {column === 'remoteStatus' || column === 'localStatus' ? (
                              <Chip
                                size="small"
                                label={display(order, column)}
                                color={
                                  order.origin === 'manual' && order.localStatus === 'cancelled'
                                    ? 'error'
                                    : 'default'
                                }
                                variant="outlined"
                                className={
                                  order.remoteStatus === 'completed' ||
                                  (order.origin === 'manual' && order.localStatus === 'confirmed')
                                    ? 'app-status-badge app-status-badge--completed'
                                    : order.origin === 'manual'
                                      ? 'app-status-badge'
                                      : 'app-status-badge app-status-badge--pending'
                                }
                              />
                            ) : column === 'remoteExportStatus' ? (
                              <Chip
                                data-testid={`woo-export-status-${order.id}`}
                                size="small"
                                label={display(order, column)}
                                color={
                                  order.remoteExportStatus === 'exported'
                                    ? 'success'
                                    : order.remoteExportStatus === 'not_exported'
                                      ? 'default'
                                      : 'warning'
                                }
                                variant={
                                  order.remoteExportStatus === 'exported' ? 'filled' : 'outlined'
                                }
                                className={`app-woo-export-badge ${
                                  order.remoteExportStatus !== 'exported' &&
                                  order.remoteExportStatus !== 'not_exported'
                                    ? 'app-woo-export-badge--warning'
                                    : ''
                                }`}
                              />
                            ) : column === 'exportState' ? (
                              <Chip
                                size="small"
                                label={display(order, column)}
                                color={
                                  order.exportState === 'exported'
                                    ? 'success'
                                    : order.exportState === 'changed-after-export'
                                      ? 'warning'
                                      : 'default'
                                }
                                variant={
                                  order.exportState === 'never-exported' ? 'outlined' : 'filled'
                                }
                              />
                            ) : (
                              <span
                                dir={
                                  column === 'orderNumber' || column === 'sku' ? 'ltr' : undefined
                                }
                              >
                                {display(order, column)}
                              </span>
                            )}
                          </TableCell>
                        ))}
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </TableContainer>
              {!loading && orders.length === 0 && (
                <Box className="app-l5041c17">
                  <Typography className="app-l5042c19">
                    {error ? t.noConnection : t.noOrders}
                  </Typography>
                </Box>
              )}
              {loading && orders.length === 0 && (
                <Box className="app-l5048c17">
                  <CircularProgress aria-label={t.loading} />
                </Box>
              )}
              {hasMore && (
                <Box className="app-l5053c17">
                  <Button onClick={() => void loadOrders(true)} disabled={loading}>
                    {t.loadMore}
                  </Button>
                </Box>
              )}
            </Paper>
          </Box>
        )}
      </WorkspaceShell>
      <Drawer
        anchor={direction === 'rtl' ? 'left' : 'right'}
        open={Boolean(selected)}
        onClose={() => setSelected(null)}
        aria-labelledby="order-detail-title"
        slotProps={{
          paper: { className: 'order-detail-drawer__paper', dir: direction },
          // The paper anchor is physical, while the default MUI slide mirrors in RTL.
          transition: { direction: direction === 'rtl' ? 'right' : 'left' },
        }}
      >
        {selected && (
          <OrderDetail
            key={selected.id}
            order={selected}
            canResync={
              authUser.role !== 'viewer' &&
              hasAdminPermission(authUser, 'orders:write') &&
              hasAdminPermission(authUser, 'connections:write')
            }
            canCancelManual={
              authUser.role !== 'viewer' && hasAdminPermission(authUser, 'orders:write')
            }
            locale={locale}
            t={t}
            onClose={() => setSelected(null)}
            onUpdated={(updated) => {
              setSelected((current) => (current?.id === updated.id ? updated : current));
              setOrders((current) =>
                current.map((item) => (item.id === updated.id ? updated : item)),
              );
              if (view === 'manual') void loadOrders();
            }}
          />
        )}
      </Drawer>
    </>
  );
}
