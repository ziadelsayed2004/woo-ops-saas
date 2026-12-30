import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import express from 'express';
import { SqliteStore } from '@woo-ops/persistence';
import { crmDefaults } from '@woo-ops/contracts';
import { registerCrm } from '../src/crm.js';
import { requiredAdminPermissions } from '../src/admin-access.js';

const pin = { pin: '719643' };
async function setup(t) {
  const store = new SqliteStore(':memory:');
  const app = express();
  app.use(express.json());
  const users = {};
  for (const id of ['owner', 'agent', 'rep', 'viewer', 'other']) {
    const accountId = id === 'other' ? 'b' : 'a';
    const role = id === 'other' ? 'owner' : ['agent', 'rep'].includes(id) ? 'admin' : id;
    const permissions =
      role === 'owner'
        ? null
        : role === 'viewer'
          ? ['customers:read']
          : ['customers:read', 'customers:write'];
    users[id] = { id, accountId, role, permissions };
    store.db
      .prepare(
        "INSERT OR IGNORE INTO accounts(id,name,created_at,updated_at) VALUES(?,?,'now','now')",
      )
      .run(accountId, accountId);
    store.db
      .prepare(
        "INSERT INTO users(id,email,password_hash,created_at,updated_at) VALUES(?,?,'x','now','now')",
      )
      .run(id, id + '@example.test');
    store.db
      .prepare(
        "INSERT INTO account_memberships(account_id,user_id,role,created_at,permissions_json) VALUES (?,?,?,'now',?)",
      )
      .run(accountId, id, role, permissions ? JSON.stringify(permissions) : null);
  }
  for (const i of [1, 2])
    store.db
      .prepare(
        `INSERT INTO orders(id,account_id,origin,order_number,local_status,customer_name,customer_phone,customer_email,grand_total_minor,currency,created_at,updated_at)
    VALUES(?,'a','manual',?,'confirmed','Buyer',?,?,'20000','EGP','2026-05-01T10:00:00Z','2026-05-01T10:00:00Z')`,
      )
      .run('order' + i, 'm' + i, '0100000000' + i, 'buyer' + i + '@example.test');
  const access = registerCrm(app, {
    store,
    storageRoot: 'unused',
    verifyPin: (value) => value === pin.pin,
    user: (req) => users[req.headers.actor],
    context: (user) => ({
      accountId: user.accountId,
      actorId: user.id,
      role: user.role,
      correlationId: randomUUID(),
    }),
    binding: (req) => req.headers.session,
    csrf: (req) => req.headers.csrf === 'ok',
    error: (res, status, code) => res.status(status).json({ error: { code } }),
  });
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => {
    server.close();
    store.db.close();
  });
  async function call(path, body, expected = 200, actor = 'owner', options = {}) {
    const res = await fetch('http://127.0.0.1:' + server.address().port + '/api/v1/crm/' + path, {
      headers: {
        actor,
        'content-type': 'application/json',
        csrf: 'ok',
        session: 'session',
        ...options.headers,
      },
      method: options.method ?? (body ? 'POST' : 'GET'),
      body: body ? JSON.stringify(body) : undefined,
    });
    const data = res.status === 204 ? null : await res.json();
    assert.equal(res.status, expected, path + ' ' + JSON.stringify(data?.error));
    assert.match(res.headers.get('cache-control'), /no-store/);
    return data;
  }
  return { call, store, access };
}
test('CRM grants require PIN, CSRF, session, account, customer and export permissions', async (t) => {
  const { call, access } = await setup(t);
  assert.equal((await call('status')).unlocked, false);
  assert.equal((await call('config', null, 403)).error.code, 'CRM_LOCKED');
  await call('unlock', pin, 403, 'owner', { headers: { csrf: 'x' } });
  await call('unlock', pin);
  await call('config', null, 403, 'owner', { headers: { session: 'other' } });
  await call('config', null, 403, 'agent');
  await call('unlock', pin, 200, 'viewer');
  await call('search', { filter: {} }, 200, 'viewer');
  await call('segments', { name: 'x', filter: {} }, 403, 'viewer');
  await call('unlock', pin, 200, 'agent');
  await call('settings', crmDefaults, 403, 'agent', { method: 'PUT' });
  await call('exports', null, 403, 'agent');
  await call('exports', {}, 403, 'agent');
  assert.deepEqual(requiredAdminPermissions('/api/v1/crm/exports/id/download', 'GET'), [
    'customers:read',
    'exports:write',
  ]);
  assert.deepEqual(requiredAdminPermissions('/api/v1/crm/search', 'POST'), ['customers:read']);
  await call('lock', {}, 204);
  await call('config', null, 403);
  access.lockAccount('a');
  await call('config', null, 403, 'agent');
  for (let i = 0; i < 5; i++) await call('unlock', { pin: '000001' }, i === 4 ? 429 : 400);
  await call('unlock', pin, 429);
});
test('CRM paging and saved rules stay scoped, and follow-ups consume one revision per command', async (t) => {
  const { call, store } = await setup(t);
  for (const actor of ['owner', 'agent', 'rep', 'other']) await call('unlock', pin, 200, actor);
  const page = await call('search', { filter: {}, limit: 1 });
  assert.equal(page.total, 2);
  const customer = page.items[0];
  const next = await call('search', { filter: {}, limit: 1, cursor: page.nextCursor });
  assert.notEqual(next.items[0].key, customer.key);
  assert.equal(next.nextCursor, null);
  const path = 'customers/' + customer.key;
  await call(path, null, 404, 'other');
  await call('search', { filter: { from: '2026-01-01', to: '2025-12-31' } }, 400);
  await call('settings', { ...crmDefaults, loyalOrders: 4 }, 200, 'owner', { method: 'PUT' });
  const segment = await call('segments', { name: 'term 1', filter: { bought: 'Math' } });
  assert.equal(
    (await call('segments', { name: 'term 1', filter: { bought: 'Math', missing: 'Science' } })).id,
    segment.id,
  );
  const config = await call('config');
  assert.equal(config.settings.loyalOrders, 4);
  assert.equal(config.segments[0].filter.missing, 'Science');
  assert.equal((await call('config', null, 200, 'other')).segments.length, 0);
  await call('segments/' + segment.id, null, 204, 'owner', { method: 'DELETE' });
  const action = {
    requestId: randomUUID(),
    profile: customer.profile,
    revision: 0,
    kind: 'call',
    outcome: 'interested',
  };
  const result = await call(path, action, 200, 'agent');
  assert.equal(result.customer.profile.assigneeId, 'agent');
  assert.equal((await call(path, action, 200, 'agent')).events.length, 1);
  await call(path, { ...action, outcome: 'unreachable' }, 409, 'agent');
  assert.equal(
    (await call(path, { ...action, requestId: randomUUID() }, 409, 'rep')).error.code,
    'CRM_CONFLICT',
  );
  assert.equal(
    (await call(path, { ...action, revision: 1, requestId: randomUUID() }, 409, 'rep')).error.code,
    'CRM_ASSIGNED',
  );
  const redeem = {
    requestId: randomUUID(),
    kind: 'redeem',
    points: 21,
    profile: result.customer.profile,
    revision: 1,
  };
  await call(path, redeem, 409, 'agent');
  assert.equal((await call(path, { ...redeem, points: 18 }, 200, 'agent')).customer.points, 2);
  const opt = {
    requestId: randomUUID(),
    kind: 'update',
    revision: 2,
    profile: { ...redeem.profile, optedOut: true },
  };
  await call(path, opt, 200, 'agent');
  assert.equal((await call('search', { filter: { contact: 'allowed' } })).total, 1);
  const reset = { ...opt, requestId: randomUUID(), revision: 3, profile: redeem.profile };
  await call(path, reset, 409, 'agent');
  await call(path, { ...reset, kind: 'whatsapp', outcome: 'contacted' }, 409, 'agent');
  await call(path, reset);
  assert.equal((await call('search', { filter: { contact: 'allowed' } })).total, 2);
  assert.equal(
    store.db.prepare("SELECT COUNT(*) AS n FROM audit_events WHERE action='crm.redeem'").get().n,
    1,
  );
});
