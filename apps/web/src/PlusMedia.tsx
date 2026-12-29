import './PlusMedia.css';
import { useState, useRef, useEffect } from 'react';
import {
  Alert,
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  LinearProgress,
  Paper,
  Skeleton,
  TextField,
  Typography,
} from '@mui/material';
import FileUploadOutlined from '@mui/icons-material/FileUploadOutlined';
import Search from '@mui/icons-material/Search';
import ImageSearchOutlined from '@mui/icons-material/ImageSearchOutlined';
import {
  usePlus,
  useQuery,
  useWrite,
  listPath,
  samplePage,
  type Media,
  type Page,
} from './wooPlus';
import { PlusDialogTitle, QueryState, Pager, Thumbnail } from './PlusCommon';
import { PlusDelete } from './PlusDelete';
import { fileBase64, validateImage } from './plusFiles';

function Preview({ file }: { file: File }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    let cancelled = false;
    void createImageBitmap(file, { resizeWidth: 96, resizeHeight: 96, resizeQuality: 'high' })
      .then((image) => {
        try {
          if (!cancelled) ref.current?.getContext('2d')?.drawImage(image, 0, 0);
        } finally {
          image.close();
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [file]);
  return (
    <canvas ref={ref} className="plus-media-preview" width="96" height="96" aria-hidden="true" />
  );
}

type Upload = { file: File; alt: string; key: string };
export function PlusUpload({ close }: { close: (uploaded: boolean) => void }) {
  const { t, locale } = usePlus();
  const mutation = useWrite();
  const [queue, setQueue] = useState<Upload[]>([]);
  const picker = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [progress, setProgress] = useState('');
  const [done, setDone] = useState(false);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  const cancel = () => {
    if (!busy && (!queue.length || window.confirm(t.discard))) close(done);
  };
  const add = async (files: File[]) => {
    if (busy || !files.length) return;
    if (queue.length + files.length > 10) return setError(t.batchLimit);
    setBusy(true);
    setError('');
    const pending: Upload[] = [];
    const failures: string[] = [];
    for (const file of files) {
      if (!alive.current) return;
      const key = JSON.stringify([file.name, file.size, file.lastModified]);
      if (queue.some((o) => o.key === key) || pending.some((o) => o.key === key)) continue;
      if (await validateImage(file).catch(() => false)) pending.push({ file, alt: '', key });
      else failures.push(file.name);
    }
    setQueue((q) => [...q, ...pending]);
    if (failures.length) setError(t.fileError + ' ' + failures.join(', '));
    setBusy(false);
  };
  const submit = async () => {
    if (busy || !queue.length) return;
    setBusy(true);
    setError('');
    try {
      for (const [index, { file, alt, key }] of queue.entries()) {
        setProgress(t.uploading + ' ' + (index + 1) + ' / ' + queue.length);
        const base64 = await fileBase64(file);
        if (!alive.current) return;
        const op = await mutation.write('media', { filename: file.name, base64, alt });
        if (!op || !alive.current) return;
        setQueue((current) => current.filter((value) => value.key !== key));
        setDone(true);
        if (op.status === 'pending') {
          setError(t.processing);
          return;
        }
      }
      close(true);
    } catch {
      setError(t.fileError);
    } finally {
      setBusy(false);
      setProgress('');
    }
  };
  return (
    <Dialog
      open
      fullWidth
      className="plus-dialog plus-upload-dialog"
      dir={locale === 'ar' ? 'rtl' : 'ltr'}
      onClose={cancel}
    >
      <PlusDialogTitle onClose={cancel} disabled={busy}>
        {t.upload}
      </PlusDialogTitle>
      <DialogContent>
        <div className="plus-grid">
          <section
            className="plus-dropzone"
            onDragOver={(e) => e.preventDefault()}
            onDrop={(e) => {
              e.preventDefault();
              void add(Array.from(e.dataTransfer.files));
            }}
          >
            <FileUploadOutlined color="primary" />
            <Typography>{t.dropImages}</Typography>
            <Typography color="text.secondary" variant="body2">
              {t.uploadHint}
            </Typography>
            <input
              type="file"
              hidden
              multiple
              ref={picker}
              accept="image/jpeg,image/png,image/webp"
              data-testid="plus-media-files"
              disabled={busy}
              onChange={(e) => {
                void add(Array.from(e.target.files ?? []));
                e.target.value = '';
              }}
            />
            <Button
              variant="outlined"
              disabled={busy || queue.length >= 10}
              onClick={() => picker.current?.click()}
            >
              {t.selectImages}
            </Button>
          </section>
          {queue.map((entry) => (
            <div className="plus-media-file" key={entry.key}>
              <Preview file={entry.file} />
              <div className="plus-grid">
                <bdi>{entry.file.name}</bdi>
                <TextField
                  size="small"
                  label={t.alt}
                  disabled={busy}
                  slotProps={{ htmlInput: { maxLength: 500 } }}
                  value={entry.alt}
                  onChange={(e) =>
                    setQueue(
                      queue.map((row) => (row === entry ? { ...row, alt: e.target.value } : row)),
                    )
                  }
                />
              </div>
              <Button
                disabled={busy}
                size="small"
                color="error"
                onClick={() => setQueue(queue.filter((row) => row !== entry))}
              >
                {t.remove}
              </Button>
            </div>
          ))}
          <Typography color="text.secondary" variant="body2">
            {t.uploadNote}
          </Typography>
        </div>
      </DialogContent>
      {busy && <LinearProgress aria-label={progress || t.loading} />}
      {(error || mutation.error) && <Alert severity="warning">{error || mutation.error}</Alert>}
      <DialogActions>
        <Button disabled={busy} onClick={cancel}>
          {t.close}
        </Button>
        <Button
          variant="contained"
          disabled={busy || !queue.length}
          data-testid="plus-save"
          onClick={() => void submit()}
        >
          {progress || t.upload}
        </Button>
      </DialogActions>
    </Dialog>
  );
}

function EditAlt({ item, close }: { item: Media; close: () => void }) {
  const { t, locale } = usePlus();
  const [alt, setAlt] = useState(item.alt);
  const mutation = useWrite();
  const save = async () => {
    if (await mutation.write('media', { id: item.id, version: item.version, alt })) close();
  };
  const cancel = () => {
    if (!mutation.busy && (item.alt === alt || window.confirm(t.discard))) close();
  };
  return (
    <Dialog
      open
      fullWidth
      className="plus-dialog"
      dir={locale === 'ar' ? 'rtl' : 'ltr'}
      onClose={cancel}
    >
      <PlusDialogTitle onClose={cancel} disabled={mutation.busy}>
        {t.editAlt}
      </PlusDialogTitle>
      <DialogContent>
        <div className="plus-grid">
          <div className="plus-actions">
            <Thumbnail item={item} />
            <bdi>{item.title || '#' + item.id}</bdi>
          </div>
          <TextField
            size="small"
            label={t.alt}
            value={alt}
            helperText={t.altHelp}
            slotProps={{ htmlInput: { maxLength: 500 } }}
            onChange={(e) => setAlt(e.target.value)}
            disabled={mutation.busy}
            multiline
            minRows={2}
            maxRows={5}
          />
          {mutation.error && <Alert severity="error">{mutation.error}</Alert>}
        </div>
      </DialogContent>
      {mutation.busy && <LinearProgress aria-label={t.loading} />}
      <DialogActions>
        <Button disabled={mutation.busy} onClick={cancel}>
          {t.cancel}
        </Button>
        <Button
          data-testid="plus-save"
          variant="contained"
          disabled={mutation.busy || item.alt === alt}
          onClick={() => void save()}
        >
          {t.saveStore}
        </Button>
      </DialogActions>
    </Dialog>
  );
}

export function PlusMedia({
  create = false,
  onChoose,
  onClose,
}: {
  create?: boolean;
  onChoose?: (item: Media) => void;
  onClose?: () => void;
}) {
  const { t, preview, onPlans } = usePlus();
  const [upload, setUpload] = useState(create && !preview);
  const [editor, setEditor] = useState<Media | null>(null);
  const [text, setText] = useState('');
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const query = useQuery<Page<Media>>(
    upload ? null : listPath('media', page, { search }),
    samplePage([
      { id: 1, title: t.samplePhoto, alt: t.sampleBook, url: '', thumbnail: '', version: 'demo' },
    ]),
  );
  const uploadButton = (
    <Button
      data-testid="plus-upload"
      variant="contained"
      startIcon={<FileUploadOutlined />}
      onClick={() => (preview ? onPlans() : setUpload(true))}
    >
      {t.upload}
    </Button>
  );
  const pager = query.data && (query.data.items.length > 0 || query.data.page > 1) && (
    <Pager page={query.data} setPage={setPage} />
  );
  return (
    <Paper
      variant={onChoose ? 'elevation' : 'outlined'}
      className={onChoose ? 'plus-media-picker' : 'plus-card'}
    >
      {!onChoose && (
        <div className="plus-row">
          <Typography component="h2">{t.media}</Typography>
          {uploadButton}
        </div>
      )}
      <form
        className="plus-picker-search plus-media-search"
        onSubmit={(e) => {
          e.preventDefault();
          if (preview) return onPlans();
          setPage(1);
          setSearch(text.trim());
        }}
      >
        <TextField
          placeholder={t.search}
          size="small"
          value={text}
          slotProps={{ htmlInput: { maxLength: 120, 'aria-label': t.search } }}
          onChange={(e) => setText(e.target.value)}
        />
        <Button variant="outlined" type="submit" aria-label={t.search}>
          <Search fontSize="small" />
          <span>{t.search}</span>
        </Button>
        {onChoose && uploadButton}
      </form>
      {!onChoose && (
        <Typography variant="body2" color="text.secondary">
          {t.imageAltHint}
        </Typography>
      )}
      <div
        className="plus-media-results"
        key={JSON.stringify([search, page])}
        aria-busy={query.loading}
      >
        <QueryState query={query} />
        {query.loading && !query.data && (
          <div className="plus-photo-grid" aria-hidden="true">
            {Array.from({ length: 8 }, (_, index) => (
              <Skeleton key={index} variant="rounded" animation={false} />
            ))}
          </div>
        )}
        {query.data && !query.data.items.length && query.data.page === 1 && (
          <div className="plus-media-empty" role="status">
            <ImageSearchOutlined fontSize="large" />
            {t.noResults}
          </div>
        )}
        {query.data && (
          <div className="plus-photo-grid">
            {query.data.items.map((item) => (
              <div className="plus-photo" key={item.id}>
                <Button
                  data-testid={'plus-media-' + item.id}
                  className="plus-photo-action"
                  onClick={() =>
                    preview ? onPlans() : onChoose ? onChoose(item) : setEditor(item)
                  }
                >
                  <Thumbnail item={item} />
                  <bdi title={item.title || item.alt}>
                    {item.title || item.alt || '#' + item.id}
                  </bdi>
                  <Typography variant="caption">{onChoose ? t.useImage : t.editAlt}</Typography>
                </Button>
                {!onChoose && <PlusDelete resource="media" item={item} />}
              </div>
            ))}
          </div>
        )}
      </div>
      {onChoose ? (
        <DialogActions className="plus-media-actions">
          {pager}
          <Button onClick={onClose}>{t.close}</Button>
        </DialogActions>
      ) : (
        pager
      )}
      {upload && (
        <PlusUpload
          close={(uploaded) => {
            if (uploaded) {
              setPage(1);
              setText('');
              setSearch('');
            }
            setUpload(false);
          }}
        />
      )}
      {editor && <EditAlt item={editor} close={() => setEditor(null)} />}
    </Paper>
  );
}
