import './PlusPickers.css';
import { useState, useEffect } from 'react';
import {
  Alert,
  Autocomplete,
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  MenuItem,
  TextField,
} from '@mui/material';
import {
  listPath,
  usePlus,
  useQuery,
  type Term,
  type Media,
  type Page,
  type Taxonomy,
} from './wooPlus';
import { QueryState, Pager, Thumbnail } from './PlusCommon';

export function Selector({
  label,
  value,
  options,
  onChange,
  disabled = false,
}: {
  label: string;
  value: string;
  options: Record<string, string>;
  onChange: (value: string) => void;
  disabled?: boolean;
}) {
  return (
    <TextField
      fullWidth
      select
      size="small"
      label={label}
      disabled={disabled}
      value={value}
      onChange={(e) => onChange(e.target.value)}
    >
      {Object.entries(options).map(([key, text]) => (
        <MenuItem key={key} value={key}>
          {text}
        </MenuItem>
      ))}
    </TextField>
  );
}
export function TermPicker({
  resource,
  value,
  onChange,
  multiple = false,
  label,
  exclude,
}: {
  resource: Taxonomy;
  value: Term[];
  onChange: (values: Term[]) => void;
  multiple?: boolean;
  label?: string;
  exclude?: number;
}) {
  const { t, preview, onPlans } = usePlus();
  const [open, setOpen] = useState(false);
  const [text, setText] = useState('');
  const [search, setSearch] = useState('');
  useEffect(() => {
    const timer = window.setTimeout(() => setSearch(text.trim().slice(0, 120)), 260);
    return () => window.clearTimeout(timer);
  }, [text]);
  const query = useQuery<Page<Term>>(open ? listPath(resource, 1, { search }, 50) : null);
  const options = (query.data?.items ?? []).filter((item) => item.id !== exclude);
  return (
    <Autocomplete
      size="small"
      open={open}
      onOpen={() => (preview ? onPlans() : setOpen(true))}
      onClose={() => setOpen(false)}
      onInputChange={(_, next, reason) => setText(reason === 'input' ? next : '')}
      loading={query.loading}
      multiple={multiple}
      value={multiple ? value : (value[0] ?? null)}
      options={options}
      getOptionKey={(item) => item.id}
      getOptionLabel={(item) => item.name}
      filterOptions={(items) => items}
      isOptionEqualToValue={(a, b) => a.id === b.id}
      noOptionsText={query.error || t.noResults}
      onChange={(_, next) => onChange(Array.isArray(next) ? next : next ? [next] : [])}
      renderInput={(params) => <TextField {...params} label={label || t[resource]} />}
    />
  );
}

function MediaPicker({
  onChoose,
  onClose,
}: {
  onChoose: (item: Media) => void;
  onClose: () => void;
}) {
  const { t, locale } = usePlus();
  const [text, setText] = useState('');
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const query = useQuery<Page<Media>>(listPath('media', page, { search }));
  return (
    <Dialog
      open
      fullWidth
      className="plus-dialog plus-dialog-wide"
      dir={locale === 'ar' ? 'rtl' : 'ltr'}
      onClose={onClose}
    >
      <DialogTitle>{t.chooseImage}</DialogTitle>
      <DialogContent>
        <div className="plus-grid">
          <form
            onSubmit={(e) => {
              e.preventDefault();
              setPage(1);
              setSearch(text.trim());
            }}
            className="plus-picker-search"
          >
            <TextField
              size="small"
              label={t.search}
              value={text}
              onChange={(e) => setText(e.target.value.slice(0, 120))}
            />
            <Button variant="outlined" type="submit">
              {t.search}
            </Button>
          </form>
          <QueryState query={query} />
          {query.data && (
            <>
              <div className="plus-photo-grid">
                {query.data.items.map((item) => (
                  <Button key={item.id} variant="outlined" onClick={() => onChoose(item)}>
                    <Thumbnail item={item} />
                    <bdi>{item.title || item.alt || '#' + item.id}</bdi>
                  </Button>
                ))}
              </div>
              <Pager page={query.data} setPage={setPage} />
            </>
          )}
        </div>
      </DialogContent>
      <DialogActions>
        <Button onClick={onClose}>{t.close}</Button>
      </DialogActions>
    </Dialog>
  );
}

export function ImageList({
  images,
  onChange,
  single = false,
}: {
  images: Media[];
  onChange: (items: Media[]) => void;
  single?: boolean;
}) {
  const { t } = usePlus();
  const [open, setOpen] = useState(false);
  const move = (i: number, j: number) => {
    const next = images.slice();
    next.splice(j, 0, next.splice(i, 1)[0]!);
    onChange(next);
  };
  return (
    <div className="plus-grid">
      {images.map((image, index) => (
        <div className="plus-row" key={image.id}>
          <div className="plus-actions">
            <Thumbnail item={image} />
            {!single && index === 0 && <strong>{t.mainImage}</strong>}
            <bdi>{image.title || image.alt || '#' + image.id}</bdi>
          </div>
          <div className="plus-actions">
            {index > 0 && (
              <Button size="small" onClick={() => move(index, 0)}>
                {t.moveFirst}
              </Button>
            )}
            {index > 1 && (
              <Button size="small" onClick={() => move(index, index - 1)}>
                {t.moveEarlier}
              </Button>
            )}
            {index < images.length - 1 && (
              <Button size="small" onClick={() => move(index, index + 1)}>
                {t.moveLater}
              </Button>
            )}
            <Button
              size="small"
              color="error"
              onClick={() => onChange(images.filter((i) => i.id !== image.id))}
            >
              {t.remove}
            </Button>
          </div>
        </div>
      ))}
      {images.length < 100 && (
        <div>
          <Button onClick={() => setOpen(true)} variant="outlined">
            {t.chooseImage}
          </Button>
        </div>
      )}
      {open && (
        <MediaPicker
          onClose={() => setOpen(false)}
          onChoose={(item) => {
            onChange(
              single ? [item] : images.some((i) => i.id === item.id) ? images : [...images, item],
            );
            setOpen(false);
          }}
        />
      )}
    </div>
  );
}
