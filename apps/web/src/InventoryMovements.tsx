import './InventoryMovements.css';
import { useEffect, useState, type FormEvent } from 'react';
import {
  Alert,
  Box,
  Button,
  Chip,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  LinearProgress,
  TextField,
  Typography,
} from '@mui/material';
import { translate, type AppLocale } from './i18n';

export type InventoryProduct = {
  id: string;
  name: string;
  sku: string | null;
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
  locale: AppLocale;
  csrf: () => string;
  onClose: () => void;
  onApplied: () => void;
};
type CopyKey = keyof (typeof import('./locales/en.json'))['inventory'];
const movementUrl = '/api/v1/inventory/movements';
const maximumQuantity = 100_000;

async function submitMovement(payload: MovementRequest, csrf: () => string) {
  const response = await fetch(movementUrl, {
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
  csrf,
  onClose,
  onApplied,
  kind,
  products,
}: LocaleProps & { kind: InventoryKind; products: readonly InventoryProduct[] }) {
  const t = (key: CopyKey) => translate(locale, `inventory.${key}`);
  const [quantities, setQuantities] = useState<Record<string, string>>({});
  const [reason, setReason] = useState('');
  const [request, setRequest] = useState<MovementRequest | null>(null);
  const [checking, setChecking] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<CopyKey | null>(null);
  const [attempted, setAttempted] = useState(false);
  const lineQuantities = products.map((product) => quantities[product.id] ?? '');
  const valid = lineQuantities.every(validQuantity);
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
      const movement = await submitMovement(payload, csrf);
      if (movement.status === 'applied') {
        onApplied();
        return;
      }
      setPending(movement.status === 'pending');
      if (movement.status === 'rejected') setError(errorCopy(movement.error));
    } catch (failure) {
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
      <DialogTitle id="inventory-movement-title">{t(kind)}</DialogTitle>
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
          {!request && (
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
            disabled={checking || Boolean(request && error)}
          >
            {t(pending ? 'retry' : request ? 'confirm' : 'preview')}
          </Button>
        </DialogActions>
      </Box>
    </Dialog>
  );
}

export function InventoryHistoryDialog({ locale, csrf, onClose, onApplied }: LocaleProps) {
  const t = (key: CopyKey) => translate(locale, `inventory.${key}`);
  const [movements, setMovements] = useState<InventoryMovement[]>([]);
  const [loadError, setLoadError] = useState(false);
  const [loading, setLoading] = useState(true);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [pageRequest, setPageRequest] = useState<{ cursor: string | null }>({ cursor: null });
  const [checking, setChecking] = useState<string | null>(null);
  const [retryError, setRetryError] = useState<CopyKey | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    const { cursor } = pageRequest;
    const url = cursor ? movementUrl + '?cursor=' + encodeURIComponent(cursor) : movementUrl;
    void fetch(url, { credentials: 'same-origin', signal })
      .then(async (response) => {
        if (!response.ok) throw new Error('INVENTORY_HISTORY_FAILED');
        const data = (await response.json()) as {
          items: InventoryMovement[];
          nextCursor: string | null;
        };
        if (!signal.aborted) {
          setMovements((current) => (cursor ? [...current, ...data.items] : data.items));
          setNextCursor(data.nextCursor);
        }
      })
      .catch(() => {
        if (!signal.aborted) setLoadError(true);
      })
      .finally(() => {
        if (!signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [pageRequest]);
  const changePage = (cursor: string | null) => {
    setLoading(true);
    setLoadError(false);
    setPageRequest({ cursor });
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
      );
      setMovements((current) =>
        current.map((item) => (item.movementId === updated.movementId ? updated : item)),
      );
      if (updated.status === 'applied') onApplied();
    } catch {
      setRetryError('pendingNotice');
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
      <DialogContent className="inventory-dialog__content">
        {loading && <LinearProgress />}
        {loadError && (
          <Alert
            severity="error"
            action={<Button onClick={() => changePage(pageRequest.cursor)}>{t('tryAgain')}</Button>}
          >
            {t('loadFailed')}
          </Alert>
        )}
        {retryError && <Alert severity="warning">{t(retryError)}</Alert>}
        {!loading && !loadError && movements.length === 0 && (
          <Typography color="text.secondary">{t('noHistory')}</Typography>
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
