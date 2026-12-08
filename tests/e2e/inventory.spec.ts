import { expect, test } from '@playwright/test';

test('owner receives one item, retries a multi-item withdrawal and checks the history', async ({
  page,
}, testInfo) => {
  const products = [
    { id: 'book-1', externalId: '9', name: 'Algebra book', sku: 'A01', stockQuantity: 5 },
    { id: 'book-2', externalId: '10', name: 'Biology book', sku: 'B01', stockQuantity: 12 },
  ];
  await page.route('**/api/v1/auth/session', (route) =>
    route.fulfill({
      json: {
        user: { id: 'user-1', accountId: 'store-1', email: 'owner@example.test', role: 'owner' },
      },
    }),
  );
  await page.route('**/api/v1/catalog?**', (route) => {
    const kind = new URL(route.request().url()).searchParams.get('kind');
    return route.fulfill({
      json: {
        items:
          kind === 'product'
            ? products.map((product) => ({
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
  const applied: object[] = [];
  await page.route('**/api/v1/inventory/movements', (route) => {
    if (route.request().method() === 'GET') {
      return route.fulfill({ json: { items: [...applied].reverse(), nextCursor: null } });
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
      status: 'applied',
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

  await page.getByRole('button', { name: 'Stock movement history' }).click();
  await dialog.locator('summary').filter({ hasText: 'Withdraw stock' }).click();
  await expect(dialog.getByText('Before 8 · After 6')).toBeVisible();
  await expect(dialog.getByText('Before 12 · After 8')).toBeVisible();
  await expect(dialog.locator('details[open]').getByText('By Store owner')).toBeVisible();
  await page.getByRole('button', { name: 'Close', exact: true }).click();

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
