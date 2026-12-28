import './PlusProducts.css';
import { useState } from 'react';
import {
  Button,
  Chip,
  Menu,
  MenuItem,
  Checkbox,
  Paper,
  TextField,
  Typography,
} from '@mui/material';
import Add from '@mui/icons-material/Add';
import {
  count,
  listPath,
  sampleProduct,
  samplePage,
  usePlus,
  useQuery,
  type Page,
  type Product,
  type Term,
} from './wooPlus';
import { statusLabels, stockLabels } from './plusProduct';
import { Pager, QueryState, Thumbnail } from './PlusCommon';
import { Selector, TermPicker } from './PlusPickers';
import { PlusProductEditor } from './PlusProductEditor';

const columns = [
  'image',
  'sku',
  'type',
  'price',
  'stockStatus',
  'status',
  'categories',
  'authors',
  'brands',
] as const;
type Column = (typeof columns)[number];

type Filters = {
  search: string;
  status: string;
  stockStatus: string;
  sort: string;
  categories: Term[];
  authors: Term[];
  brands: Term[];
};
const initial: Filters = {
  search: '',
  status: '',
  stockStatus: '',
  sort: '',
  categories: [],
  authors: [],
  brands: [],
};

function amount(value: string) {
  const [whole, decimals] = value.split('.');
  if (!whole || !/^\d+$/u.test(whole)) return value;
  return BigInt(whole).toLocaleString('en-US') + (decimals ? '.' + decimals : '');
}

export function PlusProducts({
  create,
  initialFilter,
}: {
  create: boolean;
  initialFilter?: { resource: 'categories' | 'authors' | 'brands'; item: Term } | undefined;
}) {
  const { t, preview, onPlans } = usePlus();
  const [draft, setDraft] = useState<Filters>(
    initialFilter ? { ...initial, [initialFilter.resource]: [initialFilter.item] } : initial,
  );
  const [filters, setFilters] = useState(draft);
  const [page, setPage] = useState(1);
  const [visible, setVisible] = useState<Column[]>(columns.slice(0, 7));
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const [editor, setEditor] = useState<number | null>(create ? 0 : null);
  const query = useQuery<Page<Product>>(
    listPath('products', page, {
      search: filters.search.trim(),
      status: filters.status,
      stockStatus: filters.stockStatus,
      sort: filters.sort,
      categoryId: String(filters.categories[0]?.id ?? ''),
      authorId: String(filters.authors[0]?.id ?? ''),
      brandId: String(filters.brands[0]?.id ?? ''),
    }),
    samplePage([sampleProduct(t)]),
  );
  const selected = columns.filter((c) => visible.includes(c));
  const columnLabel = (key: Column) => (key === 'sku' ? 'SKU' : t[key]);
  const cell = (key: Column, item: Product) => {
    switch (key) {
      case 'image':
        return <Thumbnail item={item.images[0]} />;
      case 'price':
        return (
          <bdi dir="ltr" className="plus-figure">
            {item.salePrice ? (
              <>
                <del>{amount(item.regularPrice)}</del> {amount(item.salePrice)}
              </>
            ) : (
              amount(item.regularPrice) || '—'
            )}
          </bdi>
        );
      case 'stockStatus':
        return (
          <bdi className="plus-figure">
            {stockLabels(t)[item.stockStatus] || item.stockStatus}{' '}
            {item.stockQuantity !== null && count(item.stockQuantity)}
          </bdi>
        );
      case 'status':
        return (
          <Chip
            size="small"
            color={item.status === 'publish' ? 'success' : 'default'}
            label={statusLabels(t)[item.status] || item.status}
          />
        );
      case 'type':
        return item.type === 'simple'
          ? t.simple
          : item.type === 'variable'
            ? t.variable
            : item.type;
      case 'categories':
      case 'authors':
      case 'brands':
        return item[key].map((term) => term.name).join(', ') || '—';
      case 'sku':
        return <bdi className="plus-figure">{item.sku || '—'}</bdi>;
    }
  };
  return (
    <div className="plus-grid">
      <Paper variant="outlined" className="plus-card">
        <div className="plus-row">
          <Typography component="h2">{t.products}</Typography>
          <div className="plus-actions">
            <Button onClick={(e) => (preview ? onPlans() : setAnchor(e.currentTarget))}>
              {t.columns}
            </Button>
            <Menu anchorEl={anchor} open={!!anchor} onClose={() => setAnchor(null)}>
              {columns.map((c) => (
                <MenuItem
                  key={c}
                  onClick={() =>
                    setVisible((v) => (v.includes(c) ? v.filter((k) => k !== c) : [...v, c]))
                  }
                >
                  <Checkbox tabIndex={-1} checked={visible.includes(c)} />
                  {columnLabel(c)}
                </MenuItem>
              ))}
            </Menu>
            <Button
              data-testid="plus-new-product"
              variant="contained"
              startIcon={<Add />}
              onClick={() => (preview ? onPlans() : setEditor(0))}
            >
              {t.newProduct}
            </Button>
          </div>
        </div>
        <form
          className="plus-product-filters"
          onSubmit={(e) => {
            e.preventDefault();
            if (preview) return onPlans();
            setFilters(draft);
            setPage(1);
          }}
        >
          <TextField
            size="small"
            label={t.searchProduct}
            value={draft.search}
            onChange={(e) => setDraft({ ...draft, search: e.target.value.slice(0, 120) })}
          />
          <Selector
            label={t.status}
            value={draft.status}
            options={{ '': t.all, ...statusLabels(t) }}
            onChange={(status) => setDraft({ ...draft, status })}
          />
          <Selector
            label={t.stockStatus}
            value={draft.stockStatus}
            options={{ '': t.all, ...stockLabels(t) }}
            onChange={(stockStatus) => setDraft({ ...draft, stockStatus })}
          />
          <Selector
            label={t.sort}
            value={draft.sort}
            options={{ '': t.newest, name: t.alphabetical, oldest: t.oldest }}
            onChange={(sort) => setDraft({ ...draft, sort })}
          />
          {(['categories', 'authors', 'brands'] as const).map((resource) => (
            <TermPicker
              key={resource}
              resource={resource}
              value={draft[resource]}
              onChange={(items) => setDraft({ ...draft, [resource]: items })}
            />
          ))}
          <div className="plus-actions">
            <Button variant="contained" type="submit">
              {t.apply}
            </Button>
            <Button
              onClick={() => {
                if (preview) return onPlans();
                setFilters(initial);
                setDraft(initial);
                setPage(1);
              }}
            >
              {t.reset}
            </Button>
          </div>
        </form>
      </Paper>
      <QueryState query={query} />
      {query.data && (
        <Paper variant="outlined" className="plus-card">
          <div className="plus-table" tabIndex={0}>
            <table>
              <thead>
                <tr>
                  <th>{t.productName}</th>
                  {selected.map((c) => (
                    <th key={c}>{columnLabel(c)}</th>
                  ))}
                  <th>{t.edit}</th>
                </tr>
              </thead>
              <tbody>
                {query.data.items.map((item) => (
                  <tr key={item.id}>
                    <td className="plus-wrap">
                      <strong>
                        <bdi>{item.name}</bdi>
                      </strong>
                    </td>
                    {selected.map((c) => (
                      <td
                        key={c}
                        className={
                          ['authors', 'categories', 'brands'].includes(c) ? 'plus-wrap' : ''
                        }
                      >
                        {cell(c, item)}
                      </td>
                    ))}
                    <td>
                      {['simple', 'variable'].includes(item.type) &&
                      ['draft', 'publish', 'private', 'pending'].includes(item.status) ? (
                        <Button
                          variant="outlined"
                          size="small"
                          onClick={() => (preview ? onPlans() : setEditor(item.id))}
                        >
                          {t.edit}
                        </Button>
                      ) : (
                        t.viewOnly
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <Pager page={query.data} setPage={setPage} />
        </Paper>
      )}
      {editor !== null && <PlusProductEditor productId={editor} close={() => setEditor(null)} />}
    </div>
  );
}
