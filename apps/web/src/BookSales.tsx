import { useEffect, useMemo, useState } from 'react';
import {
  Alert,
  Autocomplete,
  Box,
  Button,
  LinearProgress,
  Paper,
  Stack,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableRow,
  TextField,
  Typography,
} from '@mui/material';
import { getAppCopy, translate as tr, type AppLocale } from './i18n';
import './BookSales.css';

type Book = {
  key: string;
  sku?: string;
  label?: string;
  currency: string;
  orderCount: number;
  lineCount: number;
  totals: { netMerchandiseMinor: string; grossSalesMinor: string; discountMinor: string };
};
type BookDay = Book & { date: string };

export async function loadBreakdown<Item>(
  query: Record<string, string>,
  signal: AbortSignal,
): Promise<Item[]> {
  const response = await fetch('/api/v1/analytics/breakdown', {
    method: 'POST',
    credentials: 'include',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(query),
    signal,
  });
  if (!response.ok) throw new Error('ANALYTICS_LOAD_FAILED');
  const { breakdown } = (await response.json()) as { breakdown: { items: Item[] } };
  return breakdown.items;
}

const identity = (book: Book) => book.currency + '|' + book.key;
const describe = (book: Book) =>
  [
    book.label,
    book.sku && 'SKU ' + book.sku,
    !book.key.startsWith('name:') && !book.key.startsWith('sku:') && '#' + book.key,
    book.currency,
  ]
    .filter(Boolean)
    .join(' · ');

export function BookSales({
  items,
  locale,
  query,
  formatMoney,
}: {
  items: Book[];
  locale: AppLocale;
  query: Record<string, string> | undefined;
  formatMoney: (value: string, currency: string, locale: AppLocale) => string;
}) {
  const [selected, setSelected] = useState<string | null>(null);
  const books = useMemo(
    () =>
      [...items].sort(
        (a, b) => b.lineCount - a.lineCount || describe(a).localeCompare(describe(b), locale),
      ),
    [items, locale],
  );
  const book = books.find((item) => identity(item) === selected) ?? null;
  const t = getAppCopy(locale);
  const [trend, setTrend] = useState<BookDay[] | 'error' | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    setTrend(null);
    if (!book || !query) return;
    const controller = new AbortController();
    const { signal } = controller;
    void loadBreakdown<BookDay>(
      { ...query, currency: book.currency, dimension: 'product', dailyProductKey: book.key },
      signal,
    )
      .then((days) => {
        if (!signal.aborted) setTrend(days);
      })
      .catch(() => {
        if (!signal.aborted) setTrend('error');
      });
    return () => controller.abort();
  }, [book, query, attempt]);

  if (!query || !books.length) return null;
  const maxUnits = Array.isArray(trend)
    ? trend.reduce((max, day) => Math.max(max, day.lineCount), 1)
    : 1;

  return (
    <Paper variant="outlined" component="section" className="book-sales" data-testid="book-sales">
      <Box className="book-sales__heading">
        <Box>
          <Typography component="h2" variant="h6">
            {tr(locale, 'bookSales.title')}
          </Typography>
          <Typography variant="body2" color="text.secondary">
            {tr(locale, 'bookSales.basis')}
          </Typography>
        </Box>
        <Autocomplete
          options={books}
          value={book}
          size="small"
          fullWidth
          getOptionKey={identity}
          getOptionLabel={describe}
          noOptionsText={tr(locale, 'bookSales.noMatches')}
          clearText={t.resetFilters}
          onChange={(_, value) => {
            setTrend(null);
            setSelected(value ? identity(value) : null);
          }}
          renderInput={(params) => <TextField {...params} label={tr(locale, 'bookSales.choose')} />}
        />
      </Box>
      {book && (
        <>
          <Box component="dl" className="book-sales__metrics" data-testid="book-sales-totals">
            {[
              [tr(locale, 'bookSales.units'), book.lineCount.toLocaleString('en-US')],
              [t.ordersCount, book.orderCount.toLocaleString('en-US')],
              [
                tr(locale, 'inline.app.grossSales'),
                formatMoney(book.totals.grossSalesMinor, book.currency, locale),
              ],
              [t.discount, formatMoney(book.totals.discountMinor, book.currency, locale)],
              [
                tr(locale, 'bookSales.sales'),
                formatMoney(book.totals.netMerchandiseMinor, book.currency, locale),
              ],
            ].map(([label, value]) => (
              <Box key={label}>
                <Typography component="dt" variant="body2" color="text.secondary">
                  {label}
                </Typography>
                <Typography component="dd" variant="h6">
                  <bdi dir="ltr">{value}</bdi>
                </Typography>
              </Box>
            ))}
          </Box>
          {trend === 'error' ? (
            <Alert
              severity="error"
              action={<Button onClick={() => setAttempt((n) => n + 1)}>{t.retry}</Button>}
            >
              {t.analyticsError}
            </Alert>
          ) : trend === null ? (
            <LinearProgress aria-label={t.loading} />
          ) : trend.length === 0 ? (
            <Alert severity="info">{t.noAnalytics}</Alert>
          ) : (
            <TableContainer className="book-sales__trend" data-testid="book-sales-trend">
              <Table size="small" stickyHeader aria-label={tr(locale, 'bookSales.daily')}>
                <TableHead>
                  <TableRow>
                    <TableCell>{tr(locale, 'bookSales.day')}</TableCell>
                    <TableCell>{tr(locale, 'bookSales.units')}</TableCell>
                    <TableCell>{t.ordersCount}</TableCell>
                    <TableCell>{tr(locale, 'bookSales.sales')}</TableCell>
                  </TableRow>
                </TableHead>
                <TableBody>
                  {trend.map((day) => (
                    <TableRow key={day.date}>
                      <TableCell>
                        <bdi dir="ltr">{day.date}</bdi>
                      </TableCell>
                      <TableCell>
                        <Stack className="book-sales__units">
                          {day.lineCount.toLocaleString('en-US')}
                          <LinearProgress
                            variant="determinate"
                            aria-hidden="true"
                            value={(day.lineCount / maxUnits) * 100}
                          />
                        </Stack>
                      </TableCell>
                      <TableCell>{day.orderCount.toLocaleString('en-US')}</TableCell>
                      <TableCell>
                        <bdi dir="ltr">
                          {formatMoney(day.totals.netMerchandiseMinor, book.currency, locale)}
                        </bdi>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </TableContainer>
          )}
          <Typography variant="caption" color="text.secondary">
            {tr(locale, 'bookSales.overview')}
          </Typography>
        </>
      )}
    </Paper>
  );
}
