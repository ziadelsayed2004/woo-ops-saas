import { useEffect, useRef, useState, type ChangeEvent } from 'react';
import {
  Alert,
  Box,
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  LinearProgress,
  Paper,
  Stack,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableRow,
  Typography,
} from '@mui/material';
import { MANUAL_IMPORT_COLUMNS, type ManualImportIssue } from '@woo-ops/domain';
import { translate as tr } from './i18n';
import './ManualOrderImport.css';

type Batch = {
  id: string;
  status: string;
  orderCount: number;
  lineCount: number;
  completedCount: number;
  error: string | null;
  orders: {
    reference: string;
    name: string;
    lineCount: number;
    totalMinor: string;
    currency: string;
    orderNumber?: string | null;
  }[];
};
type Result = { batch: Batch | null; issues?: ManualImportIssue[] };

export function ManualOrderImport({
  open,
  onClose,
  locale,
  accountId,
  onImported,
}: {
  open: boolean;
  onClose: () => void;
  locale: 'ar' | 'en';
  accountId: string;
  onImported: () => void;
}) {
  const [batch, setBatch] = useState<Batch | null>(null);
  const [issues, setIssues] = useState<ManualImportIssue[]>([]);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [filename, setFilename] = useState('');
  const lastNotified = useRef('');
  const fileInput = useRef<HTMLInputElement>(null);
  const text = (key: keyof (typeof import('./locales/en.json'))['manualImport']) =>
    tr(locale, `manualImport.${key}`);
  const errorText = (code: string) => {
    if (code.includes('PERMISSION') || code.includes('FORBIDDEN')) return text('permissionError');
    if (code.includes('PREVIEW_LIMIT')) return text('previewLimitError');
    if (code.includes('SKU') || code.includes('CATALOG')) return text('skuError');
    if (code.includes('TAX')) return text('taxError');
    if (code.includes('SHIPPING')) return text('shippingError');
    if (code.includes('REFERENCE_EXISTS')) return text('duplicateError');
    if (code.includes('CONFLICT')) return text('groupError');
    if (code.includes('PHONE') || code.includes('CELL')) return text('cellError');
    if (code.includes('GOVERNORATE')) return text('governorateError');
    if (code.includes('QUANTITY')) return text('quantityError');
    if (code.includes('REQUIRED') || code.includes('CUSTOMER')) return text('requiredError');
    if (code.includes('EXPIRED')) return text('expiredError');
    return text('fileError');
  };
  const request = async (path: string, method = 'GET', body?: File) => {
    const csrf = document.cookie.match(/(?:^|;\s*)woo_ops_csrf=([^;]+)/u)?.[1] ?? '';
    const response = await fetch(path, {
      method,
      credentials: 'include',
      headers: {
        'x-csrf-token': csrf,
        ...(body
          ? { 'content-type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }
          : { 'content-type': 'application/json' }),
      },
      ...(body ? { body } : {}),
    });
    const result = (await response.json().catch(() => null)) as
      (Result & { error?: { code?: string } }) | null;
    if (!response.ok || !result)
      throw new Error(result?.error?.code ?? 'MANUAL_IMPORT_FILE_INVALID');
    return result;
  };
  const notify = (next: Batch) => {
    if (
      (next.status === 'completed' || (next.status === 'cancelled' && next.completedCount > 0)) &&
      lastNotified.current !== next.id
    ) {
      lastNotified.current = next.id;
      onImported();
    }
  };
  useEffect(() => {
    if (!open) return;
    const id = localStorage.getItem(`woo-ops-manual-import:${accountId}`);
    if (!id || batch) return;
    let active = true;
    void request(`/api/v1/manual-orders/imports/${encodeURIComponent(id)}`)
      .then((result) => {
        if (active && result.batch) {
          setBatch(result.batch);
          notify(result.batch);
        }
      })
      .catch((failure: unknown) => {
        if (!active) return;
        if (failure instanceof Error && failure.message.includes('NOT_FOUND'))
          localStorage.removeItem(`woo-ops-manual-import:${accountId}`);
        else setError(text('networkError'));
      });
    return () => {
      active = false;
    };
  }, [open, accountId]);
  useEffect(() => {
    if (!open || !batch || !['queued', 'running'].includes(batch.status)) return;
    let active = true;
    const timer = window.setTimeout(() => {
      void request(`/api/v1/manual-orders/imports/${encodeURIComponent(batch.id)}`)
        .then((result) => {
          if (active && result.batch) {
            setError('');
            setBatch(result.batch);
            notify(result.batch);
          }
        })
        .catch(() => {
          if (active) {
            setError(text('networkError'));
            setBatch((current) => (current ? { ...current } : null));
          }
        });
    }, 1500);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [batch, open]);
  const upload = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) return;
    setError('');
    setIssues([]);
    setBatch(null);
    setFilename(file.name);
    localStorage.removeItem(`woo-ops-manual-import:${accountId}`);
    if (!file.name.toLowerCase().endsWith('.xlsx') || file.size > 2 * 1024 * 1024) {
      setError(text('fileError'));
      if (fileInput.current) fileInput.current.value = '';
      return;
    }
    setBusy(true);
    try {
      const result = await request('/api/v1/manual-orders/imports/preview', 'POST', file);
      setIssues(result.issues ?? []);
      setBatch(result.batch);
      if (result.batch) localStorage.setItem(`woo-ops-manual-import:${accountId}`, result.batch.id);
    } catch (failure) {
      setError(errorText(failure instanceof Error ? failure.message : ''));
    } finally {
      setBusy(false);
      if (fileInput.current) fileInput.current.value = '';
    }
  };
  const action = async (action: 'commit' | 'cancel') => {
    if (!batch) return;
    setBusy(true);
    setError('');
    try {
      const result = await request(
        `/api/v1/manual-orders/imports/${encodeURIComponent(batch.id)}/${action}`,
        'POST',
      );
      setBatch(result.batch);
      if (result.batch) notify(result.batch);
    } catch (failure) {
      setError(errorText(failure instanceof Error ? failure.message : ''));
    } finally {
      setBusy(false);
    }
  };
  const running = batch && ['queued', 'running'].includes(batch.status);
  return (
    <Dialog
      open={open}
      onClose={() => {
        if (!busy) onClose();
      }}
      fullWidth
      className="manual-order-import"
      PaperProps={{ dir: locale === 'ar' ? 'rtl' : 'ltr' }}
      aria-labelledby="manual-import-title"
    >
      <DialogTitle id="manual-import-title">{text('title')}</DialogTitle>
      <DialogContent className="manual-order-import__content">
        <Alert severity="info">{text('help')}</Alert>
        <Stack className="manual-order-import__actions">
          <Button
            component="a"
            href="/api/v1/manual-orders/imports/template"
            download="manual-orders-import-template.xlsx"
            variant="outlined"
          >
            {text('template')}
          </Button>
          <Button
            variant="contained"
            onClick={() => fileInput.current?.click()}
            disabled={busy || Boolean(running)}
          >
            {text('upload')}
          </Button>
          <input
            type="file"
            accept=".xlsx"
            ref={fileInput}
            onChange={(event) => void upload(event)}
            className="manual-order-import__file"
            aria-label={text('upload')}
          />
        </Stack>
        {filename && (
          <Typography variant="body2">
            <bdi>{filename}</bdi>
          </Typography>
        )}
        {error && <Alert severity="error">{error}</Alert>}
        {busy && <LinearProgress aria-label={text('loading')} />}
        {issues.length > 0 && (
          <>
            <Alert severity="error">{text('fixErrors')}</Alert>
            <TableContainer component={Paper} variant="outlined">
              <Table size="small">
                <TableHead>
                  <TableRow>
                    <TableCell>{text('row')}</TableCell>
                    <TableCell>{text('field')}</TableCell>
                    <TableCell>{text('problem')}</TableCell>
                  </TableRow>
                </TableHead>
                <TableBody>
                  {issues.map((issue, index) => (
                    <TableRow key={index}>
                      <TableCell>{issue.row}</TableCell>
                      <TableCell>
                        {MANUAL_IMPORT_COLUMNS.find(([key]) => key === issue.field)?.[1] ?? '—'}
                      </TableCell>
                      <TableCell>{errorText(issue.code)}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </TableContainer>
          </>
        )}
        {batch && (
          <>
            <Alert
              severity={
                batch.status === 'completed'
                  ? 'success'
                  : ['failed', 'cancelled'].includes(batch.status)
                    ? 'warning'
                    : 'info'
              }
            >
              {tr(locale, 'manualImport.summary', {
                orders: batch.orderCount,
                lines: batch.lineCount,
                completed: batch.completedCount,
              })}{' '}
              ·{' '}
              {text(
                batch.status === 'completed'
                  ? 'completed'
                  : batch.status === 'preview'
                    ? 'preview'
                    : batch.status === 'cancelled'
                      ? 'cancelled'
                      : batch.status === 'failed'
                        ? 'failed'
                        : 'running',
              )}
            </Alert>
            {batch.error && <Alert severity="error">{errorText(batch.error)}</Alert>}
            {running && (
              <LinearProgress
                variant="determinate"
                value={batch.orderCount ? (batch.completedCount * 100) / batch.orderCount : 0}
                aria-label={text('loading')}
              />
            )}
            <Alert severity="info">{text('paymentHint')}</Alert>
            <TableContainer component={Paper} variant="outlined">
              <Table size="small" aria-label={text('preview')}>
                <TableHead>
                  <TableRow>
                    <TableCell>{text('reference')}</TableCell>
                    <TableCell>{text('customer')}</TableCell>
                    <TableCell>{text('products')}</TableCell>
                    <TableCell>{text('total')}</TableCell>
                    <TableCell>{text('savedNumber')}</TableCell>
                  </TableRow>
                </TableHead>
                <TableBody>
                  {batch.orders.slice(0, 20).map((order) => (
                    <TableRow key={order.reference}>
                      <TableCell>
                        <bdi>{order.reference}</bdi>
                      </TableCell>
                      <TableCell>{order.name}</TableCell>
                      <TableCell>{order.lineCount}</TableCell>
                      <TableCell>
                        <bdi dir="ltr">
                          {(BigInt(order.totalMinor) / 100n).toString()}.
                          {(BigInt(order.totalMinor) % 100n).toString().padStart(2, '0')}{' '}
                          {order.currency}
                        </bdi>
                      </TableCell>
                      <TableCell>
                        <bdi dir="ltr">{order.orderNumber ?? '—'}</bdi>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </TableContainer>
            {batch.orders.length > 20 && (
              <Typography variant="caption">{text('firstTwenty')}</Typography>
            )}
          </>
        )}
      </DialogContent>
      <DialogActions className="manual-order-import__actions">
        {batch?.status === 'preview' && (
          <Button
            variant="contained"
            disabled={busy || issues.length > 0}
            onClick={() => void action('commit')}
          >
            {text('confirm')}
          </Button>
        )}
        {running && (
          <Button color="warning" disabled={busy} onClick={() => void action('cancel')}>
            {text('cancelImport')}
          </Button>
        )}
        <Button onClick={onClose} disabled={busy}>
          {text('close')}
        </Button>
      </DialogActions>
    </Dialog>
  );
}
