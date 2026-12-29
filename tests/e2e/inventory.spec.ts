import { expect, test } from '@playwright/test';

test.beforeEach(async ({ page }) => {
  await page.route('**/api/v1/auth/session', (route) =>
    route.fulfill({
      json: {
        user: { id: 'user-1', accountId: 'store-1', email: 'owner@example.test', role: 'owner' },
      },
    }),
  );
  await page.route('**/api/v1/inventory/access', (route) =>
    route.fulfill({
      json: { unlocked: true, configured: true, expiresAt: Date.now() + 15 * 60_000 },
    }),
  );
});

test('owner records stock from the card and scrolls the catalog in Arabic on mobile', async ({
  page,
}, testInfo) => {
  const products = [
    { id: 'book-1', externalId: '9', name: 'Algebra book', sku: 'A01', stockQuantity: 5 },
    { id: 'book-2', externalId: '10', name: 'Biology book', sku: 'B01', stockQuantity: 12 },
  ];
  await page.route('**/api/v1/catalog?**', (route) => {
    const params = new URL(route.request().url()).searchParams;
    const kind = params.get('kind');
    const search = (params.get('search') ?? '').toLowerCase();
    const matchingProducts = products.filter(({ name, sku }) =>
      [name, sku].some((value) => value.toLowerCase().includes(search)),
    );
    return route.fulfill({
      json: {
        items:
          kind === 'product'
            ? matchingProducts.map((product) => ({
                ...product,
                kind,
                connectionId: 'store-bridge-1',
                parentExternalId: null,
                price: '100.00',
                stockStatus: 'instock',
                backorders: 'no',
                catalogVisibility: 'visible',
                categories: [],
              }))
            : [],
        hasMore: false,
        nextCursor: null,
      },
    });
  });
  await page.route('**/api/v1/inventory/status', (route) =>
    route.fulfill({ json: { ready: true, connectionId: 'store-bridge-1' } }),
  );
  type Payload = {
    movementId: string;
    kind: 'receipt' | 'withdrawal';
    reason?: string;
    lines: { catalogItemId: string; quantity: number }[];
  };
  const attempts: Payload[] = [];
  const applied: (Payload & { status: 'applied' })[] = [];
  await page.route(/\/api\/v1\/inventory\/movements(?:\?|$)/u, (route) => {
    if (route.request().method() === 'GET') {
      const kind = new URL(route.request().url()).searchParams.get('kind');
      const items = applied.filter((movement) => kind === null || movement.kind === kind);
      return route.fulfill({ json: { items: items.reverse(), nextCursor: null } });
    }
    const payload = route.request().postDataJSON() as Payload;
    attempts.push(payload);
    if (attempts.length === 2) return route.abort('timedout');
    const lines = payload.lines.map((line) => {
      const product = products.find((candidate) => candidate.id === line.catalogItemId)!;
      return {
        ...line,
        productId: Number(product.externalId),
        name: product.name,
        sku: product.sku,
      };
    });
    const items = lines.map((line) => {
      const product = products.find((candidate) => candidate.id === line.catalogItemId)!;
      const quantityBefore = product.stockQuantity;
      product.stockQuantity += payload.kind === 'receipt' ? line.quantity : -line.quantity;
      return { productId: line.productId, quantityBefore, quantityAfter: product.stockQuantity };
    });
    const movement = {
      ...payload,
      lines,
      items,
      reason: payload.reason ?? null,
      status: 'applied' as const,
      actor: 'Store owner',
      createdAt: new Date().toISOString(),
      error: null,
      errorProductId: null,
    };
    applied.push(movement);
    return route.fulfill({ json: { movement } });
  });

  await page.goto('/');
  await page.getByRole('button', { name: 'English' }).click();
  await page.getByRole('button', { name: 'Products & stock' }).click();
  const table = page.getByRole('table', { name: 'Product catalog' });
  const row = table.getByRole('row').filter({ hasText: 'Algebra book' });
  await expect(row).toBeVisible();
  await expect(table.getByRole('columnheader')).toHaveCount(7);
  await expect(table.getByRole('button')).toHaveCount(0);
  await expect(table.getByRole('checkbox')).toHaveCount(0);

  const stockCard = page.getByRole('region', { name: 'Stock management' });
  await expect(stockCard.getByText('Connected', { exact: true })).toBeVisible();
  await stockCard.getByRole('button', { name: 'Record receipt' }).click();
  const dialog = page.getByRole('dialog');
  const picker = dialog.getByRole('combobox', { name: 'Search products by name or SKU' });
  await picker.fill('A01');
  await page.getByRole('option', { name: 'Algebra book · SKU A01' }).click();
  await dialog.getByRole('button', { name: 'Review movement' }).click();
  await expect(dialog.getByText('Enter a whole number between 1 and 100,000.')).toBeVisible();
  await dialog.getByRole('textbox', { name: 'Copies for Algebra book' }).fill('٣');
  await dialog.getByRole('textbox', { name: 'Reason or reference' }).fill('Delivery 72');
  await dialog.getByRole('button', { name: 'Review movement' }).click();
  await expect(dialog.getByText('Before 5')).toBeVisible();
  await expect(dialog.getByText('After 8')).toBeVisible();
  await dialog.getByRole('button', { name: 'Apply movement' }).click();
  await expect(row.getByText('instock · 8')).toBeVisible();
  expect(attempts[0]).toMatchObject({
    kind: 'receipt',
    lines: [{ catalogItemId: 'book-1', quantity: 3 }],
    reason: 'Delivery 72',
  });

  await stockCard.getByRole('button', { name: 'Record withdrawal' }).click();
  await picker.fill('Algebra');
  await page.getByRole('option', { name: 'Algebra book · SKU A01' }).click();
  await picker.fill('Biology');
  await page.getByRole('option', { name: 'Biology book · SKU B01' }).click();
  await dialog.getByRole('textbox', { name: 'Copies for Algebra book' }).fill('2');
  await dialog.getByRole('textbox', { name: 'Copies for Biology book' }).fill('4');
  await dialog.getByRole('button', { name: 'Review movement' }).click();
  await dialog.getByRole('button', { name: 'Apply movement' }).click();
  await dialog.getByRole('button', { name: 'Check and retry' }).click();
  await expect(dialog).toHaveCount(0);
  await expect(row.getByText('instock · 6')).toBeVisible();
  expect(attempts[1]).toEqual(attempts[2]);
  expect(attempts[2]).toMatchObject({
    kind: 'withdrawal',
    lines: [
      { catalogItemId: 'book-1', quantity: 2 },
      { catalogItemId: 'book-2', quantity: 4 },
    ],
  });

  await stockCard.getByRole('button', { name: 'Stock movement history' }).click();
  await expect(dialog.getByRole('tab', { name: 'Receipts', exact: true })).toHaveAttribute(
    'aria-selected',
    'true',
  );
  const receipts = dialog.locator('summary').filter({ hasText: 'Receive stock' });
  const withdrawals = dialog.locator('summary').filter({ hasText: 'Withdraw stock' });
  await expect(receipts).toHaveCount(1);
  await expect(withdrawals).toHaveCount(0);
  await receipts.click();
  await expect(dialog.getByText('Delivery 72')).toBeVisible();
  await dialog.getByRole('tab', { name: 'Withdrawals', exact: true }).click();
  await withdrawals.click();
  await expect(receipts).toHaveCount(0);
  await expect(dialog.getByText('Before 8 · After 6')).toBeVisible();
  await expect(dialog.getByText('Before 12 · After 8')).toBeVisible();
  await expect(dialog.locator('details[open]').getByText('By Store owner')).toBeVisible();
  await dialog.getByRole('tab', { name: 'All movements' }).click();
  await expect(receipts).toHaveCount(1);
  await expect(withdrawals).toHaveCount(1);
  await dialog.getByRole('button', { name: 'Close', exact: true }).click();

  await page.getByRole('button', { name: 'العربية' }).click();
  await page.setViewportSize({ width: 390, height: 844 });
  const catalogScroll = page.getByRole('region', { name: 'كتالوج المنتجات', exact: true });
  await expect(catalogScroll).toBeVisible();
  const layout = await catalogScroll.evaluate((scroll) => {
    const bounds = scroll.getBoundingClientRect();
    const card = scroll.closest('.catalog-table-card');
    if (!card) throw new Error('Missing catalog table card');
    const style = getComputedStyle(card);
    return {
      left: bounds.left,
      right: bounds.right,
      overflow: scroll.scrollWidth - scroll.clientWidth,
      pageWidth: document.documentElement.scrollWidth,
      cornerRadius: parseFloat(style.borderTopRightRadius),
      clipsCorners: ['hidden', 'clip'].includes(style.overflowX),
    };
  });
  expect(layout.left).toBeGreaterThanOrEqual(0);
  expect(layout.right).toBeLessThanOrEqual(390);
  expect(layout.pageWidth).toBeLessThanOrEqual(390);
  expect(layout.overflow).toBeGreaterThan(0);
  expect(layout.cornerRadius).toBeGreaterThan(0);
  expect(layout.clipsCorners).toBe(true);

  await catalogScroll.evaluate((scroll) => {
    scroll.scrollLeft = -scroll.scrollWidth;
  });
  expect(await catalogScroll.evaluate((scroll) => scroll.scrollLeft)).toBeLessThan(0);
  await catalogScroll.screenshot({ path: testInfo.outputPath('catalog-scroll-rtl-mobile.png') });

  await page.getByRole('button', { name: 'سجل المخزون' }).click();
  await expect(dialog).toBeVisible();
  const rect = await dialog.boundingBox();
  expect(rect).not.toBeNull();
  expect(rect!.x).toBeGreaterThanOrEqual(0);
  expect(rect!.x + rect!.width).toBeLessThanOrEqual(390);
  await expect(dialog).toHaveAttribute('dir', 'rtl');
  await page.screenshot({ path: testInfo.outputPath('stock-history-rtl-mobile.png') });
});

test('stock card explains a missing token and rechecks the connection in the Arabic mobile layout', async ({
  page,
}, testInfo) => {
  await page.route('**/api/v1/catalog?**', (route) =>
    route.fulfill({ json: { items: [], hasMore: false, nextCursor: null } }),
  );
  let configured = false;
  await page.route('**/api/v1/inventory/status', (route) =>
    route.fulfill({
      json: configured
        ? { ready: true, connectionId: 'store-bridge-1' }
        : { ready: false, reason: 'missing_token' },
    }),
  );

  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/catalog');
  const stockCard = page.getByRole('region', { name: 'إدارة المخزون' });
  await expect(stockCard.getByText('الربط غير متاح', { exact: true })).toBeVisible();
  await expect(stockCard.getByText(/ضيف WOO_OPS_INVENTORY_TOKEN/)).toBeVisible();
  const checkConnection = stockCard.getByRole('button', { name: 'فحص الربط' });
  const bounds = await checkConnection.boundingBox();
  if (!bounds) throw new Error('The connection check button has no layout bounds.');
  expect(bounds.x).toBeGreaterThanOrEqual(0);
  expect(bounds.x + bounds.width).toBeLessThanOrEqual(390);

  await stockCard.screenshot({ path: testInfo.outputPath('stock-connection-rtl-mobile.png') });
  configured = true;
  await checkConnection.click();
  await expect(stockCard.getByText('الربط شغال', { exact: true })).toBeVisible();
  await expect(stockCard.getByText(/ضيف WOO_OPS_INVENTORY_TOKEN/)).toHaveCount(0);
  await expect(stockCard.getByRole('button', { name: 'تسجيل استلام' })).toBeEnabled();
});

test('stock history times out and retries the current filter', async ({ page }) => {
  await page.route('**/api/v1/catalog?**', (route) =>
    route.fulfill({ json: { items: [], hasMore: false, nextCursor: null } }),
  );
  await page.route('**/api/v1/inventory/status', (route) =>
    route.fulfill({ json: { ready: false, reason: 'missing_token' } }),
  );
  let hangHistory = true;
  let releaseStalledRequests!: () => void;
  const stalled = new Promise<void>((resolve) => {
    releaseStalledRequests = resolve;
  });
  await page.route('**/api/v1/inventory/movements?kind=receipt', async (route) => {
    if (hangHistory) {
      await stalled;
      await route.abort().catch(() => undefined);
      return;
    }
    await route.fulfill({ json: { items: [], nextCursor: null } });
  });

  try {
    await page.goto('/catalog');
    await page.getByRole('button', { name: 'English' }).click();
    const stockCard = page.getByRole('region', { name: 'Stock management' });
    await stockCard.getByRole('button', { name: 'Stock movement history' }).click();
    const dialog = page.getByRole('dialog', { name: 'Stock movement history' });
    const timeoutMessage = dialog.getByText('Stock history took too long to load.');
    await expect(timeoutMessage).toBeVisible({ timeout: 8_000 });

    hangHistory = false;
    await dialog.getByRole('button', { name: 'Try again' }).click();
    await expect(dialog.getByText('No receipts recorded yet.')).toBeVisible();
    await expect(timeoutMessage).toHaveCount(0);
  } finally {
    releaseStalledRequests();
  }
});

test('stock PIN protects movements and stock plans keep their own checkout prices', async ({
  page,
}) => {
  let expiresAt: number | null = null;
  let lockRequests = 0;
  const attemptedPins: string[] = [];
  const protectedRequests: string[] = [];
  await page.route('**/api/v1/catalog?**', (route) =>
    route.fulfill({ json: { items: [], hasMore: false, nextCursor: null } }),
  );
  await page.route('**/api/v1/inventory/access', (route) =>
    route.fulfill({ json: { unlocked: expiresAt !== null, configured: true, expiresAt } }),
  );
  await page.route('**/api/v1/inventory/unlock', (route) => {
    const { pin } = route.request().postDataJSON() as { pin: string };
    attemptedPins.push(pin);
    if (pin !== '573921') {
      return route.fulfill({ status: 400, json: { error: { code: 'INVENTORY_PIN_INVALID' } } });
    }
    expiresAt = Date.now() + 15 * 60_000;
    return route.fulfill({ json: { unlocked: true, expiresAt } });
  });
  await page.route('**/api/v1/inventory/lock', (route) => {
    lockRequests++;
    expiresAt = null;
    return route.fulfill({ status: 204 });
  });
  await page.route(/\/api\/v1\/inventory\/(?:status|movements)(?:[/?]|$)/u, (route) => {
    const path = new URL(route.request().url()).pathname;
    protectedRequests.push(path);
    if (expiresAt === null) {
      return route.fulfill({ status: 403, json: { error: { code: 'INVENTORY_LOCKED' } } });
    }
    if (path.endsWith('/status')) {
      return route.fulfill({ json: { ready: true, connectionId: 'store-bridge-1' } });
    }
    return route.fulfill({ json: { items: [], nextCursor: null } });
  });

  await page.goto('/catalog');
  await page.getByRole('button', { name: 'English', exact: true }).click();
  await page.setViewportSize({ width: 390, height: 844 });
  const card = page.getByRole('region', { name: 'Stock management' });
  const openPin = card.getByRole('button', { name: 'Unlock stock management', exact: true });
  const receipt = card.getByRole('button', { name: 'Record receipt' });
  await expect(openPin).toBeEnabled();
  await expect(receipt).toHaveCount(0);

  await card.getByRole('button', { name: 'View stock plans' }).click();
  const plans = page.getByRole('dialog', { name: 'Stock management plans' });
  await expect(plans).toBeVisible();
  await expect(plans.getByRole('article')).toHaveCount(2);
  await expect(plans.getByText('Lifetime')).toHaveCount(0);
  await expect(plans.getByText('Featured product images in the catalog')).toBeVisible();
  for (const [plan, price] of [
    ['Monthly', '$20'],
    ['Annual', '$200'],
  ] as const) {
    const offer = plans.getByRole('article').filter({
      has: page.getByRole('heading', { name: plan, exact: true }),
    });
    await expect(offer.getByText(price, { exact: true })).toBeVisible();
    const checkout = offer.getByRole('link', {
      name: 'Continue with the ' + plan + ' plan on WhatsApp',
    });
    const destination = new URL((await checkout.getAttribute('href'))!);
    expect(destination.origin + destination.pathname).toBe('https://wa.me/201043355777');
    expect(destination.searchParams.get('text')).toContain(plan);
    expect(destination.searchParams.get('text')).toContain(price);
    expect(destination.searchParams.get('text')).toMatch(/stock|inventory/iu);
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await plans.getByRole('button', { name: 'Close', exact: true }).click();
  await expect(plans).toBeHidden();

  await openPin.click();
  const pinDialog = page.getByRole('dialog', { name: 'Unlock stock management' });
  const pin = pinDialog.getByLabel('Stock PIN');
  const submit = pinDialog.getByRole('button', { name: /^Unlock(?: stock management)?$/u });
  const slots = pinDialog.locator('.finance-pin__cell');
  await expect(slots).toHaveCount(6);
  await pin.pressSequentially('123');
  const dots = pinDialog.locator('.finance-pin__dot');
  await expect(dots).toHaveCount(3);
  await expect(dots.first()).toHaveCSS('animation-name', 'finance-pin-fill');
  await expect(submit).toBeDisabled();
  await pin.fill('000000');
  await submit.click();
  await expect(pinDialog.getByText('The PIN is incorrect.')).toBeVisible();
  await expect(pin).toHaveAttribute('aria-invalid', 'true');
  expect(protectedRequests).toEqual([]);

  await pin.fill('٥٧٣ ٩٢١');
  await expect(pin).toHaveValue('573921');
  await submit.click();
  await expect(pinDialog).toBeHidden();
  await expect(receipt).toBeEnabled();
  expect(attemptedPins).toEqual(['000000', '573921']);
  expect(protectedRequests).toContain('/api/v1/inventory/status');

  await card.getByRole('button', { name: 'Stock movement history' }).click();
  const history = page.getByRole('dialog', { name: 'Stock movement history' });
  await expect(history.getByText('No receipts recorded yet.')).toBeVisible();
  await history.getByRole('button', { name: 'Close', exact: true }).click();
  await card.getByRole('button', { name: 'Lock stock management' }).click();
  await expect(openPin).toBeEnabled();
  await expect(receipt).toHaveCount(0);
  expect(lockRequests).toBe(1);
  expect(protectedRequests).toContain('/api/v1/inventory/movements');
});

test('featured product thumbnails require stock access and keep their layout when unavailable', async ({
  page,
}) => {
  const imageBase = 'https://media.store.example.test/wp-content/uploads/';
  const cover = imageBase + 'featured.png';
  const unavailableCover = imageBase + 'unavailable.png';
  const png = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGPoMZcCAAIwAN7BAIaEAAAAAElFTkSuQmCC',
    'base64',
  );
  const products = [
    { id: 'book-featured', name: 'Algebra book', sku: 'A01', imageUrl: cover },
    { id: 'book-broken', name: 'Biology book', sku: 'B02', imageUrl: unavailableCover },
    { id: 'book-missing', name: 'Chemistry book', sku: 'C03', imageUrl: null },
  ];
  const imageRequests: string[] = [];
  const imageCatalogRequests: { unlocked: boolean; kind: string | null }[] = [];
  let expiresAt: number | null = null;
  await page.route(imageBase + '**', (route) => {
    const url = route.request().url();
    imageRequests.push(url);
    return url === cover ? route.fulfill({ contentType: 'image/png', body: png }) : route.abort();
  });
  await page.route('**/api/v1/catalog?**', (route) => {
    const params = new URL(route.request().url()).searchParams;
    const kind = params.get('kind');
    const wantsImages = params.get('includeImages') === '1';
    if (wantsImages) imageCatalogRequests.push({ unlocked: expiresAt !== null, kind });
    const search = (params.get('search') ?? '').toLowerCase();
    const items = products
      .filter(({ name, sku }) => [name, sku].some((value) => value.toLowerCase().includes(search)))
      .map(({ imageUrl, ...product }, index) => ({
        ...product,
        kind: 'product',
        externalId: String(index + 1),
        connectionId: 'store-bridge-1',
        parentExternalId: null,
        stockStatus: 'instock',
        stockQuantity: 5,
        categories: [],
        ...(wantsImages && expiresAt !== null ? { imageUrl } : {}),
      }));
    return route.fulfill({
      json: { items: kind === 'product' ? items : [], hasMore: false, nextCursor: null },
    });
  });
  await page.route('**/api/v1/inventory/access', (route) =>
    route.fulfill({ json: { unlocked: expiresAt !== null, configured: true, expiresAt } }),
  );
  await page.route('**/api/v1/inventory/status', (route) =>
    route.fulfill({ json: { ready: true, connectionId: 'store-bridge-1' } }),
  );
  await page.route('**/api/v1/inventory/unlock', (route) => {
    expiresAt = Date.now() + 15 * 60_000;
    return route.fulfill({ json: { unlocked: true, expiresAt } });
  });
  await page.route('**/api/v1/inventory/lock', (route) => {
    expiresAt = null;
    return route.fulfill({ status: 204 });
  });

  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/catalog');
  const card = page.getByRole('region', { name: 'إدارة المخزون' });
  const unlock = card.getByRole('button', { name: 'فتح إدارة المخزون', exact: true });
  const catalog = page.getByRole('table', { name: 'كتالوج المنتجات' });
  const featured = catalog.getByRole('row').filter({ hasText: 'Algebra book' });
  await expect(featured).toBeVisible();
  await expect(unlock).toBeEnabled();
  await expect(catalog.locator('.product-thumbnail')).toHaveCount(0);
  expect(imageCatalogRequests).toEqual([]);
  expect(imageRequests).toEqual([]);

  await unlock.click();
  const pinDialog = page.getByRole('dialog', { name: 'فتح إدارة المخزون' });
  await pinDialog.getByLabel('رمز PIN للمخزون').fill('123456');
  await pinDialog.getByRole('button', { name: 'فتح', exact: true }).click();
  const featuredImage = featured.locator('.product-thumbnail img');
  await expect(featuredImage).toHaveAttribute('src', cover);
  await expect(featuredImage).toHaveAttribute('loading', 'lazy');
  await expect(featuredImage).toHaveAttribute('decoding', 'async');
  await expect(featuredImage).toHaveAttribute('referrerpolicy', 'no-referrer');
  await expect(featuredImage).toHaveAttribute('alt', '');
  await expect
    .poll(() => featuredImage.evaluate((img) => (img as HTMLImageElement).naturalWidth))
    .toBeGreaterThan(0);
  expect(imageCatalogRequests).toContainEqual({ unlocked: true, kind: 'product' });

  const unavailable = catalog
    .getByRole('row')
    .filter({ hasText: /Biology book|Chemistry book/u })
    .locator('.product-thumbnail');
  await expect(unavailable).toHaveCount(2);
  await expect.poll(() => imageRequests).toContain(unavailableCover);
  await expect(unavailable.locator('img')).toHaveCount(0);
  const featuredSize = await featured.locator('.product-thumbnail').boundingBox();
  if (!featuredSize) throw new Error('Missing featured thumbnail bounds.');
  for (const thumbnail of await unavailable.all()) {
    await expect(thumbnail).toBeVisible();
    expect(await thumbnail.boundingBox()).toMatchObject({
      width: featuredSize.width,
      height: featuredSize.height,
    });
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390);

  await card.getByRole('button', { name: 'تسجيل استلام' }).click();
  const receipt = page.getByRole('dialog', { name: 'تسجيل استلام' });
  await receipt.getByRole('combobox', { name: 'ابحث بالاسم أو SKU' }).fill('A01');
  const option = page.getByRole('option', { name: 'Algebra book · SKU A01' });
  await expect(option.locator('.product-thumbnail img')).toHaveAttribute('src', cover);
  await option.click();
  await expect(receipt.locator('.product-thumbnail img')).toHaveAttribute('src', cover);
  await receipt.getByRole('button', { name: 'إغلاق', exact: true }).click();
  await card.getByRole('button', { name: 'قفل إدارة المخزون' }).click();
  await expect(unlock).toBeEnabled();
  await expect(catalog.locator('.product-thumbnail')).toHaveCount(0);
  expect(imageCatalogRequests.every((request) => request.unlocked)).toBe(true);
});
