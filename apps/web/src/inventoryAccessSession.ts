import { useCallback, useEffect, useState } from 'react';
import type { PlusSetupInfo } from './wooPlus';

export type InventoryAccess =
  | { status: 'checking' | 'unavailable' }
  | { status: 'locked'; configured: boolean; expired?: boolean }
  | { status: 'unlocked'; expiresAt: number; setup?: PlusSetupInfo };

export type StoreInventoryAccess = {
  grant: Extract<InventoryAccess, { status: 'unlocked' }>;
  onLocked: () => void;
};

export const fetchStoreInventory: typeof fetch = (url, init) => {
  const headers = new Headers(init?.headers);
  headers.set('X-Inventory-Scope', 'woo-plus');
  return fetch(url, { ...init, headers });
};

type GrantResponse = {
  unlocked?: boolean;
  configured?: boolean;
  expiresAt?: number | null;
  setup?: PlusSetupInfo;
};

type PinError = 'invalidPin' | 'rateLimited' | 'unavailable';

export async function inventoryApiError(response: Response): Promise<Error> {
  const payload = (await response.json().catch(() => null)) as {
    error?: { code?: unknown };
  } | null;
  const code = payload?.error?.code;
  return new Error(typeof code === 'string' ? code : 'INVENTORY_UNAVAILABLE');
}

export function isInventoryAccessDenied(error: unknown): boolean {
  return (
    error instanceof Error &&
    (error.message === 'INVENTORY_LOCKED' ||
      error.message === 'INVENTORY_PERMISSION_DENIED' ||
      error.message === 'PLUS_LOCKED' ||
      error.message === 'PLUS_PERMISSION_DENIED' ||
      error.message === 'AUTH_UNAUTHENTICATED')
  );
}

export function useInventoryAccess(enabled: boolean, csrf: () => string) {
  return usePinGrant(enabled, csrf, 'inventory');
}

export function usePinGrant(enabled: boolean, csrf: () => string, area: 'inventory' | 'woo-plus') {
  const prefix = '/api/v1/' + area;
  const code = area === 'woo-plus' ? 'PLUS' : 'INVENTORY';
  const [access, setAccess] = useState<InventoryAccess>({ status: 'checking' });
  const [accessCheck, setAccessCheck] = useState(0);
  const [busy, setBusy] = useState(false);

  const expire = useCallback(() => {
    setAccess((current) =>
      current.status === 'unlocked'
        ? { status: 'locked', configured: true, expired: true }
        : current,
    );
  }, []);

  useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    const { signal } = controller;
    void (async () => {
      try {
        const response = await fetch(prefix + '/access', {
          credentials: 'same-origin',
          signal: AbortSignal.any([signal, AbortSignal.timeout(5_000)]),
        });
        if (!response.ok) throw await inventoryApiError(response);
        const body = (await response.json()) as GrantResponse;
        if (signal.aborted) return;
        setAccess(
          body.unlocked === true &&
            typeof body.expiresAt === 'number' &&
            Number.isFinite(body.expiresAt) &&
            body.expiresAt > Date.now()
            ? {
                status: 'unlocked',
                expiresAt: body.expiresAt,
                ...(area === 'woo-plus' && body.setup && { setup: body.setup }),
              }
            : { status: 'locked', configured: body.configured === true },
        );
      } catch {
        if (!signal.aborted) setAccess({ status: 'unavailable' });
      }
    })();
    return () => controller.abort();
  }, [enabled, accessCheck, prefix]);

  useEffect(() => {
    if (access.status !== 'unlocked') return;
    const timer = window.setTimeout(expire, Math.max(0, access.expiresAt - Date.now()));
    return () => window.clearTimeout(timer);
  }, [access, expire]);

  const check = () => {
    setAccess({ status: 'checking' });
    setAccessCheck((current) => current + 1);
  };

  const submit = (action: 'unlock' | 'lock', pin?: string) =>
    fetch(prefix + '/' + action, {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'content-type': 'application/json', 'x-csrf-token': csrf() },
      body: JSON.stringify(pin === undefined ? {} : { pin }),
      signal: AbortSignal.timeout(10_000),
    });

  const unlock = async (pin: string): Promise<PinError | null> => {
    setBusy(true);
    try {
      const response = await submit('unlock', pin);
      if (!response.ok) throw await inventoryApiError(response);
      const body = (await response.json()) as GrantResponse;
      if (
        body.unlocked !== true ||
        typeof body.expiresAt !== 'number' ||
        !Number.isFinite(body.expiresAt) ||
        body.expiresAt <= Date.now()
      )
        return 'unavailable';
      setAccess({
        status: 'unlocked',
        expiresAt: body.expiresAt,
        ...(area === 'woo-plus' && body.setup && { setup: body.setup }),
      });
      return null;
    } catch (error) {
      if (error instanceof Error) {
        if (error.message === code + '_PIN_INVALID') return 'invalidPin';
        if (error.message === code + '_PIN_THROTTLED') return 'rateLimited';
        if (error.message === code + '_PIN_NOT_CONFIGURED') {
          setAccess({ status: 'locked', configured: false });
        }
      }
      return 'unavailable';
    } finally {
      setBusy(false);
    }
  };

  const lock = async (): Promise<boolean> => {
    setBusy(true);
    try {
      const response = await submit('lock');
      if (!response.ok) throw await inventoryApiError(response);
      setAccess({ status: 'locked', configured: true });
      return true;
    } catch (error) {
      if (
        !isInventoryAccessDenied(error) &&
        !(error instanceof Error && error.message === code + '_LOCKED')
      )
        return false;
      expire();
      return true;
    } finally {
      setBusy(false);
    }
  };

  return { access, busy, check, expire, unlock, lock };
}
