import { randomBytes, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { FinanceRepository, SqliteStore } from '@woo-ops/persistence';
import express from 'express';
import { registerPlusPaymob } from '../src/plus-paymob.ts';
import { registerWooPlus } from '../src/woo-plus.ts';
import { createApiJobRunner } from '../src/job-runner.ts';

export const storeUrl = 'https://plus.example.test/';
export const health = {
  version: '1.0.1',
  wooVersion: '10',
  wordpressVersion: '6',
  storeUrl,
  authorSource: '',
  brandSource: '',
  stockReady: true,
  paymobAvailable: true,
  warnings: [],
};
export const pin = '718963';
export const product = {
  name: 'Book',
  sku: 'BK01',
  slug: '',
  type: 'simple',
  status: 'draft',
  description: '',
  shortDescription: '',
  regularPrice: '123.75',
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
  manageStock: false,
  backorders: 'no',
  imageIds: [],
  categoryIds: [],
  brandIds: [],
  authorIds: [],
  attributes: [],
  variations: [],
};
export const term = { name: 'Books', slug: '', description: '', imageId: 0, parent: 0 };
export const command = (data = product) => ({ operationId: randomUUID(), data });

export async function plusFixture(t, request, url = storeUrl, pairing) {
  const store = new SqliteStore(':memory:');
  const db = store.db;
  const now = new Date().toISOString();
  const seed = (role, site) => {
    const accountId = randomUUID(),
      id = randomUUID(),
      connectionId = randomUUID(),
      binding = randomBytes(32);
    db.prepare('INSERT INTO accounts(id,name,created_at,updated_at) VALUES (?,?,?,?)').run(
      accountId,
      'Books',
      now,
      now,
    );
    db.prepare(
      "INSERT INTO users(id,email,password_hash,created_at,updated_at) VALUES(?,?,'fixture',?,?)",
    ).run(id, id + '@example.test', now, now);
    db.prepare(
      "INSERT INTO account_memberships(account_id,user_id,role,display_name,created_at) VALUES(?,?,?,'Test owner',?)",
    ).run(accountId, id, role, now);
    db.prepare(
      "INSERT INTO connections(id,account_id,platform,store_url,status,created_at,updated_at) VALUES(?,?,'woocommerce',?,'active',?,?)",
    ).run(connectionId, accountId, site, now, now);
    db.prepare(
      "INSERT INTO sessions(id,user_id,account_id,token_hash,csrf_hash,expires_at,created_at,last_seen_at) VALUES(?,?,?,?,'fake',?,?,?)",
    ).run(
      randomUUID(),
      id,
      accountId,
      binding,
      new Date(Date.now() + 3600000).toISOString(),
      now,
      now,
    );
    return { accountId, id, role, connectionId, binding: binding.toString('hex') };
  };
  const owner = seed('owner', url),
    admin = seed('admin', url),
    other = seed('owner', url);
  const context = ({ accountId, id, role }) => ({
    accountId,
    actorId: id,
    role,
    correlationId: randomUUID(),
  });
  const app = express();
  app.use((req, res, next) =>
    req.path.endsWith('/media') ? next() : express.json()(req, res, next),
  );
  const attempts = new FinanceRepository(db);
  const deps = {
    store,
    pinAttempts: attempts,
    verifyPin: (v) => v === pin,
    user: (req) => [admin, other, owner].find((v) => v.id === req.header('x-user')),
    binding: (req) => req.header('x-binding'),
    csrf: (req) => req.header('x-csrf') === 'yes',
    context,
    error: (res, status, code) => res.status(status).json({ error: { code } }),
  };
  const access = registerWooPlus(app, {
    ...deps,
    bridge: pairing ? undefined : { accountId: owner.accountId, storeUrl: url, request },
    pairing,
  });
  registerPlusPaymob(app, {
    db: db.native,
    guard: access.guard,
    bridge: access.bridge,
    error: (res, status, code) => res.status(status).json({ error: { code } }),
  });
  const runner = createApiJobRunner(store, { effects: { plus: access.effect } });
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    await new Promise((resolve) => server.close(resolve));
    db.close();
  });
  const api = async (path, body, user = owner, csrf = 'yes', headers = {}) => {
    const response = await fetch('http://127.0.0.1:' + server.address().port + '/api/v1/' + path, {
      headers: {
        ...headers,
        'x-user': user.id,
        'x-csrf': csrf,
        'x-binding': user.binding,
        'Content-Type': 'application/json',
      },
      ...(body ? { method: 'POST', body: JSON.stringify(body) } : {}),
    });
    return {
      status: response.status,
      body: response.status === 204 ? null : await response.json(),
      headers: response.headers,
    };
  };
  const call = (path, ...args) => api('woo-plus/' + path, ...args);
  const run = async () => {
    db.prepare("UPDATE jobs SET available_at=? WHERE type='woo-plus.save'").run(now);
    return runner.runOnce();
  };
  return {
    db,
    store,
    owner,
    admin,
    other,
    app,
    deps,
    api,
    call,
    access,
    attempts,
    ctx: context(owner),
    run,
    unlock: () => call('unlock', { pin }),
  };
}
