import { expect, test, type Page, type Route } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';

const user = {
  id: 'user-1',
  accountId: 'account-1',
  email: 'admin@example.test',
  role: 'admin',
} as const;
const account = {
  id: 'account-1',
  name: 'Demo account',
  locale: 'ar-EG',
  direction: 'rtl',
  timezone: 'Africa/Cairo',
  baseCurrency: 'EGP',
} as const;
const connection = {
  id: 'connection-1',
  platform: 'woocommerce',
  storeUrl: 'https://shop.example.test',
  displayName: 'Demo shop',
  status: 'active',
  healthStatus: 'healthy',
  syncStatus: 'succeeded',
  syncLastSuccessAt: '2026-08-31T08:00:00.000Z',
  syncOrdersCount: 12,
  syncCatalogCount: 8,
};
const analyticsTotals = {
  grossSalesMinor: '0',
  discountMinor: '0',
  netMerchandiseMinor: '0',
  shippingCollectedMinor: '0',
  taxMinor: '0',
  refundsMinor: '0',
  collectedRevenueMinor: '0',
  cogsMinor: '0',
  actualShippingCostMinor: '0',
  paymentFeesMinor: '0',
  returnCostMinor: '0',
  contributionProfitMinor: '0',
};

async function mockAdminApi(page: Page, session: 'authenticated' | 'expired' = 'authenticated') {
  let sessionCalls = 0;
  await page.route('**/api/v1/auth/session', async (route: Route) => {
    if (session === 'expired' && sessionCalls++ < 2) {
      await route.fulfill({ status: 401, json: { error: { code: 'AUTH_UNAUTHENTICATED' } } });
      return;
    }
    await route.fulfill({ json: { user } });
  });
  await page.route('**/api/v1/auth/login', async (route: Route) => {
    await route.fulfill({ json: { user } });
  });
  await page.route('**/api/v1/orders/query', async (route: Route) => {
    await route.fulfill({ json: { items: [], nextCursor: null, hasMore: false, totalCount: 0 } });
  });
  await page.route('**/api/v1/account', async (route: Route) => {
    if (route.request().method() === 'PATCH') {
      await route.fulfill({ json: { account } });
      return;
    }
    await route.fulfill({ json: { account, user } });
  });
  await page.route('**/api/v1/operations/health', async (route: Route) => {
    await route.fulfill({
      json: {
        health: {
          database: 'connected',
          schemaVersion: 22,
          queue: { queued: 1, running: 0, deadLettered: 0 },
        },
        runner: {
          running: true,
          active: 0,
          registeredTypes: ['analytics.rebuild', 'field-mapping.backfill'],
        },
      },
    });
  });
  await page.route('**/api/v1/operations/usage', async (route: Route) => {
    await route.fulfill({
      json: {
        usage: {
          total: 2,
          queued: 1,
          running: 0,
          succeeded: 1,
          failed: 0,
          deadLettered: 0,
          payloadBytes: 20,
        },
      },
    });
  });
  await page.route('**/api/v1/operations/jobs?limit=50', async (route: Route) => {
    await route.fulfill({
      json: {
        items: [
          {
            id: 'job-1',
            type: 'analytics.rebuild',
            status: 'queued',
            progress: 25,
            attempts: 0,
            maxAttempts: 3,
            lastError: null,
            cancelRequested: false,
            createdAt: '2026-08-31T08:00:00.000Z',
            updatedAt: '2026-08-31T08:00:00.000Z',
          },
        ],
      },
    });
  });
  await page.route('**/api/v1/operations/dead-letters?limit=50', async (route: Route) => {
    await route.fulfill({ json: { items: [] } });
  });
  await page.route('**/api/v1/operations/maintenance', async (route: Route) => {
    await route.fulfill({
      status: 202,
      json: {
        job: {
          id: 'maintenance-1',
          type: 'maintenance',
          status: 'queued',
          progress: 0,
          attempts: 0,
          maxAttempts: 3,
          lastError: null,
          cancelRequested: false,
          createdAt: '2026-08-31T08:00:00.000Z',
          updatedAt: '2026-08-31T08:00:00.000Z',
        },
      },
    });
  });
  await page.route('**/api/v1/connections', async (route: Route) => {
    await route.fulfill({ json: { items: [connection] } });
  });
  await page.route('**/api/v1/connections/connection-1/fields', async (route: Route) => {
    await route.fulfill({
      json: {
        catalog: [
          {
            id: 'field-1',
            connectionId: connection.id,
            scope: 'order',
            sourceKey: 'pos_location',
            sensitivity: 'safe',
            inferredType: 'text',
            occurrences: 4,
            sample: 'Cairo',
            discoveredAt: '2026-08-31T08:00:00.000Z',
          },
        ],
        mappings: [],
      },
    });
  });
  await page.route('**/api/v1/members', async (route: Route) => {
    await route.fulfill({
      json: {
        items: [
          {
            userId: user.id,
            email: user.email,
            role: 'admin',
            status: 'active',
            createdAt: '2026-08-31T08:00:00.000Z',
          },
        ],
      },
    });
  });
  await page.route('**/api/v1/members/invitations', async (route: Route) => {
    await route.fulfill({ json: { items: [] } });
  });
  await page.route('**/api/v1/analytics/summary', async (route: Route) => {
    await route.fulfill({
      json: {
        summary: {
          source: 'combined',
          from: null,
          to: null,
          excludedStatuses: ['cancelled', 'failed', 'trash'],
          metricsVersion: 1,
          definitions: [],
          currencies: [
            {
              currency: 'EGP',
              orderCount: 3,
              lineCount: 4,
              totals: { ...analyticsTotals, collectedRevenueMinor: '12500', refundsMinor: '500' },
            },
            {
              currency: 'USD',
              orderCount: 1,
              lineCount: 1,
              totals: { ...analyticsTotals, collectedRevenueMinor: '2500' },
            },
          ],
          freshness: { lastRebuiltAt: '2026-08-31T08:00:00.000Z', status: 'succeeded' },
          costCoverage: { coveredLines: 2, totalLines: 5, percentage: 40 },
        },
      },
    });
  });
  await page.route('**/api/v1/analytics/timeseries', async (route: Route) => {
    await route.fulfill({
      json: {
        timeseries: {
          items: [
            {
              date: new Date().toISOString().slice(0, 10),
              currency: 'EGP',
              source: 'woo',
              orderCount: 3,
              lineCount: 4,
              totals: { ...analyticsTotals, collectedRevenueMinor: '12500' },
            },
            {
              date: new Date().toISOString().slice(0, 10),
              currency: 'USD',
              source: 'manual',
              orderCount: 1,
              lineCount: 1,
              totals: { ...analyticsTotals, collectedRevenueMinor: '2500' },
            },
          ],
        },
      },
    });
  });
  await page.route('**/api/v1/analytics/breakdown', async (route: Route) => {
    if ((route.request().postDataJSON() as { dimension?: string }).dimension === 'product') {
      await route.fulfill({
        json: {
          breakdown: {
            items: [
              {
                key: 'product-1',
                label: 'Notebook',
                currency: 'EGP',
                orderCount: 3,
                lineCount: 4,
                totals: { ...analyticsTotals, netMerchandiseMinor: '9000' },
              },
              {
                key: 'product-2',
                label: 'Pen',
                currency: 'USD',
                orderCount: 1,
                lineCount: 1,
                totals: { ...analyticsTotals, netMerchandiseMinor: '2000' },
              },
            ],
          },
        },
      });
      return;
    }
    await route.fulfill({
      json: {
        breakdown: {
          items: [
            {
              key: 'customer-1',
              label: 'Customer One',
              currency: 'EGP',
              orderCount: 3,
              lineCount: 4,
              totals: { collectedRevenueMinor: '12500' },
            },
          ],
        },
      },
    });
  });
  await page.route('**/api/v1/customers?limit=100', async (route: Route) => {
    await route.fulfill({
      json: {
        items: [
          {
            key: 'woo:1',
            externalCustomerId: '1',
            name: 'Customer One',
            email: 'customer@example.test',
            phone: '01000000000',
            orderCount: 3,
            firstOrderAt: '2026-08-01T00:00:00.000Z',
            lastOrderAt: '2026-08-31T00:00:00.000Z',
            currencies: [{ currency: 'EGP', orderCount: 3, totalSpendMinor: '12500' }],
          },
        ],
      },
    });
  });
  await page.route('**/api/v1/customers/woo%3A1?limit=25', async (route: Route) => {
    await route.fulfill({
      json: {
        customer: {
          key: 'woo:1',
          externalCustomerId: '1',
          name: 'Customer One',
          email: 'customer@example.test',
          phone: '01000000000',
          orderCount: 3,
          firstOrderAt: '2026-08-01T00:00:00.000Z',
          lastOrderAt: '2026-08-31T00:00:00.000Z',
          currencies: [{ currency: 'EGP', orderCount: 3, totalSpendMinor: '12500' }],
          customer: {},
          billing: { address_1: '1 Main Street', city: 'Cairo' },
          shipping: { address_1: '1 Main Street', city: 'Cairo' },
          recentOrders: [
            {
              id: 'order-1',
              orderNumber: '1001',
              remoteStatus: 'processing',
              grandTotalMinor: '12500',
              currency: 'EGP',
              remoteCreatedAt: '2026-08-31T00:00:00.000Z',
            },
          ],
        },
      },
    });
  });
}

test('customer follow-up composes filters, pages locally and downloads a separate background report @admin', async ({
  page,
}, testInfo) => {
  await mockAdminApi(page);
  const requests: URL[] = [];
  let exported: Record<string, unknown> | null = null;
  const item = {
    orderId: 'followup-order',
    name: 'Follow-up One',
    email: 'followup@example.test',
    phone: '01000000001',
    governorate: 'Cairo',
    orderNumber: '0099',
    orderDate: '2026-10-02T10:00:00.000Z',
    status: 'failed',
    totalMinor: '12550',
    currency: 'EGP',
    products: 'Notebook',
    failedCount: 2,
  };
  await page.route('**/api/v1/customer-recovery?*', async (route) => {
    const url = new URL(route.request().url());
    requests.push(url);
    const more = url.searchParams.has('cursor');
    await route.fulfill({
      json: {
        items: [{ ...item, ...(more ? { orderId: 'second-order', name: 'Follow-up Two' } : {}) }],
        nextCursor: more ? null : 'next',
        freshness: { stale: true, lastSuccessAt: null },
      },
    });
  });
  await page.route('**/api/v1/customer-recovery/reports', async (route) => {
    if (route.request().method() === 'POST')
      exported = route.request().postDataJSON() as Record<string, unknown>;
    const report = {
      id: 'report-1',
      status: 'completed',
      rowCount: 2,
      createdAt: '2026-10-03T10:00:00.000Z',
      filename: 'follow-up.xlsx',
    };
    await route.fulfill({
      status: route.request().method() === 'POST' ? 202 : 200,
      json: route.request().method() === 'POST' ? { report } : { items: exported ? [report] : [] },
    });
  });
  await page.route('**/api/v1/catalog?*', (route) =>
    route.fulfill({ json: { items: [{ externalId: '101', name: 'Notebook', sku: null }] } }),
  );
  await page.goto('/members');
  await page.getByRole('button', { name: 'English' }).click();
  await page.getByRole('tab', { name: 'Customer follow-up' }).click();
  const panel = page.getByTestId('customer-recovery');
  await expect(panel.getByText('Follow-up One')).toBeVisible();
  await expect(panel.getByText(/Synchronization is delayed/u)).toBeVisible();
  await panel.getByRole('button', { name: 'Load more', exact: true }).click();
  await expect(panel.getByText('Follow-up Two')).toBeVisible();
  await panel.getByRole('combobox', { name: 'Product in failed/cancelled order' }).fill('Note');
  await page.getByRole('option', { name: 'Notebook', exact: true }).click();
  await panel.getByLabel('Order date from (UTC)').fill('2026-10-01');
  await panel.getByLabel('Order date to (UTC)').fill('2026-10-05');
  await expect.poll(() => requests.at(-1)?.searchParams.get('to')).toBe('2026-10-05');
  await expect.poll(() => requests.at(-1)?.searchParams.get('productId')).toBe('101');
  let statusReads = 0;
  let removed = false;
  let historyReads = 0;
  await page.route('**/api/v1/customer-recovery/reports/report-1', (route) => {
    if (route.request().method() === 'DELETE') {
      removed = true;
      return route.fulfill({ status: 204 });
    }
    statusReads++;
    return route.fulfill({
      json: {
        report: {
          id: 'report-1',
          status: statusReads < 2 ? 'running' : 'completed',
          filename: 'follow-up.xlsx',
          rowCount: 2,
        },
      },
    });
  });
  await page.route('**/api/v1/customer-recovery/reports?*', (route) => {
    historyReads++;
    return route.fulfill({
      json: {
        items: removed
          ? []
          : [
              {
                id: 'report-1',
                status: 'completed',
                filename: 'follow-up.xlsx',
                rowCount: 2,
                createdAt: '2026-11-05T10:00:00Z',
              },
            ],
        hasMore: false,
        nextCursor: null,
      },
    });
  });
  await page.route('**/api/v1/customer-recovery/reports/report-1/download', (route) =>
    route.fulfill({
      body: 'customer report fixture',
      contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      headers: { 'content-disposition': 'attachment; filename="follow-up.xlsx"' },
    }),
  );
  const automatic = page.waitForEvent('download');
  await panel.getByRole('button', { name: 'Export follow-up Excel' }).click();
  expect((await automatic).suggestedFilename()).toBe('follow-up.xlsx');
  expect(historyReads).toBe(0);
  await panel.getByRole('button', { name: 'Previous files', exact: true }).click();
  const historyDialog = page.getByRole('dialog', { name: 'Previous customer follow-up files' });
  await expect(historyDialog.getByText('2 customers', { exact: true })).toBeVisible();
  const again = page.waitForEvent('download');
  await historyDialog.getByRole('button', { name: 'Download', exact: true }).click();
  expect((await again).suggestedFilename()).toBe('follow-up.xlsx');
  await page.screenshot({
    path: testInfo.outputPath('customer-follow-up-history.png'),
    animations: 'disabled',
  });
  await historyDialog.getByRole('button', { name: 'Remove follow-up.xlsx from history' }).click();
  await historyDialog.getByRole('button', { name: 'Remove from history', exact: true }).click();
  await expect(historyDialog.getByText('No previous files.')).toBeVisible();
  await historyDialog.getByRole('button', { name: 'Close', exact: true }).click();
  expect(exported).toMatchObject({
    locale: 'en',
    filter: { from: '2026-10-01', to: '2026-10-05', productId: '101' },
  });
  await page.screenshot({ path: testInfo.outputPath('customer-follow-up-en.png'), fullPage: true });
  await page.getByRole('tab', { name: 'All customers' }).click();
  await expect(panel).toHaveCount(0);
  await expect(page.getByText('customer@example.test')).toBeVisible();
});

test('Arabic customer follow-up fits mobile, shows errors and keeps Latin digits @admin', async ({
  page,
}, testInfo) => {
  await mockAdminApi(page);
  let fail = true;
  await page.route('**/api/v1/customer-recovery?*', (route) =>
    route.fulfill(
      fail
        ? { status: 500, json: {} }
        : {
            json: {
              items: [
                {
                  orderId: 'r1',
                  name: 'عميل للمتابعة',
                  email: 'followup@example.test',
                  phone: '01000000001',
                  governorate: 'القاهرة',
                  orderNumber: '0099',
                  orderDate: '2026-10-02T10:00:00.000Z',
                  status: 'cancelled',
                  totalMinor: '12550',
                  currency: 'EGP',
                  products: 'كتاب',
                  failedCount: 3,
                },
              ],
              nextCursor: null,
              freshness: { stale: false, lastSuccessAt: '2026-10-02T10:00:00.000Z' },
            },
          },
    ),
  );
  await page.route('**/api/v1/customer-recovery/reports?*', (route) =>
    route.fulfill({
      json: {
        items: [
          {
            id: 'old-report',
            status: 'completed',
            rowCount: 3,
            filename: 'customer-follow-up-2026-11-05.xlsx',
            createdAt: '2026-11-05T10:00:00Z',
          },
        ],
        hasMore: false,
        nextCursor: null,
      },
    }),
  );
  await page.route('**/api/v1/catalog?*', (route) => route.fulfill({ json: { items: [] } }));
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/members');
  await page.getByRole('tab', { name: 'عملاء للمتابعة' }).click();
  const panel = page.getByTestId('customer-recovery');
  await expect(panel.getByText(/تعذر تحميل التقرير/u)).toBeVisible();
  fail = false;
  await panel.getByRole('button', { name: 'تحديث', exact: true }).click();
  await expect(panel.getByText('عميل للمتابعة', { exact: true })).toBeVisible();
  await expect(panel.getByText('125.50 EGP')).toBeVisible();
  await expect(panel.getByText('ملغي', { exact: true })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  expect(await panel.innerText()).not.toMatch(/[٠-٩۰-۹]/u);
  await panel.getByRole('button', { name: 'الملفات السابقة', exact: true }).click();
  const files = page.getByRole('dialog', { name: 'ملفات متابعة العملاء السابقة' });
  await expect(files.getByText('3 عميل', { exact: true })).toBeVisible();
  await expect(files.getByText('customer-follow-up-2026-11-05.xlsx')).toBeVisible();
  expect(await files.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
  expect(await files.innerText()).not.toMatch(/[٠-٩۰-۹]/u);
  await page.screenshot({
    path: testInfo.outputPath('customer-follow-up-files-mobile.png'),
    animations: 'disabled',
  });
  await files.getByRole('button', { name: 'إغلاق', exact: true }).click();
  await page.screenshot({
    path: testInfo.outputPath('customer-follow-up-ar-mobile.png'),
    fullPage: true,
  });
});

test('admin navigation exposes authenticated operational workspaces and route states @admin', async ({
  page,
}, testInfo) => {
  await mockAdminApi(page);
  await page.goto('/');
  await page.getByRole('button', { name: 'English' }).click();
  await page.getByRole('button', { name: 'Overview' }).click();
  await expect(page.getByTestId('admin-overview')).toBeVisible();
  await expect(page.getByTestId('overview-currency-EGP')).toContainText('125.00 EGP');
  await expect(page.getByTestId('overview-currency-USD')).toContainText('25.00 USD');
  await expect(page.getByTestId('overview-currency-EGP')).toContainText('Notebook');
  await expect(page.getByTestId('admin-overview')).not.toContainText('Job queue');
  await page.screenshot({ path: testInfo.outputPath('overview.png'), fullPage: true });
  await page.getByRole('button', { name: 'WooCommerce connection' }).click();
  await expect(page.getByTestId('connections-workspace')).toBeVisible();
  await expect(
    page.getByText(
      'One WooCommerce store can be active for this account. Disconnect the current store from Settings before connecting another.',
    ),
  ).toBeVisible();
  await expect(page.getByRole('button', { name: 'Start WooCommerce connection' })).toHaveCount(0);
  await page.getByRole('button', { name: 'Settings' }).click();
  await expect(page.getByTestId('settings-workspace')).toBeVisible();
  await expect(page.getByTestId('settings-data-health')).toContainText('Job queue');
  await expect(page.getByTestId('settings-data-health')).toContainText('Demo shop');
  await page.screenshot({ path: testInfo.outputPath('settings.png'), fullPage: true });
  await page.getByRole('button', { name: 'Customers' }).click();
  await expect(page.getByTestId('customers-workspace')).toBeVisible();
  await expect(page.getByText('Customer One')).toBeVisible();
  await expect(page.getByText('125.00 EGP')).toBeVisible();
  await page.getByText('Customer One').click();
  await expect(page.getByText('Billing address')).toBeVisible();
  await expect(page.getByText('1 Main Street، Cairo').first()).toBeVisible();
  await page.getByRole('button', { name: 'Close' }).click();
  await page.getByRole('button', { name: 'System health' }).click();
  await expect(page.getByTestId('operations-workspace')).toBeVisible();
  await expect(page.getByText('analytics.rebuild')).toBeVisible();
  await page.getByRole('button', { name: 'Run system maintenance' }).click();
  await expect(page.getByText('System maintenance was queued.')).toBeVisible();
});

test('Arabic operator screens keep displayed numbers and dates in Latin digits @admin', async ({
  page,
}) => {
  await mockAdminApi(page);
  await page.goto('/overview');
  await expect(page.getByTestId('overview-currency-EGP')).toContainText('125.00 EGP');
  await expect(page.getByTestId('overview-currency-EGP')).toContainText('5.00 EGP');
  await expect(page.getByTestId('overview-freshness')).toContainText('2026');
  const overviewText = await page.getByTestId('admin-overview').innerText();
  expect(overviewText).toMatch(/[0-9]/u);
  expect(overviewText).not.toMatch(/[\u0660-\u0669\u06F0-\u06F9]/u);

  await page.goto('/settings');
  await expect(page.getByTestId('settings-data-health')).toContainText('2026');
  const settingsText = await page.getByTestId('settings-data-health').innerText();
  expect(settingsText).not.toMatch(/[\u0660-\u0669\u06F0-\u06F9]/u);
});

test('overview keeps account currencies separate and shows partial analytics without hiding summary @admin', async ({
  page,
}) => {
  await mockAdminApi(page);
  let summaryFilter: { from?: string; to?: string } = {};
  await page.route('**/api/v1/analytics/summary', async (route: Route) => {
    summaryFilter = route.request().postDataJSON() as { from?: string; to?: string };
    await route.fulfill({
      json: {
        summary: {
          currencies: [
            {
              currency: 'EGP',
              orderCount: 2,
              lineCount: 2,
              totals: { ...analyticsTotals, collectedRevenueMinor: '5000' },
            },
          ],
          freshness: { lastRebuiltAt: null },
          costCoverage: { coveredLines: 0, totalLines: 2, percentage: 0 },
        },
      },
    });
  });
  await page.route('**/api/v1/analytics/timeseries', (route) =>
    route.fulfill({ status: 503, json: { error: { code: 'UNAVAILABLE' } } }),
  );
  await page.goto('/overview');
  await page.getByRole('button', { name: 'English' }).click();
  await expect(page.getByTestId('overview-currency-EGP')).toContainText('50.00 EGP');
  await expect(page.getByTestId('overview-currency-USD')).toHaveCount(0);
  await expect(page.getByTestId('admin-overview')).toContainText('temporarily unavailable');
  await expect(page.getByTestId('admin-overview')).toContainText('Profit is omitted');
  expect(summaryFilter.from).toMatch(/^\d{4}-\d{2}-\d{2}$/u);
  expect(summaryFilter.to).toMatch(/^\d{4}-\d{2}-\d{2}$/u);
});

test('settings diagnostics fail independently of editable account settings @admin', async ({
  page,
}) => {
  await mockAdminApi(page);
  await page.route('**/api/v1/operations/health', (route) =>
    route.fulfill({ status: 503, json: { error: { code: 'UNAVAILABLE' } } }),
  );
  await page.goto('/settings');
  await page.getByRole('button', { name: 'English' }).click();
  await expect(page.getByTestId('settings-data-health')).toContainText(
    'Some diagnostics are unavailable',
  );
  await expect(page.getByRole('textbox', { name: 'Account name' })).toHaveValue('Demo account');
  await page.getByRole('textbox', { name: 'Account name' }).fill('Unsaved name');
  await page.getByTestId('settings-data-health').getByRole('button', { name: 'Refresh' }).click();
  await expect(page.getByRole('textbox', { name: 'Account name' })).toHaveValue('Unsaved name');
});

test('overview explains when the selected period has no analyzed orders @admin', async ({
  page,
}) => {
  await mockAdminApi(page);
  await page.route('**/api/v1/analytics/summary', (route) =>
    route.fulfill({ json: { summary: { currencies: [], freshness: { lastRebuiltAt: null } } } }),
  );
  await page.goto('/overview');
  await expect(page.getByTestId('overview-empty')).toBeVisible();
  await expect(page.getByTestId('overview-currency-EGP')).toHaveCount(0);
});

test('overview and settings data status fit a narrow Arabic viewport @admin', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await mockAdminApi(page);
  await page.goto('/overview');
  await expect(page.getByTestId('overview-currency-EGP')).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await page.goto('/settings');
  await expect(page.getByTestId('settings-data-health')).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});

test('filters the customer directory by purchased product and opens an order without losing customer context @admin', async ({
  page,
}) => {
  await mockAdminApi(page);
  await page.route('**/api/v1/catalog?*', async (route: Route) => {
    await route.fulfill({
      json: { items: [{ externalId: '101', name: 'Notebook', sku: 'NOTE-1' }] },
    });
  });
  await page.route('**/api/v1/customers?*', async (route: Route) => {
    const productId = new URL(route.request().url()).searchParams.get('productId');
    const customers = [
      {
        key: 'woo:1',
        externalCustomerId: '1',
        name: 'Customer One',
        email: 'one@example.test',
        phone: null,
        orderCount: 3,
        firstOrderAt: null,
        lastOrderAt: null,
        currencies: [],
      },
      {
        key: 'woo:2',
        externalCustomerId: '2',
        name: 'Customer Two',
        email: 'two@example.test',
        phone: null,
        orderCount: 1,
        firstOrderAt: null,
        lastOrderAt: null,
        currencies: [],
      },
    ];
    await route.fulfill({
      json: { items: productId === '101' ? customers.slice(0, 1) : customers, nextCursor: null },
    });
  });
  await page.route('**/api/v1/orders/order-1', async (route: Route) => {
    await route.fulfill({
      json: {
        order: {
          id: 'order-1',
          orderNumber: '1001',
          origin: 'woo',
          remoteStatus: 'processing',
          exportState: 'never-exported',
          currency: 'EGP',
          grandTotalMinor: '12500',
          lines: [],
          billing: {},
          shipping: {},
        },
      },
    });
  });

  await page.goto('/members');
  await page.getByRole('button', { name: 'English' }).click();
  await expect(page.getByText('Customer Two')).toBeVisible();
  await page.getByRole('combobox', { name: 'Filter customers by product' }).fill('Notebook');
  await page.getByRole('option', { name: 'Notebook · NOTE-1' }).click();
  await expect(page.getByText('Customer Two')).toHaveCount(0);
  await page.getByText('Customer One').click();
  const customerDialog = page.locator('.customer-detail-dialog__paper');
  await expect(customerDialog).toBeVisible();
  await expect(customerDialog.getByText('Billing address')).toBeVisible();
  await expect(customerDialog).toHaveCSS('border-radius', '12px');
  await customerDialog.getByRole('button', { name: 'Open order details 1001' }).click();
  await expect(page.getByRole('document', { name: /Order details #1001/u })).toBeVisible();
  await expect(customerDialog).toBeHidden();
  await page
    .getByRole('document', { name: /Order details #1001/u })
    .getByRole('button', { name: 'Close' })
    .click();
  await expect(customerDialog).toBeVisible();
  await expect(customerDialog.getByText('Billing address')).toBeVisible();
  await page.setViewportSize({ width: 390, height: 844 });
  await expect
    .poll(async () => (await customerDialog.boundingBox())?.width ?? 0)
    .toBeLessThanOrEqual(390);
});

test('customer dialog and order detail retain Arabic direction and fit a narrow viewport @admin', async ({
  page,
}) => {
  await mockAdminApi(page);
  await page.route('**/api/v1/orders/order-1', async (route: Route) => {
    await route.fulfill({
      json: {
        order: {
          id: 'order-1',
          orderNumber: '1001',
          origin: 'woo',
          remoteStatus: 'processing',
          exportState: 'never-exported',
          currency: 'EGP',
          grandTotalMinor: '12500',
          lines: [],
          billing: {},
          shipping: {},
        },
      },
    });
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/members');
  await page.getByText('Customer One').click();
  const customerDialog = page.locator('.customer-detail-dialog__paper');
  await expect(customerDialog).toHaveAttribute('dir', 'rtl');
  await expect
    .poll(async () => (await customerDialog.boundingBox())?.width ?? 0)
    .toBeLessThanOrEqual(390);
  await customerDialog.getByRole('button', { name: /عرض تفاصيل الطلب 1001/u }).click();
  const drawer = page.locator('.order-detail-drawer__paper');
  await expect(drawer).toHaveAttribute('dir', 'rtl');
  await expect.poll(async () => (await drawer.boundingBox())?.x ?? -1).toBe(0);
});

test('expired sessions return to login and can authenticate again @admin', async ({ page }) => {
  await mockAdminApi(page, 'expired');
  await page.goto('/');
  await expect(page.getByRole('heading', { name: 'تسجيل الدخول' })).toBeVisible();
  await page.getByLabel('البريد الإلكتروني').fill('admin@example.test');
  await page.getByLabel('كلمة المرور').fill('correct horse battery staple');
  await page.getByRole('button', { name: 'متابعة' }).click();
  await expect(page.getByRole('button', { name: 'تسجيل الخروج' })).toBeVisible();
});

test('Arabic login fields align right within the branded two-panel layout @admin', async ({
  page,
}) => {
  await page.route('**/api/v1/auth/session', (route) =>
    route.fulfill({ status: 401, json: { error: { code: 'AUTH_UNAUTHENTICATED' } } }),
  );
  await page.route('**/api/v1/auth/setup', (route) =>
    route.fulfill({ json: { registrationOpen: false } }),
  );
  await page.goto('/');
  const email = page.getByLabel('البريد الإلكتروني');
  await expect(email).toBeVisible();
  const positions = await page.evaluate(() => {
    const input = document.querySelector<HTMLInputElement>('input[type="email"]')!;
    const field = input.closest('.MuiFormControl-root')!;
    const label = field.querySelector('label')!;
    const legend = field.querySelector('legend')!;
    const heading = document.querySelector('h1')!;
    const subtitle = document.querySelector('h2')!;
    const intro = document.querySelector('.ops-auth__intro')!;
    const card = document.querySelector('.ops-auth__card')!;
    const center = (element: Element) => {
      const rect = element.getBoundingClientRect();
      return rect.left + rect.width / 2;
    };
    return {
      inputAlign: getComputedStyle(input).textAlign,
      fieldRight: field.getBoundingClientRect().right,
      labelRight: label.getBoundingClientRect().right,
      legendRight: legend.getBoundingClientRect().right,
      headingCenter: center(heading),
      subtitleCenter: center(subtitle),
      introCenter: center(intro),
      cardCenter: center(card),
    };
  });
  expect(positions.inputAlign).toBe('right');
  expect(positions.fieldRight - positions.labelRight).toBeLessThan(40);
  expect(positions.fieldRight - positions.legendRight).toBeLessThan(40);
  expect(Math.abs(positions.headingCenter - positions.introCenter)).toBeLessThan(5);
  expect(Math.abs(positions.subtitleCenter - positions.cardCenter)).toBeLessThan(5);
});

test('Arabic outlined selects keep arrows opposite right-hand labels @admin', async ({ page }) => {
  await mockAdminApi(page);
  await page.goto('/settings');
  const positions = await page.getByTestId('settings-workspace').evaluate((workspace) => {
    const select = workspace.querySelector('.MuiSelect-select')!;
    const field = select.closest('.MuiFormControl-root')!;
    const label = field.querySelector('label')!;
    const legend = field.querySelector('legend')!;
    const icon = field.querySelector('.MuiSelect-icon')!;
    return {
      selectAlign: getComputedStyle(select).textAlign,
      fieldLeft: field.getBoundingClientRect().left,
      fieldRight: field.getBoundingClientRect().right,
      labelRight: label.getBoundingClientRect().right,
      legendRight: legend.getBoundingClientRect().right,
      iconRight: icon.getBoundingClientRect().right,
      iconLeft: icon.getBoundingClientRect().left,
      labelLeft: label.getBoundingClientRect().left,
    };
  });
  expect(positions.selectAlign).toBe('right');
  expect(positions.iconLeft - positions.fieldLeft).toBeGreaterThanOrEqual(12);
  expect(positions.iconLeft - positions.fieldLeft).toBeLessThanOrEqual(18);
  expect(positions.labelLeft - positions.iconRight).toBeGreaterThanOrEqual(8);
  expect(positions.fieldRight - positions.labelRight).toBeGreaterThanOrEqual(12);
  expect(positions.fieldRight - positions.legendRight).toBeGreaterThanOrEqual(8);
});

test('language switch updates text and direction together @admin', async ({ page }) => {
  await mockAdminApi(page);
  await page.goto('/settings');
  await expect(page.locator('html')).toHaveAttribute('lang', 'ar');
  await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
  await page.getByRole('button', { name: 'English' }).click();
  await expect(page.locator('html')).toHaveAttribute('lang', 'en');
  await expect(page.locator('html')).toHaveAttribute('dir', 'ltr');
  await expect(page.getByRole('heading', { name: 'Settings' })).toBeVisible();
  await page.getByRole('button', { name: 'العربية' }).click();
  await expect(page.locator('html')).toHaveAttribute('lang', 'ar');
  await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
  await expect(page.getByRole('heading', { name: 'الإعدادات' })).toBeVisible();
});

test('owner can deliberately clear local test data from the settings danger zone @admin', async ({
  page,
}) => {
  await mockAdminApi(page);
  const owner = { ...user, role: 'owner' as const };
  let resetBody: Record<string, unknown> | null = null;
  let disconnectBody: Record<string, unknown> | null = null;
  await page.route('**/api/v1/auth/session', (route) => route.fulfill({ json: { user: owner } }));
  await page.route('**/api/v1/account', async (route) => {
    await route.fulfill({ json: { account, user: owner } });
  });
  await page.route('**/api/v1/account/reset', async (route) => {
    resetBody = route.request().postDataJSON() as Record<string, unknown>;
    await route.fulfill({
      json: { reset: true, deletedRecords: 24, preservedConnections: 1 },
    });
  });
  await page.route('**/api/v1/connections/connection-1/disable', async (route) => {
    disconnectBody = route.request().postDataJSON() as Record<string, unknown>;
    await route.fulfill({
      json: { connection: { ...connection, status: 'disabled' } },
    });
  });
  await page.goto('/settings');
  const connectedStoreUrl = page.getByTestId('connected-store-url');
  const disconnectStoreButton = page.getByTestId('disconnect-store-button');
  await expect(page.getByTestId('connected-store-management')).toBeVisible();
  await expect(page.getByTestId('connected-store-identity')).toHaveCSS(
    'justify-items',
    /^(?:flex|flow)-start$/u,
  );
  const desktopUrlBox = await connectedStoreUrl.boundingBox();
  const desktopButtonBox = await disconnectStoreButton.boundingBox();
  expect(desktopUrlBox).not.toBeNull();
  expect(desktopButtonBox).not.toBeNull();
  if (desktopUrlBox && desktopButtonBox) {
    const horizontalGap =
      desktopButtonBox.x < desktopUrlBox.x
        ? desktopUrlBox.x - (desktopButtonBox.x + desktopButtonBox.width)
        : desktopButtonBox.x - (desktopUrlBox.x + desktopUrlBox.width);
    expect(horizontalGap).toBeGreaterThanOrEqual(16);
  }

  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByTestId('connected-store-management').scrollIntoViewIfNeeded();
  const mobileUrlBox = await connectedStoreUrl.boundingBox();
  const mobileButtonBox = await disconnectStoreButton.boundingBox();
  expect(mobileUrlBox).not.toBeNull();
  expect(mobileButtonBox).not.toBeNull();
  if (mobileUrlBox && mobileButtonBox) {
    expect(mobileButtonBox.y - (mobileUrlBox.y + mobileUrlBox.height)).toBeGreaterThanOrEqual(8);
  }

  await page.setViewportSize({ width: 1280, height: 720 });
  await page.getByRole('button', { name: 'English' }).click();
  await expect(page.getByTestId('account-reset-zone')).toBeVisible();
  await page.getByRole('button', { name: 'Disconnect store' }).click();
  const disconnectDialog = page.getByRole('dialog');
  await disconnectDialog.getByLabel('Type DISCONNECT to confirm').fill('DISCONNECT');
  await disconnectDialog.getByLabel('Current password').fill('correct horse battery staple');
  await page.getByRole('button', { name: 'Disconnect permanently' }).click();
  await expect(
    page.getByText('The WooCommerce store was disconnected. You can now connect another store.'),
  ).toBeVisible();
  expect(disconnectBody).toEqual({
    confirmation: 'DISCONNECT',
    currentPassword: 'correct horse battery staple',
  });
  await page.getByRole('button', { name: 'Clear test data' }).click();
  const resetDialog = page.getByRole('dialog');
  const confirm = page.getByLabel('Type RESET to confirm');
  await expect(page.getByRole('button', { name: 'Reset account data' })).toBeDisabled();
  await confirm.fill('RESET');
  await resetDialog.getByLabel('Current password').fill('correct horse battery staple');
  await page.getByRole('button', { name: 'Reset account data' }).click();
  await expect(
    page.getByText('Account data was cleared. You can now start a fresh WooCommerce sync.'),
  ).toBeVisible();
  expect(resetBody).toEqual({
    confirmation: 'RESET',
    preserveConnections: true,
    currentPassword: 'correct horse battery staple',
  });
});

test('admin workspaces have no automated accessibility violations @a11y @admin', async ({
  page,
}) => {
  await mockAdminApi(page);
  await page.goto('/overview');
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  const results = await new AxeBuilder({ page }).analyze();
  expect(results.violations).toEqual([]);
});

test('mobile drawer navigates and Woo return shows a safe connection state @admin', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await mockAdminApi(page);
  await page.goto('/connections/woocommerce/callback?success=1&user_id=opaque-state');
  await expect(page).toHaveURL(/\/connections$/u);
  await expect(page.getByText('تمت الموافقة في WooCommerce.')).toBeVisible();
  await page.evaluate(() => {
    document.addEventListener('transitionrun', (event) => {
      const drawer = event.target;
      if (
        event.propertyName !== 'transform' ||
        !(drawer instanceof HTMLElement) ||
        !drawer.matches('.workspace-shell__mobile-drawer .MuiDrawer-paper')
      ) {
        return;
      }
      const slides = drawer
        .getAnimations()
        .find(
          (animation) =>
            animation instanceof CSSTransition && animation.transitionProperty === 'transform',
        );
      const keyframes = (slides?.effect as KeyframeEffect | undefined)?.getKeyframes();
      if (!keyframes?.length) return;
      const { transform: start } = keyframes[0]!;
      const { transform: end } = keyframes[keyframes.length - 1]!;
      if (typeof start === 'string' && typeof end === 'string') {
        const startX = new DOMMatrix(start === 'none' ? undefined : start).m41;
        const endX = new DOMMatrix(end === 'none' ? undefined : end).m41;
        const travel = String(Math.sign(startX || endX));
        document.documentElement.dataset[startX ? 'drawerEnterSide' : 'drawerExitSide'] = travel;
      }
    });
  });
  const drawer = page.locator('.workspace-shell__mobile-drawer .MuiDrawer-paper');
  await page.getByRole('button', { name: 'فتح القائمة' }).click();
  await expect(drawer).toHaveAttribute('dir', 'rtl');
  await expect(page.locator('html')).toHaveAttribute('data-drawer-enter-side', '1');
  await expect
    .poll(async () => {
      const box = await drawer.boundingBox();
      return box ? box.x + box.width : 0;
    })
    .toBe(390);
  await page.getByRole('button', { name: 'التحليلات' }).click();
  await expect(page.locator('html')).toHaveAttribute('data-drawer-exit-side', '1');
  await expect(drawer).toHaveCount(0);
  await expect(page.getByTestId('analytics-workspace')).toBeVisible();
});
