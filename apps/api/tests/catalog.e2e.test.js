import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { encryptSecretEnvelope } from '@woo-ops/connectors';
import { PlusRepository, SqliteStore } from '@woo-ops/persistence';

test('catalog API scopes category results and protects images with the inventory grant', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'woo-catalog-api-'));
  const databasePath = join(directory, 'catalog.sqlite');
  const storeOrigin = 'https://catalog.example.test';
  const coverUrl = storeOrigin + '/media/cover.webp';
  const key = randomBytes(32).toString('base64');
  const pin = '731905';
  const email = `catalog-${randomUUID()}@example.test`;
  const password = 'correct horse battery staple';
  const port = await new Promise((resolve, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      if (!address || typeof address === 'string')
        return reject(new Error('CATALOG_PORT_UNAVAILABLE'));
      server.close(() => resolve(address.port));
    });
  });
  const baseUrl = `http://127.0.0.1:${port}`;
  const child = spawn(process.execPath, ['dist/index.js'], {
    cwd: fileURLToPath(new URL('..', import.meta.url)),
    env: {
      ...process.env,
      NODE_ENV: 'test',
      PORT: String(port),
      WEB_PUBLIC_URL: baseUrl,
      WOO_OPS_DATA_DIR: directory,
      WOO_OPS_DATABASE: databasePath,
      SESSION_SECRET: 'catalog-category-api-test-secret-with-enough-entropy',
      WOO_OPS_FINANCE_PIN: pin,
      TOKEN_ENCRYPTION_KEY: key,
      WOO_OPS_PLUS_TOKEN: '',
      WOO_OPS_INVENTORY_STORE_URL: storeOrigin,
      WOO_OPS_INVENTORY_TOKEN: randomUUID(),
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '';
  child.stdout.on('data', (chunk) => (output += chunk.toString()));
  child.stderr.on('data', (chunk) => (output += chunk.toString()));
  let store;
  try {
    const deadline = Date.now() + 15_000;
    while (Date.now() < deadline) {
      try {
        if ((await fetch(`${baseUrl}/health`)).ok) break;
      } catch {
        // Server startup is asynchronous.
      }
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    if (!(await fetch(`${baseUrl}/health`)).ok)
      throw new Error(`CATALOG_API_START_TIMEOUT ${output.slice(-500)}`);

    const unauthenticated = await fetch(`${baseUrl}/api/v1/catalog?categoryId=4`);
    assert.equal(unauthenticated.status, 401);
    const registration = await fetch(`${baseUrl}/api/v1/auth/register`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        email,
        password,
        accountName: 'Catalog test',
      }),
    });
    assert.equal(registration.status, 201);
    const { user } = await registration.json();
    const sessionCookies = (response) =>
      response.headers
        .getSetCookie()
        .map((value) => value.split(';', 1)[0])
        .join('; ');
    const cookie = sessionCookies(registration);
    const csrf = cookie.match(/(?:^|; )woo_ops_csrf=([^;]+)/u)?.[1];
    assert.ok(csrf);
    const connectionId = randomUUID();
    const now = new Date().toISOString();
    store = new SqliteStore(databasePath);
    store.db
      .prepare(
        'INSERT INTO connections (id, account_id, platform, store_url, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
      )
      .run(connectionId, user.accountId, 'woocommerce', storeOrigin, 'active', now, now);
    store.upsertCatalogPage(
      { accountId: user.accountId, correlationId: randomUUID() },
      {
        connectionId,
        cursor: 'products:1',
        pages: 1,
        items: [
          { externalId: '10', categories: [4, 5], name: 'Shared' },
          { externalId: '11', categories: [4], name: 'Single' },
        ].map((item) => ({
          identity: `product:${item.externalId}:variation:base`,
          kind: 'product',
          externalId: item.externalId,
          parentExternalId: null,
          name: item.name,
          sku: null,
          sourceJson: JSON.stringify({
            categories: item.categories.map((id) => ({ id, name: `Category ${id}` })),
            source: {
              images: [
                {
                  src:
                    item.externalId === '10' ? coverUrl : 'https://other.example.test/cover.webp',
                },
                { src: storeOrigin + '/media/back.webp' },
              ],
            },
          }),
        })),
      },
    );
    const unpairedConnectionId = randomUUID();
    store.db
      .prepare(
        'INSERT INTO connections (id, account_id, platform, store_url, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
      )
      .run(
        unpairedConnectionId,
        user.accountId,
        'woocommerce',
        'https://separate-shop.example.test',
        'active',
        now,
        now,
      );
    store.upsertCatalogPage(
      { accountId: user.accountId, correlationId: randomUUID() },
      {
        connectionId: unpairedConnectionId,
        cursor: 'products:1',
        pages: 1,
        items: [
          {
            identity: 'product:12:variation:base',
            kind: 'product',
            externalId: '12',
            parentExternalId: null,
            name: 'Unpaired',
            sku: null,
            sourceJson: JSON.stringify({ source: { images: [{ src: coverUrl }] } }),
          },
        ],
      },
    );
    const request = (query, session = cookie) =>
      fetch(`${baseUrl}/api/v1/catalog?${query}`, { headers: { cookie: session } });
    const post = (path, body) =>
      fetch(baseUrl + path, {
        method: 'POST',
        headers: { cookie, 'content-type': 'application/json', 'x-csrf-token': csrf },
        body: JSON.stringify(body),
      });
    const filtered = await request('kind=product&categoryId=4&categoryId=5&limit=1');
    assert.equal(filtered.status, 200);
    const filteredBody = await filtered.json();
    assert.equal(filteredBody.totalCount, 1);
    assert.deepEqual(
      filteredBody.items.map((item) => item.name),
      ['Shared'],
    );
    assert.equal((await request('categoryId=0')).status, 400);
    assert.equal((await request('categoryId=4&categoryId=bad')).status, 400);
    assert.equal(
      (await request(new URLSearchParams(Array(21).fill(['categoryId', '4'])).toString())).status,
      400,
    );
    const imagesQuery = 'kind=product&includeImages=1';
    const locked = await request(imagesQuery);
    assert.equal(locked.status, 200);
    assert.equal(locked.headers.get('cache-control'), 'no-store');
    assert.equal(
      locked.headers
        .get('content-security-policy')
        ?.split('; ')
        .find((directive) => directive.startsWith('img-src ')),
      "img-src 'self' " + storeOrigin,
    );
    assert.ok((await locked.json()).items.every((item) => !Object.hasOwn(item, 'imageUrl')));

    const financeUnlock = await post('/api/v1/finance/unlock', { pin });
    assert.equal(financeUnlock.status, 200);
    assert.ok(
      (await (await request(imagesQuery)).json()).items.every(
        (item) => !Object.hasOwn(item, 'imageUrl'),
      ),
    );

    // A saved Plus pairing can request images for this store only, using a distinct grant.
    const paired = JSON.stringify({
      accountId: user.accountId,
      connectionId,
      storeUrl: storeOrigin + '/',
      token: randomUUID(),
    });
    new PlusRepository(store).savePairing(
      { accountId: user.accountId, role: 'owner', actorId: user.id, correlationId: randomUUID() },
      connectionId,
      JSON.stringify(encryptSecretEnvelope(paired, key)),
    );
    const bundled = () =>
      fetch(baseUrl + '/api/v1/catalog?' + imagesQuery, {
        headers: { cookie, 'X-Inventory-Scope': 'woo-plus' },
      });
    assert.equal((await bundled()).status, 403);
    assert.equal((await post('/api/v1/woo-plus/unlock', { pin })).status, 200);
    const bundledImages = await bundled();
    assert.equal(bundledImages.status, 200);
    assert.deepEqual(
      (await bundledImages.json()).items.map((item) => [item.name, item.imageUrl]),
      [
        ['Shared', coverUrl],
        ['Single', null],
      ],
    );
    assert.ok(
      (await (await request(imagesQuery)).json()).items.every(
        (item) => !Object.hasOwn(item, 'imageUrl'),
      ),
    );
    assert.equal((await post('/api/v1/woo-plus/lock', {})).status, 204);

    const inventoryUnlock = await post('/api/v1/inventory/unlock', { pin });
    assert.equal(inventoryUnlock.status, 200);
    assert.equal((await bundled()).status, 403);
    const { items: withImages } = await (await request(imagesQuery)).json();
    assert.deepEqual(
      withImages.map((item) => [item.name, item.imageUrl]),
      [
        ['Shared', coverUrl],
        ['Single', null],
        ['Unpaired', undefined],
      ],
    );
    assert.equal(Object.hasOwn(withImages[2], 'imageUrl'), false);
    assert.ok(
      (await (await request('kind=product')).json()).items.every(
        (item) => !Object.hasOwn(item, 'imageUrl'),
      ),
    );

    const secondSession = await fetch(baseUrl + '/api/v1/auth/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email, password }),
    });
    assert.equal(secondSession.status, 200);
    const { items: lockedSessionItems } = await (
      await request(imagesQuery, sessionCookies(secondSession))
    ).json();
    assert.ok(lockedSessionItems.every((item) => !Object.hasOwn(item, 'imageUrl')));
    assert.equal((await post('/api/v1/inventory/lock', {})).status, 204);
    assert.ok(
      (await (await request(imagesQuery)).json()).items.every(
        (item) => !Object.hasOwn(item, 'imageUrl'),
      ),
    );
  } finally {
    if (store?.db.open) store.db.close();
    if (child.exitCode === null && child.signalCode === null) {
      child.kill('SIGTERM');
      await new Promise((resolve) => setTimeout(resolve, 250));
      if (child.exitCode === null && child.pid !== undefined && process.platform === 'win32')
        await new Promise((resolve) =>
          execFile(
            'taskkill',
            ['/PID', String(child.pid), '/T', '/F'],
            { windowsHide: true },
            resolve,
          ),
        );
    }
    child.stdout.destroy();
    child.stderr.destroy();
    rmSync(directory, { recursive: true, force: true });
  }
});
