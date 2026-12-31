import './PlusOverview.css';
import { plusDeleteSupport } from '@woo-ops/contracts';
import { PlusDelete, deleteLabel } from './PlusDelete';
import { PlusConnection, type ConnectionProps } from './PlusConnection';
import { useState } from 'react';
import { Alert, Button, Chip, Paper, Tooltip, Typography } from '@mui/material';
import Add from '@mui/icons-material/Add';
import Refresh from '@mui/icons-material/Refresh';
import {
  count,
  dateTime,
  operationError,
  listPath,
  sampleHistory,
  sampleProduct,
  usePlus,
  useQuery,
  useWrite,
  type ProductRow,
  type Operation,
  type Health,
  type Page,
} from './wooPlus';
import { QueryState, Pager, Thumbnail } from './PlusCommon';

export const plusTabs = [
  'overview',
  'products',
  'stock',
  'categories',
  'authors',
  'brands',
  'media',
  'paymob',
  'history',
  'diagnostics',
] as const;
export type PlusTab = (typeof plusTabs)[number];
export type Navigate = (tab: PlusTab, create?: boolean) => void;
const metrics = [
  ['total', 'published', 'drafts', 'inStock', 'outOfStock', 'backorders'],
  ['categories', 'authors', 'brands'],
  ['noImage', 'noPrice', 'noSku'],
] as const;
type Summary = Record<(typeof metrics)[number][number], number> & { recent: ProductRow[] };
const OperationStatus = ({ op }: { op: Operation }) => {
  const { t } = usePlus();
  return (
    <Chip
      size="small"
      label={t[op.status]}
      color={op.status === 'succeeded' ? 'success' : op.status === 'failed' ? 'error' : 'default'}
    />
  );
};

export function PlusOverview({
  go,
  shortcut,
  ...connection
}: ConnectionProps & {
  go: Navigate;
  shortcut: (tab: 'finance') => void;
}) {
  const { locale, t, preview, onPlans } = usePlus();
  const q = useQuery<Summary>('overview', {
    total: 123,
    published: 118,
    drafts: 5,
    inStock: 98,
    outOfStock: 2,
    backorders: 23,
    noImage: 7,
    noPrice: 2,
    noSku: 0,
    categories: 8,
    authors: 32,
    brands: 8,
    recent: [sampleProduct(t)],
  });
  const pay = useQuery<{
    enabled: boolean;
    lastPaidAt: string | null;
    lastVerifiedAt: string | null;
  }>('paymob/status', {
    enabled: true,
    lastPaidAt: new Date().toISOString(),
    lastVerifiedAt: null,
  });
  const history = useQuery<Page<Operation>>(listPath('operations', 1, {}, 5), sampleHistory(t));
  const health = useHealth();
  const issue = [health, q, pay, history].find(
    ({ errorCode }) =>
      errorCode &&
      [
        'PLUS_NOT_CONFIGURED',
        'PLUS_NO_CONNECTION',
        'PLUS_UNAUTHORIZED',
        'PLUS_STORE_MISMATCH',
        'PLUS_PLUGIN_MISSING',
        'PLUS_KEY_UNAVAILABLE',
      ].includes(errorCode),
  )?.errorCode;
  if (!preview && issue) return <PlusConnection {...connection} issue={issue} />;
  const actions = [
    ['products', 'newProduct'],
    ['categories', 'newCategory'],
    ['authors', 'newAuthor'],
    ['brands', 'newBrand'],
    ['media', 'upload'],
  ] as const;
  const failures = history.data?.items.filter((op) => op.status !== 'succeeded') ?? [];
  return (
    <div className="plus-grid">
      <Paper className="plus-card" variant="outlined">
        <div className="plus-row">
          <Typography component="h2">{t.quick}</Typography>
          <Button size="small" startIcon={<Refresh />} onClick={() => go('diagnostics')}>
            {t.check}
          </Button>
        </div>
        <div className="plus-actions">
          {actions.map(([tab, label]) => (
            <Button
              key={tab}
              onClick={() => (preview ? onPlans() : go(tab, true))}
              variant={tab === 'products' ? 'contained' : 'outlined'}
              startIcon={<Add />}
            >
              {t[label]}
            </Button>
          ))}
          <Button onClick={() => (preview ? onPlans() : go('stock'))}>{t.stock}</Button>
          <Button onClick={() => (preview ? onPlans() : shortcut('finance'))}>{t.finance}</Button>
        </div>
      </Paper>
      <QueryState query={q} />
      {q.data && (
        <div className="plus-summary">
          {metrics.map((group, i) => (
            <Paper key={group[0]} className="plus-card" variant="outlined">
              <Typography component="h2">
                {i === 0 ? t.products : i === 1 ? t.catalog : t.attention}
              </Typography>
              <dl className="plus-metrics">
                {group.map((label) => (
                  <div key={label}>
                    <dt>{t[label]}</dt>
                    <dd className="plus-figure">{count(q.data![label])}</dd>
                  </div>
                ))}
              </dl>
            </Paper>
          ))}
        </div>
      )}
      <div className="plus-summary">
        <Paper variant="outlined" className="plus-card">
          <div className="plus-row">
            <Typography component="h2">{t.recent}</Typography>
            <Button onClick={() => go('products')}>{t.seeAll}</Button>
          </div>
          {q.data &&
            (!q.data.recent.length ? (
              <span>{t.noResults}</span>
            ) : (
              <ul className="plus-rows plus-recent-products">
                {q.data.recent.map((item) => (
                  <li key={item.id}>
                    <Thumbnail item={item.images?.[0]} />
                    <Tooltip describeChild title={item.name}>
                      <span className="plus-recent-name">
                        <bdi>{item.name}</bdi>
                      </span>
                    </Tooltip>
                    <Tooltip describeChild title={preview ? '' : item.sku}>
                      <bdi className="plus-figure">{item.sku}</bdi>
                    </Tooltip>
                  </li>
                ))}
              </ul>
            ))}
        </Paper>
        <Paper variant="outlined" className="plus-card">
          <div className="plus-row">
            <Typography component="h2">{t.diagnostics}</Typography>
            {health.data && <Chip size="small" color="success" label={t.linked} />}
          </div>
          <QueryState query={health} />
          {health.data && !preview && (
            <div className="plus-row">
              <bdi>CodzHub Woo Plus</bdi>
              <bdi>{health.data.version}</bdi>
            </div>
          )}
          {health.data && <PluginNotice version={health.data.version} />}
          {health.data && (
            <div className="plus-row">
              <bdi>WooCommerce</bdi>
              <bdi>{health.data.wooVersion}</bdi>
            </div>
          )}
          <div className="plus-row">
            <Button onClick={() => go('paymob')}>Paymob</Button>
            {pay.data && (
              <Chip
                size="small"
                color={pay.data.enabled ? 'success' : 'default'}
                label={pay.data.enabled ? t.linked : t.off}
              />
            )}
          </div>
          <QueryState query={pay} />
          {pay.data && (
            <div className="plus-row">
              <span>{t.lastPaid}</span>
              <bdi className="plus-figure">
                {pay.data.lastPaidAt ? dateTime(pay.data.lastPaidAt, locale) : t.unknown}
              </bdi>
            </div>
          )}
        </Paper>
        <Paper variant="outlined" className="plus-card">
          <div className="plus-row">
            <Typography component="h2">{t.failures}</Typography>
            <Button onClick={() => go('history')}>{t.history}</Button>
          </div>
          <QueryState query={history} />
          {history.data &&
            (!failures.length ? (
              <span>{t.noResults}</span>
            ) : (
              <ul className="plus-rows">
                {failures.map((op) => (
                  <li key={op.operationId} className="plus-row">
                    <span>
                      {op.action === 'delete' && <>{deleteLabel(t, op.resource)} · </>}
                      <bdi>{op.summary}</bdi>
                    </span>
                    <OperationStatus op={op} />
                  </li>
                ))}
              </ul>
            ))}
        </Paper>
      </div>
    </div>
  );
}

function PluginNotice({ version }: { version: string }) {
  const { t, preview } = usePlus();
  if (preview || plusDeleteSupport(version) !== 'unsupported') return null;
  return <Alert severity="info">{t.deleteUnavailable}</Alert>;
}

function useHealth() {
  const { t } = usePlus();
  return useQuery<Health>('health', {
    version: '1.0',
    wooVersion: '10',
    wordpressVersion: '6.9',
    storeUrl: 'https://example.com',
    authorSource: t.demo,
    brandSource: t.demo,
    stockReady: true,
    paymobAvailable: true,
    warnings: [],
  });
}
export function PlusDiagnostics(connection: ConnectionProps) {
  const { t, preview } = usePlus();
  const query = useHealth();
  const info = query.data;
  if (!preview && query.errorCode)
    return <PlusConnection {...connection} issue={query.errorCode} />;
  return (
    <div className="plus-grid">
      <Paper className="plus-card" variant="outlined">
        <div className="plus-row">
          <Typography component="h2">{t.diagnostics}</Typography>
          <Button onClick={query.reload} startIcon={<Refresh />} disabled={query.loading}>
            {t.check}
          </Button>
        </div>
        <QueryState query={query} />
        {info && (
          <>
            <ul className="plus-rows">
              {(
                [
                  'storeUrl',
                  'version',
                  'wordpressVersion',
                  'wooVersion',
                  'authorSource',
                  'brandSource',
                  'stockReady',
                  'paymobAvailable',
                ] as const
              ).map((key) => {
                const value = info[key];
                return (
                  <li className="plus-row" key={key}>
                    <strong>
                      {key === 'version'
                        ? 'CodzHub Woo Plus'
                        : key === 'wordpressVersion'
                          ? 'WordPress'
                          : key === 'wooVersion'
                            ? 'WooCommerce'
                            : t[key]}
                    </strong>
                    <bdi>
                      {typeof value === 'boolean' ? (value ? t.yes : t.no) : value || t.unknown}
                    </bdi>
                  </li>
                );
              })}
            </ul>
            <PluginNotice version={info.version} />
            {info.warnings.map((message) => (
              <Alert severity="warning" key={message}>
                {message}
              </Alert>
            ))}
          </>
        )}
      </Paper>
      {!preview && info && connection.setup && <PlusConnection {...connection} />}
    </div>
  );
}

export function PlusHistory() {
  const { t, locale, onPlans, preview } = usePlus();
  const [page, setPage] = useState(1);
  const query = useQuery<Page<Operation>>(listPath('operations', page), sampleHistory(t));
  const mutation = useWrite();
  return (
    <Paper className="plus-card" variant="outlined">
      <div className="plus-row">
        <Typography component="h2">{t.history}</Typography>
        <Button onClick={query.reload} disabled={query.loading} startIcon={<Refresh />}>
          {t.checkAgain}
        </Button>
      </div>
      <QueryState query={query} />
      {mutation.error && <Alert severity="error">{mutation.error}</Alert>}
      {query.data && (
        <>
          <ul className="plus-rows">
            {query.data.items.map((op) => (
              <li key={op.operationId} className="plus-grid">
                <div className="plus-row">
                  <strong>
                    <span>
                      {op.action === 'delete' && <>{deleteLabel(t, op.resource)} · </>}
                      <bdi>{op.summary}</bdi>
                    </span>
                  </strong>
                  <OperationStatus op={op} />
                </div>
                <Typography variant="body2" color="text.secondary" className="plus-figure">
                  <bdi>{op.actor}</bdi> · {dateTime(op.createdAt, locale)} ·{' '}
                  <bdi>{op.operationId}</bdi>
                </Typography>
                {op.error && (
                  <Alert severity="warning">
                    {operationError(op, t)} <bdi>({op.error})</bdi>
                  </Alert>
                )}
                {!!op.changes.length && (
                  <details>
                    <summary>{t.changes}</summary>
                    <div className="plus-table" tabIndex={0}>
                      <table>
                        <thead>
                          <tr>
                            <th>{t.field}</th>
                            <th>{t.before}</th>
                            <th>{t.after}</th>
                          </tr>
                        </thead>
                        <tbody>
                          {op.changes.map(({ field, before, after }) => (
                            <tr key={field}>
                              <td>{field}</td>
                              <td className="plus-wrap">
                                <bdi>{before || '—'}</bdi>
                              </td>
                              <td className="plus-wrap">
                                <bdi>{after || '—'}</bdi>
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </details>
                )}
                {op.retryable && op.action === 'delete' && (
                  <div>
                    <PlusDelete operation={op} />
                  </div>
                )}
                {op.retryable && op.action !== 'delete' && (
                  <div>
                    <Button
                      variant="outlined"
                      disabled={mutation.busy}
                      onClick={() =>
                        preview
                          ? onPlans()
                          : void mutation.write(op.resource, {}, op.operationId, true)
                      }
                    >
                      {t.retryOperation}
                    </Button>
                  </div>
                )}
              </li>
            ))}
          </ul>
          <Pager page={query.data} setPage={setPage} />
        </>
      )}
    </Paper>
  );
}
