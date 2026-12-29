import './PlusDelete.css';
import { useEffect, useId, useRef, useState } from 'react';
import {
  Alert,
  Button,
  Checkbox,
  Dialog,
  DialogActions,
  DialogContent,
  FormControlLabel,
  LinearProgress,
  Typography,
} from '@mui/material';
import DeleteOutline from '@mui/icons-material/DeleteOutline';
import { PlusDialogTitle, QueryState, Thumbnail } from './PlusCommon';
import {
  count,
  usePlus,
  useQuery,
  useWrite,
  type Media,
  type Operation,
  type PlusCopy,
  type Product,
  type ProductRow,
  type Taxonomy,
  type Term,
} from './wooPlus';

type Target =
  | { resource: 'products'; item: ProductRow }
  | { resource: 'media'; item: Media }
  | { resource: Taxonomy; item: Term }
  | { operation: Operation };

export function deleteLabel(t: PlusCopy, resource: string) {
  switch (resource) {
    case 'products':
      return t.deleteProduct;
    case 'media':
      return t.deleteMedia;
    case 'categories':
      return t.deleteCategory;
    case 'authors':
      return t.deleteAuthor;
    case 'brands':
      return t.deleteBrand;
    default:
      return t.delete;
  }
}

function describe(
  target: Target,
  product?: Product,
): {
  id?: number;
  name: string;
  image?: Media | null | undefined;
  sku?: string;
  count?: number;
  version?: string | undefined;
} {
  if ('operation' in target) return { name: target.operation.summary };
  if (target.resource === 'media') {
    const { title, alt } = target.item;
    return { ...target.item, name: title || alt, image: target.item };
  }
  if (target.resource === 'products') {
    const { id, name, sku, images } = product ?? target.item;
    return { id, name, sku, image: images[0], version: product?.version };
  }
  return target.item;
}

function DeleteDialog({ target, close }: { target: Target; close: () => void }) {
  const { t, locale } = usePlus();
  const descriptionId = useId();
  const [acknowledged, setAcknowledged] = useState(false);
  const mutation = useWrite();
  const cancelButton = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (mutation.error && !mutation.busy) cancelButton.current?.focus();
  }, [mutation.error, mutation.busy]);
  const retry = 'operation' in target ? target.operation : null;
  const resource = 'operation' in target ? target.operation.resource : target.resource;
  const isProduct = resource === 'products';
  const isFile = resource === 'media';
  // Product rows are compact. Fetch only the selected product's version for confirmation.
  const query = useQuery<Product>(
    'item' in target && isProduct ? 'products/' + target.item.id : null,
  );
  const item = describe(target, query.data);
  const linked = (item.count ?? 0) > 0;
  const version = item.version;
  const canSubmit =
    !mutation.busy &&
    (!mutation.error || mutation.canRetry) &&
    !linked &&
    !query.loading &&
    !query.error &&
    (retry || version) &&
    (!isFile || acknowledged);
  const cancel = () => {
    if (!mutation.busy) close();
  };
  const confirm = async () => {
    if (!canSubmit) return;
    const result = retry
      ? await mutation.write(resource, {}, retry.operationId, true)
      : await mutation.write(resource, { id: item.id, version, action: 'delete' });
    if (result) close();
  };

  return (
    <Dialog
      open
      fullWidth
      className="plus-dialog plus-delete-dialog"
      dir={locale === 'ar' ? 'rtl' : 'ltr'}
      aria-describedby={descriptionId}
      onClose={cancel}
    >
      <PlusDialogTitle onClose={cancel} disabled={mutation.busy}>
        {deleteLabel(t, resource)}
      </PlusDialogTitle>
      <DialogContent>
        <div className="plus-grid">
          <div className="plus-delete-item">
            {item.image && <Thumbnail item={item.image} />}
            <div>
              <strong>
                <bdi>{item.name || '#' + item.id}</bdi>
              </strong>
              <Typography component="div" variant="body2" color="text.secondary">
                {item.id && <bdi dir="ltr">#{item.id}</bdi>}
                {item.sku && <bdi dir="ltr"> · SKU {item.sku}</bdi>}
                {item.count !== undefined && (
                  <>
                    {' '}
                    · {t.linkedProducts} <bdi>{count(item.count)}</bdi>
                  </>
                )}
                {retry && <bdi>{retry.operationId}</bdi>}
              </Typography>
            </div>
          </div>
          <Typography id={descriptionId} variant="body2">
            {isProduct ? t.trashHelp : isFile ? t.deleteMediaHelp : t.deleteTermHelp}
          </Typography>
          {isFile && (
            <FormControlLabel
              className="plus-delete-ack"
              control={
                <Checkbox
                  checked={acknowledged}
                  disabled={mutation.busy}
                  onChange={(event) => setAcknowledged(event.target.checked)}
                />
              }
              label={t.deleteAcknowledge}
            />
          )}
          {linked && <Alert severity="warning">{t.deleteTermLinked}</Alert>}
          {mutation.error ? (
            <Alert severity="error">{mutation.error}</Alert>
          ) : (
            <QueryState query={query} />
          )}
        </div>
      </DialogContent>
      {mutation.busy && <LinearProgress aria-label={t.loading} />}
      <DialogActions>
        <Button ref={cancelButton} autoFocus disabled={mutation.busy} onClick={cancel}>
          {t.cancel}
        </Button>
        <Button
          data-testid="plus-confirm-delete"
          variant="contained"
          color="error"
          disabled={!canSubmit}
          onClick={() => void confirm()}
        >
          {isProduct ? t.trash : t.deleteForever}
        </Button>
      </DialogActions>
    </Dialog>
  );
}

export function PlusDelete(props: Target) {
  const { t, preview, onPlans } = usePlus();
  const [target, setTarget] = useState<Target | null>(null);
  const retry = 'operation' in props;
  const resource = retry ? props.operation.resource : props.resource;
  const name = retry
    ? props.operation.summary
    : props.resource === 'media'
      ? props.item.title || props.item.alt
      : props.item.name;
  return (
    <>
      <Button
        size="small"
        className="plus-delete-trigger"
        color="error"
        startIcon={<DeleteOutline />}
        data-testid={
          'plus-delete-' + resource + '-' + (retry ? props.operation.operationId : props.item.id)
        }
        aria-label={(retry ? t.retryOperation : deleteLabel(t, resource)) + ' ' + (name || '')}
        onClick={() => (preview ? onPlans() : setTarget(props))}
      >
        {retry ? t.retryOperation : t.delete}
      </Button>
      {target && <DeleteDialog target={target} close={() => setTarget(null)} />}
    </>
  );
}
