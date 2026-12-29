import './PlusTerms.css';
import { useState } from 'react';
import {
  Alert,
  Button,
  Dialog,
  DialogActions,
  DialogContent,
  LinearProgress,
  Paper,
  TextField,
  Typography,
} from '@mui/material';
import Add from '@mui/icons-material/Add';
import {
  count,
  listPath,
  samplePage,
  sampleTerm,
  usePlus,
  useQuery,
  useWrite,
  type Page,
  type Term,
  type Taxonomy,
  type PlusCopy,
} from './wooPlus';
import { ImageList, TermPicker } from './PlusPickers';
import { PlusDelete } from './PlusDelete';
import { Pager, PlusDialogTitle, QueryState, Thumbnail } from './PlusCommon';

const emptyTerm: Term = {
  id: 0,
  version: '',
  name: '',
  slug: '',
  description: '',
  parent: 0,
  count: 0,
  image: null,
};
const createLabel = (t: PlusCopy) => ({
  categories: t.newCategory,
  authors: t.newAuthor,
  brands: t.newBrand,
});
const editLabel = (t: PlusCopy) => ({
  categories: t.editCategory,
  authors: t.editAuthor,
  brands: t.editBrand,
});

type TermEditorProps = { resource: Taxonomy; initial: Term; related: Term[]; close: () => void };
function TermEditor({ resource, initial, related, close }: TermEditorProps) {
  const { t, locale } = usePlus();
  const [item, setItem] = useState(initial);
  const [parent, setParent] = useState<Term | undefined>(
    () =>
      related.find((x) => x.id === item.parent) ??
      (item.parent ? { ...emptyTerm, id: item.parent, name: '#' + item.parent } : undefined),
  );
  const mutation = useWrite();
  const [error, setError] = useState('');
  const changed = JSON.stringify(item) !== JSON.stringify(initial);
  const cancel = () => {
    if (!mutation.busy && (!changed || window.confirm(t.discard))) close();
  };
  const save = async () => {
    if (!item.name.trim()) return setError(t.missingName);
    const conflict = related.some(
      (other) =>
        other.id !== item.id &&
        ((other.parent === item.parent &&
          other.name.toLocaleLowerCase() === item.name.trim().toLocaleLowerCase()) ||
          (item.slug.trim() && other.slug === item.slug.trim())),
    );
    if (conflict) return setError(t.duplicateTerm);
    let cursor = parent;
    const seen = new Set<number>([item.id]);
    while (cursor) {
      if (seen.has(cursor.id)) return setError(t.invalidParent);
      seen.add(cursor.id);
      const id = cursor.parent;
      cursor = related.find((row) => row.id === id);
    }
    const { name, slug, description, id, version } = item;
    setError('');
    if (
      await mutation.write(resource, {
        name: name.trim(),
        slug: slug.trim(),
        description,
        parent: item.parent,
        imageId: item.image?.id ?? 0,
        ...(id ? { id, version } : {}),
      })
    )
      close();
  };
  return (
    <Dialog
      open
      fullWidth
      dir={locale === 'ar' ? 'rtl' : 'ltr'}
      className="plus-dialog"
      onClose={cancel}
    >
      <PlusDialogTitle onClose={cancel} disabled={mutation.busy}>
        {initial.id ? editLabel(t)[resource] : createLabel(t)[resource]}
      </PlusDialogTitle>
      <DialogContent>
        <fieldset className="plus-form plus-term-fields" disabled={mutation.busy}>
          <TextField
            autoFocus
            required
            label={t.name}
            size="small"
            slotProps={{ htmlInput: { maxLength: 200 } }}
            value={item.name}
            onChange={(e) => {
              setError('');
              setItem({ ...item, name: e.target.value });
            }}
          />
          <TextField
            label={t.slug}
            helperText={t.termHelp}
            size="small"
            slotProps={{ htmlInput: { maxLength: 600, dir: 'ltr' } }}
            value={item.slug}
            onChange={(e) => {
              setError('');
              setItem({ ...item, slug: e.target.value });
            }}
          />
          {resource === 'categories' && (
            <div className="plus-wide">
              <TermPicker
                resource={resource}
                label={t.parent}
                exclude={item.id}
                value={parent ? [parent] : []}
                onChange={([chosen]) => {
                  setError('');
                  setParent(chosen);
                  setItem({ ...item, parent: chosen?.id ?? 0 });
                }}
              />
              <Typography variant="caption" color="text.secondary">
                {t.parentHint}
              </Typography>
            </div>
          )}
          <TextField
            className="plus-wide"
            label={resource === 'authors' ? t.authorBio : t.description}
            value={item.description}
            onChange={(e) => setItem({ ...item, description: e.target.value })}
            size="small"
            multiline
            minRows={3}
            maxRows={8}
            slotProps={{ htmlInput: { maxLength: 10000 } }}
          />
          <div className="plus-wide plus-term-image">
            <strong>
              {resource === 'authors' ? t.photo : resource === 'brands' ? t.logo : t.image}
            </strong>
            <ImageList
              single
              images={item.image ? [item.image] : []}
              onChange={(images) => setItem({ ...item, image: images[0] ?? null })}
            />
          </div>
        </fieldset>
      </DialogContent>
      {mutation.busy && <LinearProgress />}
      {(error || mutation.error) && <Alert severity="error">{error || mutation.error}</Alert>}
      <DialogActions>
        <Button disabled={mutation.busy} onClick={cancel}>
          {t.cancel}
        </Button>
        <Button
          disabled={mutation.busy || !changed}
          variant="contained"
          data-testid="plus-save"
          onClick={() => void save()}
        >
          {t.saveStore}
        </Button>
      </DialogActions>
    </Dialog>
  );
}

// A parent can be on a different paginated results page. Retain its ID in that case.
function categoryRows(items: Term[]) {
  const remaining = new Set(items.map((row) => row.id));
  const rows: { item: Term; depth: number }[] = [];
  function append(item: Term, depth: number) {
    if (!remaining.delete(item.id)) return;
    rows.push({ item, depth });
    for (const child of items) if (child.parent === item.id) append(child, depth + 1);
  }
  for (const item of items) if (!remaining.has(item.parent)) append(item, 0);
  for (const item of items) append(item, 0);
  return rows;
}

type TermsProps = { resource: Taxonomy; create: boolean; viewProducts: (item: Term) => void };
export function PlusTerms({ resource, create, viewProducts }: TermsProps) {
  const { t, preview, onPlans } = usePlus();
  const [text, setText] = useState('');
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const [editor, setEditor] = useState<Term | null>(create ? emptyTerm : null);
  const example = { categories: t.sampleCategory, authors: t.sampleAuthor, brands: t.sampleBrand };
  const query = useQuery<Page<Term>>(
    listPath(resource, page, { search }),
    samplePage([sampleTerm(example[resource])]),
  );
  const items = query.data?.items ?? [];
  const rows =
    resource === 'categories' ? categoryRows(items) : items.map((item) => ({ item, depth: 0 }));
  return (
    <Paper variant="outlined" className="plus-card">
      <div className="plus-row">
        <Typography component="h2">{t[resource]}</Typography>
        <Button
          variant="contained"
          data-testid={'plus-new-' + resource}
          startIcon={<Add />}
          onClick={() => (preview ? onPlans() : setEditor(emptyTerm))}
        >
          {createLabel(t)[resource]}
        </Button>
      </div>
      <form
        className="plus-picker-search"
        onSubmit={(e) => {
          e.preventDefault();
          if (preview) return onPlans();
          setPage(1);
          setSearch(text.trim());
        }}
      >
        <TextField
          label={t.search}
          size="small"
          value={text}
          slotProps={{ htmlInput: { maxLength: 120 } }}
          onChange={(e) => setText(e.target.value)}
        />
        <Button variant="outlined" type="submit">
          {t.search}
        </Button>
      </form>
      <QueryState query={query} />
      {query.data && (
        <>
          <div className="plus-table" tabIndex={0}>
            <table>
              <thead>
                <tr>
                  <th>{t.name}</th>
                  <th>{t.slug}</th>
                  {resource === 'categories' && <th>{t.parent}</th>}
                  <th>{resource === 'authors' ? t.authorBio : t.description}</th>
                  <th>{t.linkedProducts}</th>
                  <th>{t.actions}</th>
                </tr>
              </thead>
              <tbody>
                {rows.map(({ item, depth }) => (
                  <tr key={item.id}>
                    <td className="plus-wrap">
                      <div className="plus-term-name">
                        {depth > 0 && (
                          <span aria-hidden="true">{'—'.repeat(Math.min(depth, 5))}</span>
                        )}
                        <Thumbnail item={item.image} />
                        <bdi>{item.name}</bdi>
                      </div>
                    </td>
                    <td className="plus-wrap">
                      <bdi>{item.slug}</bdi>
                    </td>
                    {resource === 'categories' && (
                      <td>
                        <bdi>
                          {item.parent
                            ? (items.find((term) => term.id === item.parent)?.name ??
                              '#' + item.parent)
                            : '—'}
                        </bdi>
                      </td>
                    )}
                    <td className="plus-wrap">
                      <bdi className="plus-term-summary">{item.description || '—'}</bdi>
                    </td>
                    <td>
                      <Button onClick={() => (preview ? onPlans() : viewProducts(item))}>
                        <span className="plus-figure">{count(item.count)}</span>&nbsp;{t.products}
                      </Button>
                    </td>
                    <td>
                      <div className="plus-catalog-actions">
                        <Button
                          size="small"
                          variant="outlined"
                          onClick={() => (preview ? onPlans() : setEditor(item))}
                        >
                          {t.edit}
                        </Button>
                        <PlusDelete resource={resource} item={item} />
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <Pager page={query.data} setPage={setPage} />
        </>
      )}
      {editor && (
        <TermEditor
          resource={resource}
          initial={editor}
          related={items}
          close={() => setEditor(null)}
        />
      )}
    </Paper>
  );
}
