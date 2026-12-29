// Explicit integration lab only. Refuse arbitrary stores, credentials and redirects.
import { spawn, execFileSync } from 'node:child_process';
import { once } from 'node:events';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { randomBytes, randomUUID } from 'node:crypto';
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  plusFixture,
  command,
  product,
  term,
  storeUrl,
} from '../apps/api/tests/woo-plus-fixture.js';
import { BridgeError } from '../apps/api/src/plus-bridge.ts';

test('offline HTTP round trip between the API runner, SQLite and the installed WordPress plugin', async (t) => {
  const lab = process.env.PLUS_LOCAL_LAB;
  assert.ok(lab, 'Point PLUS_LOCAL_LAB at the throwaway plus_lab installation');
  const wp = join(lab, 'wordpress');
  const php = process.env.PLUS_LOCAL_PHP || join(lab, 'php', 'php.exe');
  const args = ['-c', join(lab, 'php.ini'), '-d', 'display_errors=0', '-d', 'opcache.enable=1'];
  const root = 'http://127.0.0.1:65088';
  const key = execFileSync(
    php,
    [
      ...args,
      '-r',
      `require "wp-load.php";
 if(wp_get_environment_type()!=='local' || DB_NAME!=='plus_lab' || !WP_HTTP_BLOCK_EXTERNAL || home_url()!=='${root}')exit(1);
 echo WOO_OPS_PLUS_TOKEN;`,
    ],
    { cwd: wp, encoding: 'utf8' },
  );
  const server = spawn(php, [...args, '-S', '127.0.0.1:65088'], {
    cwd: wp,
    windowsHide: true,
    stdio: 'ignore',
  });
  await once(server, 'spawn');
  t.after(() => server.kill());
  await wait(400);
  assert.equal(server.exitCode, null, 'Port 65088 must be free');
  const bridge = async (path, body) => {
    const [route, query = ''] = path.split('?');
    const params = new URLSearchParams(query);
    params.set('rest_route', '/codzhubwooplus/v1' + route);
    const response = await fetch(root + '/?' + params, {
      method: body ? 'POST' : 'GET',
      headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
      redirect: 'error',
      signal: AbortSignal.timeout(30000),
    });
    const json = await response.json().catch(() => {
      throw Error('Invalid JSON for ' + route + ' ' + response.status);
    });
    if (!response.ok) throw new BridgeError(response.status, json.code);
    // The lab uses loopback HTTP. Production requires a pinned public HTTPS origin.
    if (route === '/health') {
      assert.equal(new URL(json.storeUrl).origin, root);
      json.storeUrl = storeUrl;
    }
    return json;
  };
  await bridge('/health');
  const pairing = {
    encryptionKey: randomBytes(32).toString('base64'),
    inventoryToken: '',
    connect(accountId, url, token) {
      if (token !== key) throw Error('Wrong lab key');
      return { accountId, storeUrl: url, request: bridge };
    },
  };
  const { call, run, unlock, store, ctx, owner } = await plusFixture(t, bridge, storeUrl, pairing);
  assert.equal((await unlock()).status, 200);
  assert.equal((await call('setup', { connectionId: owner.connectionId, token: key })).status, 200);
  const read = async (path) => {
    const res = await call(path);
    assert.equal(res.status, 200, path + ' ' + (res.body.error?.code ?? ''));
    return res.body;
  };
  const gateway = await read('paymob/status');
  assert.equal(typeof gateway.enabled, 'boolean');
  assert.equal((await call('paymob/sync', {})).status, 200);
  assert.deepEqual((await read('paymob/transactions')).items, []);
  const write = async (path, data) => {
    const cmd = command(data);
    const res = await call(path, cmd);
    assert.equal(res.status, 202, path + ' ' + JSON.stringify(res.body.error));
    assert.equal(await run(), true);
    const receipt = await read('operations/' + cmd.operationId);
    assert.equal(receipt.status, 'succeeded', path + ' ' + receipt.error);
    assert.equal((await call(path, cmd)).body.id, receipt.id);
    return read(path + '/' + receipt.id);
  };
  const suffix = randomUUID().slice(0, 8);
  const health = await read('health');
  console.log('WP', health.wordpressVersion, 'Woo', health.wooVersion, 'Plus', health.version);
  await read('overview');
  await read('shipping-classes');
  const cover = {
    filename: 'book.png',
    alt: 'Test',
    base64:
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  };
  const media = await write('media', cover);
  assert.ok(media.version);
  await write('media', { id: media.id, version: media.version, alt: 'Cover' });
  const createTerm = async (kind) =>
    (await write(kind, { ...term, name: kind + suffix, imageId: media.id })).id;
  const data = {
    ...product,
    name: 'رياضيات ' + suffix,
    sku: 'LAB' + suffix,
    categoryIds: [await createTerm('categories')],
    authorIds: [await createTerm('authors')],
    brandIds: [await createTerm('brands')],
    imageIds: [media.id],
    manageStock: true,
  };
  const draft = await write('products', data);
  assert.equal(draft.status, 'draft');
  assert.equal(store.listCatalog(ctx, { kind: 'product' }).totalCount, 0);
  const live = await write('products', {
    ...data,
    id: draft.id,
    version: draft.version,
    status: 'publish',
  });
  assert.equal(live.images[0].alt, 'Cover');
  assert.equal(live.stockQuantity, 0);
  assert.equal(store.listCatalog(ctx, { kind: 'product' }).items[0].sku, data.sku);
  const page = await read('products?search=' + data.sku);
  assert.equal(page.total, 1);
  assert.equal(page.items[0].id, live.id);
  assert.equal(page.items[0].sku, data.sku);
  assert.ok(!('description' in page.items[0]) && !('variations' in page.items[0]));
  assert.equal((await read('products/' + live.id)).version, live.version);
  const attr = { name: 'Edition', options: ['A', 'B'], variation: true };
  const variable = await write('products', {
    ...data,
    manageStock: false,
    sku: 'ALT' + suffix,
    type: 'variable',
    regularPrice: '',
    attributes: [attr],
    variations: attr.options.map((option) => ({
      id: 0,
      sku: option + suffix,
      regularPrice: '20',
      salePrice: '',
      imageId: media.id,
      attributes: { Edition: option },
      manageStock: true,
    })),
  });
  assert.equal(variable.variations.length, 2);
  const byVariation = await read('products?perPage=1&search=A' + suffix);
  assert.equal(byVariation.items[0].id, variable.id);
  assert.equal(byVariation.items[0].type, 'variable');
  assert.ok(!('variations' in byVariation.items[0]));
  for (const path of [
    'overview',
    'products',
    'categories',
    'authors',
    'brands',
    'media',
    'operations',
  ])
    await read(path);
  assert.equal((await read('operations')).total, 8);
  const remove = async (path, item) => {
    const cmd = command({ id: item.id, version: item.version, action: 'delete' });
    const res = await call(path, cmd);
    assert.equal(res.status, 202, path + ' ' + JSON.stringify(res.body.error));
    assert.equal(await run(), true);
    const receipt = await read('operations/' + cmd.operationId);
    assert.equal(receipt.status, 'succeeded', path + ' ' + receipt.error);
    assert.equal(receipt.action, 'delete');
    assert.equal((await call(path, cmd)).body.id, item.id);
    assert.equal((await call(path + '/' + item.id)).status, 404, path);
  };
  await remove('products', await read('products/' + live.id));
  assert.equal(store.listCatalog(ctx, { kind: 'product' }).totalCount, 0);
  assert.equal((await read('products?search=' + data.sku)).total, 0);
  await remove('products', await read('products/' + variable.id));
  assert.equal((await read('products?search=A' + suffix)).total, 0);
  for (const kind of ['categories', 'authors', 'brands']) {
    await remove(kind, await write(kind, { ...term, name: 'unused' + kind + suffix }));
  }
  await remove('media', await write('media', { ...cover, filename: 'unused-' + suffix + '.png' }));
});
