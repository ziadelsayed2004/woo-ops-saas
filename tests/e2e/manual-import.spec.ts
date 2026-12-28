import { expect, test } from '@playwright/test';
import ExcelJS from 'exceljs';
import AxeBuilder from '@axe-core/playwright';

const batch = {
  id: 'import-1',
  status: 'preview',
  orderCount: 2,
  lineCount: 3,
  completedCount: 0,
  error: null,
  orders: [
    {
      reference: 'BATCH-001',
      name: 'أحمد محمد',
      lineCount: 2,
      totalMinor: '29640',
      currency: 'EGP',
    },
    {
      reference: 'BATCH-002',
      name: 'سلمى حسن',
      lineCount: 1,
      totalMinor: '12540',
      currency: 'EGP',
    },
  ],
};

test('manual Excel template downloads, upload previews before saving and background completion refreshes orders', async ({
  page,
}, testInfo) => {
  const { generateManualImportTemplate } = await import('@woo-ops/exports');
  const bytes = Buffer.from(await generateManualImportTemplate());
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(bytes);
  expect(workbook.worksheets.length).toBeGreaterThan(0);
  let commits = 0;
  let queries = 0;
  await page.route('**/api/v1/**', (route) =>
    route.fulfill({ json: { items: [], totalCount: 0, nextCursor: null, hasMore: false } }),
  );
  await page.route('**/api/v1/auth/session', (route) =>
    route.fulfill({
      json: {
        user: { id: 'owner', accountId: 'account', email: 'owner@example.test', role: 'owner' },
      },
    }),
  );
  await page.route('**/api/v1/orders/query', (route) => {
    queries += 1;
    return route.fulfill({ json: { items: [], totalCount: 0, nextCursor: null, hasMore: false } });
  });
  await page.route('**/api/v1/manual-orders/imports/template', (route) =>
    route.fulfill({
      body: bytes,
      contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      headers: {
        'content-disposition': 'attachment; filename="manual-orders-import-template.xlsx"',
      },
    }),
  );
  await page.route('**/api/v1/manual-orders/imports/preview', (route) => {
    expect(route.request().headers()['content-type']).toContain('spreadsheetml.sheet');
    expect(route.request().postDataBuffer()).toEqual(bytes);
    return route.fulfill({ json: { batch, issues: [] } });
  });
  await page.route('**/api/v1/manual-orders/imports/import-1/commit', (route) => {
    commits += 1;
    return route.fulfill({ status: 202, json: { batch: { ...batch, status: 'queued' } } });
  });
  await page.route('**/api/v1/manual-orders/imports/import-1', (route) =>
    route.fulfill({ json: { batch: { ...batch, status: 'completed', completedCount: 2 } } }),
  );
  await page.goto('/manual');
  await page.getByRole('button', { name: 'English', exact: true }).click();
  await page.getByRole('button', { name: 'Import manual orders from Excel', exact: true }).click();
  const dialog = page.getByRole('dialog');
  const download = page.waitForEvent('download');
  await dialog.getByRole('link', { name: 'Download Excel template' }).click();
  expect((await download).suggestedFilename()).toBe('manual-orders-import-template.xlsx');
  await dialog.locator('input[type="file"]').setInputFiles({
    name: 'manual.xlsx',
    mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    buffer: bytes,
  });
  await expect(dialog.getByRole('cell', { name: 'BATCH-001' })).toBeVisible();
  await expect(dialog.getByText('296.40 EGP')).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath('manual-import-preview-en.png') });
  expect(commits).toBe(0);
  const initialQueries = queries;
  await dialog.getByRole('button', { name: 'Confirm import', exact: true }).click();
  await expect(dialog.getByText(/Import completed/u)).toBeVisible();
  await expect.poll(() => queries).toBeGreaterThan(initialQueries);
  expect(commits).toBe(1);
  await expect(dialog.getByRole('button', { name: 'Confirm import' })).toHaveCount(0);
  const accessibility = await new AxeBuilder({ page }).include('[role="dialog"]').analyze();
  expect(accessibility.violations).toEqual([]);
});

test('Arabic mobile import shows row errors and prevents confirmation without widening the page', async ({
  page,
}, testInfo) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.route('**/api/v1/**', (route) =>
    route.fulfill({ json: { items: [], totalCount: 0 } }),
  );
  await page.route('**/api/v1/auth/session', (route) =>
    route.fulfill({
      json: {
        user: { id: 'owner', accountId: 'account', email: 'owner@example.test', role: 'owner' },
      },
    }),
  );
  await page.route('**/api/v1/manual-orders/imports/preview', (route) =>
    route.fulfill({
      json: { batch: null, issues: [{ row: 3, field: 'sku', code: 'MANUAL_IMPORT_SKU_INVALID' }] },
    }),
  );
  await page.goto('/manual');
  await page.getByRole('button', { name: 'استيراد الطلبات اليدوية من Excel', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await dialog.locator('input[type="file"]').setInputFiles({
    name: 'manual.xlsx',
    mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    buffer: Buffer.from('fixture bytes'),
  });
  await expect(dialog.getByRole('cell', { name: '3', exact: true })).toBeVisible();
  await expect(dialog.getByRole('cell', { name: 'كود المنتج (SKU)', exact: true })).toBeVisible();
  await expect(dialog.getByRole('button', { name: 'تأكيد الاستيراد' })).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await page.screenshot({
    path: testInfo.outputPath('manual-import-mobile-ar.png'),
    fullPage: true,
  });
});
