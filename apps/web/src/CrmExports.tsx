import './CrmExports.css';
import { useEffect, useRef, useState } from 'react';
import {
  Alert,
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  LinearProgress,
  MenuItem,
  TextField,
} from '@mui/material';
import DownloadOutlined from '@mui/icons-material/DownloadOutlined';
import type { CrmExportInput, CrmFilter } from '@woo-ops/contracts';
import { count, dateTime, errorCopy, useCrm, useCrmQuery, type Request } from './CrmState';

type FileRow = {
  id: string;
  filename: string;
  format: 'xlsx' | 'csv';
  status: 'queued' | 'running' | 'completed' | 'failed';
  rowCount: number;
  createdAt: string;
};
type FilePage = { items: FileRow[]; nextCursor: string | null };
const path = (file: FileRow) => 'exports/' + encodeURIComponent(file.id);
async function download(request: Request, file: FileRow, signal: AbortSignal) {
  const blob = await request<Blob>(path(file) + '/download', { download: true, signal });
  if (signal.aborted) return;
  const link = document.createElement('a');
  link.download = file.filename;
  link.href = URL.createObjectURL(blob);
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(link.href), 30000);
}

export function CrmExports({
  initial,
  selected,
  total,
  filter,
  close,
}: {
  initial: 'export' | 'history';
  selected: string[];
  total: number;
  filter: CrmFilter;
  close: () => void;
}) {
  const { request, t, settings, locale } = useCrm();
  const [history, showHistory] = useState(initial === 'history');
  const [scope, setScope] = useState(selected.length ? 'selected' : 'all');
  const [limit, setLimit] = useState('');
  const [template, setTemplate] = useState(settings.template);
  const [book, setBook] = useState(filter.missing ?? filter.restocked ?? '');
  const [format, setFormat] = useState<FileRow['format']>('xlsx');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [queued, setQueued] = useState(false);
  const [retry, setRetry] = useState<{ payload: string; id: string }>();
  const active = useRef<AbortController | null>(null);
  useEffect(() => () => active.current?.abort(), []);
  async function create() {
    if (busy) return;
    setBusy(true);
    setQueued(false);
    setError('');
    const data: Omit<CrmExportInput, 'requestId'> = {
      filter,
      locale,
      format,
      template,
      book,
      ...(scope === 'selected'
        ? { keys: selected }
        : scope === 'limit'
          ? { count: Number(limit) }
          : {}),
    };
    const payload = JSON.stringify(data);
    const id = retry?.payload === payload ? retry.id : crypto.randomUUID();
    setRetry({ payload, id });
    const controller = new AbortController();
    active.current = controller;
    const { signal } = controller;
    try {
      let file = await request<FileRow>('exports', { body: { ...data, requestId: id }, signal });
      setQueued(true);
      for (
        let attempt = 0;
        attempt < 24 && (file.status === 'queued' || file.status === 'running');
        attempt++
      ) {
        await new Promise((resolve) => setTimeout(resolve, Math.min(500 + attempt * 500, 3500)));
        if (signal.aborted) return;
        file = await request<FileRow>(path(file), { signal });
      }
      if (file.status === 'completed') await download(request, file, signal);
      showHistory(true);
    } catch (e) {
      if (!signal.aborted) setError(errorCopy(t, e));
    } finally {
      if (!signal.aborted) setBusy(false);
    }
  }
  function openHistory() {
    active.current?.abort();
    setBusy(false);
    setError('');
    showHistory(true);
  }
  return (
    <Dialog open className="crm-dialog plus-dialog" onClose={close}>
      <DialogTitle>{history ? t.history : t.exportTitle}</DialogTitle>
      {history ? (
        <CrmHistory />
      ) : (
        <>
          <DialogContent>
            <form
              id="crm-export-form"
              className="crm-stack"
              onSubmit={(e) => {
                e.preventDefault();
                void create();
              }}
            >
              <TextField
                size="small"
                select
                disabled={busy}
                label={t.format}
                value={format}
                onChange={(e) => setFormat(e.target.value as FileRow['format'])}
              >
                <MenuItem value="xlsx">{t.xlsx}</MenuItem>
                <MenuItem value="csv">{t.csv}</MenuItem>
              </TextField>
              <TextField
                size="small"
                select
                disabled={busy}
                label={t.scope}
                value={scope}
                onChange={(e) => setScope(e.target.value)}
              >
                <MenuItem value="all">
                  {t.matches} · {count(total)}
                </MenuItem>
                {!!selected.length && (
                  <MenuItem value="selected">
                    {t.selected} · {count(selected.length)}
                  </MenuItem>
                )}
                <MenuItem value="limit">{t.limit}</MenuItem>
              </TextField>
              {scope === 'limit' && (
                <TextField
                  size="small"
                  disabled={busy}
                  required
                  type="number"
                  label={t.count}
                  value={limit}
                  onChange={(e) => setLimit(e.target.value)}
                  slotProps={{ htmlInput: { min: 1, max: total, step: 1 } }}
                />
              )}
              <TextField
                size="small"
                label={t.book}
                value={book}
                disabled={busy}
                onChange={(e) => setBook(e.target.value)}
                slotProps={{ htmlInput: { maxLength: 160 } }}
              />
              <TextField
                size="small"
                required
                multiline
                minRows={2}
                maxRows={5}
                label={t.template}
                helperText={t.templateHint}
                value={template}
                disabled={busy}
                onChange={(e) => setTemplate(e.target.value)}
                slotProps={{ htmlInput: { maxLength: 1000 } }}
              />
              <p className="crm-subtle crm-info">{t.exportHint}</p>
            </form>
          </DialogContent>
          {busy && <LinearProgress aria-label={t.loading} />}
          {queued && busy && <Alert severity="info">{t.processing}</Alert>}
          {error && <Alert severity="error">{error}</Alert>}
        </>
      )}
      <DialogActions>
        <Button onClick={close}>{t.close}</Button>
        {!history && (
          <Button disabled={busy && !queued} onClick={openHistory}>
            {t.history}
          </Button>
        )}
        {!history && (
          <Button
            variant="contained"
            startIcon={<DownloadOutlined />}
            disabled={busy || !template.trim()}
            form="crm-export-form"
            type="submit"
          >
            {t.download}
          </Button>
        )}
      </DialogActions>
    </Dialog>
  );
}

function CrmHistory() {
  const { request, t, locale } = useCrm();
  const [pages, setPages] = useState<string[]>([]);
  const page = pages.at(-1);
  const {
    data,
    error: queryError,
    reload,
  } = useCrmQuery<FilePage>(
    request,
    page ? 'exports?cursor=' + encodeURIComponent(page) : 'exports',
  );
  const [error, setError] = useState('');
  const [deleting, setDeleting] = useState('');
  const [busy, setBusy] = useState(false);
  const active = useRef<AbortController | null>(null);
  useEffect(() => () => active.current?.abort(), []);
  async function perform(file: FileRow, remove = false) {
    setBusy(true);
    setError('');
    const controller = new AbortController();
    active.current = controller;
    try {
      if (remove) {
        await request(path(file), { method: 'DELETE', signal: controller.signal });
        setDeleting('');
        if (data?.items.length === 1 && page) setPages((p) => p.slice(0, -1));
        else reload();
      } else await download(request, file, controller.signal);
    } catch (e) {
      setError(errorCopy(t, e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <DialogContent>
      <div className="crm-stack">
        <div className="crm-row">
          <Button
            onClick={() => {
              setError('');
              reload();
            }}
            disabled={busy}
          >
            {t.refresh}
          </Button>
        </div>
        {(queryError || error) && (
          <Alert severity="error">{error || errorCopy(t, queryError)}</Alert>
        )}
        {!data && !queryError && <LinearProgress aria-label={t.loading} />}
        {data && !data.items.length && <p className="crm-info">{t.noResults}</p>}
        <ul className="plus-rows crm-files">
          {data?.items.map((file) => (
            <li key={file.id} className="crm-row">
              <div>
                <strong>
                  <bdi dir="ltr">{file.filename}</bdi>
                </strong>
                <div className="crm-info">
                  {dateTime(file.createdAt, locale)} · {t.count} · {count(file.rowCount)}
                </div>
              </div>
              <span className="crm-tag" data-kind={file.status}>
                {t.statuses[file.status]}
              </span>
              <div className="crm-actions">
                {file.status === 'completed' && (
                  <Button
                    variant="outlined"
                    startIcon={<DownloadOutlined />}
                    disabled={busy}
                    onClick={() => perform(file)}
                  >
                    {t.download}
                  </Button>
                )}
                {(file.status === 'completed' || file.status === 'failed') &&
                  (deleting === file.id ? (
                    <>
                      <Button disabled={busy} onClick={() => setDeleting('')}>
                        {t.cancel}
                      </Button>
                      <Button color="error" disabled={busy} onClick={() => perform(file, true)}>
                        {t.confirm}
                      </Button>
                    </>
                  ) : (
                    <Button color="error" disabled={busy} onClick={() => setDeleting(file.id)}>
                      {t.delete}
                    </Button>
                  ))}
              </div>
            </li>
          ))}
        </ul>
        {(page || data?.nextCursor) && (
          <div className="crm-row">
            <Button disabled={busy || !page} onClick={() => setPages((p) => p.slice(0, -1))}>
              {t.previous}
            </Button>
            <Button
              disabled={busy || !data?.nextCursor}
              onClick={() => {
                const next = data?.nextCursor;
                if (next) setPages((p) => [...p, next]);
              }}
            >
              {t.next}
            </Button>
          </div>
        )}
      </div>
    </DialogContent>
  );
}
