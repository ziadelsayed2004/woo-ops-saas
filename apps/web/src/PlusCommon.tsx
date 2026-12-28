import './PlusCommon.css';
import { Alert, Button, LinearProgress, Typography } from '@mui/material';
import ImageOutlined from '@mui/icons-material/ImageOutlined';
import { count, usePlus, type Page, type Media } from './wooPlus';

export function QueryState({
  query,
}: {
  query: { loading: boolean; error: string | undefined; reload: () => void };
}) {
  const { t } = usePlus();
  return query.loading ? (
    <LinearProgress />
  ) : query.error ? (
    <Alert severity="warning" action={<Button onClick={query.reload}>{t.retry}</Button>}>
      {query.error}
    </Alert>
  ) : null;
}
export function Pager({ page, setPage }: { page: Page<unknown>; setPage: (page: number) => void }) {
  const { t } = usePlus();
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
