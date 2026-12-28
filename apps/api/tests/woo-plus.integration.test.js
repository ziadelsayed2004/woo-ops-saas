import test from 'node:test';
import assert from 'node:assert/strict';
import { BridgeError } from '../src/plus-bridge.ts';
import { command, pin, plusFixture, product, term } from './woo-plus-fixture.js';

test('Plus requires an owner, CSRF and an independent grant bound to the exact session and store', async (t) => {
  const { call, admin, owner, other, unlock, attempts, ctx } = await plusFixture(t, () =>
    assert.fail('No remote call'),
  );
  assert.equal((await call('access', undefined, admin)).status, 403);
  assert.equal((await call('unlock', { pin }, owner, 'no')).status, 403);
  assert.equal((await call('unlock', { pin: 'bad' })).status, 400);
  attempts.unlock(ctx, () => true, Date.now());
  assert.equal((await call('overview')).status, 403);
  assert.equal((await call('paymob/status')).status, 403);
  assert.equal((await call('paymob/transactions')).status, 403);
  assert.equal((await call('paymob/export')).status, 403);
  assert.equal((await unlock()).status, 200);
  assert.equal((await call('access')).body.unlocked, true);
  assert.equal((await call('products', command(), owner, 'no')).status, 403);
  assert.equal((await call('paymob/inquire', { transactionId: '123' }, owner, 'no')).status, 403);
  assert.equal(
    (await call('overview', undefined, { ...owner, binding: admin.binding })).status,
    403,
  );
  assert.equal((await call('unlock', { pin }, other)).status, 200);
  assert.equal((await call('overview', undefined, other)).status, 409);
  assert.equal((await call('paymob/transactions', undefined, other)).status, 409);
  assert.equal((await call('lock', {})).status, 204);
  assert.equal((await call('media', command({ id: 5, alt: '' }))).status, 403);
  for (let i = 0; i < 4; i++) assert.equal((await call('unlock', { pin: '000000' })).status, 400);
  assert.equal((await call('unlock', { pin: '000000' })).status, 429);
  assert.throws(() => attempts.unlock(ctx, () => true, Date.now()), /FINANCE_PIN_THROTTLED/);
  assert.equal((await unlock()).status, 429);
});

test('Plus validates bodies, query bounds, prices, dates, images and duplicate variation SKUs before enqueue', async (t) => {
  const { call, unlock, run } = await plusFixture(t, () => assert.fail('No remote call'));
  await unlock();
  for (const fields of [
    { id: 123 },
    { sku: '' },
    { regularPrice: '2.345' },
    { stockQuantity: 6 },
    { salePrice: '130' },
    { regularPrice: '-5' },
    { saleFrom: '2026-06-01', saleTo: '2026-05-01' },
    {
      type: 'variable',
      attributes: [{ name: 'Size', options: ['A'], variation: true }],
      variations: [
        {
          id: 0,
          sku: product.sku,
          regularPrice: '11',
          salePrice: '',
          attributes: { Size: 'A' },
          imageId: 0,
          manageStock: false,
        },
      ],
    },
  ]) {
    assert.equal((await call('products', command({ ...product, ...fields }))).status, 400);
  }
  for (const filename of ['bad.png', 'bad.svg', '../bad.jpg'])
    assert.equal(
      (
        await call(
          'media',
          command({ filename, alt: '', base64: Buffer.from('wrong content').toString('base64') }),
        )
      ).status,
      400,
    );
  assert.equal((await call('products?perPage=51')).status, 400);
  assert.equal((await call('products?url=https://example.test')).status, 400);
  assert.equal((await call('products/not-an-id')).status, 400);
  assert.equal(await run(), false);
});

test('durable Plus save refreshes one draft, preserves cursor, ignores stale sync, replays once and removes payload', async (t) => {
  const calls = [];
  const { call, unlock, run, db, ctx, owner, store } = await plusFixture(t, (route, body) => {
    calls.push(route);
    if (route === '/products') return { id: 12 };
    if (route === '/mirror/12')
      return {
        id: 12,
        ...product,
        date_modified_gmt: '2026-08-01T10:00:00',
        variations: [{ id: 13, sku: 'B13' }],
      };
    assert.fail('unexpected request ' + route + !!body);
  });
  await unlock();
  const input = command();
  const path = 'operations/' + input.operationId;
  assert.equal((await call('products', input)).status, 202);
  assert.equal((await call('products', input)).body.status, 'pending');
  assert.equal(
    (await call('products', { ...input, data: { ...product, sku: 'another' } })).status,
    409,
  );
  const job = db.prepare('SELECT * FROM jobs').get();
  assert.doesNotMatch(JSON.stringify(job), /BK01|Books/);
  assert.throws(() => store.cancelJob(ctx, job.id), /JOB_REPLAY_NOT_AVAILABLE/);
  assert.equal(await run(), true);
  const receipt = await call(path);
  assert.equal(receipt.body.status, 'succeeded', JSON.stringify(receipt.body));
  assert.equal(receipt.body.id, 12);
  assert.equal(receipt.headers.get('cache-control'), 'private, no-store');
  assert.equal((await call('products', input)).body.status, 'succeeded');
  assert.equal(await run(), false);
  assert.deepEqual(calls, ['/products', '/mirror/12']);
  assert.equal(db.prepare('SELECT request_data FROM plus_operations').get().request_data, null);
  assert.equal(
    db.prepare('SELECT catalog_cursor FROM connections WHERE id=?').get(owner.connectionId)
      .catalog_cursor,
    null,
  );
  assert.equal(db.prepare('SELECT count(*) n FROM catalog_items').get().n, 2);
  assert.equal(store.listCatalog(ctx).totalCount, 0);
  for (const line of [{ productId: '12' }, { productId: '12', variationId: '13' }])
    assert.throws(
      () => store.createManualOrder(ctx, { lines: [line] }),
      /MANUAL_ORDER_CATALOG_ITEM_INVALID/,
    );
  const oldPage = {
    connectionId: owner.connectionId,
    cursor: '2',
    pages: 2,
    items: [
      {
        kind: 'product',
        externalId: '12',
        identity: 'product:12:variation:base',
        sku: 'OLD',
        name: 'Older',
        parentExternalId: null,
        sourceJson: JSON.stringify({ remoteModifiedAt: '2026-07-01T10:00:00', status: 'publish' }),
      },
    ],
  };
  assert.equal(store.upsertCatalogPage(ctx, oldPage).insertedOrUpdated, 0);
  assert.equal(store.listCatalog(ctx).totalCount, 0);
  assert.equal((await call('operations')).body.total, 1);
  assert.equal((await call(path + '/retry', {})).status, 409);
});

test('receipt survives a mirror outage, retry refreshes only, stale term rejected with safe audit details', async (t) => {
  let posts = 0,
    reads = 0;
  const { call, unlock, run } = await plusFixture(t, (route, body) => {
    if (route === '/categories') {
      posts++;
      return { id: 29 };
    }
    if (route === '/categories/29') {
      if (!reads++) throw new BridgeError(503, 'PLUS_UNAVAILABLE');
      return { id: 29, name: 'Books', slug: 'books' };
    }
    if (route === '/brands/42')
      return { ...term, name: 'Before', id: 42, count: 0, image: null, version: 'v2' };
    if (route === '/brands' && body) throw new BridgeError(409, 'STALE_VERSION');
    assert.fail(route);
  });
  await unlock();
  const input = command(term);
  await call('categories', input);
  await run();
  await run();
  assert.equal(posts, 1);
  assert.equal(reads, 2);
  assert.equal((await call('operations/' + input.operationId)).body.status, 'succeeded');
  const edit = command({ ...term, id: 42, version: 'v1' });
  await call('brands', edit);
  await run();
  const failure = (await call('operations/' + edit.operationId)).body;
  assert.equal(failure.error, 'STALE_VERSION');
  assert.equal(failure.retryable, false);
  assert.deepEqual(
    failure.changes.find((v) => v.field === 'name'),
    { field: 'name', before: 'Before', after: 'Books' },
  );
});

test('lock and logout stop queued writes and explicit retry needs a fresh grant', async (t) => {
  let sent = 0;
  const { call, unlock, run, db, owner, other } = await plusFixture(t, () => {
    sent++;
    return { id: 4 };
  });
  await unlock();
  const save = command(term);
  await call('authors', save);
  const path = 'operations/' + save.operationId;
  await call('lock', {});
  await run();
  assert.equal((await call(path + '/retry', {})).status, 403);
  await unlock();
  assert.equal((await call(path)).body.error, 'PLUS_LOCKED');
  assert.equal((await call(path)).body.retryable, true);
  const peer = { ...other, accountId: owner.accountId };
  db.prepare(
    "INSERT INTO account_memberships(account_id,user_id,role,created_at) VALUES(?,?,'owner',?)",
  ).run(owner.accountId, peer.id, new Date().toISOString());
  db.prepare('UPDATE sessions SET account_id=? WHERE user_id=?').run(owner.accountId, peer.id);
  other.accountId = owner.accountId;
  assert.equal((await call('unlock', { pin }, peer)).status, 200);
  assert.equal((await call(path, undefined, peer)).body.retryable, false);
  assert.equal((await call('operations', undefined, peer)).body.items[0].retryable, false);
  assert.equal((await call(path + '/retry', {}, peer)).status, 409);
  await call(path + '/retry', {});
  await run();
  assert.equal((await call(path)).body.status, 'succeeded');
  assert.equal(sent, 1);
  await call('authors', command(term));
  db.prepare('UPDATE sessions SET revoked_at=?').run(new Date().toISOString());
  await run();
  assert.equal(sent, 1);
});

test('lost response reuses the exact operation on retry, media bytes never appear in history', async (t) => {
  let first;
  const { call, unlock, run, db } = await plusFixture(t, (_, body) => {
    if (!first) {
      first = body;
      throw new BridgeError(503, 'PLUS_UNAVAILABLE');
    }
    assert.deepEqual(body, first);
    return { id: 14 };
  });
  await unlock();
  const media = command({
    filename: 'example.png',
    alt: 'Art',
    base64: Buffer.from('89504e470d0a1a0a000000', 'hex').toString('base64'),
  });
  assert.equal((await call('media', media)).status, 202);
  await run();
  await run();
  const history = (await call('operations')).body;
  assert.equal(history.items[0].id, 14);
  assert.ok(!JSON.stringify(history).includes(media.data.base64));
  assert.equal(db.prepare('SELECT request_data FROM plus_operations').get().request_data, null);
});

test('Plus browse projects compact and legacy rows identically without requiring the editor payload', async (t) => {
  const row = {
    id: 12,
    name: 'Book',
    sku: 'A',
    type: 'simple',
    status: 'publish',
    regularPrice: '29',
    salePrice: '',
    manageStock: true,
    stockQuantity: -3,
    stockStatus: 'onbackorder',
    categories: [{ id: 9, name: 'Books' }],
    authors: [],
    brands: [],
    images: [],
  };
  let legacy = true;
  const { call, unlock } = await plusFixture(t, (path) => {
    const url = new URL(path, 'https://example.test');
    assert.equal(url.searchParams.get('compact'), '1');
    assert.equal(url.searchParams.get('search'), 'فيزياء');
    return {
      items: [
        legacy
          ? {
              ...row,
              stockQuantity: '-3',
              saleFrom: '0000-00-00',
              images: [null],
              description: 'editor only',
              variations: [null],
              categories: [{ id: 9, name: 'Books', description: 'unused' }],
            }
          : row,
      ],
      page: 1,
      total: 1,
      pages: 1,
    };
  });
  await unlock();
  for (legacy of [true, false]) {
    const res = await call('products?search=' + encodeURIComponent('فيزياء'));
    assert.equal(res.status, 200);
    assert.deepEqual(res.body.items, [row]);
  }
  assert.equal((await call('products?compact=1')).status, 400);
});

test('a read-only fallback is scoped to the active owner/store and never masks auth or filter failures', async (t) => {
  let code = 'PLUS_UNAVAILABLE';
  const { call, unlock, db, owner, other } = await plusFixture(t, () => {
    throw new BridgeError(503, code);
  });
  for (const [user, id, name] of [
    [owner, 1, 'History'],
    [owner, 2, 'Biology'],
    [other, 3, 'Other account'],
  ]) {
    db.prepare(
      `INSERT INTO catalog_items(id,account_id,connection_id,kind,external_id,name,sku,source_json,source_hash,created_at,updated_at)
      VALUES(?,?,?,'product',?,?,?,?,'test','now','now')`,
    ).run(
      String(id),
      user.accountId,
      user.connectionId,
      String(id),
      name,
      'B' + id,
      JSON.stringify({
        type: 'simple',
        status: 'publish',
        source: { stock_quantity: 7, price: '90', description: 'private text' },
      }),
    );
  }
  assert.equal((await call('products')).status, 403);
  await unlock();
  const res = await call('products?perPage=1');
  assert.equal(res.status, 200);
  assert.equal(res.body.snapshot, true);
  assert.equal(res.body.total, 2);
  assert.equal(res.body.pages, 2);
  assert.equal(res.body.items[0].name, 'Biology');
  assert.equal(res.body.items[0].stockQuantity, 7);
  assert.equal(res.body.items[0].regularPrice, '90');
  assert.ok(!JSON.stringify(res.body).includes('private text'));
  assert.equal((await call('products?page=2&perPage=1')).body.items[0].name, 'History');
  for (const path of [
    'products/1',
    'products?search=History',
    'products?categoryId=2',
    'products?status=draft',
    'products?sort=name',
  ]) {
    assert.equal((await call(path)).status, 503);
  }
  code = 'PLUS_UNAUTHORIZED';
  assert.equal((await call('products')).body.error.code, 'PLUS_UNAUTHORIZED');
});
