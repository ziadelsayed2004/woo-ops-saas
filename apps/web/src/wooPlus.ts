import { createContext, useContext, useState, useEffect, useRef } from 'react';
import { getWooPlusCopy, type AppLocale } from './i18n';

export type PlusCopy = ReturnType<typeof getWooPlusCopy>;
export type Media = {
  id: number;
  version: string;
  url: string;
  thumbnail: string;
  alt: string;
  title: string;
};
export type Taxonomy = 'categories' | 'authors' | 'brands';
export type Term = {
  id: number;
  slug: string;
  name: string;
  description: string;
  parent: number;
  count: number;
  image: Media | null;
  version: string;
};
export type Attribute = { name: string; options: string[]; variation: boolean };
export type Variation = {
  id: number;
  sku: string;
  regularPrice: string;
  salePrice: string;
  image: Media | null;
  manageStock: boolean;
  attributes: Record<string, string>;
};
export type Product = {
  id: number;
  version: string;
  name: string;
  sku: string;
  slug: string;
  type: string;
  status: string;
  description: string;
  shortDescription: string;
  regularPrice: string;
  salePrice: string;
  saleFrom: string;
  saleTo: string;
  weight: string;
  length: string;
  width: string;
  height: string;
  shippingClass: string;
  visibility: string;
  featured: boolean;
  manageStock: boolean;
  backorders: string;
  stockStatus: string;
  stockQuantity: number | null;
  images: Media[];
  categories: Term[];
  authors: Term[];
  brands: Term[];
  attributes: Attribute[];
  variations: Variation[];
};
export type Operation = {
  operationId: string;
  resource: string;
  action?: 'delete';
  pluginVersion?: string;
  status: 'pending' | 'succeeded' | 'failed';
  id: number | null;
  actor: string;
  createdAt: string;
  summary: string;
  changes: { field: string; before: string; after: string }[];
  error: string | null;
  retryable: boolean;
};
export type ProductRow = Pick<
  Product,
  | 'id'
  | 'name'
  | 'sku'
  | 'type'
  | 'status'
  | 'regularPrice'
  | 'salePrice'
  | 'manageStock'
  | 'stockStatus'
  | 'stockQuantity'
  | 'images'
> &
  Record<Taxonomy, Pick<Term, 'id' | 'name'>[]>;
export type Page<T> = { items: T[]; total: number; page: number; pages: number };
export type Health = {
  version: string;
  wooVersion: string;
  wordpressVersion: string;
  storeUrl: string;
  authorSource: string;
  brandSource: string;
  stockReady: boolean;
  paymobAvailable: boolean;
  warnings: string[];
};
export type PlusSetupInfo = {
  source: 'environment' | 'saved' | 'none';
  connections: { id: string; storeUrl: string }[];
  connectionId?: string;
  issue?: string;
};
export type PlusSession = {
  locale: AppLocale;
  t: PlusCopy;
  preview: boolean;
  onPlans: () => void;
  onLocked: () => void;
  csrfToken: () => string;
  refresh: () => void;
  revision: number;
  notify: (text: string) => void;
};
export const PlusContext = createContext<PlusSession | null>(null);
export function usePlus() {
  const ctx = useContext(PlusContext);
  if (!ctx) throw Error('PLUS_CONTEXT');
  return ctx;
}
export const count = (number: number) => number.toLocaleString('en-US');
export const dateTime = (value: string, locale: AppLocale) =>
  new Date(value).toLocaleString(locale === 'ar' ? 'ar-EG-u-nu-latn' : 'en-GB', {
    dateStyle: 'medium',
    timeStyle: 'short',
  });
export function operationError(op: Operation, t: PlusCopy) {
  if (op.error === 'PLUS_PLUGIN_OUTDATED' && !op.pluginVersion) return t.deleteUnverified;
  const message = errorText(op.error ?? '', t);
  return op.pluginVersion ? message + ' (CodzHub Woo Plus ' + op.pluginVersion + ')' : message;
}

export function errorText(code: string, t: PlusCopy) {
  if (code.endsWith('TAXONOMY_UNAVAILABLE')) return t.mappedOff;
  if (code.endsWith('DUPLICATE_TERM')) return t.duplicateTerm;
  if (code.endsWith('INVALID_PARENT')) return t.invalidParent;
  if (code.endsWith('INVALID_IMAGE') || code.endsWith('IMAGE_DECODE_FAILED')) return t.fileError;
  if (code.endsWith('STALE_VERSION')) return t.stale;
  if (code.endsWith('DUPLICATE_SKU')) return t.duplicateSku;
  switch (code) {
    case 'UNSUPPORTED_MEDIA':
      return t.unsupportedMedia;
    case 'PLUS_PLUGIN_OUTDATED':
      return t.deleteUnavailable;
    case 'PLUS_DELETE_INVALID':
      return t.deleteInvalid;
    case 'PLUS_DELETE_UNVERIFIED':
      return t.deleteUnverified;
    case 'TERM_IN_USE':
      return t.deleteTermLinked;
    case 'DEFAULT_TERM':
      return t.deleteDefault;
    case 'MEDIA_IN_USE':
      return t.deleteMediaLinked;
    case 'TRASH_DISABLED':
      return t.trashDisabled;
    case 'DELETE_REJECTED':
      return t.deleteRejected;
    case 'MEDIA_NOT_FOUND':
    case 'PRODUCT_NOT_FOUND':
    case 'TERM_NOT_FOUND':
      return t.deleteMissing;
    case 'UNSUPPORTED_PRODUCT_TYPE':
      return t.viewOnly;
    case 'PLUS_NOT_CONFIGURED':
      return t.notConfigured;
    case 'PLUS_UNAUTHORIZED':
      return t.unauthorized;
    case 'PLUS_STORE_MISMATCH':
      return t.storeMismatch;
    case 'PLUS_NO_CONNECTION':
      return t.noConnection;
    case 'PLUS_INVALID_TOKEN':
      return t.invalidToken;
    case 'PLUS_TOKEN_REUSED':
      return t.tokenReused;
    case 'PLUS_PLUGIN_MISSING':
      return t.pluginMissing;
    case 'PLUS_KEY_UNAVAILABLE':
      return t.keyUnavailable;
    case 'PLUS_ENV_CONFIGURED':
      return t.environment;
    case 'PLUS_INVALID_RESPONSE':
      return t.invalidResponse;
    case 'PRODUCTS_UNAVAILABLE':
    case 'TERMS_UNAVAILABLE':
      return t.productReadError;
    case 'PLUS_INVALID':
      return t.invalid;
    default:
      return t.error;
  }
}
export const samplePage = <T>(items: T[]) => ({ items, page: 1, pages: 1, total: items.length });
export const sampleTerm = (name: string): Term => ({
  id: 1,
  slug: 'sample',
  name,
  description: '',
  parent: 0,
  count: 25,
  image: null,
  version: 'demo',
});
export function sampleProduct(t: PlusCopy): Product {
  return {
    id: 1,
    version: 'demo',
    name: t.sampleBook,
    sku: 'BK-101',
    slug: 'sample-book',
    type: 'simple',
    status: 'publish',
    description: '',
    shortDescription: '',
    regularPrice: '345',
    salePrice: '',
    saleFrom: '',
    saleTo: '',
    weight: '',
    length: '',
    width: '',
    height: '',
    shippingClass: '',
    visibility: 'visible',
    featured: false,
    manageStock: true,
    backorders: 'no',
    stockStatus: 'instock',
    stockQuantity: 35,
    images: [],
    categories: [sampleTerm(t.sampleCategory)],
    authors: [sampleTerm(t.sampleAuthor)],
    brands: [sampleTerm(t.sampleBrand)],
    attributes: [],
    variations: [],
  };
}
export const sampleHistory = (t: PlusCopy): Page<Operation> =>
  samplePage([
    {
      operationId: 'demo',
      resource: 'products',
      id: 1,
      actor: t.sampleUser,
      status: 'succeeded',
      createdAt: new Date().toISOString(),
      summary: t.sampleAction,
      changes: [],
      error: null,
      retryable: false,
    },
  ]);
export function listPath(
  resource: string,
  page: number,
  filters: Record<string, string> = {},
  perPage = 20,
) {
  const query = new URLSearchParams({ page: String(page), perPage: String(perPage) });
  for (const [k, v] of Object.entries(filters)) if (v) query.set(k, v);
  return resource + '?' + query;
}

export async function request<T>(
  session: PlusSession,
  path: string,
  signal: AbortSignal,
  body?: unknown,
): Promise<T> {
  if (session.preview) throw Error('PLUS_LOCKED');
  const response = await fetch('/api/v1/woo-plus/' + path, {
    signal: AbortSignal.any([signal, AbortSignal.timeout(body ? 45000 : 15000)]),
    cache: 'no-store',
    redirect: 'error',
    credentials: 'same-origin',
    ...(body
      ? {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-csrf-token': session.csrfToken() },
          body: JSON.stringify(body),
        }
      : {}),
  });
  const payload = await response.json();
  if (!response.ok) {
    const code = payload.error?.code || 'PLUS_UNAVAILABLE';
    if (response.status === 401 || response.status === 403 || code === 'PLUS_LOCKED')
      session.onLocked();
    throw Error(code);
  }
  return payload as T;
}

export function useQuery<T>(path: string | null, sample?: T) {
  const ctx = usePlus();
  const [tick, setTick] = useState(0);
  const [result, setResult] = useState<{ path: string; data?: T; error?: string }>();
  const [busy, setBusy] = useState(false);
  const { preview, revision } = ctx;
  useEffect(() => {
    if (!path || preview) return;
    const controller = new AbortController();
    setBusy(true);
    void request<T>(ctx, path, controller.signal)
      .then((data) => {
        if (!controller.signal.aborted) setResult({ path, data });
      })
      .catch((e: unknown) => {
        if (!controller.signal.aborted)
          setResult({
            path,
            error:
              e instanceof Error
                ? e.name === 'TimeoutError'
                  ? e.name
                  : e.message
                : 'PLUS_UNAVAILABLE',
          });
      })
      .finally(() => {
        if (!controller.signal.aborted) setBusy(false);
      });
    return () => controller.abort();
  }, [path, preview, tick, revision]);
  const current = result?.path === path ? result : undefined;
  return {
    data: preview ? sample : current?.data,
    loading: !preview && !!path && (busy || !current),
    errorCode: current?.error,
    error: current?.error ? errorText(current.error, ctx.t) : undefined,
    reload: () => (preview ? ctx.onPlans() : setTick((x) => x + 1)),
  };
}

export function useWrite() {
  const [canRetry, setCanRetry] = useState(false);
  const ctx = usePlus();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const last = useRef<{ payload: string; id: string; retryable?: boolean } | null>(null);
  const active = useRef<AbortController | null>(null);
  useEffect(() => () => active.current?.abort(), []);
  async function write(resource: string, data: unknown, specifiedId?: string, retry = false) {
    if (ctx.preview) {
      ctx.onPlans();
      return;
    }
    if (active.current) return;
    const controller = new AbortController();
    const { signal } = controller;
    active.current = controller;
    setBusy(true);
    setError('');
    setCanRetry(false);
    const payload = JSON.stringify({ resource, data });
    const operationId =
      specifiedId ?? (last.current?.payload === payload ? last.current.id : crypto.randomUUID());
    const resume = retry || (last.current?.id === operationId && last.current.retryable);
    last.current = { payload, id: operationId };
    const path = 'operations/' + encodeURIComponent(operationId);
    try {
      let op = await request<Operation>(
        ctx,
        resume ? path + '/retry' : resource,
        signal,
        resume ? {} : { operationId, data },
      );
      for (let i = 0; i < 12 && op.status === 'pending' && !signal.aborted; i++) {
        await new Promise((resolve) => window.setTimeout(resolve, 1000));
        if (!signal.aborted) op = await request<Operation>(ctx, path, signal);
      }
      if (signal.aborted) return;
      ctx.refresh();
      if (op.status === 'pending') {
        ctx.notify(ctx.t.processing);
        return op;
      }
      if (op.status === 'failed') {
        last.current = { payload, id: operationId, retryable: op.retryable };
        setError(operationError(op, ctx.t));
        return;
      }
      last.current = null;
      ctx.notify(ctx.t.saved);
      return op;
    } catch (e) {
      if (!signal.aborted) {
        // A lost HTTP response may follow a committed write. Resubmit the original operation ID.
        setCanRetry(
          e instanceof TypeError ||
            e instanceof SyntaxError ||
            (e instanceof Error && e.name === 'TimeoutError'),
        );
        setError(errorText(e instanceof Error ? e.message : '', ctx.t));
      }
    } finally {
      active.current = null;
      if (!signal.aborted) setBusy(false);
    }
  }
  return { write, busy, error, canRetry };
}
