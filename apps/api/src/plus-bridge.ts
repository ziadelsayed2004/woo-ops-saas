import { existsSync, readFileSync } from 'node:fs';
import { parseEnv } from 'node:util';
import { canonicalizeStoreUrl } from '@woo-ops/connectors';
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
export const readPlusBridge = (
  path = new URL('../../../.env', import.meta.url),
): PlusBridge | undefined => {
  const env = existsSync(path) ? parseEnv(readFileSync(path, 'utf8')) : {};
  const accountId = (process.env.WOO_OPS_PLUS_ACCOUNT_ID ?? env.WOO_OPS_PLUS_ACCOUNT_ID)?.trim();
  const token = (process.env.WOO_OPS_PLUS_TOKEN ?? env.WOO_OPS_PLUS_TOKEN)?.trim();
  const base =
    (process.env.WOO_OPS_PLUS_STORE_URL ?? env.WOO_OPS_PLUS_STORE_URL)?.trim() ||
    (process.env.WOO_OPS_INVENTORY_STORE_URL ?? env.WOO_OPS_INVENTORY_STORE_URL)?.trim();
  if (
    !accountId ||
    !base ||
    !token ||
    !/^[A-Za-z0-9_~+.\/-]{32,256}={0,2}$/.test(token) ||
    token === (process.env.WOO_OPS_INVENTORY_TOKEN ?? env.WOO_OPS_INVENTORY_TOKEN)?.trim()
  )
    return;
  let storeUrl: string;
  try {
    storeUrl = canonicalizeStoreUrl(base).href;
  } catch {
    return;
  }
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
};
