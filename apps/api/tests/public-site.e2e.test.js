import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { after, before } from 'node:test';
import { fileURLToPath } from 'node:url';

const publicOrigin = 'https://ops.example.test';
const publicPaths = ['/', '/about', '/contact', '/terms'];
const cardPath = '/.well-known/mcp/server-card.json';
const protocolVersion = '2025-11-25';
let server;
let dataDirectory;
let baseUrl;

before(async () => {
  dataDirectory = mkdtempSync(join(tmpdir(), 'woo-public-site-'));
  const listener = createServer().listen(0, '127.0.0.1');
  await once(listener, 'listening');
  const { port } = listener.address();
  await new Promise((resolve) => listener.close(resolve));
  baseUrl = `http://127.0.0.1:${port}`;
  server = spawn(process.execPath, ['dist/index.js'], {
    cwd: fileURLToPath(new URL('..', import.meta.url)),
    env: {
      SystemRoot: process.env.SystemRoot,
      NODE_ENV: 'production',
      PORT: String(port),
      WOO_OPS_BIND_HOST: '127.0.0.1',
      WOO_OPS_DATA_DIR: dataDirectory,
      WOO_OPS_DATABASE: join(dataDirectory, 'public.sqlite'),
      WEB_PUBLIC_URL: publicOrigin,
      SESSION_SECRET: randomBytes(32).toString('hex'),
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let logs = '';
  server.stdout.on('data', (chunk) => (logs += String(chunk)));
  server.stderr.on('data', (chunk) => (logs += String(chunk)));
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline && server.exitCode === null) {
    if (
      await fetch(baseUrl + '/health').then(
        (result) => result.ok,
        () => false,
      )
    )
      return;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  assert.fail('Public site test server did not start: ' + logs.slice(-1000));
});

after(async () => {
  if (server && server.exitCode === null && server.signalCode === null) {
    const exited = once(server, 'exit');
    server.kill();
    await exited;
  }
  if (dataDirectory)
    rmSync(dataDirectory, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

test('public pages are readable as raw HTML and negotiate concise Markdown', async () => {
  for (const path of publicPaths) {
    const canonical = publicOrigin + path;
    const response = await fetch(baseUrl + path, { headers: { accept: 'text/html' } });
    assert.equal(response.status, 200);
    assert.match(response.headers.get('content-type'), /^text\/html; charset=utf-8$/iu);
    assert.match(response.headers.get('vary'), /\bAccept\b/iu);
    assert.match(response.headers.get('link'), /rel="alternate"; type="text\/markdown"/u);
    assert.match(response.headers.get('link'), /<\/llms.txt>; rel="describedby"/u);
    assert.ok(response.headers.get('link').includes(`<${cardPath}>`));
    const html = await response.text();
    assert.equal([...html.matchAll(/<h1\b/giu)].length, 1);
    assert.ok(html.match(/<main>([\s\S]+?)<\/main>/u)[1].replace(/<[^>]*>/gu, '').length > 100);
    assert.match(html, /<title>[^<]+<\/title>/u);
    assert.match(html, /<meta name="description" content="[^"]+"/u);
    assert.ok(html.includes(`<link rel="canonical" href="${canonical}">`));
    for (const info of publicPaths.slice(1)) assert.ok(html.includes(`href="${info}"`));
    const metadata = JSON.parse(
      html.match(/<script type="application\/ld\+json">([^<]+)<\/script>/u)[1],
    );
    const entities = metadata['@graph'];
    const publisher = entities.find((node) => node['@type'] === 'Organization');
    assert.equal(metadata['@context'], 'https://schema.org');
    assert.ok(publisher.name && publisher.url && publisher.logo);
    assert.match(publisher.telephone, /^\+[1-9]\d{7,14}$/u);
    assert.ok(publisher.sameAs.every((profile) => new URL(profile).protocol === 'https:'));
    assert.ok(publisher.sameAs.length >= 2);
    assert.ok(entities.some((node) => node['@type'] === 'WebSite'));
    assert.ok(entities.some((node) => node['@type'] === 'SoftwareApplication'));
    assert.ok(entities.some((node) => node['@id'] === canonical));

    const htmlPreferred = await fetch(baseUrl + path, {
      headers: { accept: 'text/html, text/markdown;q=0' },
    });
    assert.equal(await htmlPreferred.text(), html);
    const markdown = await fetch(baseUrl + path, {
      headers: { accept: 'text/html;q=0.1, text/markdown' },
    });
    assert.equal(markdown.status, 200);
    assert.match(markdown.headers.get('content-type'), /^text\/markdown; charset=utf-8$/iu);
    const text = await markdown.text();
    assert.match(text, /^# \S/u);
    assert.ok(text.length < html.length / 2);
    const alternatePath = path === '/' ? '/index.md' : path + '.md';
    assert.equal(await (await fetch(baseUrl + alternatePath)).text(), text);

    if (path === '/') {
      assert.match(html, /href="tel:\+[1-9]\d+"/u);
      assert.ok(html.length < 4500);
      const direct = await fetch(baseUrl + '/', { headers: { accept: 'text/markdown' } });
      assert.equal(await direct.text(), text);
      for (const info of publicPaths.slice(1)) assert.ok(text.includes(publicOrigin + info));
      const bundlePath = html.match(/<script type="module"[^>]+src="([^" ]+)"/u)[1];
      assert.equal((await fetch(baseUrl + bundlePath, { method: 'HEAD' })).status, 200);
    }
  }
});

test('sitemap, robots and llms.txt limit discovery to public information', async () => {
  const robots = await fetch(baseUrl + '/robots.txt');
  assert.match(robots.headers.get('content-type'), /^text\/plain/iu);
  const directives = await robots.text();
  assert.ok(directives.includes(`Sitemap: ${publicOrigin}/sitemap.xml`));
  assert.match(directives, /^Content-Signal: search=yes, ai-train=no$/mu);
  assert.match(directives, /^Disallow: \/api\/$/mu);
  const sitemap = await fetch(baseUrl + '/sitemap.xml');
  assert.match(sitemap.headers.get('content-type'), /^application\/xml/iu);
  const xml = await sitemap.text();
  assert.match(xml, /<urlset xmlns="http:\/\/www\.sitemaps\.org\/schemas\/sitemap\/0\.9">/u);
  assert.deepEqual(
    [...xml.matchAll(/<loc>([^<]+)<\/loc>/gu)].map((item) => item[1]),
    publicPaths.map((path) => publicOrigin + path),
  );
  const llms = await fetch(baseUrl + '/llms.txt');
  assert.match(llms.headers.get('content-type'), /^text\/plain/iu);
  const content = await llms.text();
  assert.match(content, /^# CodzHub WOO\r?\n\r?\n> \S/u);
  for (const path of ['/index.md', '/about.md', '/contact.md', '/terms.md']) {
    assert.ok(content.includes(`](${publicOrigin + path})`));
  }
});

test('invalid URLs return 404 and workspace and callback routes keep their existing UI', async () => {
  for (const path of [
    '/missing-page',
    '/catalog/missing-page',
    '/brand/not-found.js',
    '/api/somewhere',
  ]) {
    assert.equal((await fetch(baseUrl + path)).status, 404);
  }
  const missing = await fetch(baseUrl + '/missing-page', { method: 'HEAD' });
  assert.equal(missing.status, 404);
  assert.equal(await missing.text(), '');
  assert.equal((await fetch(baseUrl + '/index.html', { redirect: 'manual' })).status, 308);

  for (const path of [
    '/orders',
    '/finance',
    '/catalog/',
    '/connections/woocommerce/callback?success=1',
  ]) {
    const response = await fetch(baseUrl + path);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('x-robots-tag'), 'noindex');
    const html = await response.text();
    assert.match(html, /<main><h1>[^<]+<\/h1>/u);
    assert.match(html, /<script type="module"/u);
    assert.doesNotMatch(html, /success=1/u);
  }
  for (const path of [
    '/api/v1/catalog',
    '/api/v1/finance/balances',
    '/api/v1/inventory/movements',
  ]) {
    const response = await fetch(baseUrl + path);
    assert.equal(response.status, 401);
    assert.equal(response.headers.get('cache-control'), 'no-store');
  }
});

test('the advertised MCP endpoint lists and reads only the public documentation', async () => {
  const cardResponse = await fetch(baseUrl + cardPath);
  assert.equal(cardResponse.status, 200);
  assert.match(cardResponse.headers.get('content-type'), /^application\/json/iu);
  const card = await cardResponse.json();
  assert.ok(card.name && card.version);
  assert.deepEqual(card.capabilities, { resources: {} });
  assert.equal(card.remotes[0].url, publicOrigin + '/mcp');
  assert.equal(card.transport.endpoint, publicOrigin + '/mcp');
  assert.equal((await fetch(baseUrl + '/mcp')).status, 405);
  const catalogResponse = await fetch(baseUrl + '/.well-known/ai-catalog.json');
  assert.equal(catalogResponse.status, 200);
  assert.match(catalogResponse.headers.get('content-type'), /^application\/ai-catalog\+json/iu);
  const catalog = await catalogResponse.json();
  const listedCard = new URL(catalog.entries[0].url);
  assert.equal(listedCard.origin, publicOrigin);
  const modernCard = await fetch(baseUrl + listedCard.pathname);
  assert.equal(modernCard.status, 200);
  assert.match(modernCard.headers.get('content-type'), /^application\/mcp-server-card\+json/iu);
  assert.equal((await modernCard.json()).remotes[0].url, publicOrigin + '/mcp');

  const rpc = (method, params, headers = {}) =>
    fetch(baseUrl + '/mcp', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
        'mcp-protocol-version': protocolVersion,
        ...headers,
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    });
  const initialized = await rpc('initialize', {
    protocolVersion,
    capabilities: {},
    clientInfo: { name: 'public-site-e2e', version: '1.0.0' },
  });
  assert.equal(initialized.status, 200);
  assert.deepEqual((await initialized.json()).result.capabilities, card.capabilities);
  const list = await rpc('resources/list');
  assert.equal(list.status, 200);
  const uris = (await list.json()).result.resources.map(({ uri }) => uri);
  assert.deepEqual(
    uris.filter((uri) => uri.startsWith('https:')),
    publicPaths.map((path) => publicOrigin + path),
  );

  const resource = await rpc('resources/read', { uri: publicOrigin + '/about' });
  assert.equal(resource.status, 200);
  assert.deepEqual((await resource.json()).result.contents, [
    {
      uri: publicOrigin + '/about',
      mimeType: 'text/markdown',
      text: await (await fetch(baseUrl + '/about.md')).text(),
    },
  ]);
  const denied = await rpc('resources/read', { uri: publicOrigin + '/api/v1/catalog' });
  assert.equal((await denied.json()).error.code, -32002);
  const write = await rpc('tools/call', { name: 'update_order' });
  assert.equal((await write.json()).error.code, -32601);
  const untrusted = await rpc('resources/list', {}, { origin: 'https://other.example.test' });
  assert.equal(untrusted.status, 403);

  const latestVersion = '2026-07-28';
  const discovered = await rpc(
    'server/discover',
    {
      _meta: {
        'io.modelcontextprotocol/protocolVersion': latestVersion,
        'io.modelcontextprotocol/clientCapabilities': {},
      },
    },
    { 'mcp-protocol-version': latestVersion, 'mcp-method': 'server/discover' },
  );
  assert.equal(discovered.status, 200);
  assert.deepEqual((await discovered.json()).result.capabilities, card.capabilities);
});
