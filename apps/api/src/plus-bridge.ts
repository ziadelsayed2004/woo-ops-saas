import { existsSync, readFileSync } from 'node:fs';
import { parseEnv } from 'node:util';
import { canonicalizeStoreUrl } from '@woo-ops/connectors';
import { plusPairingInput } from '@woo-ops/contracts';
import { wordpressRequest } from './wordpress-request.js';

export type PlusBridge = {
  accountId: string;
  storeUrl: string;
  request: (path: string, body?: unknown) => Promise<unknown>;
};
export class BridgeError extends Error {
  constructor(
    readonly status: number,
    code: string,
  ) {
    super(code);
  }
}
export type PlusPairing = {
  encryptionKey: string;
  inventoryToken: string;
  connect: (accountId: string, storeUrl: string, token: string) => PlusBridge;
};

export const readPlusConfig = (path = new URL('../../../.env', import.meta.url)) => {
  const env = existsSync(path) ? parseEnv(readFileSync(path, 'utf8')) : {};
  const value = (name: string) => (process.env[name] ?? env[name] ?? '').trim();
  const accountId = value('WOO_OPS_PLUS_ACCOUNT_ID');
  const token = value('WOO_OPS_PLUS_TOKEN');
  const base = value('WOO_OPS_PLUS_STORE_URL') || value('WOO_OPS_INVENTORY_STORE_URL');
  const pairing: PlusPairing = {
    inventoryToken: value('WOO_OPS_INVENTORY_TOKEN'),
    encryptionKey: value('TOKEN_ENCRYPTION_KEY'),
    connect: createPlusBridge,
  };
  let bridge: PlusBridge | undefined;
  if (
    accountId &&
    base &&
    token !== pairing.inventoryToken &&
    plusPairingInput.safeParse({ connectionId: accountId, token }).success
  ) {
    try {
      bridge = createPlusBridge(accountId, base, token);
    } catch {
      // Incomplete environment settings can be repaired by a verified pairing.
    }
  }
  return { bridge, pairing };
};

function createPlusBridge(accountId: string, base: string, token: string): PlusBridge {
  const storeUrl = canonicalizeStoreUrl(base).href;
  return {
    accountId,
    storeUrl,
    async request(path, body) {
      const target = new URL(storeUrl);
      const [route, search] = path.split('?');
      if (!route || !/^\/[a-z0-9/-]+$/i.test(route)) throw new BridgeError(400, 'PLUS_INVALID');
      target.pathname = target.pathname.replace(/\/?$/u, '/');
      target.search = search ?? '';
      target.searchParams.set('rest_route', '/codzhubwooplus/v1' + route);
      const response = await wordpressRequest(
        target,
        token,
        body === undefined ? undefined : JSON.stringify(body),
        body === undefined ? 8000 : path === '/paymob/inquire' ? 15000 : 20000,
        8 * 1024 * 1024,
      ).catch(() => {
        throw new BridgeError(503, 'PLUS_UNAVAILABLE');
      });
      if (response.status === 200 && response.body !== null) return response.body;
      const code = (response.body as { code?: unknown } | null)?.code;
      if (response.status === 401 || response.status === 403)
        throw new BridgeError(502, 'PLUS_UNAUTHORIZED');
      if (code === 'rest_no_route') throw new BridgeError(502, 'PLUS_PLUGIN_MISSING');
      if (
        response.status >= 400 &&
        response.status <= 599 &&
        typeof code === 'string' &&
        /^[A-Z_]{3,60}$/.test(code)
      )
        throw new BridgeError(response.status, code);
      throw new BridgeError(503, 'PLUS_UNAVAILABLE');
    },
  };
}
