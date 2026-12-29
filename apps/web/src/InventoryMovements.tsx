import './InventoryMovements.css';
import { useEffect, useState, type FormEvent } from 'react';
import {
  Alert,
  Autocomplete,
  Box,
  Button,
  Chip,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  IconButton,
  LinearProgress,
  Tab,
  Tabs,
  TextField,
  Typography,
} from '@mui/material';
import CloseOutlined from '@mui/icons-material/CloseOutlined';
import { translate, type AppLocale } from './i18n';
import { ProductThumbnail } from './ProductThumbnail';
import { inventoryApiError, isInventoryAccessDenied } from './inventoryAccessSession';

export type InventoryProduct = {
  id: string;
  name: string;
  sku: string | null;
  imageUrl?: string | null;
  stockQuantity: number | null;
};

export type InventoryKind = 'receipt' | 'withdrawal';

type RequestLine = { catalogItemId: string; quantity: number };
type MovementRequest = {
  movementId: string;
  kind: InventoryKind;
  lines: RequestLine[];
  reason?: string;
};
type InventoryMovement = {
  movementId: string;
  kind: InventoryKind;
  status: 'pending' | 'applied' | 'rejected';
  reason: string | null;
  createdAt: string;
  actor: string | null;
  lines: (RequestLine & { productId: number; name: string; sku: string | null })[];
  items: { productId: number; quantityBefore: number; quantityAfter: number }[];
  error: string | null;
  errorProductId: number | null;
};
type LocaleProps = {
  inventoryFetch: typeof fetch;
  locale: AppLocale;
  csrf: () => string;
  onClose: () => void;
  onApplied: () => void;
  onLocked: () => void;
};
type CopyKey = keyof (typeof import('./locales/en.json'))['inventory'];
const movementUrl = '/api/v1/inventory/movements';
const maximumQuantity = 100_000;
const maximumProducts = 50;

const inventoryProductLabel = (product: InventoryProduct) =>
  product.sku ? product.name + ' · SKU ' + product.sku : product.name;

type ProductPicker = {
  connectionId: string;
  options: readonly InventoryProduct[];
  search: (
    search: string,
    connectionId: string,
    signal: AbortSignal,
  ) => Promise<InventoryProduct[]>;
};

function InventoryProductPicker({
  locale,
  picker,
  products,
  onSelect,
}: {
  locale: AppLocale;
  picker: ProductPicker;
  products: readonly InventoryProduct[];
  onSelect: (product: InventoryProduct) => void;
}) {
  const [input, setInput] = useState('');
  const [result, setResult] = useState<{ query: string; options: InventoryProduct[] | null }>();
  const query = input.trim();
  const { connectionId, search } = picker;
  useEffect(() => {
    if (!query) return;
    const controller = new AbortController();
    const { signal } = controller;
    const debounce = window.setTimeout(() => {
      void search(query, connectionId, AbortSignal.any([signal, AbortSignal.timeout(5_000)]))
        .then((options) => {
          if (!signal.aborted) setResult({ query, options });
        })
        .catch(() => {
          if (!signal.aborted) setResult({ query, options: null });
        });
    }, 250);
    return () => {
      window.clearTimeout(debounce);
      controller.abort();
    };
  }, [query, connectionId, search]);

  const selectedIds = new Set(products.map((product) => product.id));
  const current = result?.query === query ? result : undefined;
  const options = (query ? (current?.options ?? []) : picker.options).filter(
    (product) => !selectedIds.has(product.id),
  );
  return (
    <Autocomplete
      options={options}
      value={null}
      inputValue={input}
      disabled={products.length >= maximumProducts}
      loading={Boolean(query) && !current}
      loadingText={translate(locale, 'inventory.productsLoading')}
      noOptionsText={translate(
        locale,
        current?.options === null ? 'inventory.productSearchFailed' : 'inventory.noProducts',
      )}
      filterOptions={(matches) => matches.slice(0, 40)}
      getOptionKey={(option) => option.id}
      getOptionLabel={inventoryProductLabel}
      renderOption={({ key, ...optionProps }, product) => (
        <li {...optionProps} key={key}>
          <Box className="product-thumbnail-label">
            <ProductThumbnail src={product.imageUrl} />
            <span>{inventoryProductLabel(product)}</span>
          </Box>
        </li>
      )}
      onInputChange={(_event, value, reason) => {
        if (reason === 'input' || reason === 'clear') setInput(value);
      }}
      onChange={(_event, product) => {
        if (product) {
          onSelect(product);
          setInput('');
        }
      }}
      renderInput={(params) => (
        <TextField
          {...params}
          label={translate(locale, 'inventory.searchProducts')}
          size="small"
          helperText={
            products.length >= maximumProducts
              ? translate(locale, 'inventory.selectedLimit')
              : undefined
          }
        />
      )}
    />
  );
}

async function submitMovement(
  payload: MovementRequest,
  csrf: () => string,
  inventoryFetch: typeof fetch,
) {
  const response = await inventoryFetch(movementUrl, {
    method: 'POST',
    credentials: 'same-origin',
    headers: { 'content-type': 'application/json', 'x-csrf-token': csrf() },
    body: JSON.stringify(payload),
  });
  const result = (await response.json().catch(() => null)) as {
    movement?: InventoryMovement;
    error?: { code?: string };
  } | null;
  if (result?.movement) return result.movement;
  if (response.ok || response.status >= 500) throw new Error('INVENTORY_UNCONFIRMED');
  throw new Error(result?.error?.code ?? 'INVENTORY_UNAVAILABLE');
}

const errorCopy = (code: string | null | undefined): CopyKey => {
  switch (code) {
    case 'INVENTORY_INSUFFICIENT_STOCK':
      return 'insufficient';
    case 'INVENTORY_STOCK_NOT_MANAGED':
      return 'unmanaged';
    case 'INVENTORY_PRODUCT_INVALID':
    case 'INVENTORY_PAYLOAD_INVALID':
      return 'invalid';
    case 'INVENTORY_NOT_READY':
    case 'INVENTORY_UNAUTHORIZED':
    case 'INVENTORY_UNAVAILABLE':
      return 'unavailable';
    default:
      return 'rejectedNotice';
  }
};

const quantityDigits = (text: string) =>
  text.replace(/[٠-٩۰-۹]/gu, (digit) => String(digit.charCodeAt(0) & 15)).trim();

const validQuantity = (text: string) =>
  /^[1-9][0-9]*$/u.test(text) && Number(text) <= maximumQuantity;

export function InventoryMovementDialog({
  locale,
  inventoryFetch,
  csrf,
  onClose,
  onApplied,
  onLocked,
  kind,
  productPicker,
}: LocaleProps & {
  kind: InventoryKind;
  productPicker: ProductPicker;
}) {
  const t = (key: CopyKey) => translate(locale, `inventory.${key}`);
  const [products, setProducts] = useState<InventoryProduct[]>([]);
  const [quantities, setQuantities] = useState<Record<string, string>>({});
  const [reason, setReason] = useState('');
  const [request, setRequest] = useState<MovementRequest | null>(null);
  const [checking, setChecking] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<CopyKey | null>(null);
  const [attempted, setAttempted] = useState(false);
  const lineQuantities = products.map((product) => quantities[product.id] ?? '');
  const valid = lineQuantities.every(validQuantity);
  const openTitle = kind === 'receipt' ? 'recordReceipt' : 'recordWithdrawal';
  const removeProduct = (id: string) => {
    setProducts((current) => current.filter((product) => product.id !== id));
    setQuantities((current) => {
      const next = { ...current };
      delete next[id];
      return next;
    });
  };
  const review = (event: FormEvent) => {
    event.preventDefault();
    setAttempted(true);
    if (!valid || products.length === 0) return;
    setRequest({
      movementId: crypto.randomUUID(),
      kind,
      lines: products.map(({ id }) => ({
        catalogItemId: id,
        quantity: Number(quantities[id]),
      })),
      ...(reason.trim() ? { reason: reason.trim() } : {}),
    });
  };
  const send = async (payload: MovementRequest) => {
    setChecking(true);
    setError(null);
    try {
      const movement = await submitMovement(payload, csrf, inventoryFetch);
      if (movement.status === 'applied') {
        onApplied();
        return;
      }
      setPending(movement.status === 'pending');
      if (movement.status === 'rejected') setError(errorCopy(movement.error));
    } catch (failure) {
      if (isInventoryAccessDenied(failure)) {
        onLocked();
        return;
      }
      const code = failure instanceof Error ? failure.message : 'INVENTORY_UNCONFIRMED';
      if (code === 'INVENTORY_UNCONFIRMED' || failure instanceof TypeError) setPending(true);
      else {
        setPending(false);
        setError(errorCopy(code));
      }
    } finally {
      setChecking(false);
    }
  };
  return (
    <Dialog
      open
      fullWidth
      onClose={checking ? undefined : onClose}
      slotProps={{ paper: { dir: locale === 'ar' ? 'rtl' : 'ltr', className: 'inventory-dialog' } }}
      aria-labelledby="inventory-movement-title"
    >
      <DialogTitle id="inventory-movement-title">{t(openTitle)}</DialogTitle>
      <Box
        component="form"
        onSubmit={
          request
            ? (event) => {
                event.preventDefault();
                void send(request);
              }
            : review
        }
      >
        <DialogContent className="inventory-dialog__content">
          {!request && (
            <Typography variant="body2" color="text.secondary">
              {t('catalogHint')}
            </Typography>
          )}
          {request && (
            <Alert severity={pending ? 'warning' : 'info'}>
              {pending ? t('pendingNotice') : t('reviewHint')}
            </Alert>
          )}
          {!request && (
            <InventoryProductPicker
              locale={locale}
              picker={productPicker}
              products={products}
              onSelect={(product) => setProducts((current) => [...current, product])}
            />
          )}
          {!request && products.length === 0 && (
            <Typography variant="body2" color="text.secondary">
              {t('chooseProduct')}
            </Typography>
          )}
          {error && <Alert severity="error">{t(error)}</Alert>}
          {pending && request && (
            <Typography variant="caption">
              {t('movementId')} <bdi>{request.movementId}</bdi>
            </Typography>
          )}
          <Box className="inventory-lines" aria-label={t('details')}>
            {products.map((product, index) => {
              const value = lineQuantities[index] ?? '';
              const quantity = request?.lines[index]?.quantity;
              const before = product.stockQuantity;
              return (
                <Box className="inventory-line" key={product.id}>
                  <Box className="inventory-line__product">
                    <Box className="product-thumbnail-label">
                      <ProductThumbnail src={product.imageUrl} />
                      <Box className="inventory-line__name">
                        <Typography variant="body2" className="inventory-line__title">
                          {product.name}
                        </Typography>
                        {product.sku && (
                          <Typography variant="caption" color="text.secondary">
                            SKU <bdi>{product.sku}</bdi>
                          </Typography>
                        )}
                      </Box>
                    </Box>
                    {!request && (
                      <IconButton
                        type="button"
                        size="small"
                        aria-label={translate(locale, 'inventory.removeProduct', {
                          name: product.name,
                        })}
                        onClick={() => removeProduct(product.id)}
                      >
                        <CloseOutlined fontSize="small" />
                      </IconButton>
                    )}
                  </Box>
                  {quantity === undefined ? (
                    <TextField
                      size="small"
                      label={t('quantity')}
                      value={value}
                      error={attempted && !validQuantity(value)}
                      helperText={
                        attempted && !validQuantity(value) ? t('quantityError') : undefined
                      }
                      slotProps={{
                        htmlInput: {
                          inputMode: 'numeric',
                          dir: 'ltr',
                          'aria-label': translate(locale, 'inventory.itemQuantity', {
                            name: product.name,
                          }),
                        },
                      }}
                      onChange={(event) => {
                        const next = quantityDigits(event.target.value);
                        setQuantities((current) => ({ ...current, [product.id]: next }));
                      }}
                    />
                  ) : (
                    <Box className="inventory-line__amounts">
                      <span>
                        {t('before')} <bdi>{before ?? '—'}</bdi>
                      </span>
                      <span>
                        {t('change')}{' '}
                        <bdi>
                          {kind === 'receipt' ? '+' : '−'}
                          {quantity}
                        </bdi>
                      </span>
                      <span>
                        {t('after')}{' '}
                        <bdi>
                          {before === null
                            ? '—'
                            : before + (kind === 'receipt' ? quantity : -quantity)}
                        </bdi>
                      </span>
                    </Box>
                  )}
                </Box>
              );
            })}
          </Box>
          {!request && products.length > 0 && (
            <TextField
              size="small"
              label={t('reason')}
              value={reason}
              slotProps={{ htmlInput: { maxLength: 500 } }}
              onChange={(event) => setReason(event.target.value)}
            />
          )}
          {!!request?.reason && (
            <Typography variant="body2" color="text.secondary">
              {request.reason}
            </Typography>
          )}
          {checking && <LinearProgress />}
        </DialogContent>
        <DialogActions className="inventory-dialog__actions">
          <Button onClick={onClose} disabled={checking}>
            {t('close')}
          </Button>
          {request && !pending && (
            <Button
              onClick={() => {
                setRequest(null);
                setError(null);
              }}
              disabled={checking}
            >
              {t('edit')}
            </Button>
          )}
          <Button
            type="submit"
            variant="contained"
            color={kind === 'withdrawal' && request && !pending ? 'warning' : 'primary'}
            disabled={checking || products.length === 0 || Boolean(request && error)}
          >
            {t(pending ? 'retry' : request ? 'confirm' : 'preview')}
          </Button>
        </DialogActions>
      </Box>
    </Dialog>
  );
}

type HistoryKind = InventoryKind | 'all';

const historyFilters = [
  { value: 'receipt', label: 'historyReceipts', empty: 'noReceipts' },
  { value: 'withdrawal', label: 'historyWithdrawals', empty: 'noWithdrawals' },
  { value: 'all', label: 'historyAll', empty: 'noHistory' },
] as const;

export function InventoryHistoryDialog({
  locale,
  inventoryFetch,
  csrf,
  onClose,
  onApplied,
  onLocked,
  onRecordReceipt,
}: LocaleProps & { onRecordReceipt?: (() => void) | undefined }) {
  const t = (key: CopyKey) => translate(locale, `inventory.${key}`);
  const [movements, setMovements] = useState<InventoryMovement[]>([]);
  const [loadError, setLoadError] = useState<'loadFailed' | 'historyTimeout' | null>(null);
  const [loading, setLoading] = useState(true);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [pageRequest, setPageRequest] = useState<{ cursor: string | null; kind: HistoryKind }>({
    cursor: null,
    kind: 'receipt',
  });
  const [checking, setChecking] = useState<string | null>(null);
  const [retryError, setRetryError] = useState<CopyKey | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    const { cursor, kind } = pageRequest;
    const query = new URLSearchParams();
    if (cursor) query.set('cursor', cursor);
    if (kind !== 'all') query.set('kind', kind);
    const url = query.size ? movementUrl + '?' + query : movementUrl;
    const timeout = AbortSignal.timeout(5_000);
    void inventoryFetch(url, {
      credentials: 'same-origin',
      signal: AbortSignal.any([signal, timeout]),
    })
      .then(async (response) => {
        if (!response.ok) throw await inventoryApiError(response);
        const data = (await response.json()) as {
          items: InventoryMovement[];
          nextCursor: string | null;
        };
        if (!Array.isArray(data.items)) throw new Error('INVENTORY_HISTORY_FAILED');
        if (!signal.aborted) {
          setMovements((current) => (cursor ? [...current, ...data.items] : data.items));
          setNextCursor(data.nextCursor);
        }
      })
      .catch((error: unknown) => {
        if (signal.aborted) return;
        if (isInventoryAccessDenied(error)) onLocked();
        else setLoadError(timeout.aborted ? 'historyTimeout' : 'loadFailed');
      })
      .finally(() => {
        if (!signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [pageRequest, onLocked, inventoryFetch]);
  const changePage = (cursor: string | null) => {
    setLoading(true);
    setLoadError(null);
    setPageRequest({ cursor, kind: pageRequest.kind });
  };
  const changeKind = (kind: HistoryKind) => {
    if (kind === pageRequest.kind) return;
    setMovements([]);
    setNextCursor(null);
    setLoading(true);
    setLoadError(null);
    setRetryError(null);
    setPageRequest({ cursor: null, kind });
  };
  const checkMovement = async (movement: InventoryMovement) => {
    setChecking(movement.movementId);
    setRetryError(null);
    try {
      const updated = await submitMovement(
        {
          movementId: movement.movementId,
          kind: movement.kind,
          lines: movement.lines.map(({ catalogItemId, quantity }) => ({ catalogItemId, quantity })),
          ...(movement.reason ? { reason: movement.reason } : {}),
        },
        csrf,
        inventoryFetch,
      );
      setMovements((current) =>
        current.map((item) => (item.movementId === updated.movementId ? updated : item)),
      );
      if (updated.status === 'applied') onApplied();
    } catch (error) {
      if (isInventoryAccessDenied(error)) onLocked();
      else setRetryError('pendingNotice');
    } finally {
      setChecking(null);
    }
  };
  const dateFormat = new Intl.DateTimeFormat(locale === 'ar' ? 'ar-EG-u-nu-latn' : 'en-US', {
    dateStyle: 'medium',
    timeStyle: 'short',
  });
  return (
    <Dialog
      open
      fullWidth
      onClose={checking ? undefined : onClose}
      slotProps={{ paper: { dir: locale === 'ar' ? 'rtl' : 'ltr', className: 'inventory-dialog' } }}
      aria-labelledby="inventory-history-title"
    >
      <DialogTitle id="inventory-history-title">{t('history')}</DialogTitle>
      <Tabs
        className="inventory-history-tabs"
        value={pageRequest.kind}
        onChange={(_event, kind: HistoryKind) => changeKind(kind)}
        aria-label={t('historyKind')}
        variant="scrollable"
        scrollButtons={false}
      >
        {historyFilters.map(({ value, label }) => (
          <Tab
            key={value}
            id={'inventory-history-' + value}
            aria-controls="inventory-history-results"
            value={value}
            label={t(label)}
            disabled={checking !== null}
          />
        ))}
      </Tabs>
      <DialogContent
        className="inventory-dialog__content"
        id="inventory-history-results"
        role="tabpanel"
        aria-labelledby={'inventory-history-' + pageRequest.kind}
      >
        {loading && <LinearProgress />}
        {loadError && (
          <Alert
            severity="error"
            action={<Button onClick={() => changePage(pageRequest.cursor)}>{t('tryAgain')}</Button>}
          >
            {t(loadError)}
          </Alert>
        )}
        {retryError && <Alert severity="warning">{t(retryError)}</Alert>}
        {!loading && !loadError && movements.length === 0 && (
          <Box className="inventory-history-empty">
            <Typography color="text.secondary">
              {t(
                historyFilters.find(({ value }) => value === pageRequest.kind)?.empty ??
                  'noHistory',
              )}
            </Typography>
            {pageRequest.kind === 'receipt' && onRecordReceipt && (
              <Button variant="outlined" onClick={onRecordReceipt}>
                {t('recordReceipt')}
              </Button>
            )}
          </Box>
        )}
        {movements.map((movement) => (
          <Box component="details" className="inventory-history-entry" key={movement.movementId}>
            <summary className="inventory-history-entry__summary">
              <span>{t(movement.kind)}</span>
              <time dateTime={movement.createdAt}>
                {dateFormat.format(new Date(movement.createdAt))}
              </time>
              <Chip
                size="small"
                label={t(movement.status)}
                color={
                  movement.status === 'applied'
                    ? 'success'
                    : movement.status === 'pending'
                      ? 'warning'
                      : 'error'
                }
              />
            </summary>
            <Box className="inventory-history-entry__content">
              <Typography variant="caption" color="text.secondary">
                {t('movementId')} <bdi>{movement.movementId}</bdi>
              </Typography>
              {movement.actor && (
                <Typography variant="body2" color="text.secondary">
                  {translate(locale, 'inventory.by', { actor: movement.actor })}
                </Typography>
              )}
              {movement.reason && <Typography variant="body2">{movement.reason}</Typography>}
              <ul className="inventory-history-entry__lines">
                {movement.lines.map((line) => {
                  const result = movement.items.find((item) => item.productId === line.productId);
                  return (
                    <li className="inventory-history-entry__line" key={line.catalogItemId}>
                      <span>
                        {line.name}
                        {line.sku && (
                          <>
                            {' '}
                            · <bdi>{line.sku}</bdi>
                          </>
                        )}
                      </span>
                      <bdi>
                        {movement.kind === 'receipt' ? '+' : '−'}
                        {line.quantity}
                      </bdi>
                      {result && (
                        <span>
                          {t('before')} <bdi>{result.quantityBefore}</bdi> · {t('after')}{' '}
                          <bdi>{result.quantityAfter}</bdi>
                        </span>
                      )}
                    </li>
                  );
                })}
              </ul>
              {movement.error && movement.status === 'rejected' && (
                <Alert severity="error">
                  {t(errorCopy(movement.error))}
                  {movement.lines.find((line) => line.productId === movement.errorProductId)
                    ?.name && (
                    <Typography variant="body2">
                      {
                        movement.lines.find((line) => line.productId === movement.errorProductId)
                          ?.name
                      }
                    </Typography>
                  )}
                </Alert>
              )}
              {movement.status === 'pending' && (
                <Button
                  variant="outlined"
                  disabled={checking !== null}
                  onClick={() => void checkMovement(movement)}
                >
                  {t('redo')}
                </Button>
              )}
            </Box>
          </Box>
        ))}
        {!loading && !loadError && nextCursor && (
          <Button onClick={() => changePage(nextCursor)}>{t('loadMore')}</Button>
        )}
      </DialogContent>
      <DialogActions className="inventory-dialog__actions">
        <Button onClick={onClose} disabled={checking !== null}>
          {t('close')}
        </Button>
      </DialogActions>
    </Dialog>
  );
}
