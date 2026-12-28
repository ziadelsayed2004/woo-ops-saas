import './PlusProductEditor.css';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import {
  Alert,
  Button,
  Checkbox,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  FormControlLabel,
  LinearProgress,
  TextField,
  Typography,
} from '@mui/material';
import { ImageList, Selector, TermPicker } from './PlusPickers';
import { usePlus, useQuery, useWrite, type Product, type Variation } from './wooPlus';
import {
  blankProduct,
  blankVariation,
  productPayload,
  validateProduct,
  statusLabels,
  visibilityLabels,
  backorderLabels,
  reviewFields,
  uniqueOptions,
  stockLabels,
} from './plusProduct';
import { QueryState, Thumbnail } from './PlusCommon';

type EditProps = { item: Product; change: (patch: Partial<Product>) => void };
function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="plus-editor-section">
      <Typography component="h3" variant="subtitle1">
        {title}
      </Typography>
      <div className="plus-form">{children}</div>
    </section>
  );
}
function Flag({
  label,
  checked,
  onChange,
  disabled = false,
}: {
  label: string;
  checked: boolean;
  disabled?: boolean;
  onChange: (value: boolean) => void;
}) {
  return (
    <FormControlLabel
      label={label}
      control={
        <Checkbox
          checked={checked}
          disabled={disabled}
          onChange={(e) => onChange(e.target.checked)}
        />
      }
    />
  );
}
function TextArea({
  label,
  value,
  onChange,
  maxLength,
}: {
  label: string;
  value: string;
  onChange: (text: string) => void;
  maxLength: number;
}) {
  const ref = useRef<HTMLTextAreaElement | null>(null);
  const { t } = usePlus();
  const format = (tag: string) => {
    const node = ref.current;
    if (!node) return;
    const { selectionStart: start, selectionEnd: end } = node;
    const prefix = '<' + tag + '>';
    const replacement =
      value.slice(0, start) +
      prefix +
      value.slice(start, end) +
      '</' +
      tag +
      '>' +
      value.slice(end);
    if (replacement.length > maxLength) return;
    onChange(replacement);
    window.requestAnimationFrame(() => {
      node.focus();
      node.setSelectionRange(start + prefix.length, end + prefix.length);
    });
  };
  return (
    <div className="plus-wide plus-grid">
      <div className="plus-actions">
        <Button size="small" onClick={() => format('strong')}>
          <strong>{t.bold}</strong>
        </Button>
        <Button size="small" onClick={() => format('em')}>
          <em>{t.italic}</em>
        </Button>
        <Button size="small" onClick={() => format('h3')}>
          {t.heading}
        </Button>
        <Typography variant="caption" color="text.secondary">
          {t.formatHint}
        </Typography>
      </div>
      <TextField
        size="small"
        label={label}
        multiline
        inputRef={ref}
        minRows={3}
        maxRows={10}
        slotProps={{ htmlInput: { maxLength } }}
        value={value}
        onChange={(e) => onChange(e.target.value)}
      />
    </div>
  );
}

function PriceFields({
  item,
  change,
  required,
}: {
  item: Pick<Product, 'regularPrice' | 'salePrice'>;
  change: (patch: Partial<Pick<Product, 'regularPrice' | 'salePrice'>>) => void;
  required: boolean;
}) {
  const { t } = usePlus();
  return (
    <>
      {(['regularPrice', 'salePrice'] as const).map((field) => (
        <TextField
          key={field}
          size="small"
          required={required && field === 'regularPrice'}
          label={t[field]}
          value={item[field]}
          slotProps={{ htmlInput: { inputMode: 'decimal', dir: 'ltr' } }}
          onChange={(e) => change({ [field]: e.target.value.trim() })}
        />
      ))}
    </>
  );
}

function ProductOptions({ item, change }: EditProps) {
  const { t } = usePlus();
  const attributes = item.attributes;
  const variations = item.variations;
  const updateAttribute = (index: number, patch: Partial<Product['attributes'][number]>) =>
    change({ attributes: attributes.map((a, i) => (i === index ? { ...a, ...patch } : a)) });
  const updateVariation = (index: number, patch: Partial<Variation>) =>
    change({ variations: variations.map((v, i) => (i === index ? { ...v, ...patch } : v)) });
  const chosen = attributes.filter((a) => a.variation && a.name && uniqueOptions(a.options).length);
  const variable = item.type === 'variable';
  return (
    <>
      <Section title={t.attributes}>
        {attributes.map((attr, index) => (
          <div key={index} className="plus-wide plus-form plus-item">
            <TextField
              size="small"
              required
              label={t.name}
              value={attr.name}
              onChange={(e) => updateAttribute(index, { name: e.target.value })}
            />
            <TextField
              size="small"
              required
              label={t.options}
              helperText={t.optionExample}
              value={attr.options.join(',')}
              onChange={(e) => updateAttribute(index, { options: e.target.value.split(/[,،]/u) })}
            />
            {variable && (
              <Flag
                label={t.forVariation}
                checked={attr.variation}
                onChange={(variation) => updateAttribute(index, { variation })}
              />
            )}
            <Button
              color="error"
              onClick={() => change({ attributes: attributes.filter((_, i) => i !== index) })}
            >
              {t.remove}
            </Button>
          </div>
        ))}
        <div className="plus-wide">
          <Button
            variant="outlined"
            disabled={attributes.length >= 40}
            onClick={() =>
              change({
                attributes: [...attributes, { name: '', options: [], variation: variable }],
              })
            }
          >
            {t.addAttribute}
          </Button>
        </div>
      </Section>
      {variable && (
        <Section title={t.variations}>
          {!chosen.length && (
            <Alert className="plus-wide" severity="info">
              {t.variationHint}
            </Alert>
          )}
          {variations.map((row, index) => (
            <div key={row.id || 'new-' + index} className="plus-form plus-wide plus-item">
              <strong className="plus-wide">
                {t.variation} {index + 1}
              </strong>
              {chosen.map((attr, i) => (
                <Selector
                  key={i}
                  label={attr.name}
                  value={row.attributes[attr.name] || ''}
                  options={Object.fromEntries(uniqueOptions(attr.options).map((v) => [v, v]))}
                  onChange={(value) =>
                    updateVariation(index, {
                      attributes: { ...row.attributes, [attr.name]: value },
                    })
                  }
                />
              ))}
              <TextField
                size="small"
                required
                label="SKU"
                value={row.sku}
                onChange={(e) => updateVariation(index, { sku: e.target.value })}
              />
              <Flag
                label={t.manageStock}
                checked={row.manageStock}
                disabled={!!row.id}
                onChange={(manageStock) => updateVariation(index, { manageStock })}
              />
              <PriceFields
                item={row}
                required={item.status === 'publish'}
                change={(patch) => updateVariation(index, patch)}
              />
              <ImageList
                single
                images={row.image ? [row.image] : []}
                onChange={(images) => updateVariation(index, { image: images[0] ?? null })}
              />
              {!row.id && (
                <Button
                  color="error"
                  onClick={() => change({ variations: variations.filter((_, i) => i !== index) })}
                >
                  {t.remove}
                </Button>
              )}
            </div>
          ))}
          <div className="plus-wide">
            <Button
              variant="outlined"
              disabled={!chosen.length || variations.length >= 100}
              onClick={() => change({ variations: [...variations, blankVariation()] })}
            >
              {t.addVariation}
            </Button>
          </div>
        </Section>
      )}
    </>
  );
}
function EditProduct({ item, change }: EditProps) {
  const { t } = usePlus();
  const shipping = useQuery<{ items: { slug: string; name: string }[] }>('shipping-classes');
  const variable = item.type === 'variable';
  return (
    <>
      <Section title={t.details}>
        <TextField
          size="small"
          label={t.productName}
          required
          value={item.name}
          slotProps={{ htmlInput: { maxLength: 200 } }}
          onChange={(e) => change({ name: e.target.value })}
        />
        <TextField
          size="small"
          label="SKU"
          required
          value={item.sku}
          slotProps={{ htmlInput: { maxLength: 100, dir: 'ltr' } }}
          onChange={(e) => change({ sku: e.target.value })}
        />
        <Selector
          disabled={!!item.id || !!item.variations.length}
          label={t.type}
          value={item.type}
          options={{ simple: t.simple, variable: t.variable }}
          onChange={(type) =>
            change({
              type,
              regularPrice: '',
              salePrice: '',
              saleFrom: '',
              saleTo: '',
              attributes: item.attributes.map((a) => ({ ...a, variation: type === 'variable' })),
            })
          }
        />
        <TextField
          size="small"
          label={t.slug}
          value={item.slug}
          onChange={(e) => change({ slug: e.target.value })}
        />
        <Selector
          label={t.status}
          value={item.status}
          options={statusLabels(t)}
          onChange={(status) => change({ status })}
        />
        <Selector
          label={t.visibility}
          value={item.visibility}
          options={visibilityLabels(t)}
          onChange={(visibility) => change({ visibility })}
        />
        <Flag
          label={t.featured}
          checked={item.featured}
          onChange={(featured) => change({ featured })}
        />
      </Section>
      <Section title={t.pricingStock}>
        {!variable && (
          <>
            <PriceFields item={item} required={item.status === 'publish'} change={change} />
            {(['saleFrom', 'saleTo'] as const).map((field) => (
              <TextField
                key={field}
                size="small"
                type="date"
                slotProps={{ inputLabel: { shrink: true } }}
                label={t[field]}
                value={item[field]}
                onChange={(e) => change({ [field]: e.target.value })}
              />
            ))}
          </>
        )}
        <Flag
          disabled={!!item.id}
          label={t.manageStock}
          checked={item.manageStock}
          onChange={(manageStock) => change({ manageStock })}
        />
        <Selector
          label={t.backordersSetting}
          value={item.backorders}
          options={backorderLabels(t)}
          onChange={(backorders) => change({ backorders })}
        />
        {item.id > 0 && (
          <strong className="plus-wide">
            {stockLabels(t)[item.stockStatus] || item.stockStatus}{' '}
            {item.stockQuantity?.toLocaleString('en-US')}
          </strong>
        )}
        <Typography variant="body2" color="text.secondary" className="plus-wide">
          {t.stockHint}
        </Typography>
      </Section>
      <Section title={t.categoriesBrands}>
        {(['categories', 'authors', 'brands'] as const).map((resource) => (
          <TermPicker
            key={resource}
            resource={resource}
            multiple
            value={item[resource]}
            onChange={(selected) => change({ [resource]: selected })}
          />
        ))}
      </Section>
      <Section title={t.gallery}>
        <div className="plus-wide">
          <ImageList images={item.images} onChange={(images) => change({ images })} />
        </div>
      </Section>
      <ProductOptions item={item} change={change} />
      <Section title={t.description}>
        <TextArea
          label={t.shortDescription}
          maxLength={24000}
          value={item.shortDescription}
          onChange={(shortDescription) => change({ shortDescription })}
        />
        <TextArea
          label={t.description}
          maxLength={100000}
          value={item.description}
          onChange={(description) => change({ description })}
        />
      </Section>
      <Section title={t.shipping}>
        {(['weight', 'length', 'width', 'height'] as const).map((field) => (
          <TextField
            key={field}
            size="small"
            label={t[field]}
            value={item[field]}
            slotProps={{ htmlInput: { inputMode: 'decimal', dir: 'ltr' } }}
            onChange={(e) => change({ [field]: e.target.value.trim() })}
          />
        ))}
        <QueryState query={shipping} />
        <Selector
          label={t.shippingClass}
          value={item.shippingClass}
          options={{
            [item.shippingClass]: item.shippingClass,
            '': t.none,
            ...Object.fromEntries((shipping.data?.items ?? []).map((c) => [c.slug, c.name])),
          }}
          onChange={(shippingClass) => change({ shippingClass })}
        />
      </Section>
    </>
  );
}

function ProductReview({ item, initial }: { item: Product; initial: Product }) {
  const { t } = usePlus();
  const before = reviewFields(initial, t);
  const after = reviewFields(item, t);
  const fields = Object.keys(after).filter((field) =>
    item.id ? after[field] !== before[field] : !!after[field],
  );
  return (
    <div className="plus-grid">
      <Alert severity={item.status === 'publish' ? 'warning' : 'info'}>{t.confirmHint}</Alert>
      <div className="plus-actions">
        <Thumbnail item={item.images[0]} />
        <strong>
          <bdi>{item.name}</bdi>
        </strong>
        <bdi>{item.sku}</bdi>
        <bdi>{statusLabels(t)[item.status]}</bdi>
      </div>
      <div className="plus-table" tabIndex={0}>
        <table>
          <thead>
            <tr>
              <th>{t.field}</th>
              {item.id > 0 && <th>{t.before}</th>}
              <th>{t.after}</th>
            </tr>
          </thead>
          <tbody>
            {fields.map((field) => (
              <tr key={field}>
                <th scope="row">{field}</th>
                {item.id > 0 && (
                  <td className="plus-wrap">
                    <bdi>{before[field] || '—'}</bdi>
                  </td>
                )}
                <td className="plus-wrap">
                  <bdi>{after[field] || '—'}</bdi>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function ProductForm({ snapshot, close }: { snapshot: Product; close: () => void }) {
  const { t, locale } = usePlus();
  const [initial] = useState(snapshot);
  const [item, setItem] = useState(initial);
  const [review, setReview] = useState(false);
  const [error, setError] = useState('');
  const mutation = useWrite();
  const changed = JSON.stringify(item) !== JSON.stringify(initial);
  const cancel = () => {
    if (!mutation.busy && (!changed || window.confirm(t.discard))) close();
  };
  const handleReview = () => {
    const validation = validateProduct(item, t);
    if (validation || !changed) {
      setError(validation || t.noChange);
      return;
    }
    setError('');
    setReview(true);
  };
  const save = async () => {
    if (await mutation.write('products', productPayload(item))) close();
  };
  const warning = review ? mutation.error : error;
  return (
    <Dialog
      open
      className="plus-dialog plus-dialog-wide"
      fullWidth

      dir={locale === 'ar' ? 'rtl' : 'ltr'}
      onClose={cancel}
    >
      <DialogTitle>{review ? t.review : item.id ? t.editProduct : t.newProduct}</DialogTitle>
      <DialogContent key={review ? 'review' : 'edit'}>
        {review ? (
          <ProductReview item={item} initial={initial} />
        ) : (
          <EditProduct
            item={item}
            change={(patch) => {
              setItem((prev) => ({ ...prev, ...patch }));
              setError('');
            }}
          />
        )}
      </DialogContent>
      {mutation.busy && <LinearProgress />}
      {warning && <Alert severity="error">{warning}</Alert>}
      <DialogActions>
        <Button disabled={mutation.busy} onClick={cancel}>
          {t.cancel}
        </Button>
        {review ? (
          <>
            <Button disabled={mutation.busy} onClick={() => setReview(false)}>
              {t.back}
            </Button>
            <Button
              data-testid="plus-confirm"
              variant="contained"
              disabled={mutation.busy}
              onClick={() => void save()}
            >
              {item.status === 'publish' ? t.confirmPublish : t.confirm}
            </Button>
          </>
        ) : (
          <Button variant="contained" data-testid="plus-save" onClick={handleReview}>
            {t.review}
          </Button>
        )}
      </DialogActions>
    </Dialog>
  );
}

export function PlusProductEditor({ productId, close }: { productId: number; close: () => void }) {
  const { t, locale } = usePlus();
  const [snapshot, setSnapshot] = useState<Product>();
  const query = useQuery<Product>(productId && !snapshot ? 'products/' + productId : null);
  useEffect(() => {
    if (query.data) setSnapshot(query.data);
  }, [query.data]);
  if (!productId || snapshot)
    return <ProductForm snapshot={snapshot ?? blankProduct()} close={close} />;
  return (
    <Dialog
      open
      className="plus-dialog plus-dialog-wide"
      fullWidth

      dir={locale === 'ar' ? 'rtl' : 'ltr'}
      onClose={close}
    >
      <DialogTitle>{t.editProduct}</DialogTitle>
      <DialogContent>
        <QueryState query={query} />
      </DialogContent>
      <DialogActions>
        <Button onClick={close}>{t.close}</Button>
      </DialogActions>
    </Dialog>
  );
}
