import { expect, test } from '@playwright/test';

test.beforeEach(async ({ page }) => {
  await page.route('**/api/v1/auth/session', (route) =>
    route.fulfill({
      json: {
        user: { id: 'user-1', accountId: 'store-1', email: 'owner@example.test', role: 'owner' },
      },
    }),
  );
});

test('owner receives stock from a row and the card, retries a withdrawal and filters history', async ({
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
  const row = page.getByRole('row').filter({ hasText: 'Algebra book' });
  await row.getByRole('button', { name: 'Receive stock' }).click();
  const dialog = page.getByRole('dialog');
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

  await page.getByRole('checkbox', { name: 'Select Algebra book for a stock movement' }).check();
  await page.getByRole('checkbox', { name: 'Select Biology book for a stock movement' }).check();
  await page
    .locator('.catalog-inventory-selection')
    .getByRole('button', { name: 'Withdraw stock' })
    .click();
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

  const stockCard = page.getByRole('region', { name: 'Stock management' });
  await expect(stockCard.getByText('Connected', { exact: true })).toBeVisible();
  await stockCard.getByRole('button', { name: 'Record receipt' }).click();
  const picker = dialog.getByRole('combobox', { name: 'Search products by name or SKU' });
  await picker.fill('A01');
  await page.getByRole('option', { name: 'Algebra book · SKU A01' }).click();
  await picker.fill('Biology');
  await page.getByRole('option', { name: 'Biology book · SKU B01' }).click();
  await dialog.getByRole('textbox', { name: 'Copies for Algebra book' }).fill('4');
  await dialog.getByRole('textbox', { name: 'Copies for Biology book' }).fill('1');
  await dialog.getByRole('textbox', { name: 'Reason or reference' }).fill('Delivery 73');
  await dialog.getByRole('button', { name: 'Review movement' }).click();
  await expect(dialog.getByText('After 10')).toBeVisible();
  await expect(dialog.getByText('After 9')).toBeVisible();
  await dialog.getByRole('button', { name: 'Apply movement' }).click();
  await expect(row.getByText('instock · 10')).toBeVisible();
  expect(attempts[3]).toMatchObject({
    kind: 'receipt',
    lines: [
      { catalogItemId: 'book-1', quantity: 4 },
      { catalogItemId: 'book-2', quantity: 1 },
    ],
    reason: 'Delivery 73',
  });

  await stockCard.getByRole('button', { name: 'Stock movement history' }).click();
  await expect(dialog.getByRole('tab', { name: 'Receipts', exact: true })).toHaveAttribute(
    'aria-selected',
    'true',
  );
  const receipts = dialog.locator('summary').filter({ hasText: 'Receive stock' });
  const withdrawals = dialog.locator('summary').filter({ hasText: 'Withdraw stock' });
  await expect(receipts).toHaveCount(2);
  await expect(withdrawals).toHaveCount(0);
  await receipts.first().click();
  await expect(dialog.getByText('Delivery 73')).toBeVisible();
  await dialog.getByRole('tab', { name: 'Withdrawals', exact: true }).click();
  await withdrawals.click();
  await expect(receipts).toHaveCount(0);
  await expect(dialog.getByText('Before 8 · After 6')).toBeVisible();
  await expect(dialog.getByText('Before 12 · After 8')).toBeVisible();
  await expect(dialog.locator('details[open]').getByText('By Store owner')).toBeVisible();
  await dialog.getByRole('tab', { name: 'All movements' }).click();
  await expect(receipts).toHaveCount(2);
  await expect(withdrawals).toHaveCount(1);
  await dialog.getByRole('button', { name: 'Close', exact: true }).click();

  await page.getByRole('button', { name: 'العربية' }).click();
  await page.setViewportSize({ width: 390, height: 844 });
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
