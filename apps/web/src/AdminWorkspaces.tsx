import { getAdminCopy, translate as tr } from './i18n';
import './AdminWorkspaces.css';
import { CustomerRecovery } from './CustomerRecovery';
import { UserManagement } from './UserManagement';
import { type FormEvent, useEffect, useRef, useState } from 'react';
import {
  Alert,
  Autocomplete,
  Box,
  Button,
  Card,
  CardContent,
  Chip,
  CircularProgress,
  Divider,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  FormControl,
  InputLabel,
  LinearProgress,
  MenuItem,
  Paper,
  Select,
  Stack,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableRow,
  Tabs,
  Tab,
  TextField,
  Typography,
} from '@mui/material';

export type AdminSection =
  'overview' | 'connections' | 'field-mappings' | 'settings' | 'members' | 'operations' | 'users';
export type AdminLocale = 'ar' | 'en';
export type AdminDirection = 'rtl' | 'ltr';
const displayNumberLocale = (locale: AdminLocale) =>
  locale === 'ar' ? 'ar-EG-u-nu-latn' : 'en-US-u-nu-latn';
export type AuthenticatedUser = {
  id: string;
  accountId: string;
  email: string;
  role: 'owner' | 'admin' | 'operator' | 'viewer';
  permissions?: readonly string[] | null;
  displayName?: string;
};

type Connection = {
  id: string;
  platform: string;
  storeUrl: string;
  displayName: string | null;
  status: string;
  healthStatus: string;
  syncStatus: string;
  syncLastSuccessAt: string | null;
  syncOrdersCount: number;
  syncCatalogCount: number;
};
type Account = {
  id: string;
  name: string;
  locale: 'ar-EG' | 'en-US';
  direction: AdminDirection;
  timezone: string;
  baseCurrency: string;
};
type FieldCatalog = {
  id: string;
  connectionId: string;
  scope: string;
  sourceKey: string;
  sensitivity: 'safe' | 'private' | 'unknown';
  inferredType: string;
  occurrences: number;
  sample: unknown;
  discoveredAt: string;
};
type FieldMapping = {
  id: string;
  sourceKey: string;
  label: string;
  type: string;
  targetFacet: string | null;
  version: number;
};
type Member = {
  userId: string;
  email: string;
  role: string;
  status: string;
  createdAt: string;
};
type Invitation = {
  id: string;
  email: string;
  role: string;
  expiresAt: string;
  acceptedAt: string | null;
  revokedAt: string | null;
};
type OperationJob = {
  id: string;
  type: string;
  status: 'queued' | 'running' | 'succeeded' | 'failed' | 'dead-lettered';
  progress: number;
  attempts: number;
  maxAttempts: number;
  lastError: string | null;
  cancelRequested: boolean;
  createdAt: string;
  updatedAt: string;
};
type ApiHealth = {
  health: {
    database: string;
    schemaVersion: number;
    queue: { queued: number; running: number; deadLettered: number };
  };
  runner: { running: boolean; active: number; registeredTypes: string[] };
};
type OverviewTotals = {
  collectedRevenueMinor: string;
  refundsMinor: string;
  contributionProfitMinor: string;
};
type OverviewSummary = {
  currencies: Array<{
    currency: string;
    orderCount: number;
    lineCount: number;
    totals: OverviewTotals;
  }>;
  freshness?: { lastRebuiltAt: string | null; status?: string };
  costCoverage?: { coveredLines: number; totalLines: number; percentage: number | null };
};
type OverviewTimeseriesItem = { date: string; currency: string; orderCount: number };
type OverviewProductItem = {
  key: string;
  label?: string;
  currency: string;
  totals: { netMerchandiseMinor: string };
};
type ApiUsage = {
  total: number;
  queued: number;
  running: number;
  succeeded: number;
  failed: number;
  deadLettered: number;
  payloadBytes: number;
};

type CustomerCurrencySummary = {
  currency: string;
  orderCount: number;
  totalSpendMinor: string;
};
type CustomerDirectoryItem = {
  key: string;
  externalCustomerId: string | null;
  name: string | null;
  email: string | null;
  phone: string | null;
  orderCount: number;
  firstOrderAt: string | null;
  lastOrderAt: string | null;
  currencies: CustomerCurrencySummary[];
};
type CustomerProfile = CustomerDirectoryItem & {
  customer: Record<string, unknown>;
  billing: Record<string, unknown>;
  shipping: Record<string, unknown>;
  recentOrders: Array<Record<string, unknown>>;
};
type CustomerProductOption = { externalId: string; name: string; sku: string | null };
type CustomerAnalyticsItem = {
  key: string;
  label?: string;
  currency: string;
  orderCount: number;
  totals: { collectedRevenueMinor: string };
};

const translations = { ar: getAdminCopy('ar'), en: getAdminCopy('en') } as const;

type Copy = (typeof translations)[AdminLocale];

class AdminApiError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.name = 'AdminApiError';
    this.status = status;
  }
}

const csrfToken = (): string => document.cookie.match(/(?:^|;\s*)woo_ops_csrf=([^;]+)/u)?.[1] ?? '';

const apiRequest = async <T,>(
  path: string,
  onSessionExpired: () => void,
  options: RequestInit = {},
): Promise<T> => {
  const response = await fetch(path, { ...options, credentials: 'include' });
  if (response.status === 401) {
    onSessionExpired();
    throw new AdminApiError(401, 'AUTH_UNAUTHENTICATED');
  }
  if (response.status === 403) throw new AdminApiError(403, 'FORBIDDEN');
  if (!response.ok) {
    let message = `HTTP_${response.status}`;
    try {
      const body = (await response.json()) as { error?: { code?: string } };
      message = body.error?.code ?? message;
    } catch {
      // Keep a safe status-only error when the server did not return JSON.
    }
    throw new AdminApiError(response.status, message);
  }
  if (response.status === 204) return undefined as T;
  return (await response.json()) as T;
};

const writeOptions = (body: unknown): RequestInit => ({
  method: 'POST',
  headers: { 'content-type': 'application/json', 'x-csrf-token': csrfToken() },
  body: JSON.stringify(body),
});

function StateBlock({
  copy,
  loading,
  error,
  forbidden,
  empty,
  onRetry,
}: {
  copy: Copy;
  loading: boolean;
  error: boolean;
  forbidden?: boolean;
  empty?: boolean;
  onRetry: () => void;
}) {
  if (loading)
    return (
      <Box data-testid="admin-loading" className="admin-workspaces-l222c7">
        <CircularProgress aria-label={copy.loading} />
      </Box>
    );
  if (forbidden)
    return (
      <Alert severity="warning" data-testid="admin-forbidden">
        {copy.forbidden}
      </Alert>
    );
  if (error)
    return (
      <Alert
        severity="error"
        data-testid="admin-error"
        action={
          <Button size="small" onClick={onRetry} className="admin-workspaces-l238c11">
            {copy.retry}
          </Button>
        }
      >
        {copy.partial}
      </Alert>
    );
  if (empty)
    return (
      <Alert severity="info" data-testid="admin-empty">
        {copy.empty}
      </Alert>
    );
  return null;
}

export function LoginScreen({
  locale,
  direction,
  onAuthenticated,
  message,
}: {
  locale: AdminLocale;
  direction: AdminDirection;
  onAuthenticated: (user: AuthenticatedUser) => void;
  message?: string;
}) {
  const copy = translations[locale];
  const [register, setRegister] = useState(false);
  const [registrationOpen, setRegistrationOpen] = useState(false);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [accountName, setAccountName] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    void fetch('/api/v1/auth/setup', { credentials: 'include' })
      .then((response) => response.json())
      .then((body: { registrationOpen: boolean }) => {
        setRegistrationOpen(body.registrationOpen);
        setRegister(body.registrationOpen);
      })
      .catch(() => undefined);
  }, []);

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setLoading(true);
    setError('');
    try {
      const response = await fetch(register ? '/api/v1/auth/register' : '/api/v1/auth/login', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify(register ? { email, password, accountName } : { email, password }),
      });
      if (!response.ok) {
        const body = (await response.json()) as { error?: { code?: string } };
        throw new Error(body.error?.code ?? 'AUTH_FAILED');
      }
      const body = (await response.json()) as { user: AuthenticatedUser };
      onAuthenticated(body.user);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'AUTH_FAILED');
    } finally {
      setLoading(false);
    }
  };

  return (
    <Box dir={direction} className="admin-workspaces-l309c5">
      <Paper component="main" elevation={0} className="admin-workspaces-l320c7">
        <Stack
          component="form"
          onSubmit={(event) => void submit(event)}
          className="admin-workspaces-l332c9"
        >
          <Box className="admin-workspaces-l333c11">
            <Box className="admin-workspaces-l343c13">W</Box>
            <Typography variant="h4" component="h1" className="admin-workspaces-l359c13">
              Woo Ops
            </Typography>
            <Typography variant="h6" component="h2" className="admin-workspaces-l362c13">
              {register ? copy.register : copy.signIn}
            </Typography>
            <Typography variant="body2" className="admin-workspaces-l365c13">
              {tr(locale, 'inline.admin.yourUnifiedOrderOperationsWorkspace')}
            </Typography>
          </Box>
          {message && <Alert severity="warning">{message}</Alert>}
          {error && (
            <Alert severity="error">
              {error === 'AUTH_REGISTRATION_CLOSED'
                ? tr(locale, 'inline.admin.ownerAccountAlreadyExistsSignInOrRequestAnInvitation')
                : error === 'AUTH_INVALID_INPUT' && register
                  ? tr(locale, 'inline.admin.checkTheEmailAndUseAPasswordOfAtLeast12Characters')
                  : `${copy.signIn}: ${copy.retry}`}
            </Alert>
          )}
          {register && (
            <TextField
              required
              label={copy.accountNameInput}
              value={accountName}
              onChange={(event) => setAccountName(event.target.value)}
            />
          )}
          <TextField
            required
            type="email"
            label={copy.emailInput}
            value={email}
            onChange={(event) => setEmail(event.target.value)}
            autoComplete="email"
          />
          <TextField
            required
            type="password"
            label={copy.passwordInput}
            value={password}
            onChange={(event) => setPassword(event.target.value)}
            autoComplete={register ? 'new-password' : 'current-password'}
          />
          <Button type="submit" variant="contained" disabled={loading}>
            {loading ? <CircularProgress size={18} aria-label={copy.loading} /> : copy.submit}
          </Button>
          {registrationOpen && (
            <Button type="button" onClick={() => setRegister((value) => !value)}>
              {register ? copy.switchToLogin : copy.switchToRegister}
            </Button>
          )}
        </Stack>
      </Paper>
    </Box>
  );
}

function OverviewWorkspace({
  locale,
  copy,
  onSessionExpired,
}: {
  locale: AdminLocale;
  copy: Copy;
  onSessionExpired: () => void;
}) {
  const [summary, setSummary] = useState<OverviewSummary | null>(null);
  const [timeseries, setTimeseries] = useState<OverviewTimeseriesItem[] | null>(null);
  const [products, setProducts] = useState<OverviewProductItem[] | null>(null);
  const [period, setPeriod] = useState({ from: '', to: '' });
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const numberFormat = new Intl.NumberFormat(displayNumberLocale(locale));
  const dateFormat = new Intl.DateTimeFormat(displayNumberLocale(locale), {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
    timeZone: 'UTC',
  });
  const formatDay = (value: string) => dateFormat.format(new Date(`${value}T00:00:00Z`));
  const formatMinor = (minor: string, currency: string) => {
    const amount = BigInt(minor);
    const absolute = amount < 0n ? -amount : amount;
    return `${amount < 0n ? '-' : ''}${numberFormat.format(absolute / 100n)}.${String(absolute % 100n).padStart(2, '0')} ${currency}`;
  };
  const load = async () => {
    setLoading(true);
    setFailed(false);
    const today = new Date();
    const to = today.toISOString().slice(0, 10);
    today.setUTCDate(today.getUTCDate() - 29);
    const from = today.toISOString().slice(0, 10);
    setPeriod({ from, to });
    const results = await Promise.allSettled([
      apiRequest<{ summary: OverviewSummary }>(
        '/api/v1/analytics/summary',
        onSessionExpired,
        writeOptions({ from, to }),
      ),
      apiRequest<{ timeseries: { items: OverviewTimeseriesItem[] } }>(
        '/api/v1/analytics/timeseries',
        onSessionExpired,
        writeOptions({ from, to }),
      ),
      apiRequest<{ breakdown: { items: OverviewProductItem[] } }>(
        '/api/v1/analytics/breakdown',
        onSessionExpired,
        writeOptions({ from, to, dimension: 'product' }),
      ),
    ]);
    setSummary(results[0].status === 'fulfilled' ? results[0].value.summary : null);
    setTimeseries(results[1].status === 'fulfilled' ? results[1].value.timeseries.items : null);
    setProducts(results[2].status === 'fulfilled' ? results[2].value.breakdown.items : null);
    setFailed(results.some((result) => result.status === 'rejected'));
    setLoading(false);
  };
  useEffect(() => {
    void load();
  }, []);
  if (loading) return <StateBlock copy={copy} loading error={false} onRetry={() => void load()} />;
  if (!summary) return <StateBlock copy={copy} loading={false} error onRetry={() => void load()} />;
  return (
    <Stack data-testid="admin-overview" className="admin-overview">
      <Stack className="admin-overview__header">
        <Box>
          <Typography variant="h4" component="h1" className="admin-overview__title">
            {copy.overview}
          </Typography>
          <Typography color="text.secondary">{copy.overviewSubtitle}</Typography>
        </Box>
        <Button variant="outlined" onClick={() => void load()}>
          {copy.refreshOverview}
        </Button>
      </Stack>
      <Typography color="text.secondary" data-testid="overview-period">
        {copy.overviewPeriod}: {period.from && formatDay(period.from)} –{' '}
        {period.to && formatDay(period.to)} · {copy.overviewPeriodNote}
      </Typography>
      {failed && <Alert severity="warning">{copy.partial}</Alert>}
      {summary.freshness?.lastRebuiltAt ? (
        <Typography variant="body2" color="text.secondary" data-testid="overview-freshness">
          {copy.overviewFreshness}:{' '}
          {new Intl.DateTimeFormat(displayNumberLocale(locale), {
            dateStyle: 'medium',
            timeStyle: 'short',
          }).format(new Date(summary.freshness.lastRebuiltAt))}
        </Typography>
      ) : (
        <Alert severity="info">{copy.overviewNoFreshness}</Alert>
      )}
      {summary.currencies.length === 0 && (
        <Alert severity="info" data-testid="overview-empty">
          {copy.overviewEmpty}
        </Alert>
      )}
      {summary.currencies.map((currency) => {
        const dayTotals = new Map<string, number>();
        for (const item of timeseries ?? [])
          if (item.currency === currency.currency)
            dayTotals.set(item.date, (dayTotals.get(item.date) ?? 0) + item.orderCount);
        const recentDays = Array.from({ length: 7 }, (_, index) => {
          const day = new Date(`${period.to}T00:00:00Z`);
          day.setUTCDate(day.getUTCDate() - 6 + index);
          const key = day.toISOString().slice(0, 10);
          return [key, dayTotals.get(key) ?? 0] as const;
        });
        const hasRecentOrders = recentDays.some(([, count]) => count > 0);
        const maxOrders = Math.max(1, ...recentDays.map(([, count]) => count));
        const topProducts = (products ?? [])
          .filter((item) => item.currency === currency.currency)
          .sort((a, b) => {
            const left = BigInt(a.totals.netMerchandiseMinor);
            const right = BigInt(b.totals.netMerchandiseMinor);
            return left === right ? a.key.localeCompare(b.key) : left > right ? -1 : 1;
          })
          .slice(0, 5);
        return (
          <Stack
            key={currency.currency}
            className="admin-overview__currency"
            data-testid={`overview-currency-${currency.currency}`}
          >
            <Typography variant="h6" component="h2">
              {copy.overviewCurrency}: {currency.currency}
            </Typography>
            <Box className="admin-overview__metrics">
              {(
                [
                  [copy.overviewOrders, numberFormat.format(currency.orderCount)],
                  [
                    copy.overviewRevenue,
                    formatMinor(currency.totals.collectedRevenueMinor, currency.currency),
                  ],
                  [
                    copy.overviewRefunds,
                    formatMinor(currency.totals.refundsMinor, currency.currency),
                  ],
                  [copy.overviewLines, numberFormat.format(currency.lineCount)],
                  ...(summary.costCoverage &&
                  summary.costCoverage.totalLines > 0 &&
                  summary.costCoverage.coveredLines === summary.costCoverage.totalLines
                    ? [
                        [
                          copy.overviewProfit,
                          formatMinor(currency.totals.contributionProfitMinor, currency.currency),
                        ] as const,
                      ]
                    : []),
                ] as const
              ).map(([label, value]) => (
                <Card key={label} variant="outlined" className="admin-overview__metric">
                  <CardContent>
                    <Typography color="text.secondary" variant="body2">
                      {label}
                    </Typography>
                    <Typography
                      variant="h5"
                      component="p"
                      className="admin-overview__value"
                      dir="auto"
                    >
                      {value}
                    </Typography>
                  </CardContent>
                </Card>
              ))}
            </Box>
            <Box className="admin-overview__details">
              <Paper variant="outlined" className="admin-overview__panel">
                <Typography variant="h6" component="h3">
                  {copy.overviewTrend}
                </Typography>
                {timeseries === null ? (
                  <Typography color="text.secondary">{copy.overviewUnavailable}</Typography>
                ) : !hasRecentOrders ? (
                  <Typography color="text.secondary">{copy.overviewNoTrend}</Typography>
                ) : (
                  <Stack className="admin-overview__rows">
                    {recentDays.map(([day, count]) => (
                      <Box key={day} className="admin-overview__trend-row">
                        <Typography variant="body2">{formatDay(day)}</Typography>
                        <LinearProgress
                          variant="determinate"
                          value={(count / maxOrders) * 100}
                          aria-label={`${formatDay(day)}: ${numberFormat.format(count)} ${copy.overviewOrders}`}
                        />
                        <Typography variant="body2">{numberFormat.format(count)}</Typography>
                      </Box>
                    ))}
                  </Stack>
                )}
              </Paper>
              <Paper variant="outlined" className="admin-overview__panel">
                <Typography variant="h6" component="h3">
                  {copy.overviewTopProducts}
                </Typography>
                {products === null ? (
                  <Typography color="text.secondary">{copy.overviewUnavailable}</Typography>
                ) : topProducts.length === 0 ? (
                  <Typography color="text.secondary">{copy.overviewNoProducts}</Typography>
                ) : (
                  <Stack className="admin-overview__rows">
                    {topProducts.map((product) => (
                      <Box key={product.key} className="admin-overview__product-row">
                        <Typography className="admin-overview__product-name">
                          {product.label ?? product.key}
                        </Typography>
                        <Typography variant="body2" dir="ltr">
                          {formatMinor(product.totals.netMerchandiseMinor, currency.currency)}
                        </Typography>
                      </Box>
                    ))}
                  </Stack>
                )}
              </Paper>
            </Box>
          </Stack>
        );
      })}
      {summary.currencies.length > 0 &&
        (!summary.costCoverage ||
          summary.costCoverage.totalLines === 0 ||
          summary.costCoverage.coveredLines < summary.costCoverage.totalLines) && (
          <Typography variant="body2" color="text.secondary">
            {copy.overviewProfitOmitted}
          </Typography>
        )}
    </Stack>
  );
}

function ConnectionsWorkspace({
  copy,
  onSessionExpired,
}: {
  copy: Copy;
  onSessionExpired: () => void;
}) {
  const [connections, setConnections] = useState<Connection[]>([]);
  const [storeUrl, setStoreUrl] = useState('');
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const [message, setMessage] = useState('');
  const [webhookSetup, setWebhookSetup] = useState<{ connectionId: string; secret: string } | null>(
    null,
  );

  const load = async () => {
    setLoading(true);
    setFailed(false);
    try {
      const body = await apiRequest<{ items: Connection[] }>(
        '/api/v1/connections',
        onSessionExpired,
      );
      setConnections(body.items ?? []);
    } catch (error) {
      setFailed(true);
      if (error instanceof AdminApiError && error.status === 403) setMessage('FORBIDDEN');
    } finally {
      setLoading(false);
    }
  };
  useEffect(() => {
    void load();
  }, []);

  const action = async (connectionId: string, path: string, body: unknown) => {
    setMessage('');
    try {
      await apiRequest(path, onSessionExpired, writeOptions(body));
      setMessage(copy.syncQueued);
      await load();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'REQUEST_FAILED');
    }
  };
  const connect = async () => {
    try {
      const body = await apiRequest<{ authorizationUrl: string }>(
        '/api/v1/connections/woocommerce/authorize',
        onSessionExpired,
        writeOptions({ storeUrl }),
      );
      const destination = new URL(body.authorizationUrl);
      if (destination.protocol !== 'https:' || destination.pathname !== '/wc-auth/v1/authorize')
        throw new Error('CONNECTOR_URL_UNSAFE');
      window.location.assign(destination.toString());
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'REQUEST_FAILED');
    }
  };
  const configureWebhook = async (connectionId: string) => {
    const secret = `${crypto.randomUUID()}${crypto.randomUUID()}`;
    try {
      await apiRequest(
        `/api/v1/connections/${encodeURIComponent(connectionId)}/webhook-secret`,
        onSessionExpired,
        writeOptions({ secret }),
      );
      setWebhookSetup({ connectionId, secret });
      setMessage('');
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'REQUEST_FAILED');
    }
  };
  const activeConnection = connections.find((connection) => connection.status !== 'disabled');

  if (loading) return <StateBlock copy={copy} loading error={false} onRetry={() => void load()} />;
  if (failed && message === 'FORBIDDEN')
    return (
      <StateBlock copy={copy} loading={false} error={false} forbidden onRetry={() => void load()} />
    );
  return (
    <Stack data-testid="connections-workspace" className="admin-workspaces-l616c5">
      <Box>
        <Typography variant="h4" component="h1" className="admin-workspaces-l618c9">
          {copy.connections}
        </Typography>
        <Typography className="admin-workspaces-l621c9">{copy.readOnly}</Typography>
        <Button size="small" onClick={() => void load()} className="admin-workspaces-l622c9">
          {copy.retry}
        </Button>
      </Box>
      {failed && <StateBlock copy={copy} loading={false} error onRetry={() => void load()} />}
      {message && (
        <Alert severity={message === 'FORBIDDEN' ? 'warning' : 'info'}>
          {message === 'WOO_PERMALINKS_BROKEN' ? copy.permalinksBroken : message}
        </Alert>
      )}
      {activeConnection ? (
        <Alert severity="info">{copy.singleStoreLimit}</Alert>
      ) : (
        <Paper
          component="form"
          variant="outlined"
          onSubmit={(event) => {
            event.preventDefault();
            void connect();
          }}
          className="admin-workspaces-l635c9"
        >
          <Stack className="admin-workspaces-l644c11">
            <TextField
              fullWidth
              required
              label={copy.storeUrl}
              value={storeUrl}
              onChange={(event) => setStoreUrl(event.target.value)}
              placeholder="https://shop.example"
            />
            <Button type="submit" variant="contained" disabled={!storeUrl.trim()}>
              {copy.connect}
            </Button>
          </Stack>
          <Typography variant="caption" className="admin-workspaces-l657c11">
            {copy.externalOnly}
          </Typography>
        </Paper>
      )}
      {connections.length === 0 ? (
        <Alert severity="info">{copy.noConnections}</Alert>
      ) : (
        <Stack className="admin-workspaces-l665c9">
          {connections.map((connection) => (
            <Card key={connection.id} variant="outlined">
              <CardContent>
                <Stack className="admin-workspaces-l669c17">
                  <Stack className="admin-workspaces-l670c19">
                    <Box className="admin-workspaces-l675c21">
                      <Typography variant="h6" component="h2">
                        {connection.displayName ?? connection.storeUrl}
                      </Typography>
                      <Typography className="admin-workspaces-l679c23">
                        {connection.storeUrl}
                      </Typography>
                    </Box>
                    <Chip label={`${connection.status} · ${connection.healthStatus}`} />
                  </Stack>
                  <Divider />
                  <Stack className="admin-workspaces-l684c19">
                    <Button
                      size="small"
                      onClick={() =>
                        void action(
                          connection.id,
                          `/api/v1/connections/${encodeURIComponent(connection.id)}/health-checks`,
                          {},
                        )
                      }
                    >
                      {copy.healthCheck}
                    </Button>
                    <Button
                      size="small"
                      onClick={() =>
                        void action(
                          connection.id,
                          `/api/v1/connections/${encodeURIComponent(connection.id)}/sync-runs`,
                          { idempotencyKey: crypto.randomUUID() },
                        )
                      }
                    >
                      {copy.sync}
                    </Button>
                    <Button
                      size="small"
                      onClick={() =>
                        void action(
                          connection.id,
                          `/api/v1/connections/${encodeURIComponent(connection.id)}/sync-runs/incremental`,
                          { idempotencyKey: crypto.randomUUID() },
                        )
                      }
                    >
                      {copy.incremental}
                    </Button>
                    <Button size="small" onClick={() => void configureWebhook(connection.id)}>
                      {copy.webhookSetup}
                    </Button>
                    <Button
                      size="small"
                      onClick={() =>
                        void action(
                          connection.id,
                          `/api/v1/connections/${encodeURIComponent(connection.id)}/reconcile`,
                          { idempotencyKey: crypto.randomUUID() },
                        )
                      }
                    >
                      {copy.reconcile}
                    </Button>
                  </Stack>
                  {webhookSetup?.connectionId === connection.id && (
                    <Alert severity="info">
                      <Stack className="admin-workspaces-l739c23">
                        <Typography variant="body2">{copy.webhookInstructions}</Typography>
                        <TextField
                          label="Delivery URL"
                          value={`${window.location.origin}/api/v1/webhooks/woocommerce/${encodeURIComponent(connection.id)}`}
                          slotProps={{ input: { readOnly: true } }}
                          size="small"
                        />
                        <TextField
                          label="Secret"
                          value={webhookSetup.secret}
                          slotProps={{ input: { readOnly: true } }}
                          size="small"
                        />
                      </Stack>
                    </Alert>
                  )}
                  <Typography variant="body2" className="admin-workspaces-l756c19">
                    {connection.syncOrdersCount} orders · {connection.syncCatalogCount} catalog
                    items
                  </Typography>
                </Stack>
              </CardContent>
            </Card>
          ))}
        </Stack>
      )}
    </Stack>
  );
}

function FieldMappingsWorkspace({
  copy,
  onSessionExpired,
}: {
  copy: Copy;
  onSessionExpired: () => void;
}) {
  const [connections, setConnections] = useState<Connection[]>([]);
  const [connectionId, setConnectionId] = useState('');
  const [catalog, setCatalog] = useState<FieldCatalog[]>([]);
  const [mappings, setMappings] = useState<FieldMapping[]>([]);
  const [sourceKey, setSourceKey] = useState('');
  const [label, setLabel] = useState('');
  const [type, setType] = useState('text');
  const [targetFacet, setTargetFacet] = useState('');
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const [message, setMessage] = useState('');

  const loadConnections = async () => {
    const body = await apiRequest<{ items: Connection[] }>('/api/v1/connections', onSessionExpired);
    setConnections(body.items ?? []);
    const next = connectionId || body.items?.[0]?.id || '';
    setConnectionId(next);
    return next;
  };
  const loadFields = async (id: string) => {
    if (!id) {
      setCatalog([]);
      setMappings([]);
      return;
    }
    const body = await apiRequest<{ catalog: FieldCatalog[]; mappings: FieldMapping[] }>(
      `/api/v1/connections/${encodeURIComponent(id)}/fields`,
      onSessionExpired,
    );
    setCatalog(body.catalog ?? []);
    setMappings(body.mappings ?? []);
  };
  const load = async () => {
    setLoading(true);
    setFailed(false);
    try {
      const id = await loadConnections();
      await loadFields(id);
    } catch (error) {
      setFailed(true);
      if (error instanceof AdminApiError && error.status === 403) setMessage('FORBIDDEN');
    } finally {
      setLoading(false);
    }
  };
  useEffect(() => {
    void load();
  }, []);
  useEffect(() => {
    if (!loading) void loadFields(connectionId).catch(() => setFailed(true));
  }, [connectionId]);

  const saveMapping = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!connectionId) return;
    try {
      await apiRequest(
        `/api/v1/connections/${encodeURIComponent(connectionId)}/field-mappings`,
        onSessionExpired,
        {
          ...writeOptions({ sourceKey, label, type, ...(targetFacet ? { targetFacet } : {}) }),
          method: 'PUT',
        },
      );
      setMessage(copy.mappingSaved);
      await loadFields(connectionId);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'REQUEST_FAILED');
    }
  };
  const backfill = async (mappingId: string) => {
    try {
      await apiRequest(
        `/api/v1/connections/${encodeURIComponent(connectionId)}/field-mappings/backfill`,
        onSessionExpired,
        writeOptions({ mappingId, idempotencyKey: crypto.randomUUID() }),
      );
      setMessage(copy.mappingSaved);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'REQUEST_FAILED');
    }
  };

  if (loading) return <StateBlock copy={copy} loading error={false} onRetry={() => void load()} />;
  if (failed && message === 'FORBIDDEN')
    return (
      <StateBlock copy={copy} loading={false} error={false} forbidden onRetry={() => void load()} />
    );
  return (
    <Stack data-testid="field-mappings-workspace" className="admin-workspaces-l866c5">
      <Box>
        <Typography variant="h4" component="h1" className="admin-workspaces-l868c9">
          {copy.mappings}
        </Typography>
        <Typography className="admin-workspaces-l871c9">{copy.readOnly}</Typography>
      </Box>
      {failed && <StateBlock copy={copy} loading={false} error onRetry={() => void load()} />}
      {message && <Alert severity={message === 'FORBIDDEN' ? 'warning' : 'info'}>{message}</Alert>}
      <FormControl fullWidth size="small">
        <InputLabel id="admin-field-connection-label">{copy.selectConnection}</InputLabel>
        <Select
          labelId="admin-field-connection-label"
          label={copy.selectConnection}
          value={connectionId}
          onChange={(event) => setConnectionId(event.target.value)}
        >
          {connections.map((connection) => (
            <MenuItem key={connection.id} value={connection.id}>
              {connection.displayName ?? connection.storeUrl}
            </MenuItem>
          ))}
        </Select>
      </FormControl>
      {!connectionId ? (
        <Alert severity="info">{copy.noConnections}</Alert>
      ) : (
        <>
          <Paper variant="outlined" className="admin-workspaces-l894c11">
            <Typography variant="h6" component="h2" className="admin-workspaces-l895c13">
              {copy.fieldCatalog}
            </Typography>
            {catalog.length === 0 ? (
              <Alert severity="info">{copy.noCatalog}</Alert>
            ) : (
              <TableContainer>
                <Table size="small" aria-label={copy.fieldCatalog}>
                  <TableHead>
                    <TableRow>
                      <TableCell>{copy.sourceKey}</TableCell>
                      <TableCell>{copy.type}</TableCell>
                      <TableCell>{copy.status}</TableCell>
                      <TableCell>{copy.progress}</TableCell>
                    </TableRow>
                  </TableHead>
                  <TableBody>
                    {catalog.map((item) => (
                      <TableRow key={item.id}>
                        <TableCell>
                          <code>{item.sourceKey}</code>
                        </TableCell>
                        <TableCell>{item.inferredType}</TableCell>
                        <TableCell>
                          <Chip size="small" label={item.sensitivity} />
                        </TableCell>
                        <TableCell>{item.occurrences}</TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </TableContainer>
            )}
          </Paper>
          <Paper
            component="form"
            variant="outlined"
            onSubmit={(event) => void saveMapping(event)}
            className="admin-workspaces-l929c11"
          >
            <Typography variant="h6" component="h2" className="admin-workspaces-l935c13">
              {copy.fieldMappings}
            </Typography>
            <Stack className="admin-workspaces-l938c13">
              <TextField
                required
                fullWidth
                label={copy.sourceKey}
                value={sourceKey}
                onChange={(event) => setSourceKey(event.target.value)}
              />
              <TextField
                required
                fullWidth
                label={copy.label}
                value={label}
                onChange={(event) => setLabel(event.target.value)}
              />
              <FormControl size="small" className="admin-workspaces-l953c15">
                <InputLabel id="admin-field-type-label">{copy.type}</InputLabel>
                <Select
                  labelId="admin-field-type-label"
                  label={copy.type}
                  value={type}
                  onChange={(event) => setType(event.target.value)}
                >
                  {['text', 'number', 'money', 'boolean', 'date', 'enum', 'entity'].map(
                    (option) => (
                      <MenuItem key={option} value={option}>
                        {option}
                      </MenuItem>
                    ),
                  )}
                </Select>
              </FormControl>
              <TextField
                label={copy.targetFacet}
                value={targetFacet}
                onChange={(event) => setTargetFacet(event.target.value)}
              />
              <Button
                type="submit"
                variant="contained"
                disabled={!sourceKey.trim() || !label.trim()}
              >
                {copy.saveMapping}
              </Button>
            </Stack>
          </Paper>
          {mappings.length === 0 ? (
            <Alert severity="info">{copy.empty}</Alert>
          ) : (
            <Paper variant="outlined" className="admin-workspaces-l987c13">
              <TableContainer>
                <Table size="small" aria-label={copy.fieldMappings}>
                  <TableHead>
                    <TableRow>
                      <TableCell>{copy.sourceKey}</TableCell>
                      <TableCell>{copy.label}</TableCell>
                      <TableCell>{copy.type}</TableCell>
                      <TableCell>{copy.actions}</TableCell>
                    </TableRow>
                  </TableHead>
                  <TableBody>
                    {mappings.map((mapping) => (
                      <TableRow key={mapping.id}>
                        <TableCell>
                          <code>{mapping.sourceKey}</code>
                        </TableCell>
                        <TableCell>{mapping.label}</TableCell>
                        <TableCell>{mapping.type}</TableCell>
                        <TableCell>
                          <Button size="small" onClick={() => void backfill(mapping.id)}>
                            {copy.backfill}
                          </Button>
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </TableContainer>
            </Paper>
          )}
        </>
      )}
    </Stack>
  );
}

function SettingsWorkspace({
  interfaceLocale,
  copy,
  onSessionExpired,
  onLocaleChange,
}: {
  interfaceLocale: AdminLocale;
  copy: Copy;
  onSessionExpired: () => void;
  onLocaleChange: (locale: AdminLocale) => void;
}) {
  const [account, setAccount] = useState<Account | null>(null);
  const [name, setName] = useState('');
  const [locale, setLocale] = useState<'ar-EG' | 'en-US'>('ar-EG');
  const direction: AdminDirection = locale === 'ar-EG' ? 'rtl' : 'ltr';
  const [timezone, setTimezone] = useState('Africa/Cairo');
  const [baseCurrency, setBaseCurrency] = useState('EGP');
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const [message, setMessage] = useState('');
  const [role, setRole] = useState<AuthenticatedUser['role'] | null>(null);
  const [connections, setConnections] = useState<Connection[]>([]);
  const [resetOpen, setResetOpen] = useState(false);
  const [health, setHealth] = useState<ApiHealth | null>(null);
  const [healthFailed, setHealthFailed] = useState(false);
  const [connectionsFailed, setConnectionsFailed] = useState(false);
  const [resetConfirmation, setResetConfirmation] = useState('');
  const [resetPassword, setResetPassword] = useState('');
  const [resetting, setResetting] = useState(false);
  const [disconnecting, setDisconnecting] = useState(false);
  const [disconnectConnection, setDisconnectConnection] = useState<Connection | null>(null);
  const [disconnectConfirmation, setDisconnectConfirmation] = useState('');
  const [disconnectPassword, setDisconnectPassword] = useState('');
  const closeResetDialog = () => {
    setResetOpen(false);
    setResetConfirmation('');
    setResetPassword('');
  };
  const closeDisconnectDialog = () => {
    setDisconnectConnection(null);
    setDisconnectConfirmation('');
    setDisconnectPassword('');
  };
  const refreshDiagnostics = async () => {
    const results = await Promise.allSettled([
      apiRequest<{ items: Connection[] }>('/api/v1/connections', onSessionExpired),
      apiRequest<ApiHealth>('/api/v1/operations/health', onSessionExpired),
    ]);
    if (results[0].status === 'fulfilled') setConnections(results[0].value.items ?? []);
    if (results[1].status === 'fulfilled') setHealth(results[1].value);
    setHealthFailed(results.some((result) => result.status === 'rejected'));
    setConnectionsFailed(results[0].status === 'rejected');
  };
  const load = async () => {
    setLoading(true);
    setFailed(false);
    try {
      const [body, connectionResult, healthResult] = await Promise.all([
        apiRequest<{ account: Account; user: AuthenticatedUser }>(
          '/api/v1/account',
          onSessionExpired,
        ),
        apiRequest<{ items: Connection[] }>('/api/v1/connections', onSessionExpired).then(
          (value) => ({ value, failed: false }),
          () => ({ value: null, failed: true }),
        ),
        apiRequest<ApiHealth>('/api/v1/operations/health', onSessionExpired).then(
          (value) => ({ value, failed: false }),
          () => ({ value: null, failed: true }),
        ),
      ]);
      setAccount(body.account);
      setRole(body.user.role);
      setName(body.account.name);
      setLocale(body.account.locale);
      setTimezone(body.account.timezone);
      setBaseCurrency(body.account.baseCurrency);
      setConnections(connectionResult.value?.items ?? []);
      setHealth(healthResult.value);
      setHealthFailed(connectionResult.failed || healthResult.failed);
      setConnectionsFailed(connectionResult.failed);
    } catch (error) {
      setFailed(true);
      if (error instanceof AdminApiError && error.status === 403) setMessage('FORBIDDEN');
    } finally {
      setLoading(false);
    }
  };
  useEffect(() => {
    void load();
  }, []);
  const save = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    try {
      const body = await apiRequest<{ account: Account }>('/api/v1/account', onSessionExpired, {
        ...writeOptions({ name, locale, direction, timezone, baseCurrency }),
        method: 'PATCH',
      });
      setAccount(body.account);
      setMessage(copy.saved);
      onLocaleChange(body.account.locale === 'ar-EG' ? 'ar' : 'en');
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'REQUEST_FAILED');
    }
  };
  const changePassword = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    try {
      await apiRequest(
        '/api/v1/auth/password/change',
        onSessionExpired,
        writeOptions({ currentPassword, newPassword }),
      );
      setCurrentPassword('');
      setNewPassword('');
      setMessage(copy.saved);
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'REQUEST_FAILED');
    }
  };
  const resetAccount = async () => {
    setResetting(true);
    try {
      await apiRequest('/api/v1/account/reset', onSessionExpired, {
        ...writeOptions({
          confirmation: 'RESET',
          preserveConnections: true,
          currentPassword: resetPassword,
        }),
      });
      closeResetDialog();
      setMessage(copy.resetComplete);
    } catch (error) {
      setMessage(
        error instanceof Error && error.message === 'AUTH_INVALID_CREDENTIALS'
          ? copy.currentPasswordIncorrect
          : error instanceof Error
            ? error.message
            : 'REQUEST_FAILED',
      );
    } finally {
      setResetting(false);
    }
  };
  const disconnectStore = async () => {
    if (!disconnectConnection) return;
    setDisconnecting(true);
    try {
      await apiRequest(
        `/api/v1/connections/${encodeURIComponent(disconnectConnection.id)}/disable`,
        onSessionExpired,
        writeOptions({
          confirmation: 'DISCONNECT',
          currentPassword: disconnectPassword,
        }),
      );
      closeDisconnectDialog();
      setMessage(copy.disconnectComplete);
      await load();
    } catch (error) {
      setMessage(
        error instanceof Error && error.message === 'AUTH_INVALID_CREDENTIALS'
          ? copy.currentPasswordIncorrect
          : error instanceof Error
            ? error.message
            : 'REQUEST_FAILED',
      );
    } finally {
      setDisconnecting(false);
    }
  };
  const activeConnection = connections.find((connection) => connection.status !== 'disabled');
  if (loading) return <StateBlock copy={copy} loading error={false} onRetry={() => void load()} />;
  if (failed && message === 'FORBIDDEN')
    return (
      <StateBlock copy={copy} loading={false} error={false} forbidden onRetry={() => void load()} />
    );
  return (
    <Stack data-testid="settings-workspace" className="admin-workspaces-l1179c5">
      <Typography variant="h4" component="h1" className="admin-workspaces-l1180c7">
        {copy.settings}
      </Typography>
      {failed && <StateBlock copy={copy} loading={false} error onRetry={() => void load()} />}
      {message && <Alert severity="info">{message}</Alert>}
      <Paper
        component="form"
        variant="outlined"
        onSubmit={(event) => void save(event)}
        className="admin-workspaces-l1185c7"
      >
        <Typography variant="h6" component="h2" className="admin-workspaces-l1191c9">
          {copy.profile}
        </Typography>
        <Stack className="admin-workspaces-l1194c9">
          <TextField
            label={copy.accountName}
            value={name}
            onChange={(event) => setName(event.target.value)}
          />
          <Stack className="admin-workspaces-l1200c11">
            <FormControl fullWidth>
              <InputLabel id="admin-locale-label">{copy.locale}</InputLabel>
              <Select
                labelId="admin-locale-label"
                label={copy.locale}
                value={locale}
                onChange={(event) => setLocale(event.target.value as 'ar-EG' | 'en-US')}
              >
                <MenuItem value="ar-EG">{tr('ar', 'labels.languageArabic')}</MenuItem>
                <MenuItem value="en-US">English</MenuItem>
              </Select>
            </FormControl>
            <TextField
              fullWidth
              label={copy.timezone}
              value={timezone}
              onChange={(event) => setTimezone(event.target.value)}
            />
            <TextField
              fullWidth
              label={copy.baseCurrency}
              value={baseCurrency}
              onChange={(event) => setBaseCurrency(event.target.value.toUpperCase())}
              inputProps={{ maxLength: 3 }}
            />
          </Stack>
          <Button type="submit" variant="contained" className="admin-workspaces-l1227c11">
            {copy.save}
          </Button>
        </Stack>
      </Paper>
      <Paper
        component="form"
        variant="outlined"
        onSubmit={(event) => void changePassword(event)}
        className="admin-workspaces-l1232c7"
      >
        <Typography variant="h6" component="h2" className="admin-workspaces-l1238c9">
          {copy.password}
        </Typography>
        <Stack className="admin-workspaces-l1241c9">
          <TextField
            required
            type="password"
            label={copy.currentPassword}
            value={currentPassword}
            onChange={(event) => setCurrentPassword(event.target.value)}
          />
          <TextField
            required
            type="password"
            label={copy.newPassword}
            value={newPassword}
            onChange={(event) => setNewPassword(event.target.value)}
          />
          <Button type="submit" variant="outlined">
            {copy.save}
          </Button>
        </Stack>
      </Paper>
      <Paper variant="outlined" className="admin-data-health" data-testid="settings-data-health">
        <Stack className="admin-data-health__heading">
          <Box>
            <Typography variant="h6" component="h2">
              {copy.dataHealthTitle}
            </Typography>
            <Typography color="text.secondary" variant="body2">
              {copy.dataHealthHelp}
            </Typography>
          </Box>
          <Button onClick={() => void refreshDiagnostics()}>{copy.refreshOverview}</Button>
        </Stack>
        {healthFailed && <Alert severity="warning">{copy.dataHealthUnavailable}</Alert>}
        <Box className="admin-data-health__grid">
          <Box>
            <Typography variant="subtitle2">{copy.account}</Typography>
            <Typography>{account?.name ?? '—'}</Typography>
            <Typography color="text.secondary" variant="body2">
              {account?.timezone} · {account?.baseCurrency}
            </Typography>
          </Box>
          <Box>
            <Typography variant="subtitle2">{copy.database}</Typography>
            <Typography>{health?.health.database ?? '—'}</Typography>
            <Typography color="text.secondary" variant="body2">
              {copy.schemaVersion}: {health?.health.schemaVersion ?? '—'}
            </Typography>
          </Box>
          <Box>
            <Typography variant="subtitle2">{copy.queue}</Typography>
            <Typography>
              {copy.queuedJobs}: {health?.health.queue.queued ?? '—'} · {copy.runningJobs}:{' '}
              {health?.health.queue.running ?? '—'}
            </Typography>
            <Typography color="text.secondary" variant="body2">
              {copy.runner}:{' '}
              {health ? (health.runner.running ? copy.runnerActive : copy.runnerStopped) : '—'} ·{' '}
              {copy.deadLetterJobs}: {health?.health.queue.deadLettered ?? '—'}
            </Typography>
          </Box>
          <Box>
            <Typography variant="subtitle2">{copy.connections}</Typography>
            {connectionsFailed ? (
              <Typography color="text.secondary">{copy.dataHealthUnavailable}</Typography>
            ) : connections.length === 0 ? (
              <Typography color="text.secondary">{copy.noConnections}</Typography>
            ) : (
              connections.map((connection) => (
                <Box key={connection.id} className="admin-data-health__connection">
                  <Typography>{connection.displayName ?? connection.storeUrl}</Typography>
                  <Typography color="text.secondary" variant="body2">
                    {copy.connectionStatus}: {connection.status} · {copy.syncStatus}:{' '}
                    {connection.syncStatus}
                  </Typography>
                  <Typography color="text.secondary" variant="body2">
                    {copy.lastSync}:{' '}
                    {connection.syncLastSuccessAt
                      ? new Intl.DateTimeFormat(displayNumberLocale(interfaceLocale), {
                          dateStyle: 'medium',
                          timeStyle: 'short',
                        }).format(new Date(connection.syncLastSuccessAt))
                      : '—'}{' '}
                    · {copy.syncedOrders}: {connection.syncOrdersCount} · {copy.syncedProducts}:{' '}
                    {connection.syncCatalogCount}
                  </Typography>
                </Box>
              ))
            )}
          </Box>
        </Box>
      </Paper>
      {role === 'owner' && (
        <Paper
          variant="outlined"
          data-testid="account-reset-zone"
          className="admin-workspaces-l1262c9"
        >
          <Typography variant="h6" component="h2" className="admin-workspaces-l1267c11">
            {copy.dangerZone}
          </Typography>
          <Typography className="admin-workspaces-l1270c11">{copy.connectionManagement}</Typography>
          <Typography className="admin-workspaces-l1273c11">
            {copy.connectionManagementHelp}
          </Typography>
          {activeConnection && (
            <Stack data-testid="connected-store-management" className="admin-connected-store">
              <Box
                data-testid="connected-store-identity"
                className="admin-connected-store__identity"
              >
                <Typography variant="caption" className="admin-workspaces-l1282c17">
                  {copy.connectedStore}
                </Typography>
                <Typography
                  data-testid="connected-store-url"
                  dir="ltr"
                  className="admin-connected-store__url admin-workspaces-l1285c17"
                >
                  {activeConnection.displayName ?? activeConnection.storeUrl}
                </Typography>
              </Box>
              <Button
                data-testid="disconnect-store-button"
                className="admin-connected-store__disconnect"
                color="error"
                variant="outlined"
                onClick={() => setDisconnectConnection(activeConnection)}
              >
                {copy.disconnectStore}
              </Button>
            </Stack>
          )}
          <Divider className="admin-workspaces-l1305c11" />
          <Typography className="admin-workspaces-l1306c11">{copy.resetAccountHelp}</Typography>
          <Button color="error" variant="outlined" onClick={() => setResetOpen(true)}>
            {copy.resetAccountData}
          </Button>
        </Paper>
      )}
      <Dialog open={resetOpen} onClose={() => !resetting && closeResetDialog()}>
        <DialogTitle>{copy.resetDialogTitle}</DialogTitle>
        <DialogContent>
          <Typography className="admin-workspaces-l1317c11">{copy.resetDialogBody}</Typography>
          <TextField
            autoFocus
            fullWidth
            label={copy.resetConfirmation}
            value={resetConfirmation}
            onChange={(event) => setResetConfirmation(event.target.value)}
          />
          <TextField
            fullWidth
            type="password"
            autoComplete="current-password"
            label={copy.currentPassword}
            value={resetPassword}
            onChange={(event) => setResetPassword(event.target.value)}
            className="admin-workspaces-l1325c11"
          />
        </DialogContent>
        <DialogActions>
          <Button onClick={closeResetDialog} disabled={resetting}>
            {copy.cancel}
          </Button>
          <Button
            color="error"
            variant="contained"
            disabled={resetting || resetConfirmation !== 'RESET' || resetPassword.length < 12}
            onClick={() => void resetAccount()}
          >
            {copy.resetAction}
          </Button>
        </DialogActions>
      </Dialog>
      <Dialog
        open={disconnectConnection !== null}
        onClose={() => !disconnecting && closeDisconnectDialog()}
      >
        <DialogTitle>{copy.disconnectDialogTitle}</DialogTitle>
        <DialogContent>
          <Typography className="admin-workspaces-l1355c11">{copy.disconnectDialogBody}</Typography>
          <TextField
            autoFocus
            fullWidth
            label={copy.disconnectConfirmation}
            value={disconnectConfirmation}
            onChange={(event) => setDisconnectConfirmation(event.target.value)}
          />
          <TextField
            fullWidth
            type="password"
            autoComplete="current-password"
            label={copy.currentPassword}
            value={disconnectPassword}
            onChange={(event) => setDisconnectPassword(event.target.value)}
            className="admin-workspaces-l1363c11"
          />
        </DialogContent>
        <DialogActions>
          <Button onClick={closeDisconnectDialog} disabled={disconnecting}>
            {copy.cancel}
          </Button>
          <Button
            color="error"
            variant="contained"
            disabled={
              disconnecting ||
              disconnectConfirmation !== 'DISCONNECT' ||
              disconnectPassword.length < 12
            }
            onClick={() => void disconnectStore()}
          >
            {copy.disconnectAction}
          </Button>
        </DialogActions>
      </Dialog>
      {!account && <Alert severity="warning">{copy.partial}</Alert>}
    </Stack>
  );
}

function CustomersWorkspace({
  locale,
  copy,
  onSessionExpired,
}: {
  locale: AdminLocale;
  copy: Copy;
  onSessionExpired: () => void;
}) {
  const [items, setItems] = useState<CustomerAnalyticsItem[]>([]);
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const load = async () => {
    setLoading(true);
    setFailed(false);
    try {
      const result = await apiRequest<{ breakdown: { items: CustomerAnalyticsItem[] } }>(
        '/api/v1/analytics/breakdown',
        onSessionExpired,
        {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ source: 'woo', dimension: 'customer' }),
        },
      );
      setItems(result.breakdown.items ?? []);
    } catch {
      setFailed(true);
    } finally {
      setLoading(false);
    }
  };
  useEffect(() => {
    void load();
  }, []);
  const visible = items.filter((item) =>
    `${item.label ?? ''} ${item.key}`
      .toLocaleLowerCase()
      .includes(search.trim().toLocaleLowerCase()),
  );
  const money = (minor: string, currency: string) => {
    const value = BigInt(/^\d+$/u.test(minor) ? minor : '0');
    return `${new Intl.NumberFormat('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(Number(value) / 100)} ${currency}`;
  };
  if (loading) return <StateBlock copy={copy} loading error={false} onRetry={() => void load()} />;
  return (
    <Stack data-testid="customers-workspace" className="admin-workspaces-l1443c5">
      <Box>
        <Typography variant="h4" component="h1" className="admin-workspaces-l1445c9">
          {tr(locale, 'inline.admin.woocommerceCustomers')}
        </Typography>
        <Typography className="admin-workspaces-l1448c9">
          {tr(
            locale,
            'inline.admin.customersDerivedFromSynchronizedWoocommerceOrdersWithOrderCountA',
          )}
        </Typography>
      </Box>
      {failed && <StateBlock copy={copy} loading={false} error onRetry={() => void load()} />}
      <TextField
        value={search}
        onChange={(event) => setSearch(event.target.value)}
        label={tr(locale, 'inline.admin.searchCustomers')}
        className="admin-workspaces-l1456c7"
      />
      <Paper variant="outlined">
        <TableContainer>
          <Table size="small" aria-label={tr(locale, 'inline.admin.woocommerceCustomers')}>
            <TableHead>
              <TableRow>
                <TableCell>{tr(locale, 'inline.admin.customer')}</TableCell>
                <TableCell>{tr(locale, 'inline.admin.orders')}</TableCell>
                <TableCell>{tr(locale, 'inline.admin.totalSpend')}</TableCell>
                <TableCell>{tr(locale, 'inline.admin.averageOrder')}</TableCell>
              </TableRow>
            </TableHead>
            <TableBody>
              {visible.map((item) => {
                const total = BigInt(
                  /^\d+$/u.test(item.totals.collectedRevenueMinor)
                    ? item.totals.collectedRevenueMinor
                    : '0',
                );
                const average =
                  item.orderCount > 0 ? (total / BigInt(item.orderCount)).toString() : '0';
                return (
                  <TableRow key={`${item.currency}:${item.key}`}>
                    <TableCell>{item.label ?? item.key}</TableCell>
                    <TableCell>
                      <span dir="ltr">{item.orderCount}</span>
                    </TableCell>
                    <TableCell>
                      <span dir="ltr">{money(total.toString(), item.currency)}</span>
                    </TableCell>
                    <TableCell>
                      <span dir="ltr">{money(average, item.currency)}</span>
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </TableContainer>
        {visible.length === 0 && (
          <Typography className="admin-workspaces-l1501c11">{copy.empty}</Typography>
        )}
      </Paper>
    </Stack>
  );
}

function CompleteCustomersWorkspace({
  locale,
  canExport,
  copy,
  onSessionExpired,
  onOpenOrder,
  orderPreviewOpen,
}: {
  locale: AdminLocale;
  canExport: boolean;
  copy: Copy;
  onSessionExpired: () => void;
  onOpenOrder: (orderId: string) => Promise<void>;
  orderPreviewOpen: boolean;
}) {
  const [items, setItems] = useState<CustomerDirectoryItem[]>([]);
  const [customerTab, setCustomerTab] = useState<'all' | 'recovery'>('all');
  const [search, setSearch] = useState('');
  const [productSearch, setProductSearch] = useState('');
  const [product, setProduct] = useState<CustomerProductOption | null>(null);
  const [productOptions, setProductOptions] = useState<CustomerProductOption[]>([]);
  const [productLoading, setProductLoading] = useState(false);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [selected, setSelected] = useState<CustomerProfile | null>(null);
  const [openingOrderId, setOpeningOrderId] = useState<string | null>(null);
  const [orderOpenFailed, setOrderOpenFailed] = useState(false);
  const [loading, setLoading] = useState(true);
  const [detailsLoading, setDetailsLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  const loadSequence = useRef(0);
  const money = (minor: string, currency: string) => {
    const value = BigInt(/^-?\d+$/u.test(minor) ? minor : '0');
    return `${new Intl.NumberFormat('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(Number(value) / 100)} ${currency}`;
  };
  const load = async (cursor: string | null = null) => {
    const sequence = ++loadSequence.current;
    setLoading(true);
    setFailed(false);
    try {
      const query = new URLSearchParams({ limit: '100' });
      if (search.trim()) query.set('search', search.trim());
      if (product) query.set('productId', product.externalId);
      if (cursor) query.set('cursor', cursor);
      const result = await apiRequest<{
        items: CustomerDirectoryItem[];
        nextCursor: string | null;
      }>(`/api/v1/customers?${query.toString()}`, onSessionExpired);
      if (sequence !== loadSequence.current) return;
      setItems((current) =>
        cursor ? [...current, ...(result.items ?? [])] : (result.items ?? []),
      );
      setNextCursor(result.nextCursor ?? null);
    } catch {
      if (sequence !== loadSequence.current) return;
      setFailed(true);
    } finally {
      if (sequence === loadSequence.current) setLoading(false);
    }
  };
  useEffect(() => {
    loadSequence.current += 1;
    setLoading(true);
    setItems([]);
    setNextCursor(null);
    const timeout = window.setTimeout(() => void load(), 250);
    return () => window.clearTimeout(timeout);
  }, [search, product?.externalId]);
  useEffect(() => {
    let active = true;
    const timeout = window.setTimeout(async () => {
      setProductLoading(true);
      try {
        const query = new URLSearchParams({ kind: 'product', limit: '30' });
        if (productSearch.trim()) query.set('search', productSearch.trim());
        const result = await apiRequest<{ items: CustomerProductOption[] }>(
          `/api/v1/catalog?${query.toString()}`,
          onSessionExpired,
        );
        if (active) setProductOptions(result.items ?? []);
      } catch {
        if (active) setProductOptions([]);
      } finally {
        if (active) setProductLoading(false);
      }
    }, 250);
    return () => {
      active = false;
      window.clearTimeout(timeout);
    };
  }, [productSearch]);
  const openCustomer = async (item: CustomerDirectoryItem) => {
    setDetailsLoading(true);
    try {
      const result = await apiRequest<{ customer: CustomerProfile }>(
        `/api/v1/customers/${encodeURIComponent(item.key)}?limit=25`,
        onSessionExpired,
      );
      setSelected(result.customer);
    } catch {
      setFailed(true);
    } finally {
      setDetailsLoading(false);
    }
  };
  const openCustomerOrder = async (orderId: string) => {
    setOpeningOrderId(orderId);
    setOrderOpenFailed(false);
    try {
      await onOpenOrder(orderId);
    } catch {
      setOrderOpenFailed(true);
    } finally {
      setOpeningOrderId(null);
    }
  };
  const visible = items;
  const addressText = (value: Record<string, unknown>) =>
    [
      value.first_name,
      value.last_name,
      value.company,
      value.address_1,
      value.address_2,
      value.city,
      value.governorateNameAr ?? value.governorateNameEn ?? value.state,
      value.postcode,
      value.country,
    ]
      .filter((part) => typeof part === 'string' && part.trim())
      .join('، ');
  if (loading && items.length === 0 && customerTab === 'all')
    return <StateBlock copy={copy} loading error={false} onRetry={() => void load()} />;
  return (
    <Stack data-testid="customers-workspace" className="admin-workspaces-l1587c5">
      <Box>
        <Typography variant="h4" component="h1" className="admin-workspaces-l1589c9">
          {tr(locale, 'inline.admin.woocommerceCustomers')}
        </Typography>
        <Typography className="admin-workspaces-l1592c9">
          {tr(
            locale,
            'inline.admin.customerDirectoryFromSynchronizedOrdersIncludingContactAddresses',
          )}
        </Typography>
      </Box>
      <Tabs
        value={customerTab}
        onChange={(_event, value: 'all' | 'recovery') => setCustomerTab(value)}
        variant="fullWidth"
      >
        <Tab value="all" label={tr(locale, 'recovery.allCustomers')} />
        <Tab value="recovery" label={tr(locale, 'recovery.title')} />
      </Tabs>
      {customerTab === 'recovery' ? (
        <CustomerRecovery
          locale={locale}
          canExport={canExport}
          onSessionExpired={onSessionExpired}
          onOpenOrder={onOpenOrder}
        />
      ) : (
        <>
          {failed && <StateBlock copy={copy} loading={false} error onRetry={() => void load()} />}
          <Box className="customer-directory__filters">
            <TextField
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              label={tr(locale, 'inline.admin.searchNameEmailOrPhone')}
              className="customer-directory__search"
            />
            <Autocomplete<CustomerProductOption>
              value={product}
              options={productOptions}
              loading={productLoading}
              filterOptions={(options) => options}
              isOptionEqualToValue={(option, value) => option.externalId === value.externalId}
              getOptionLabel={(option) =>
                option.sku ? `${option.name} · ${option.sku}` : option.name
              }
              onInputChange={(_event, value, reason) => {
                if (reason === 'input' || reason === 'clear') setProductSearch(value);
              }}
              onChange={(_event, value) => setProduct(value)}
              renderInput={(params) => (
                <TextField
                  {...params}
                  label={tr(locale, 'inline.admin.filterCustomersByProduct')}
                />
              )}
              className="customer-directory__product-filter"
            />
          </Box>
          {detailsLoading && <LinearProgress aria-label={copy.loading} />}
          <Paper variant="outlined">
            <TableContainer>
              <Table size="small" aria-label={tr(locale, 'inline.admin.woocommerceCustomers')}>
                <TableHead>
                  <TableRow>
                    <TableCell>{tr(locale, 'inline.admin.customer')}</TableCell>
                    <TableCell>{tr(locale, 'inline.admin.contact')}</TableCell>
                    <TableCell>{tr(locale, 'inline.admin.orders')}</TableCell>
                    <TableCell>{tr(locale, 'inline.admin.totalSpend')}</TableCell>
                    <TableCell>{tr(locale, 'inline.admin.lastOrder')}</TableCell>
                  </TableRow>
                </TableHead>
                <TableBody>
                  {visible.map((item) => (
                    <TableRow
                      key={item.key}
                      hover
                      tabIndex={0}
                      role="button"
                      onClick={() => void openCustomer(item)}
                      onKeyDown={(event) => {
                        if (event.key === 'Enter' || event.key === ' ') void openCustomer(item);
                      }}
                      className="admin-workspaces-l1621c17"
                    >
                      <TableCell>
                        {item.name ?? tr(locale, 'inline.admin.unnamedCustomer')}
                      </TableCell>
                      <TableCell>
                        <Stack className="admin-workspaces-l1634c21">
                          <span dir="ltr">{item.email ?? '—'}</span>
                          <span dir="ltr">{item.phone ?? '—'}</span>
                        </Stack>
                      </TableCell>
                      <TableCell>
                        <span dir="ltr">{item.orderCount}</span>
                      </TableCell>
                      <TableCell>
                        <Stack className="admin-workspaces-l1643c21">
                          {item.currencies.map((entry) => (
                            <span dir="ltr" key={entry.currency}>
                              {money(entry.totalSpendMinor, entry.currency)}
                            </span>
                          ))}
                        </Stack>
                      </TableCell>
                      <TableCell>
                        <span dir="ltr">
                          {item.lastOrderAt
                            ? new Date(item.lastOrderAt).toLocaleDateString('en-CA')
                            : '—'}
                        </span>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </TableContainer>
            {visible.length === 0 && (
              <Typography className="admin-workspaces-l1664c11">{copy.empty}</Typography>
            )}
          </Paper>
          {nextCursor && (
            <Button variant="outlined" onClick={() => void load(nextCursor)} disabled={loading}>
              {tr(locale, 'inline.admin.loadMore')}
            </Button>
          )}
        </>
      )}
      <Dialog
        open={selected !== null && !orderPreviewOpen}
        onClose={() => setSelected(null)}
        fullWidth
        PaperProps={{
          className: 'customer-detail-dialog__paper',
          dir: locale === 'ar' ? 'rtl' : 'ltr',
        }}
      >
        <DialogTitle className="customer-detail-dialog__title">
          {selected?.name ?? tr(locale, 'inline.admin.customerDetails')}
        </DialogTitle>
        {selected && (
          <DialogContent dividers className="customer-detail-dialog__content">
            <Stack className="customer-detail-dialog__sections">
              <Box className="customer-detail-dialog__identity">
                <Box className="customer-detail-dialog__chips">
                  <Chip label={`${tr(locale, 'inline.admin.orders')}: ${selected.orderCount}`} />
                  {selected.externalCustomerId && (
                    <Chip label={`Woo ID: ${selected.externalCustomerId}`} />
                  )}
                </Box>
                <Box className="customer-detail-dialog__contact">
                  <Typography dir="ltr">{selected.email ?? '—'}</Typography>
                  <Typography dir="ltr">{selected.phone ?? '—'}</Typography>
                </Box>
              </Box>
              <Box className="customer-detail-dialog__section">
                <Typography>{tr(locale, 'inline.admin.spend')}</Typography>
                {selected.currencies.map((entry) => (
                  <Typography dir="ltr" key={entry.currency}>
                    {money(entry.totalSpendMinor, entry.currency)} · {entry.orderCount}{' '}
                    {tr(locale, 'inline.admin.orders2')}
                  </Typography>
                ))}
              </Box>
              <Box className="customer-detail-dialog__section">
                <Typography>{tr(locale, 'inline.admin.billingAddress')}</Typography>
                <Typography>{addressText(selected.billing) || '—'}</Typography>
              </Box>
              <Box className="customer-detail-dialog__section">
                <Typography>{tr(locale, 'inline.admin.shippingAddress')}</Typography>
                <Typography>{addressText(selected.shipping) || '—'}</Typography>
              </Box>
              <Box className="customer-detail-dialog__section">
                <Typography>{tr(locale, 'inline.admin.recentOrders')}</Typography>
                {orderOpenFailed && (
                  <Alert severity="error">{tr(locale, 'inline.admin.orderOpenFailed')}</Alert>
                )}
                <TableContainer className="customer-detail-dialog__orders">
                  <Table size="small" aria-label={tr(locale, 'inline.admin.recentOrders')}>
                    <TableHead>
                      <TableRow>
                        <TableCell>{tr(locale, 'inline.admin.order')}</TableCell>
                        <TableCell>{tr(locale, 'inline.admin.status')}</TableCell>
                        <TableCell>{tr(locale, 'inline.admin.total')}</TableCell>
                        <TableCell>{tr(locale, 'inline.admin.date')}</TableCell>
                      </TableRow>
                    </TableHead>
                    <TableBody>
                      {selected.recentOrders.map((order) => (
                        <TableRow key={String(order.id)}>
                          <TableCell>
                            <Button
                              size="small"
                              onClick={() => void openCustomerOrder(String(order.id))}
                              disabled={openingOrderId !== null}
                              aria-label={`${tr(locale, 'inline.admin.openOrderDetails')} ${String(order.orderNumber ?? '')}`}
                            >
                              <span dir="ltr">{String(order.orderNumber ?? '—')}</span>
                            </Button>
                          </TableCell>
                          <TableCell>{String(order.remoteStatus ?? '—')}</TableCell>
                          <TableCell dir="ltr">
                            {money(
                              String(order.grandTotalMinor ?? '0'),
                              String(order.currency ?? 'EGP'),
                            )}
                          </TableCell>
                          <TableCell dir="ltr">
                            {order.remoteCreatedAt
                              ? new Date(String(order.remoteCreatedAt)).toLocaleDateString('en-CA')
                              : '—'}
                          </TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </TableContainer>
              </Box>
            </Stack>
          </DialogContent>
        )}
        <DialogActions className="customer-detail-dialog__actions">
          <Button onClick={() => setSelected(null)}>{tr(locale, 'inline.admin.close')}</Button>
        </DialogActions>
      </Dialog>
    </Stack>
  );
}

function MembersWorkspace({
  copy,
  onSessionExpired,
}: {
  copy: Copy;
  onSessionExpired: () => void;
}) {
  const [members, setMembers] = useState<Member[]>([]);
  const [invitations, setInvitations] = useState<Invitation[]>([]);
  const [email, setEmail] = useState('');
  const [role, setRole] = useState('operator');
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const [forbidden, setForbidden] = useState(false);
  const [message, setMessage] = useState('');
  const load = async () => {
    setLoading(true);
    setFailed(false);
    setForbidden(false);
    const results = await Promise.allSettled([
      apiRequest<{ items: Member[] }>('/api/v1/members', onSessionExpired),
      apiRequest<{ items: Invitation[] }>('/api/v1/members/invitations', onSessionExpired),
    ]);
    if (results[0].status === 'fulfilled') setMembers(results[0].value.items ?? []);
    if (results[1].status === 'fulfilled') setInvitations(results[1].value.items ?? []);
    const isForbidden = results.some(
      (result) =>
        result.status === 'rejected' &&
        result.reason instanceof AdminApiError &&
        result.reason.status === 403,
    );
    setForbidden(isForbidden);
    setFailed(results.some((result) => result.status === 'rejected') && !isForbidden);
    setLoading(false);
  };
  useEffect(() => {
    void load();
  }, []);
  const invite = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    try {
      await apiRequest(
        '/api/v1/members/invitations',
        onSessionExpired,
        writeOptions({ email, role, expiresAt: new Date(Date.now() + 7 * 86400000).toISOString() }),
      );
      setEmail('');
      setMessage(copy.inviteSent);
      await load();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'REQUEST_FAILED');
    }
  };
  const revoke = async (userId: string) => {
    try {
      await apiRequest(`/api/v1/members/${encodeURIComponent(userId)}`, onSessionExpired, {
        ...writeOptions({}),
        method: 'DELETE',
      });
      await load();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'REQUEST_FAILED');
    }
  };
  if (loading) return <StateBlock copy={copy} loading error={false} onRetry={() => void load()} />;
  if (forbidden)
    return (
      <StateBlock copy={copy} loading={false} error={false} forbidden onRetry={() => void load()} />
    );
  return (
    <Stack data-testid="members-workspace" className="admin-workspaces-l1825c5">
      <Typography variant="h4" component="h1" className="admin-workspaces-l1826c7">
        {copy.membersTitle}
      </Typography>
      <Alert severity="info">{copy.membersHelper}</Alert>
      {failed && <StateBlock copy={copy} loading={false} error onRetry={() => void load()} />}
      {message && <Alert severity="info">{message}</Alert>}
      <Paper
        component="form"
        variant="outlined"
        onSubmit={(event) => void invite(event)}
        className="admin-workspaces-l1832c7"
      >
        <Stack className="admin-workspaces-l1838c9">
          <TextField
            required
            type="email"
            fullWidth
            label={copy.email}
            value={email}
            onChange={(event) => setEmail(event.target.value)}
          />
          <FormControl className="admin-workspaces-l1847c11">
            <InputLabel id="member-role-label">{copy.role}</InputLabel>
            <Select
              labelId="member-role-label"
              label={copy.role}
              value={role}
              onChange={(event) => setRole(event.target.value)}
            >
              <MenuItem value="admin">admin</MenuItem>
              <MenuItem value="operator">operator</MenuItem>
              <MenuItem value="viewer">viewer</MenuItem>
            </Select>
          </FormControl>
          <Button type="submit" variant="contained">
            {copy.invite}
          </Button>
        </Stack>
      </Paper>
      <Paper variant="outlined" className="admin-workspaces-l1865c7">
        <TableContainer>
          <Table size="small" aria-label={copy.membersTitle}>
            <TableHead>
              <TableRow>
                <TableCell>{copy.email}</TableCell>
                <TableCell>{copy.role}</TableCell>
                <TableCell>{copy.status}</TableCell>
                <TableCell>{copy.actions}</TableCell>
              </TableRow>
            </TableHead>
            <TableBody>
              {members.map((member) => (
                <TableRow key={member.userId}>
                  <TableCell>{member.email}</TableCell>
                  <TableCell>{member.role}</TableCell>
                  <TableCell>{member.status}</TableCell>
                  <TableCell>
                    {member.status === 'active' && (
                      <Button size="small" onClick={() => void revoke(member.userId)}>
                        {copy.revoke}
                      </Button>
                    )}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </TableContainer>
        {members.length === 0 && (
          <Typography className="admin-workspaces-l1895c11">{copy.empty}</Typography>
        )}
      </Paper>
      <Paper variant="outlined" className="admin-workspaces-l1900c7">
        <Typography variant="h6" component="h2" className="admin-workspaces-l1901c9">
          {copy.pendingInvitations}
        </Typography>
        {invitations.length === 0 ? (
          <Typography className="admin-workspaces-l1905c11">{copy.empty}</Typography>
        ) : (
          invitations.map((invitation) => (
            <Stack key={invitation.id} className="admin-workspaces-l1908c13">
              <span>{invitation.email}</span>
              <Chip
                size="small"
                label={`${invitation.role} · ${invitation.acceptedAt ? 'accepted' : 'pending'}`}
              />
            </Stack>
          ))
        )}
      </Paper>
    </Stack>
  );
}

function OperationsWorkspace({
  copy,
  onSessionExpired,
}: {
  copy: Copy;
  onSessionExpired: () => void;
}) {
  const [health, setHealth] = useState<ApiHealth | null>(null);
  const [usage, setUsage] = useState<ApiUsage | null>(null);
  const [jobs, setJobs] = useState<OperationJob[]>([]);
  const [deadLetters, setDeadLetters] = useState<OperationJob[]>([]);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);
  const [message, setMessage] = useState('');
  const load = async () => {
    setLoading(true);
    setFailed(false);
    const results = await Promise.allSettled([
      apiRequest<ApiHealth>('/api/v1/operations/health', onSessionExpired),
      apiRequest<{ usage: ApiUsage }>('/api/v1/operations/usage', onSessionExpired),
      apiRequest<{ items: OperationJob[] }>('/api/v1/operations/jobs?limit=50', onSessionExpired),
      apiRequest<{ items: OperationJob[] }>(
        '/api/v1/operations/dead-letters?limit=50',
        onSessionExpired,
      ),
    ]);
    if (results[0].status === 'fulfilled') setHealth(results[0].value);
    if (results[1].status === 'fulfilled') setUsage(results[1].value.usage);
    if (results[2].status === 'fulfilled') setJobs(results[2].value.items ?? []);
    if (results[3].status === 'fulfilled') setDeadLetters(results[3].value.items ?? []);
    setFailed(results.some((result) => result.status === 'rejected'));
    setLoading(false);
  };
  useEffect(() => {
    void load();
  }, []);
  const jobAction = async (jobId: string, action: 'cancel' | 'replay') => {
    const path =
      action === 'cancel'
        ? `/api/v1/operations/jobs/${encodeURIComponent(jobId)}/cancel`
        : `/api/v1/operations/dead-letters/${encodeURIComponent(jobId)}/replay`;
    try {
      await apiRequest(path, onSessionExpired, writeOptions({}));
      setMessage(copy.syncQueued);
      await load();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'REQUEST_FAILED');
    }
  };
  const runMaintenance = async () => {
    try {
      await apiRequest(
        '/api/v1/operations/maintenance',
        onSessionExpired,
        writeOptions({
          idempotencyKey: `maintenance:${Date.now()}`,
        }),
      );
      setMessage(copy.maintenanceQueued);
      await load();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'REQUEST_FAILED');
    }
  };
  if (loading) return <StateBlock copy={copy} loading error={false} onRetry={() => void load()} />;
  return (
    <Stack data-testid="operations-workspace" className="admin-workspaces-l1994c5">
      <Stack className="admin-workspaces-l1995c7">
        <Box>
          <Typography variant="h4" component="h1" className="admin-workspaces-l1997c11">
            {copy.operations}
          </Typography>
          <Typography className="admin-workspaces-l2000c11">{copy.readOnly}</Typography>
        </Box>
        <Stack className="admin-workspaces-l2002c9">
          <Button variant="outlined" onClick={() => void runMaintenance()}>
            {copy.runMaintenance}
          </Button>
          <Button variant="outlined" onClick={() => void load()}>
            {copy.retry}
          </Button>
        </Stack>
      </Stack>
      {failed && <StateBlock copy={copy} loading={false} error onRetry={() => void load()} />}
      {message && <Alert severity="info">{message}</Alert>}
      <Stack className="admin-workspaces-l2013c7">
        <Card variant="outlined" className="admin-workspaces-l2014c9">
          <CardContent>
            <Typography variant="overline">{copy.usage}</Typography>
            <Typography variant="h5" component="p">
              {usage?.total ?? 0}
            </Typography>
            <Typography className="admin-workspaces-l2020c13">
              {usage?.running ?? 0} running · {usage?.failed ?? 0} failed
            </Typography>
          </CardContent>
        </Card>
        <Card variant="outlined" className="admin-workspaces-l2025c9">
          <CardContent>
            <Typography variant="overline">{copy.queue}</Typography>
            <Typography variant="h5" component="p">
              {health?.health.queue.queued ?? 0}
            </Typography>
            <Typography className="admin-workspaces-l2031c13">
              {health?.health.queue.deadLettered ?? 0} dead letters · {health?.runner.active ?? 0}{' '}
              active
            </Typography>
          </CardContent>
        </Card>
      </Stack>
      <JobTable copy={copy} jobs={jobs} onAction={jobAction} emptyText={copy.noJobs} />
      <Box>
        <Typography variant="h6" component="h2" className="admin-workspaces-l2040c9">
          {copy.deadLetters}
        </Typography>
        <JobTable
          copy={copy}
          jobs={deadLetters}
          onAction={jobAction}
          emptyText={copy.noDeadLetters}
          deadLetters
        />
      </Box>
    </Stack>
  );
}

function JobTable({
  copy,
  jobs,
  onAction,
  emptyText,
  deadLetters = false,
}: {
  copy: Copy;
  jobs: OperationJob[];
  onAction: (jobId: string, action: 'cancel' | 'replay') => void;
  emptyText: string;
  deadLetters?: boolean;
}) {
  return (
    <Paper variant="outlined" className="admin-workspaces-l2069c5">
      <TableContainer>
        <Table size="small" aria-label={copy.jobs}>
          <TableHead>
            <TableRow>
              <TableCell>{copy.status}</TableCell>
              <TableCell>{copy.jobs}</TableCell>
              <TableCell>{copy.progress}</TableCell>
              <TableCell>{copy.actions}</TableCell>
            </TableRow>
          </TableHead>
          <TableBody>
            {jobs.map((job) => (
              <TableRow key={job.id}>
                <TableCell>
                  <Chip size="small" label={job.status} />
                </TableCell>
                <TableCell>
                  <Typography variant="body2">{job.type}</Typography>
                  <Typography variant="caption" className="admin-workspaces-l2088c19">
                    {job.id}
                  </Typography>
                </TableCell>
                <TableCell className="admin-workspaces-l2092c17">
                  <LinearProgress
                    variant="determinate"
                    value={Math.min(100, job.progress)}
                    aria-label={`${copy.progress} ${job.progress}%`}
                  />
                  <Typography variant="caption">
                    {job.progress}% · {job.attempts}/{job.maxAttempts}
                  </Typography>
                  {job.lastError && (
                    <Typography variant="caption" color="error">
                      {job.lastError}
                    </Typography>
                  )}
                </TableCell>
                <TableCell>
                  {deadLetters ? (
                    <Button size="small" onClick={() => onAction(job.id, 'replay')}>
                      {copy.replay}
                    </Button>
                  ) : (
                    ['queued', 'running'].includes(job.status) && (
                      <Button size="small" onClick={() => onAction(job.id, 'cancel')}>
                        {copy.cancel}
                      </Button>
                    )
                  )}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </TableContainer>
      {jobs.length === 0 && (
        <Typography className="admin-workspaces-l2126c9">{emptyText}</Typography>
      )}
    </Paper>
  );
}

export function AdminWorkspace({
  section,
  canExport = false,
  locale,
  onSessionExpired,
  onLocaleChange,
  onOpenOrder,
  orderPreviewOpen,
}: {
  section: AdminSection;
  canExport?: boolean;
  locale: AdminLocale;
  onSessionExpired: () => void;
  onLocaleChange: (locale: AdminLocale) => void;
  onOpenOrder: (orderId: string) => Promise<void>;
  orderPreviewOpen: boolean;
}) {
  const copy = translations[locale];
  if (section === 'users')
    return <UserManagement locale={locale} onSessionExpired={onSessionExpired} />;
  if (section === 'overview')
    return <OverviewWorkspace locale={locale} copy={copy} onSessionExpired={onSessionExpired} />;
  if (section === 'connections')
    return <ConnectionsWorkspace copy={copy} onSessionExpired={onSessionExpired} />;
  if (section === 'field-mappings')
    return <FieldMappingsWorkspace copy={copy} onSessionExpired={onSessionExpired} />;
  if (section === 'settings')
    return (
      <SettingsWorkspace
        interfaceLocale={locale}
        copy={copy}
        onSessionExpired={onSessionExpired}
        onLocaleChange={onLocaleChange}
      />
    );
  if (section === 'members')
    return (
      <CompleteCustomersWorkspace
        locale={locale}
        canExport={canExport}
        copy={copy}
        onSessionExpired={onSessionExpired}
        onOpenOrder={onOpenOrder}
        orderPreviewOpen={orderPreviewOpen}
      />
    );
  return <OperationsWorkspace copy={copy} onSessionExpired={onSessionExpired} />;
}

export const adminLabel = (section: AdminSection, locale: AdminLocale): string =>
  section === 'users'
    ? tr(locale, 'userManagement.title')
    : section === 'members'
      ? tr(locale, 'inline.admin.customers')
      : translations[locale][section === 'field-mappings' ? 'mappings' : section];

export const sessionExpiredLabel = (locale: AdminLocale): string =>
  translations[locale].sessionExpired;

export const signOutLabel = (locale: AdminLocale): string => translations[locale].signOut;
