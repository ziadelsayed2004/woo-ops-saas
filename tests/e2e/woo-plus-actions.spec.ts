import { expect, test, type Page } from '@playwright/test';
import { blankProduct } from '../../apps/web/src/plusProduct';
import type { Operation, PlusSetupInfo, Product, Term } from '../../apps/web/src/wooPlus';

const png =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGPoMZcCAAIwAN7BAIaEAAAAAElFTkSuQmCC';
const prefix = '/api/v1/woo-plus/';
const paged = (items: unknown[]) => ({
  page: 1,
  pages: items.length ? 1 : 0,
  total: items.length,
  items,
});
type Write = { resource: string; operationId: string; data: Record<string, unknown> };
const now = '2026-12-02T09:00:00Z';

async function mockPlus(page: Page, locked = false, setup?: PlusSetupInfo, arabic = false) {
  const calls: string[] = [];
  const writes: Write[] = [];
  const operations: Operation[] = [];
  const product: Product = {
    ...blankProduct(),
    id: 45,
    version: 'first',
    name: 'Chemistry',
    sku: 'CHM',
    slug: 'chemistry-book',
    stockQuantity: 7,
    stockStatus: 'instock',
    regularPrice: '80',
    status: 'publish',
  };
  const term: Term = {
    id: 12,
    name: 'Primary',
    slug: 'primary',
    parent: 0,
    image: null,
    description: '',
    count: 1,
    version: 'v1',
  };
  const media = {
    id: 4,
    title: 'Workbook',
    alt: 'Original cover',
    url: '',
    thumbnail: '',
    version: 'media-v1',
  };
  const inquiries: string[] = [];
  let dropNext = false;
  let failNext = false;
  const deleted = new Set<string>();
  await page.addInitScript(
    (locale) => {
      document.cookie = 'woo_ops_csrf=test-csrf; path=/';
      localStorage.setItem('woo-ops-locale', locale);
    },
    arabic ? 'ar' : 'en',
  );
  await page.route('**/api/v1/**', async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const { pathname } = url;
    const json = (value: unknown, status = 200) => route.fulfill({ status, json: value });
    if (pathname === '/api/v1/auth/session')
      return json({
        user: { id: 'user-1', accountId: 'store-1', email: 'owner@example.test', role: 'owner' },
      });
    if (!pathname.startsWith(prefix)) return json({}, 404);
    const key = pathname.slice(prefix.length);
    calls.push(key + url.search);
    const post = req.method() === 'POST';
    if (post && req.headers()['x-csrf-token'] !== 'test-csrf')
      return json({ error: { code: 'PLUS_PERMISSION_DENIED' } }, 403);
    const access = () =>
      json({
        configured: true,
        unlocked: !locked,
        expiresAt: locked ? null : Date.now() + 900000,
        setup: locked ? undefined : setup,
      });
    if (key === 'access') return access();
    if (key === 'unlock') {
      if (req.postDataJSON().pin !== '123456')
        return json({ error: { code: 'PLUS_PIN_INVALID' } }, 400);
      locked = false;
      return access();
    }
    if (key === 'lock') {
      locked = true;
      return route.fulfill({ status: 204 });
    }
    if (locked) return json({ error: { code: 'PLUS_LOCKED' } }, 403);
    if (setup && key === 'setup') {
      if (!post) return json(setup);
      const { connectionId, token } = req.postDataJSON();
      if (url.search || setup.source === 'environment' || connectionId !== 'store-2')
        return json({ error: { code: 'PLUS_INVALID' } }, 400);
      if (token !== 'a'.repeat(64)) return json({ error: { code: 'PLUS_UNAUTHORIZED' } }, 502);
      setup = { source: 'saved', connectionId, connections: setup.connections };
      return json(setup);
    }
    if (key === 'overview')
      return json({
        total: 1,
        published: 1,
        drafts: 0,
        inStock: 1,
        outOfStock: 0,
        backorders: 0,
        noImage: 1,
        noPrice: 0,
        noSku: 0,
        categories: 1,
        authors: 1,
        brands: 1,
        recent: [product],
      });
    if (key === 'health')
      return json({
        version: '1.0',
        wordpressVersion: '6.8',
        wooVersion: '10',
        storeUrl: 'https://sandbox.test/',
        warnings: [],
        authorSource: 'product_author',
        brandSource: 'product_brand',
        stockReady: true,
        paymobAvailable: true,
      });
    if (key === 'operations') return json(paged(operations));
    if (key.startsWith('operations/') && key.endsWith('/retry') && post) {
      const op = operations.find((item) => item.operationId === key.split('/')[1]);
      if (!op?.retryable) return json({}, 409);
      op.status = 'succeeded';
      op.error = null;
      op.retryable = false;
      return json(op, 202);
    }
    if (key.startsWith('operations/'))
      return json(operations.find((op) => op.operationId === key.split('/')[1]));
    if (key === 'shipping-classes') return json({ items: [] });
    if (key === 'paymob/status')
      return json({
        active: true,
        enabled: true,
        installed: true,
        mode: 'test',
        callbackAvailable: true,
        inquiryAvailable: true,
        gateways: [{ id: 'cc', title: 'Test gateway', enabled: true }],
        checkedAt: now,
        lastPaidAt: now,
        lastCallbackAt: null,
        lastVerifiedAt: null,
        lastVerifiedPaidAt: null,
      });
    if (key === 'paymob/sync') return json({ count: 0, more: false });
    if (key === 'paymob/inquire') {
      inquiries.push(req.postDataJSON().transactionId);
      return json({});
    }
    if (key === 'paymob/transactions')
      return json({
        items: [
          {
            key: 'txn',
            orderNumber: '123',
            orderId: 'order-1',
            orderAmount: '123456',
            orderCurrency: 'EGP',
            orderStatus: 'completed',
            orderRefund: '0',
            transactionId: '789123',
            method: 'Visa',
            currency: 'EGP',
            amountMinor: '123456',
            refundMinor: '0',
            status: 'paid',
            match: inquiries.length ? 'matched' : 'unverified',
            createdAt: now,
            source: inquiries.length ? 'inquiry' : 'woo',
            mode: inquiries.length ? 'live' : null,
            settlement: inquiries.length ? 'settled' : null,
            receivedMinor: inquiries.length ? '123456' : null,
            settlementMinor: inquiries.length ? '120000' : null,
            verifiedAt: inquiries.length ? now : null,
          },
        ],
        cursor: null,
        totals: [
          {
            currency: 'EGP',
            total: 1,
            successful: 1,
            failed: 0,
            paid: '123456',
            refunds: '0',
            issues: 0,
            unknownRefunds: 0,
            confirmedCount: inquiries.length,
            received: inquiries.length ? '123456' : null,
            settled: inquiries.length ? '120000' : null,
            settledCount: inquiries.length,
            testCount: 0,
            pending: 0,
            refunded: 0,
            wooOnly: inquiries.length ? 0 : 1,
            unknownLiveRefunds: 0,
            unknownSettlements: 0,
            unknownModeCount: 0,
          },
        ],
      });
    if (key === 'products/45') return json(product);
    if (!['products', 'categories', 'authors', 'brands', 'media'].includes(key))
      return json({}, 404);
    if (!post)
      return json(
        paged(
          deleted.has(key) ? [] : [key === 'products' ? product : key === 'media' ? media : term],
        ),
      );
    const { operationId, data } = req.postDataJSON();
    writes.push({ resource: key, operationId, data });
    if (dropNext) {
      dropNext = false;
      return route.abort('timedout');
    }
    const op: Operation = {
      operationId,
      resource: key,
      id: data.id ?? 89,
      summary: data.action === 'delete' ? '#' + data.id : 'Save ' + key,
      ...(data.action === 'delete' && { action: 'delete' as const }),
      status: 'succeeded',
      changes: [],
      actor: 'Operator',
      error: null,
      retryable: false,
      createdAt: now,
    };
    if (failNext) {
      failNext = false;
      op.status = 'failed';
      op.error = 'PLUS_UNAVAILABLE';
      op.retryable = true;
      operations.push(op);
      return json(op, 202);
    }
    operations.push(op);
    if (data.action === 'delete') deleted.add(key);
    else if (key === 'products' && data.id) product.name = data.name;
    return json({ ...op, status: key === 'products' ? 'pending' : 'succeeded' }, 202);
  });
  await page.goto('/woo-plus');
  await expect(
    page.getByRole('heading', { name: arabic ? 'إدارة المتجر' : 'Store management', exact: true }),
  ).toBeVisible({ timeout: 25_000 });
  return {
    calls,
    writes,
    inquiries,
    term,
    product,
    failNext: () => {
      failNext = true;
    },
    dropNext: () => {
      dropNext = true;
    },
  };
}

type Store = PlusSetupInfo['connections'][number];
const stores: [Store, Store] = [
  { id: 'store-1', storeUrl: 'https://first.test/' },
  { id: 'store-2', storeUrl: 'https://sandbox.test/shop' },
];

for (const arabic of [true, false]) {
  test(
    'Published product opens the connected storefront in a new tab ' + (arabic ? 'ar' : 'en'),
    async ({ page }) => {
      const width = arabic ? 360 : 1366;
      await page.setViewportSize({ width, height: 820 });
      const { writes, product } = await mockPlus(
        page,
        false,
        { source: 'saved', connections: stores, connectionId: 'store-2' },
        arabic,
      );
      await page.getByTestId('plus-tab-products').click();
      const row = page.getByRole('row').filter({ hasText: 'Chemistry' });
      const link = row.getByRole('link', {
        name: arabic ? 'عرض المنتج Chemistry' : 'View product Chemistry',
      });
      const url = 'https://sandbox.test/shop/?post_type=product&p=45';
      await expect(link).toHaveAttribute('href', url);
      await expect(link).toHaveAttribute('rel', 'noopener noreferrer');
      await link.scrollIntoViewIfNeeded();
      await expect(link).toBeInViewport();
      if (process.env.PLUS_SHOTS)
        await page.screenshot({
          path: 'artifacts/T1007-products-' + width + '.png',
          animations: 'disabled',
        });
      await page
        .context()
        .route('https://sandbox.test/**', (route) =>
          route.fulfill({ contentType: 'text/html', body: '<h1>Chemistry</h1>' }),
        );
      const [other] = await Promise.all([page.waitForEvent('popup'), link.click()]);
      await expect(other).toHaveURL(url);
      await other.close();
      await expect(page.getByTestId('plus-tab-products')).toHaveAttribute('aria-selected', 'true');
      product.status = 'draft';
      await page.getByTestId('plus-tab-overview').click();
      await page.getByTestId('plus-tab-products').click();
      await expect(row).toBeVisible();
      await expect(row.getByRole('link')).toHaveCount(0);
      expect(writes).toEqual([]);
    },
  );
}

test('Plus setup after PIN verifies the selected store and clears keys on failure and success', async ({
  page,
}) => {
  const { calls } = await mockPlus(page, true, {
    source: 'none',
    connections: stores,
    issue: 'PLUS_NOT_CONFIGURED',
  });
  const panel = page.getByTestId('plus-setup');
  await expect(panel).toHaveCount(0);
  await page.locator('#plus-pin').fill('123456');
  await page.getByRole('button', { name: 'Unlock', exact: true }).click();
  await expect(panel).toBeVisible();
  expect(calls.filter((key) => !['access', 'unlock'].includes(key))).toEqual([]);
  await expect(panel.getByRole('alert')).toHaveCount(1);
  const save = panel.getByRole('button', { name: 'Verify and save' });
  const key = panel.locator('input[type=password]');
  await expect(save).toBeDisabled();
  await expect(key).toBeDisabled();
  await panel.getByRole('combobox').click();
  await page.getByRole('option', { name: stores[1].storeUrl }).click();
  await expect(panel.getByRole('link')).toHaveAttribute(
    'href',
    'https://sandbox.test/shop/wp-admin/admin.php?page=codzhubwooplus',
  );
  await key.fill('123456');
  await save.click();
  await expect(panel.getByRole('alert')).toContainText('at least 32 characters');
  expect(calls).not.toContain('setup');
  await key.fill('b'.repeat(64));
  await save.click();
  await expect(panel.getByRole('alert')).toContainText('rejected the Plus key');
  await expect(key).toHaveValue('');
  await key.fill('a'.repeat(64));
  await save.click();
  await expect(page.getByText('Chemistry')).toBeVisible();
  await expect(page.getByText('Store verified and Plus key saved.')).toBeVisible();
  expect(calls.filter((k) => k.startsWith('setup'))).toEqual(['setup', 'setup']);
  expect(
    await page.evaluate(() =>
      [location.href, JSON.stringify(localStorage), JSON.stringify(sessionStorage)].every(
        (v) => !v.includes('a'.repeat(64)) && !v.includes('b'.repeat(64)),
      ),
    ),
  ).toBeTruthy();
  await page.getByTestId('plus-tab-diagnostics').click();
  await panel.getByRole('button', { name: 'Update connection' }).click();
  await expect(key).toHaveValue('');
  await panel.getByRole('combobox').click();
  await page.getByRole('option', { name: stores[0].storeUrl }).click();
  await panel.getByRole('button', { name: 'Cancel' }).click();
  await expect(panel.getByText(stores[1].storeUrl)).toBeVisible();
  await page.getByRole('button', { name: 'Lock store management' }).click();
  await expect(panel).toHaveCount(0);
});

test('Plus setup handles no store and refreshes active connections on Arabic phones', async ({
  page,
}) => {
  await page.setViewportSize({ width: 360, height: 800 });
  const setup: PlusSetupInfo = { source: 'none', connections: [], issue: 'PLUS_NO_CONNECTION' };
  await mockPlus(page, false, setup, true);
  const panel = page.getByTestId('plus-setup');
  await expect(panel.getByRole('link')).toHaveAttribute('href', '/connections');
  await expect(panel.locator('input')).toHaveCount(0);
  setup.connections = [stores[1]];
  setup.issue = 'PLUS_NOT_CONFIGURED';
  await panel.getByRole('button', { name: 'تحديث' }).click();
  await expect(panel.getByText(stores[1].storeUrl)).toBeVisible();
  await expect(panel.locator('input[type=password]')).toBeEnabled();
  await expect(panel).toContainText('إنشاء مفتاح الربط');
  expect(
    await panel.evaluate(
      (n) =>
        n.scrollWidth <= n.clientWidth + 1 && n.getBoundingClientRect().width <= window.innerWidth,
    ),
  ).toBeTruthy();
});

test('Plus diagnostics keeps a server-managed connection read-only', async ({ page }) => {
  const { calls } = await mockPlus(page, false, {
    source: 'environment',
    connections: stores,
    connectionId: 'store-1',
  });
  const plugin = page.getByText('CodzHub Woo Plus', { exact: true });
  await expect(plugin.locator('..').getByText('1.0', { exact: true })).toBeVisible();
  await page.getByTestId('plus-tab-diagnostics').click();
  const panel = page.getByTestId('plus-setup');
  await expect(panel).toContainText('OPS server manages this connection');
  await expect(page.getByText(/Update CodzHub Woo Plus on WordPress/)).toBeVisible();
  await expect(panel.locator('input')).toHaveCount(0);
  expect(calls).not.toContain('setup');
});

test('Plus preview exposes only two checkout plans and unlocks with a six-digit PIN', async ({
  page,
}) => {
  const { calls } = await mockPlus(page, true);
  const pin = page.locator('#plus-pin');
  const unlock = page.getByRole('button', { name: 'Unlock', exact: true });
  await pin.fill('12a');
  await expect(unlock).toBeDisabled();
  await pin.fill('000000');
  await unlock.click();
  await expect(pin).toHaveAttribute('aria-invalid', 'true');
  await page.getByRole('button', { name: 'Try for free' }).click();
  const workspace = page.getByTestId('woo-plus-workspace');
  await expect(workspace).toHaveAttribute('data-preview', 'true');
  await page.getByTestId('plus-tab-products').click();
  await page.getByTestId('plus-new-product').click();
  const modal = page.getByRole('dialog', { name: 'Store management plans' });
  await expect(modal.getByRole('article')).toHaveCount(2);
  await expect(modal.getByText('Lifetime')).toHaveCount(0);
  await expect(modal.getByText(/Stock receipts, withdrawals.*product images/)).toBeVisible();
  for (const [plan, price] of [
    ['Monthly', '$75'],
    ['Annual', '$600'],
  ] as const) {
    const offer = modal.getByRole('article').filter({ hasText: plan });
    await expect(offer.getByText(price, { exact: true })).toBeVisible();
    const link = new URL((await offer.getByRole('link').getAttribute('href'))!);
    expect(link.origin + link.pathname).toBe('https://wa.me/201043355777');
    expect(link.searchParams.get('text')).toContain('including stock management');
    expect(link.searchParams.get('text')).toContain(plan);
    expect(link.searchParams.get('text')).toContain(price);
  }
  await modal.getByRole('button', { name: 'Close' }).click();
  await page.getByTestId('plus-delete-products-1').click();
  await expect(modal).toBeVisible();
  await modal.getByRole('button', { name: 'Close' }).click();
  await page.getByTestId('plus-tab-paymob').click();
  await page.getByRole('button', { name: 'Download Excel' }).click();
  await expect(modal).toBeVisible();
  await modal.getByRole('button', { name: 'Close' }).click();
  await page.getByRole('button', { name: 'Back to PIN' }).click();
  expect(calls.filter((x) => x !== 'access' && x !== 'unlock')).toEqual([]);
  await pin.fill('١٢٣ ٤٥٦');
  await expect(pin).toHaveValue('123456');
  await unlock.click();
  await expect(workspace).toHaveAttribute('data-preview', 'false');
  await expect(workspace.getByText('Chemistry')).toBeVisible();
  await page.getByRole('button', { name: 'Lock store management' }).click();
  await expect(pin).toHaveValue('');
  expect(calls).toContain('lock');
});

test('an existing product without a slug suggests its SKU and shows the change for review', async ({
  page,
}) => {
  const { product, writes } = await mockPlus(page);
  product.slug = '';
  product.status = 'draft';
  await page.getByTestId('plus-tab-products').click();
  await page
    .getByRole('row')
    .filter({ hasText: product.name })
    .getByRole('button', { name: 'Edit' })
    .click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByRole('combobox', { name: /Status/ })).toHaveText('Draft');
  await expect(dialog.getByRole('textbox', { name: 'Slug' })).toHaveValue(product.sku);
  await dialog.getByTestId('plus-save').click();
  await expect(dialog.getByRole('row').filter({ hasText: 'Slug' })).toContainText(product.sku);
  await expect(dialog.getByTestId('plus-confirm')).toHaveText('Confirm and save');
  expect(writes).toHaveLength(0);
});

test('product slug follows the SKU until customized and survives review', async ({ page }) => {
  const { writes } = await mockPlus(page);
  await page.getByRole('button', { name: 'Add product', exact: true }).click();
  const dialog = page.getByRole('dialog');
  const sku = dialog.getByRole('textbox', { name: 'SKU' });
  const slug = dialog.getByRole('textbox', { name: 'Slug' });
  await dialog.getByRole('textbox', { name: 'Product name' }).fill('Workbook');
  await dialog.getByRole('textbox', { name: 'Regular price' }).fill('90');
  await sku.fill(' 0012 ');
  await expect(slug).toHaveValue('0012');
  await sku.fill('0013');
  await expect(slug).toHaveValue('0013');
  await slug.fill('custom');
  await slug.clear();
  await dialog.getByTestId('plus-save').click();
  const slugRow = dialog.getByRole('row').filter({ hasText: 'Slug' });
  await expect(slugRow).toContainText('0013');
  await dialog.getByRole('button', { name: 'Back to edit' }).click();
  await slug.fill('my-workbook');
  await dialog.getByTestId('plus-save').click();
  await expect(slugRow).toContainText('my-workbook');
  await dialog.getByRole('button', { name: 'Back to edit' }).click();
  await sku.fill('0014');
  await expect(slug).toHaveValue('my-workbook');
  await dialog.getByTestId('plus-save').click();
  await expect(dialog.getByTestId('plus-confirm')).toHaveText('Confirm and publish');
  expect(writes).toHaveLength(0);
  await dialog.getByTestId('plus-confirm').click();
  await expect(dialog).toHaveCount(0);
  expect(writes[0]?.data).toMatchObject({ sku: '0014', slug: 'my-workbook', status: 'publish' });
});

test('new products default to published, but the owner can choose a draft', async ({ page }) => {
  const { calls, writes, dropNext } = await mockPlus(page);
  await page.getByTestId('plus-tab-products').click();
  await page.getByTestId('plus-new-product').click();
  const dialog = page.getByRole('dialog');
  const review = dialog.getByTestId('plus-save');
  const confirm = dialog.getByTestId('plus-confirm');
  await review.click();
  await expect(dialog.getByText('Enter a product name and SKU.')).toBeVisible();
  await dialog.getByRole('textbox', { name: 'Product name' }).fill('Biology');
  await dialog.getByRole('textbox', { name: 'SKU' }).fill('BIO');
  const status = dialog.getByRole('combobox', { name: /Status/ });
  await expect(status).toHaveText('Published');
  await review.click();
  await expect(dialog.getByRole('alert')).toContainText('Enter a valid price.');
  await expect(confirm).toHaveCount(0);
  await status.click();
  await page.getByRole('option', { name: 'Draft' }).click();
  await expect(status).toHaveText('Draft');
  await dialog.getByRole('textbox', { name: 'Regular price' }).fill('100');
  await dialog.getByRole('textbox', { name: 'Sale price' }).fill('130');
  await review.click();
  await expect(dialog.getByText(/sale price must be lower/i)).toBeVisible();
  await dialog.getByRole('textbox', { name: 'Sale price' }).fill('85');
  await dialog.getByRole('button', { name: 'Choose image' }).click();
  await page.getByTestId('plus-media-4').click();
  await expect(dialog.getByText('Main image')).toBeVisible();
  await review.click();
  await expect(confirm).toHaveText('Confirm and save');
  expect(writes).toHaveLength(0);
  dropNext();
  await confirm.click();
  // An uncertain transport retry reuses the same request and operationId.
  await expect(
    dialog.getByRole('alert').filter({ hasText: 'Unable to reach the store' }),
  ).toBeVisible();
  await confirm.click();
  await expect(dialog).toHaveCount(0);
  expect(writes).toHaveLength(2);
  expect(writes[1]).toEqual(writes[0]);
  expect(writes[0]).toMatchObject({
    resource: 'products',
    data: {
      name: 'Biology',
      sku: 'BIO',
      slug: 'BIO',
      regularPrice: '100',
      salePrice: '85',
      imageIds: [4],
      status: 'draft',
      type: 'simple',
    },
  });
  expect(writes[0]!.data).not.toHaveProperty('id');
  expect(calls).toContain('operations/' + writes[0]!.operationId);
  await page
    .getByRole('row')
    .filter({ hasText: 'Chemistry' })
    .getByRole('button', { name: 'Edit' })
    .click();
  await expect(dialog.getByRole('checkbox', { name: 'Manage stock' })).toBeDisabled();
  await dialog.getByRole('textbox', { name: 'SKU' }).fill('CHM-2');
  await expect(dialog.getByRole('textbox', { name: 'Slug' })).toHaveValue('chemistry-book');
  await dialog.getByRole('textbox', { name: 'Product name' }).fill('Chemistry 2');
  await review.click();
  const diff = dialog.getByRole('row').filter({ hasText: 'Product name' });
  await expect(diff.getByText('Chemistry', { exact: true })).toBeVisible();
  await expect(diff.getByText('Chemistry 2', { exact: true })).toBeVisible();
  await expect(confirm).toHaveText('Confirm and publish');
  await confirm.click();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByRole('row').filter({ hasText: 'Chemistry 2' })).toBeVisible();
  expect(writes[2]).toMatchObject({
    resource: 'products',
    data: {
      id: 45,
      version: 'first',
      status: 'publish',
      name: 'Chemistry 2',
      slug: 'chemistry-book',
    },
  });
  expect(writes[2]!.data).not.toHaveProperty('stockQuantity');
  expect(writes[2]!.data).not.toHaveProperty('stockStatus');
});

test('category, author and brand forms save to separate directories with product filters', async ({
  page,
}) => {
  const { calls, writes } = await mockPlus(page);
  const dialog = page.getByRole('dialog');
  for (const [resource, filter] of [
    ['categories', 'categoryId'],
    ['authors', 'authorId'],
    ['brands', 'brandId'],
  ] as const) {
    await page.getByTestId('plus-tab-' + resource).click();
    await page.getByTestId('plus-new-' + resource).click();
    await dialog.getByRole('textbox', { name: 'Name' }).fill('New ' + resource);
    await dialog.getByTestId('plus-save').click();
    await expect(dialog).toHaveCount(0);
    expect(writes.at(-1)).toMatchObject({
      resource,
      data: { name: 'New ' + resource, imageId: 0, parent: 0 },
    });
    const row = page.getByRole('row').filter({ hasText: 'Primary' });
    await row.getByRole('button', { name: 'Edit' }).click();
    await dialog.getByRole('textbox', { name: 'Name' }).fill('Updated ' + resource);
    await dialog.getByTestId('plus-save').click();
    await expect(dialog).toHaveCount(0);
    expect(writes.at(-1)).toMatchObject({
      resource,
      data: { id: 12, version: 'v1', name: 'Updated ' + resource },
    });
    await row.getByRole('button', { name: /Products/ }).click();
    await expect(page.getByTestId('plus-tab-products')).toHaveAttribute('aria-selected', 'true');
    await expect
      .poll(() =>
        calls.some((call) => call.startsWith('products?') && call.includes(filter + '=12')),
      )
      .toBe(true);
  }
  expect(writes).toHaveLength(6);
});

test('media library checks file bytes, uploads a cover and versions alternative text changes', async ({
  page,
}) => {
  const { writes } = await mockPlus(page);
  await page.getByTestId('plus-tab-media').click();
  await page.getByTestId('plus-upload').click();
  const dialog = page.getByRole('dialog');
  const picker = dialog.getByTestId('plus-media-files');
  await picker.setInputFiles({
    name: 'invalid.png',
    mimeType: 'image/png',
    buffer: Buffer.from('invalid'),
  });
  await expect(dialog.getByText(/Check the image format/)).toBeVisible();
  await expect(dialog.getByTestId('plus-save')).toBeDisabled();
  expect(writes).toHaveLength(0);
  await picker.setInputFiles({
    name: 'cover.png',
    mimeType: 'image/png',
    buffer: Buffer.from(png, 'base64'),
  });
  await dialog.getByRole('textbox', { name: 'Alternative text' }).fill('Book cover');
  await dialog.getByTestId('plus-save').click();
  await expect(dialog).toHaveCount(0);
  expect(writes[0]).toMatchObject({
    resource: 'media',
    data: { filename: 'cover.png', alt: 'Book cover', base64: png },
  });
  await page.getByTestId('plus-media-4').click();
  await dialog.getByRole('textbox', { name: 'Alternative text' }).fill('Workbook cover');
  await dialog.getByTestId('plus-save').click();
  await expect(dialog).toHaveCount(0);
  expect(writes[1]).toMatchObject({
    resource: 'media',
    data: { id: 4, version: 'media-v1', alt: 'Workbook cover' },
  });
});

test('Paymob connection, filtering and transaction checks leave the catalog unchanged', async ({
  page,
}) => {
  const { calls, inquiries, writes } = await mockPlus(page);
  await page.getByTestId('plus-tab-paymob').click();
  await expect(page.getByText('Payments enabled')).toBeVisible();
  await expect(page.getByText('Mode · Test')).toBeVisible();
  await page.getByRole('textbox', { name: 'Order or transaction' }).fill('789123');
  await page.getByRole('button', { name: 'Apply', exact: true }).click();
  await expect.poll(() => calls.includes('paymob/transactions?search=789123')).toBe(true);
  expect(calls).toContain('paymob/sync');
  const row = page.getByRole('row').filter({ hasText: '789123' });
  await expect(row).toContainText('Unverified');
  await expect(row).toContainText('1,234.56 EGP');
  await row.getByRole('button', { name: 'Transaction details' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('button', { name: 'Check with Paymob' }).click();
  await expect(dialog.getByText('Matched')).toBeVisible();
  await expect(dialog.getByText('Settled', { exact: true })).toBeVisible();
  await expect(dialog.getByText('1,200.00 EGP')).toBeVisible();
  await expect(dialog.getByText('Unavailable from payment inquiry')).toBeVisible();
  expect(inquiries).toEqual(['789123']);
  expect(writes).toHaveLength(0);
});

test('variable product review rejects duplicate SKUs and saves the chosen option', async ({
  page,
}) => {
  const { writes } = await mockPlus(page);
  await page.getByRole('button', { name: 'Add product', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('textbox', { name: 'Product name' }).fill('Maths');
  await dialog.getByRole('textbox', { name: 'SKU' }).fill('M-1');
  await dialog.getByRole('combobox', { name: /Product type/ }).click();
  await page.getByRole('option', { name: 'Variable' }).click();
  await dialog.getByRole('button', { name: 'Add attribute' }).click();
  await dialog.getByRole('textbox', { name: /^Name/ }).fill('Cover');
  await dialog.getByRole('textbox', { name: /Options/ }).fill('Paperback,Hardcover');
  await dialog.getByRole('button', { name: 'Add variation' }).click();
  await dialog.getByRole('combobox', { name: /Cover/ }).click();
  await page.getByRole('option', { name: 'Paperback' }).click();
  const sku = dialog.getByRole('textbox', { name: 'SKU' }).last();
  await sku.fill('M-1');
  await dialog.getByRole('textbox', { name: 'Regular price' }).fill('68.5');
  await dialog.getByTestId('plus-save').click();
  await expect(dialog.getByText(/Check variation prices/)).toBeVisible();
  expect(writes).toHaveLength(0);
  await sku.fill('M-1-P');
  await dialog.getByTestId('plus-save').click();
  await dialog.getByTestId('plus-confirm').click();
  await expect(dialog).toHaveCount(0);
  expect(writes[0]).toMatchObject({
    resource: 'products',
    data: {
      sku: 'M-1',
      slug: 'M-1',
      status: 'publish',
      type: 'variable',
      attributes: [{ name: 'Cover', variation: true, options: ['Paperback', 'Hardcover'] }],
      variations: [
        { id: 0, sku: 'M-1-P', regularPrice: '68.5', attributes: { Cover: 'Paperback' } },
      ],
    },
  });
});

test('confirmed retry of a failed operation reuses its job history instead of saving twice', async ({
  page,
}) => {
  const { writes, calls, failNext } = await mockPlus(page);
  await page.getByTestId('plus-tab-products').click();
  await page.getByTestId('plus-new-product').click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('textbox', { name: 'Product name' }).fill('History');
  await dialog.getByRole('textbox', { name: 'SKU' }).fill('HIS');
  await dialog.getByRole('textbox', { name: 'Regular price' }).fill('99');
  await dialog.getByTestId('plus-save').click();
  failNext();
  await dialog.getByTestId('plus-confirm').click();
  await expect(
    dialog.getByRole('alert').filter({ hasText: 'Unable to reach the store' }),
  ).toBeVisible();
  await dialog.getByTestId('plus-confirm').click();
  await expect(dialog).toHaveCount(0);
  expect(writes).toHaveLength(1);
  expect(calls).toContain('operations/' + writes[0]!.operationId + '/retry');
});

for (const width of [360, 1366]) {
  test('Arabic overview keeps recent products on one line at ' + width, async ({ page }) => {
    await page.setViewportSize({ width, height: 820 });
    const { product } = await mockPlus(page, false, undefined, true);
    product.name =
      'كتاب الكيمياء للصف الثالث الثانوي – Chemistry Revision Workbook مع نماذج الامتحانات والإجابات النموذجية';
    product.sku = '106';
    await page.reload();

    const row = page.locator('.plus-recent-products > li');
    const name = row.locator('.plus-recent-name');
    const sku = row.locator('.plus-figure');
    await expect(name).toHaveText(product.name);
    await expect(name).toHaveAttribute('title', product.name);
    await expect(name).toHaveCSS('white-space', 'nowrap');
    await expect(name).toHaveCSS('text-overflow', 'ellipsis');
    await expect(name).toHaveCSS('overflow-x', 'hidden');
    await expect(sku).toHaveText('106');
    await row.scrollIntoViewIfNeeded();
    await page.evaluate(() => document.fonts.ready.then(() => true));
    await expect(sku).toBeInViewport({ ratio: 1 });
    expect(await name.evaluate((n) => n.scrollWidth > n.clientWidth)).toBeTruthy();
    expect(await sku.evaluate((n) => n.scrollWidth <= n.clientWidth)).toBeTruthy();
    const centers = await row
      .locator(':scope > :is(.plus-thumb, .plus-recent-name, .plus-figure)')
      .evaluateAll((nodes) =>
        nodes.map((node) => {
          const { y, height } = node.getBoundingClientRect();
          return y + height / 2;
        }),
      );
    expect(centers).toHaveLength(3);
    expect(Math.max(...centers) - Math.min(...centers)).toBeLessThanOrEqual(1);
    expect(
      await row.evaluate((n) =>
        [n, n.closest('.plus-card')!, document.documentElement].every(
          (el) => el.scrollWidth <= el.clientWidth + 1,
        ),
      ),
    ).toBeTruthy();
    if (process.env.PLUS_SHOTS)
      await row.locator('..').screenshot({
        path: 'artifacts/T1008-recent-' + width + '.png',
        animations: 'disabled',
      });
    await name.hover();
    await expect(page.getByRole('tooltip')).toHaveText(product.name);
  });

  test(
    'Arabic product list separates errors, read-only snapshots and live retry at ' + width,
    async ({ page }) => {
      await page.setViewportSize({ width, height: 850 });
      const { writes } = await mockPlus(page, false, undefined, true);
      let stage = 'offline';
      await page.route('**/api/v1/woo-plus/products?*', async (route) => {
        if (stage === 'offline')
          return route.fulfill({ status: 503, json: { error: { code: 'PLUS_UNAVAILABLE' } } });
        if (stage === 'snapshot')
          return route.fulfill({
            json: {
              snapshot: true,
              ...paged([
                {
                  ...blankProduct(),
                  id: 9,
                  sku: 'BK-98',
                  name: 'كتاب الفيزياء من آخر مزامنة',
                  stockStatus: 'instock',
                  stockQuantity: 18,
                  status: 'publish',
                },
              ]),
            },
          });
        await route.fallback();
      });
      await page.getByTestId('plus-tab-products').click();
      const panel = page.locator('#plus-panel-products');
      const alert = panel.getByRole('alert');
      await expect(alert).toContainText('1.0.3');
      const retry = alert.getByRole('button');
      await expect(retry).toBeVisible();
      const textRect = await alert.locator('.MuiAlert-message').boundingBox();
      const actionRect = await retry.boundingBox();
      expect(
        actionRect!.x + actionRect!.width <= textRect!.x ||
          actionRect!.y >= textRect!.y + textRect!.height,
      ).toBeTruthy();
      stage = 'snapshot';
      await retry.click();
      await expect(alert).toContainText('آخر مزامنة');
      await expect(panel.getByRole('table')).toContainText('BK-98');
      await expect(panel.locator('tbody button')).toHaveCount(0);
      if (process.env.PLUS_SHOTS)
        await page.screenshot({ path: 'artifacts/T0995-products-' + width + '.png' });
      stage = 'live';
      await retry.click();
      await expect(alert).toHaveCount(0);
      await expect(panel.getByRole('table')).toContainText('Chemistry');
      await expect(panel.locator('tbody button')).toHaveCount(2);
      await expect(panel.getByTestId('plus-delete-products-45')).toBeVisible();
      expect(await panel.evaluate((n) => n.scrollWidth <= n.clientWidth + 1)).toBeTruthy();
      expect(writes).toEqual([]);
    },
  );
}

test('only confirmed versioned catalog deletions reach the store and refresh the list', async ({
  page,
}) => {
  const { writes, term } = await mockPlus(page);
  const dialog = page.getByRole('dialog');
  const confirm = dialog.getByTestId('plus-confirm-delete');
  await page.getByTestId('plus-tab-categories').click();
  await page.getByTestId('plus-delete-categories-12').click();
  await expect(confirm).toBeDisabled();
  await expect(dialog.getByRole('alert')).toContainText('linked products');
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  expect(writes).toEqual([]);
  term.count = 0;
  for (const [resource, id, version, name] of [
    ['products', 45, 'first', 'Chemistry'],
    ['categories', 12, 'v1', 'Primary'],
    ['brands', 12, 'v1', 'Primary'],
    ['authors', 12, 'v1', 'Primary'],
    ['media', 4, 'media-v1', 'Workbook'],
  ] as const) {
    await page.getByTestId('plus-tab-' + resource).click();
    const button = page.getByTestId('plus-delete-' + resource + '-' + id);
    const n = writes.length;
    await button.click();
    await expect(dialog).toContainText(name);
    await expect(dialog).toContainText('#' + id);
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    expect(writes).toHaveLength(n);
    await button.click();
    if (resource === 'media') {
      await expect(confirm).toBeDisabled();
      await dialog.getByRole('checkbox').check();
    }
    if (resource === 'products') await expect(confirm).toHaveText('Move to Trash');
    else await expect(confirm).toHaveText('Delete permanently');
    await confirm.click();
    await expect(dialog).toHaveCount(0);
    await expect(button).toHaveCount(0);
    expect(writes).toHaveLength(n + 1);
    expect(writes.at(-1)?.resource).toBe(resource);
    expect(writes.at(-1)?.data).toEqual({ id, version, action: 'delete' });
  }
  await page.getByTestId('plus-tab-history').click();
  await expect(page.getByText('Move product to Trash', { exact: false })).toBeVisible();
  await expect(page.getByText('Delete image from library', { exact: false })).toBeVisible();
});

test('a dropped delete response reuses the operation ID and an old plugin gives upgrade instructions', async ({
  page,
}) => {
  const { dropNext, writes, term } = await mockPlus(page);
  term.count = 0;
  await page.getByTestId('plus-tab-brands').click();
  await page.getByTestId('plus-delete-brands-12').click();
  const dialog = page.getByRole('dialog');
  const confirm = dialog.getByTestId('plus-confirm-delete');
  dropNext();
  await confirm.click();
  await expect(dialog.getByRole('alert')).toBeVisible();
  await expect(dialog.getByRole('button', { name: 'Cancel' })).toBeFocused();
  await confirm.click();
  await expect(dialog).toHaveCount(0);
  expect(writes).toHaveLength(2);
  expect(writes[1]).toEqual(writes[0]);

  await page.getByTestId('plus-tab-products').click();
  await page.getByTestId('plus-delete-products-45').click();
  await page.route(
    '**/api/v1/woo-plus/products',
    (route) =>
      route.fulfill({
        status: 202,
        json: {
          status: 'failed',
          error: 'PLUS_PLUGIN_OUTDATED',
          pluginVersion: '1.0.2',
          retryable: false,
        },
      }),
    { times: 1 },
  );
  await confirm.click();
  await expect(dialog.getByRole('alert')).toContainText('1.0.3');
  await expect(dialog.getByRole('alert')).toContainText('CodzHub Woo Plus 1.0.2');
  await expect(confirm).toBeDisabled();
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
});

test('deletion failures show next steps and history retries require fresh confirmation', async ({
  page,
}) => {
  const { calls, writes, failNext } = await mockPlus(page);
  await page.getByTestId('plus-tab-media').click();
  const dialog = page.getByRole('dialog');
  const confirm = dialog.getByTestId('plus-confirm-delete');
  const button = page.getByTestId('plus-delete-media-4');
  for (const [error, message] of [
    ['MEDIA_IN_USE', 'still in use'],
    ['PLUS_DELETE_INVALID', 'This plugin version supports deletion'],
    ['PLUS_DELETE_UNVERIFIED', 'plugin version could not be verified'],
  ] as const) {
    await page.route(
      '**/api/v1/woo-plus/media',
      (route) =>
        route.fulfill({
          status: 202,
          json: {
            status: 'failed',
            error,
            pluginVersion: error === 'PLUS_DELETE_INVALID' ? '1.0.3' : undefined,
            retryable: false,
          },
        }),
      { times: 1 },
    );
    await button.click();
    await dialog.getByRole('checkbox').check();
    await confirm.click();
    await expect(dialog.getByRole('alert')).toContainText(message);
    if (error === 'PLUS_DELETE_INVALID')
      await expect(dialog.getByRole('alert')).toContainText('CodzHub Woo Plus 1.0.3');
    await expect(confirm).toBeDisabled();
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
  }
  failNext();
  await button.click();
  await dialog.getByRole('checkbox').check();
  await confirm.click();
  await expect(dialog.getByRole('alert')).toContainText('Unable to reach the store');
  await page.keyboard.press('Escape');
  await page.getByTestId('plus-tab-history').click();
  await page.getByRole('button', { name: /Retry this operation/ }).click();
  const retry = 'operations/' + writes[0]!.operationId + '/retry';
  expect(calls).not.toContain(retry);
  await expect(confirm).toBeDisabled();
  await dialog.getByRole('checkbox').check();
  await confirm.click();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByText('Completed', { exact: true })).toBeVisible();
  expect(calls.filter((key) => key === retry)).toHaveLength(1);
  expect(writes).toHaveLength(1);
});

async function checkProductLayout(page: Page, term: Term) {
  const editor = page.locator('.plus-editor-body');
  await page.evaluate(() => document.fonts.ready.then(() => true));

  const stock = editor.locator('.plus-editor-stock');
  const note = stock.locator('.plus-editor-stock-note');
  await expect(note).toBeVisible();
  const hint = (await note.boundingBox())!;
  const setting = (await stock.getByRole('combobox').boundingBox())!;
  if (page.viewportSize()!.width < 600)
    expect(hint.y).toBeGreaterThanOrEqual(setting.y + setting.height);
  else
    expect(Math.max(hint.y, setting.y)).toBeLessThan(
      Math.min(hint.y + hint.height, setting.y + setting.height),
    );

  const choices = [1, 2, 3].map((id) => ({
    ...term,
    id,
    name: 'الصف الثاني الثانوي – English language revision workbook ' + id,
  }));
  await page.route(/\/api\/v1\/woo-plus\/(categories|authors|brands)\?/, (route) =>
    route.fulfill({ json: paged(choices) }),
  );
  const terms = editor.locator('.plus-editor-terms');
  const pickers = terms.locator('.MuiAutocomplete-root');
  await expect(pickers).toHaveCount(3);
  const fullWidth = await terms.evaluate((node) => node.clientWidth);
  for (const picker of await pickers.all()) {
    const input = picker.getByRole('combobox');
    const before = (await picker.boundingBox())!;
    expect(before.width).toBeGreaterThanOrEqual(fullWidth - 1);
    for (const { name } of choices) {
      await input.press('ArrowDown');
      await page.getByRole('option', { name, exact: true }).click();
    }
    await expect(picker.locator('.MuiChip-root')).toHaveCount(choices.length);
    await expect(input).toBeFocused();
    expect(Math.abs((await picker.boundingBox())!.height - before.height)).toBeLessThanOrEqual(1);
    const scrolled = await picker.locator('.plus-term-selections').evaluate((node) => {
      node.scrollLeft =
        getComputedStyle(node).direction === 'rtl' ? -node.scrollWidth : node.scrollWidth;
      return Math.abs(node.scrollLeft);
    });
    expect(scrolled).toBeGreaterThan(0);
    await input.press('Backspace');
    await expect(picker.locator('.MuiChip-root')).toHaveCount(choices.length - 1);
  }

  const descriptions = editor.locator('.plus-editor-description').getByRole('textbox');
  await expect(descriptions).toHaveCount(2);
  for (const box of await descriptions.all()) {
    const emptyHeight = await box.evaluate((node) => node.clientHeight);
    await box.fill('محتويات الباكدج • Revision exercises\n'.repeat(50));
    await expect(box).toHaveCSS('overflow-y', /auto|scroll/);
    const height = await box.evaluate((node) => {
      node.scrollTop = node.scrollHeight;
      return { visible: node.clientHeight, scrolled: node.scrollTop };
    });
    expect(height.visible).toBe(emptyHeight);
    expect(height.scrolled).toBeGreaterThan(0);
  }
  expect(
    await editor
      .locator(
        '.plus-editor-stock,.plus-editor-terms,.MuiAutocomplete-root,.plus-editor-description',
      )
      .evaluateAll((nodes) =>
        nodes
          .filter((node) => node.scrollWidth > node.clientWidth + 1)
          .map((node) => node.className),
      ),
  ).toEqual([]);
}

for (const [width, height, arabic, theme] of [
  [360, 740, true, 'light'],
  [390, 844, false, 'dark'],
  [768, 900, true, 'dark'],
  [1366, 768, true, 'light'],
  [1440, 900, false, 'light'],
] as const) {
  test(
    'catalog dialogs fit and preserve selections at ' + width + ' ' + theme,
    async ({ page }) => {
      await page.setViewportSize({ width, height });
      await page.addInitScript((mode) => localStorage.setItem('codzhub-ops-theme', mode), theme);
      const { writes, term } = await mockPlus(page, false, undefined, arabic);
      const dialog = page.getByRole('dialog').last();
      const fit = async (name: string, task = 'T0997') => {
        await expect(dialog).toBeVisible();
        await expect(dialog.locator('.MuiDialogActions-root')).toBeInViewport({ ratio: 0.98 });
        await expect(dialog.locator('.MuiDialogTitle-root')).toBeInViewport();
        expect(
          await dialog.evaluate((node) => {
            const rect = node.getBoundingClientRect();
            return (
              rect.left >= 0 &&
              rect.right <= innerWidth + 1 &&
              rect.top >= 0 &&
              rect.bottom <= innerHeight + 1 &&
              [
                node,
                ...node.querySelectorAll(
                  '.MuiDialogContent-root,.MuiDialogActions-root,.MuiInputLabel-root',
                ),
              ].every((n) => n.scrollWidth <= n.clientWidth + 1)
            );
          }),
        ).toBeTruthy();
        await page.screenshot({
          path: 'artifacts/' + task + '-' + name + '-' + width + '.png',
          animations: 'disabled',
        });
      };
      await page.getByTestId('plus-tab-products').click();
      await page.getByTestId('plus-new-product').click();
      await dialog.getByRole('textbox', { name: 'SKU' }).fill('BOOK-12');
      await fit('product');
      await checkProductLayout(page, term);
      await fit('product-filled', 'T1006');
      await dialog
        .locator('.plus-editor-stock')
        .evaluate((node) => node.scrollIntoView({ block: 'start' }));
      await fit('stock-and-terms', 'T1006');
      await dialog
        .getByRole('button', { name: arabic ? 'اختيار صورة' : 'Choose image' })
        .first()
        .click();
      await expect(page.getByTestId('plus-media-4')).toBeVisible();
      await expect(page.getByTestId('plus-delete-media-4')).toHaveCount(0);
      await fit('picker');
      await page.getByTestId('plus-media-4').click();
      await expect(dialog.getByRole('textbox', { name: 'SKU' })).toHaveValue('BOOK-12');
      await dialog
        .getByRole('button', { name: arabic ? 'إزالة من المنتج' : 'Remove from product' })
        .first()
        .click();
      page.once('dialog', (d) => d.accept());
      await page.keyboard.press('Escape');
      await expect(dialog).toHaveCount(0);
      await page.getByTestId('plus-tab-categories').click();
      await page.getByTestId('plus-new-categories').click();
      await fit('category');
      await page.keyboard.press('Escape');
      await expect(dialog).toHaveCount(0);
      await page.getByTestId('plus-tab-media').click();
      const remove = page.getByTestId('plus-delete-media-4');
      const card = page.locator('.plus-photo').filter({ has: remove });
      await remove.hover();
      await expect(card).toHaveCSS('overflow', 'hidden');
      await expect(remove).toHaveCSS('border-bottom-left-radius', '0px');
      await expect(card).toHaveCSS(
        'border-color',
        await remove.evaluate((b) => getComputedStyle(b).color),
      );
      await card.screenshot({
        path: 'artifacts/T0999-media-' + width + '.png',
        animations: 'disabled',
      });
      await remove.click();
      await fit('delete');
      await page.keyboard.press('Escape');
      expect(writes).toEqual([]);
    },
  );
}
