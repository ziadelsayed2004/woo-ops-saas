import { expect, test } from '@playwright/test';

test('Plus preview gates stock and one owner PIN opens photos, receipts and history inside Plus', async ({
  page,
}) => {
  const connectionId = 'shop-1';
  const cover = '/brand/CodzHub_WOO_32.png';
  const product = {
    id: 'book-1',
    connectionId,
    kind: 'product',
    externalId: '9',
    name: 'Algebra',
    sku: 'A01',
    stockQuantity: 5,
    price: '100.00',
    stockStatus: 'instock',
    backorders: 'no',
    catalogVisibility: 'visible',
    categories: [],
  };
  const stockCalls: string[] = [];
  const pinCalls: string[] = [];
  const movements: unknown[] = [];
  let unlocked = false;
  await page.addInitScript(() => {
    document.cookie = 'woo_ops_csrf=test-csrf; path=/';
    localStorage.setItem('woo-ops-locale', 'en');
  });
  await page.route('**/api/v1/**', async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const path = url.pathname.slice('/api/v1/'.length);
    const json = (value: unknown) => route.fulfill({ json: value });
    if (path === 'auth/session')
      return json({
        user: { id: 'user-1', accountId: 'store-1', email: 'owner@example.test', role: 'owner' },
      });
    const post = req.method() === 'POST';
    if (post) expect(req.headers()['x-csrf-token']).toBe('test-csrf');
    if (path === 'woo-plus/access') return json({ configured: true, unlocked: false });
    if (path === 'woo-plus/unlock') {
      pinCalls.push(path);
      expect(req.postDataJSON()).toEqual({ pin: '123456' });
      unlocked = true;
      return json({
        unlocked,
        expiresAt: Date.now() + 900_000,
        setup: {
          source: 'saved',
          connectionId,
          connections: [{ id: connectionId, storeUrl: 'https://shop.test/' }],
        },
      });
    }
    if (path === 'woo-plus/lock') {
      unlocked = false;
      return route.fulfill({ status: 204 });
    }
    if (path === 'woo-plus/overview')
      return json({
        total: 1,
        published: 1,
        drafts: 0,
        inStock: 1,
        outOfStock: 0,
        backorders: 0,
        noImage: 0,
        noPrice: 0,
        noSku: 0,
        categories: 0,
        authors: 0,
        brands: 0,
        recent: [],
      });
    if (path === 'woo-plus/health') return json({ wooVersion: '10', stockReady: true });
    if (path === 'woo-plus/paymob/status') return json({ enabled: false });
    if (path === 'woo-plus/operations') return json({ items: [] });
    if (path === 'catalog' || path.startsWith('inventory/')) {
      stockCalls.push(path);
      expect(unlocked).toBe(true);
      expect(req.headers()['x-inventory-scope']).toBe('woo-plus');
      if (path === 'catalog') {
        const products = url.searchParams.get('kind') === 'product';
        if (products) expect(url.searchParams.get('includeImages')).toBe('1');
        return json({
          items: products ? [{ ...product, imageUrl: cover }] : [],
          hasMore: false,
          nextCursor: null,
        });
      }
      if (path === 'inventory/status') return json({ ready: true, connectionId });
      if (path === 'inventory/movements') {
        if (!post) return json({ items: movements, nextCursor: null });
        const data = req.postDataJSON();
        expect(data).toMatchObject({
          kind: 'receipt',
          lines: [{ catalogItemId: product.id, quantity: 3 }],
        });
        product.stockQuantity += 3;
        const movement = {
          ...data,
          status: 'applied',
          createdAt: new Date().toISOString(),
          lines: [{ ...data.lines[0], name: product.name, sku: product.sku, productId: 9 }],
          items: [{ productId: 9, quantityBefore: 5, quantityAfter: product.stockQuantity }],
        };
        movements.push(movement);
        return json({ movement });
      }
    }
    return route.fulfill({ status: 404, json: {} });
  });

  await page.goto('/woo-plus');
  await page.getByRole('button', { name: 'Try for free' }).click();
  const tab = page.getByTestId('plus-tab-stock');
  await tab.click();
  await page.getByRole('button', { name: 'Record receipt' }).click();
  const plans = page.getByRole('dialog', { name: 'Store management plans' });
  await expect(plans).toBeVisible();
  await plans.getByRole('button', { name: 'Close' }).click();
  await page.getByRole('button', { name: 'Back to PIN' }).click();
  expect(stockCalls).toEqual([]);

  const pin = page.locator('#plus-pin');
  await pin.fill('123456');
  await page.getByRole('button', { name: 'Unlock', exact: true }).click();
  await page.getByRole('button', { name: 'Stock management', exact: true }).click();
  await expect(tab).toHaveAttribute('aria-selected', 'true');
  await expect(page).toHaveURL(/\/woo-plus$/);
  const stock = page.getByRole('region', { name: 'Stock management' });
  await expect(stock.getByRole('button', { name: 'Lock stock management' })).toHaveCount(0);
  const row = page.getByRole('row').filter({ hasText: 'Algebra' });
  await expect(row.locator('img')).toHaveAttribute('src', cover);
  await stock.getByRole('button', { name: 'Record receipt' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('combobox', { name: 'Search products by name or SKU' }).fill('A01');
  await page.getByRole('option', { name: /Algebra/ }).click();
  await dialog.getByRole('textbox', { name: 'Copies for Algebra' }).fill('3');
  await dialog.getByRole('button', { name: 'Review movement' }).click();
  await dialog.getByRole('button', { name: 'Apply movement' }).click();
  await expect(row.getByText('instock · 8')).toBeVisible();
  await stock.getByRole('button', { name: 'Stock movement history' }).click();
  await dialog.locator('summary').filter({ hasText: 'Receive stock' }).click();
  await expect(dialog.getByText('Before 5 · After 8')).toBeVisible();
  await dialog.getByRole('button', { name: 'Close', exact: true }).click();
  await page.getByRole('button', { name: 'Lock store management' }).click();
  await expect(pin).toHaveValue('');
  await expect(row).toHaveCount(0);
  expect(unlocked).toBe(false);
  expect(pinCalls).toEqual(['woo-plus/unlock']);
  expect(stockCalls).not.toContain('inventory/access');
  expect(stockCalls).not.toContain('inventory/unlock');
  expect(movements).toHaveLength(1);
});
