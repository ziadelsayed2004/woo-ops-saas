import { createContext, useContext, useEffect, useRef, useState } from 'react';
import type { CrmSettings, CrmFilter, CrmResult } from '@woo-ops/contracts';
import type { CrmLocale, crmCopy } from './CrmCopy';

export type CrmProps = {
  locale: CrmLocale;
  canWrite: boolean;
  canExport: boolean;
  canManage: boolean;
  userId: string;
  onLock: () => void;
  onPlans?: () => void;
  onOpenOrder: ((id: string) => Promise<void>) | undefined;
};
export type Config = {
  settings: CrmSettings;
  members: { id: string; name: string }[];
  segments: { id: string; name: string; filter: CrmFilter }[];
};
export type Results = CrmResult & { nextCursor: string | null; total: number };
export type Labels = ReturnType<typeof crmCopy>;
export type Request = <T>(
  path: string,
  options?: {
    body?: unknown;
    method?: 'POST' | 'PUT' | 'DELETE';
    signal?: AbortSignal;
    download?: boolean;
  },
) => Promise<T>;
export const CrmContext = createContext<
  | (CrmProps &
      Config & {
        t: Labels;
        request: Request;
        refresh: () => void;
        openProfile: (key: string) => void;
      })
  | null
>(null);
export function useCrm() {
  const value = useContext(CrmContext);
  if (!value) throw Error('CRM_CONTEXT');
  return value;
}

export function useCrmApi() {
  const lifecycle = useRef<AbortController | null>(null);
  useEffect(() => {
    lifecycle.current = new AbortController();
    return () => lifecycle.current?.abort();
  }, []);
  const [request] = useState<Request>(
    () =>
      async <T>(path: string, options: Parameters<Request>[1] = {}) => {
        const { body, method = body ? 'POST' : 'GET', signal, download } = options;
        const response = await fetch('/api/v1/crm/' + path, {
          method,
          credentials: 'same-origin',
          cache: 'no-store',
          redirect: 'error',
          signal: AbortSignal.any([
            AbortSignal.timeout(download ? 120000 : 45000),
            ...(signal ? [signal] : []),
            ...(lifecycle.current ? [lifecycle.current.signal] : []),
          ]),
          ...(method === 'GET'
            ? {}
            : {
                headers: {
                  'x-csrf-token':
                    document.cookie.match(/(?:^|;\s*)woo_ops_csrf=([^;]+)/u)?.[1] ?? '',
                  ...(body ? { 'Content-Type': 'application/json' } : {}),
                },
              }),
          ...(body ? { body: JSON.stringify(body) } : {}),
        });
        if (!response.ok) {
          const payload: unknown = await response.json().catch(() => null);
          const code =
            (payload as { error?: { code?: string } } | null)?.error?.code ?? 'CRM_UNAVAILABLE';
          if (response.status === 401 || code === 'CRM_LOCKED')
            window.dispatchEvent(new Event('crm-locked'));
          throw Error(code);
        }
        window.dispatchEvent(new Event('crm-active'));
        if (response.status === 204) return undefined as T;
        if (download) {
          if (
            !/^(text\/csv|application\/vnd\.openxmlformats-officedocument\.spreadsheetml\.sheet)(;|$)/iu.test(
              response.headers.get('content-type') ?? '',
            )
          )
            throw Error('CRM_UNAVAILABLE');
          return (await response.blob()) as T;
        }
        return response.json() as Promise<T>;
      },
  );
  return request;
}
export function errorCopy(t: Labels, e: unknown) {
  const code = e instanceof Error ? e.message : '';
  if (code === 'CRM_EXPORT_OPTED_OUT') return t.oldOptOut;
  if (code === 'CRM_EXPORT_BUSY') return t.busy;
  return Object.hasOwn(t.errors, code) ? t.errors[code as keyof Labels['errors']] : t.error;
}

// Keep query state local. Switching customer, filter or page invalidates earlier responses.
export function useCrmQuery<T>(request: Request, path: string, body?: unknown) {
  const json = JSON.stringify(body);
  const identity = path + ' ' + (json ?? '');
  const [state, setState] = useState<{ key: string; data?: T; error?: unknown }>();
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    setState({ key: identity });
    request<T>(path, { body: json ? JSON.parse(json) : undefined, signal: controller.signal })
      .then((data) => {
        if (!controller.signal.aborted) setState({ key: identity, data });
      })
      .catch((error: unknown) => {
        if (!controller.signal.aborted) setState({ key: identity, error });
      });
    return () => controller.abort();
  }, [request, identity, path, json, revision]);
  return {
    data: state?.key === identity ? state.data : undefined,
    error: state?.key === identity ? state.error : undefined,
    reload: () => setRevision((v) => v + 1),
  };
}
export const count = (value: number) => value.toLocaleString('en-US');
export function amount(minor: string) {
  const n = BigInt(minor);
  const abs = n < 0n ? -n : n;
  return (
    (n < 0n ? '-' : '') +
    (abs / 100n).toLocaleString('en-US') +
    '.' +
    (abs % 100n).toString().padStart(2, '0')
  );
}
export const money = (minor: string, currency: string) => amount(minor) + ' ' + currency;
export const dateTime = (value: string, locale: CrmLocale) =>
  new Date(value).toLocaleString(locale === 'ar' ? 'ar-EG-u-nu-latn' : 'en-GB', {
    dateStyle: 'medium',
    timeStyle: 'short',
  });
export function memberName(members: Config['members'], id: string | null, t: Labels) {
  return id ? (members.find((member) => member.id === id)?.name ?? t.fallbackStaff) : t.unassigned;
}
