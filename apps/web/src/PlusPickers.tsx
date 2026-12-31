import { PlusMedia } from './PlusMedia';
import './PlusPickers.css';
import { useState, useEffect, useRef } from 'react';
import {
  Autocomplete,
  Button,
  Dialog,
  DialogContent,
  MenuItem,
  TextField,
  Typography,
} from '@mui/material';
import AddPhotoAlternateOutlined from '@mui/icons-material/AddPhotoAlternateOutlined';
import LinkOffOutlined from '@mui/icons-material/LinkOffOutlined';
import {
  listPath,
  usePlus,
  useQuery,
  type Term,
  type Media,
  type Page,
  type Taxonomy,
} from './wooPlus';
import { PlusDialogTitle, Thumbnail } from './PlusCommon';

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
      slotProps={{ select: { displayEmpty: true }, inputLabel: { shrink: true } }}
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
      loadingText={t.loading}
      clearText={t.remove}
      openText={t.select}
      closeText={t.close}
      multiple={multiple}
      value={multiple ? value : (value[0] ?? null)}
      options={options}
      getOptionKey={(item) => item.id}
      getOptionLabel={(item) => item.name}
      filterOptions={(items) => items}
      isOptionEqualToValue={(a, b) => a.id === b.id}
      noOptionsText={query.error || t.noResults}
      onChange={(_, next) => onChange(Array.isArray(next) ? next : next ? [next] : [])}
      renderInput={({ InputProps, ...params }) => (
        <TextField
          {...params}
          label={label || t[resource]}
          slotProps={{
            input: {
              ...InputProps,
              startAdornment:
                multiple && InputProps.startAdornment ? (
                  <div className="plus-term-selections">{InputProps.startAdornment}</div>
                ) : (
                  InputProps.startAdornment
                ),
            },
          }}
        />
      )}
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
  return (
    <Dialog
      open
      fullWidth
      className="plus-dialog plus-dialog-wide plus-media-dialog"
      dir={locale === 'ar' ? 'rtl' : 'ltr'}
      onClose={onClose}
    >
      <PlusDialogTitle onClose={onClose}>{t.chooseImage}</PlusDialogTitle>
      <DialogContent>
        <PlusMedia onChoose={onChoose} onClose={onClose} />
      </DialogContent>
    </Dialog>
  );
}

export function ImageList({
  images,
  onChange,
  single = false,
  unlinkLabel,
}: {
  images: Media[];
  onChange: (items: Media[]) => void;
  single?: boolean;
  unlinkLabel?: string;
}) {
  const { t } = usePlus();
  const [open, setOpen] = useState(false);
  const choose = useRef<HTMLButtonElement>(null);
  const unlinkButtons = useRef<(HTMLButtonElement | null)[]>([]);
  const unlink = (index: number) => {
    // Preserve keyboard focus when the unlink button disappears with its row.
    (
      unlinkButtons.current[index + 1] ??
      unlinkButtons.current[index - 1] ??
      choose.current
    )?.focus();
    onChange(images.filter((_, i) => i !== index));
  };
  const move = (i: number, j: number) => {
    const next = images.slice();
    next.splice(j, 0, next.splice(i, 1)[0]!);
    onChange(next);
  };
  return (
    <div className="plus-grid plus-wide plus-image-list">
      <div className="plus-row">
        {!single && (
          <Typography component="h3" variant="subtitle1">
            {t.gallery}
          </Typography>
        )}
        {images.length < 100 && (
          <Button
            ref={choose}
            onClick={() => setOpen(true)}
            variant="outlined"
            startIcon={<AddPhotoAlternateOutlined />}
          >
            {t.chooseImage}
          </Button>
        )}
      </div>
      {images.map((image, index) => (
        <div className="plus-row plus-image-row" key={image.id}>
          <div className="plus-image-info">
            <Thumbnail item={image} />
            <div>
              {!single && index === 0 && <strong>{t.mainImage}</strong>}
              <bdi>{image.title || image.alt || '#' + image.id}</bdi>
            </div>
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
              ref={(node) => {
                unlinkButtons.current[index] = node;
              }}
              size="small"
              color="inherit"
              startIcon={<LinkOffOutlined />}
              onClick={() => unlink(index)}
            >
              {unlinkLabel || t.unlinkImage}
            </Button>
          </div>
        </div>
      ))}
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
