import './PlusCommon.css';
import { useEffect, type ReactNode } from 'react';
import { Alert, Button, DialogTitle, IconButton, LinearProgress, Typography } from '@mui/material';
import Close from '@mui/icons-material/Close';
import ImageOutlined from '@mui/icons-material/ImageOutlined';
import { count, usePlus, type Page, type Media } from './wooPlus';

export function PlusDialogTitle({
  children,
  onClose,
  disabled = false,
}: {
  children: ReactNode;
  onClose: () => void;
  disabled?: boolean;
}) {
  const { t } = usePlus();
  return (
    <header className="plus-dialog-header">
      <DialogTitle>{children}</DialogTitle>
      <IconButton aria-label={t.closeDialog} onClick={onClose} disabled={disabled}>
        <Close fontSize="small" />
      </IconButton>
    </header>
  );
}

export function QueryState({
  query,
}: {
  query: { loading: boolean; error: string | undefined; reload: () => void };
}) {
  const { t } = usePlus();
  return query.loading ? (
    <LinearProgress aria-label={t.loading} />
  ) : query.error ? (
    <Alert severity="warning" action={<Button onClick={query.reload}>{t.retry}</Button>}>
      {query.error}
    </Alert>
  ) : null;
}
export function Pager({ page, setPage }: { page: Page<unknown>; setPage: (page: number) => void }) {
  const { t } = usePlus();
  useEffect(() => {
    // Deleting the last item on a page can leave the current page beyond the new end.
    if (!page.items.length && page.page > 1 && page.page > page.pages) {
      setPage(Math.max(1, page.pages));
    }
  }, [page.items.length, page.page, page.pages, setPage]);
  return (
    <div className="plus-row">
      <Typography variant="body2" color="text.secondary" className="plus-figure">
        {page.total ? count(page.total) : t.noResults}
      </Typography>
      {(page.pages > 1 || page.page > 1) && (
        <div className="plus-actions">
          <Button disabled={page.page <= 1} onClick={() => setPage(page.page - 1)}>
            {t.previous}
          </Button>
          <bdi dir="ltr">
            {count(page.page)} / {count(page.pages)}
          </bdi>
          <Button disabled={page.page >= page.pages} onClick={() => setPage(page.page + 1)}>
            {t.next}
          </Button>
        </div>
      )}
    </div>
  );
}
export function Thumbnail({ item }: { item: Media | null | undefined }) {
  return (
    <span className="plus-thumb">
      {item && (item.thumbnail || item.url) ? (
        <img
          src={item.thumbnail || item.url}
          alt={item.alt}
          referrerPolicy="no-referrer"
          loading="lazy"
          decoding="async"
          onError={(e) => {
            e.currentTarget.hidden = true;
          }}
        />
      ) : (
        <ImageOutlined />
      )}
    </span>
  );
}
