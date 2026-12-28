import { z } from 'zod';
import {
  canonicalizeStoreUrl,
  decryptSecretEnvelope,
  encryptSecretEnvelope,
} from '@woo-ops/connectors';
import { plusHealth, plusPairingInput } from '@woo-ops/contracts';
import type { AccountContext, PlusRepository, SqliteStore } from '@woo-ops/persistence';
import { BridgeError, type PlusBridge, type PlusPairing } from './plus-bridge.js';

const credential = plusPairingInput.extend({ accountId: z.string(), storeUrl: z.string() });
const canonical = (url: string) => {
  try {
    return canonicalizeStoreUrl(url).href;
  } catch {
    return undefined;
  }
};

export class PlusSetup {
  constructor(
    private readonly store: SqliteStore,
    private readonly repo: PlusRepository,
    private readonly environment: PlusBridge | undefined,
    private readonly pairing: PlusPairing | undefined,
  ) {}

  private connections(ctx: AccountContext) {
    return this.store.listConnections(ctx).flatMap((c) => {
      const storeUrl =
        c.platform === 'woocommerce' && c.status === 'active' && canonical(c.storeUrl);
      return storeUrl ? [{ id: c.id, storeUrl }] : [];
    });
  }

  private settings() {
    if (!this.pairing || Buffer.from(this.pairing.encryptionKey, 'base64').length !== 32)
      throw Error('PLUS_KEY_UNAVAILABLE');
    return this.pairing;
  }

  resolve(ctx: AccountContext, connections = this.connections(ctx)) {
    if (this.environment) {
      const active = connections.filter((c) => c.storeUrl === this.environment?.storeUrl);
      if (this.environment.accountId !== ctx.accountId || active.length !== 1)
        throw Error('PLUS_STORE_MISMATCH');
      return { bridge: this.environment, connectionId: active[0]!.id };
    }
    const saved = this.repo.savedPairing(ctx);
    if (!saved) throw Error('PLUS_NOT_CONFIGURED');
    const settings = this.settings();
    let data: z.infer<typeof credential>;
    try {
      const plain = decryptSecretEnvelope(
        JSON.parse(saved.envelope) as unknown,
        settings.encryptionKey,
      );
      data = credential.parse(JSON.parse(plain) as unknown);
    } catch {
      throw Error('PLUS_KEY_UNAVAILABLE');
    }
    const active = connections.find((c) => c.id === saved.connectionId);
    if (
      data.accountId !== ctx.accountId ||
      !active ||
      data.connectionId !== active.id ||
      data.storeUrl !== active.storeUrl
    )
      throw Error('PLUS_STORE_MISMATCH');
    if (data.token === settings.inventoryToken) throw Error('PLUS_TOKEN_REUSED');
    return {
      connectionId: active.id,
      bridge: settings.connect(ctx.accountId, active.storeUrl, data.token),
    };
  }

  describe(ctx: AccountContext) {
    const connections = this.connections(ctx);
    const source = this.environment
      ? 'environment'
      : this.repo.savedPairing(ctx)
        ? 'saved'
        : 'none';
    if (!connections.length) return { source, connections, issue: 'PLUS_NO_CONNECTION' };
    try {
      if (!this.environment) this.settings();
      const { connectionId } = this.resolve(ctx, connections);
      return { source, connections, connectionId };
    } catch (error) {
      const issue =
        error instanceof Error &&
        [
          'PLUS_KEY_UNAVAILABLE',
          'PLUS_STORE_MISMATCH',
          'PLUS_TOKEN_REUSED',
          'PLUS_NOT_CONFIGURED',
        ].includes(error.message)
          ? error.message
          : 'PLUS_UNAVAILABLE';
      return { source, connections, issue };
    }
  }

  // Use only an existing Woo connection. Never accept a destination URL from the browser.
  async verify(ctx: AccountContext, body: unknown) {
    if (this.environment) throw Error('PLUS_ENV_CONFIGURED');
    const input = plusPairingInput.safeParse(body);
    if (!input.success)
      throw Error(
        input.error.issues.some((i) => i.path[0] === 'token')
          ? 'PLUS_INVALID_TOKEN'
          : 'PLUS_INVALID',
      );
    const { connectionId, token } = input.data;
    const settings = this.settings();
    if (token === settings.inventoryToken) throw Error('PLUS_TOKEN_REUSED');
    const active = this.connections(ctx);
    if (!active.length) throw Error('PLUS_NO_CONNECTION');
    const site = active.find((c) => c.id === connectionId);
    if (!site) throw Error('PLUS_STORE_MISMATCH');
    const { storeUrl } = site;
    const previous = this.repo.savedPairing(ctx)?.envelope;
    const candidate = settings.connect(ctx.accountId, storeUrl, token);
    let response: unknown;
    try {
      response = await candidate.request('/health');
    } catch (error) {
      if (
        error instanceof BridgeError &&
        ['PLUS_UNAUTHORIZED', 'PLUS_PLUGIN_MISSING'].includes(error.message)
      )
        throw error;
      throw Error('PLUS_UNAVAILABLE');
    }
    const health = plusHealth.parse(response);
    if (canonical(health.storeUrl) !== storeUrl) throw Error('PLUS_STORE_MISMATCH');

    // The caller rechecks the owner, session and PIN grant after the network call.
    return () => {
      if (!this.connections(ctx).some((c) => c.id === connectionId && c.storeUrl === storeUrl))
        throw Error('PLUS_STORE_MISMATCH');
      const payload = JSON.stringify({ accountId: ctx.accountId, connectionId, storeUrl, token });
      const envelope = JSON.stringify(encryptSecretEnvelope(payload, settings.encryptionKey));
      this.repo.savePairing(ctx, connectionId, envelope, previous);
    };
  }
}
