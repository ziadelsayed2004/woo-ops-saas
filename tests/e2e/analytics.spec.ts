import { expect, test, type Page, type Route } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';

const definitions = [
  'grossSalesMinor',
  'discountMinor',
  'netMerchandiseMinor',
  'shippingCollectedMinor',
  'taxMinor',
  'refundsMinor',
  'collectedRevenueMinor',
  'cogsMinor',
  'actualShippingCostMinor',
  'paymentFeesMinor',
  'returnCostMinor',
  'contributionProfitMinor',
].map((key) => ({
  key,
  label: key,
  formula: `${key} formula`,
  excludedStatuses: ['cancelled', 'failed', 'trash'],
}));

const totals = {
  grossSalesMinor: '150000',
  discountMinor: '5000',
  netMerchandiseMinor: '145000',
  shippingCollectedMinor: '10000',
  taxMinor: '5000',
  refundsMinor: '0',
  collectedRevenueMinor: '160000',
  cogsMinor: '70000',
  actualShippingCostMinor: '5000',
  paymentFeesMinor: '2000',
  returnCostMinor: '0',
  contributionProfitMinor: '68000',
};

async function mockAnalyticsApi(page: Page, empty = false) {
  const requestBodies: Record<string, unknown>[] = [];
  await page.route('**/api/v1/auth/session', async (route: Route) => {
    await route.fulfill({
      json: {
        user: { id: 'user-1', accountId: 'account-1', email: 'admin@example.test', role: 'admin' },
      },
    });
  });
  await page.route('**/api/v1/orders/query', async (route: Route) => {
    await route.fulfill({ json: { items: [], nextCursor: null, hasMore: false } });
  });
  await page.route('**/api/v1/analytics/summary', async (route: Route) => {
    requestBodies.push(route.request().postDataJSON() as Record<string, unknown>);
    await route.fulfill({
      json: {
        summary: {
          source: 'combined',
          from: null,
          to: null,
          excludedStatuses: ['cancelled', 'failed', 'trash'],
          metricsVersion: 1,
          definitions,
          freshness: { lastRebuiltAt: '2026-08-30T10:00:00.000Z' },
          costCoverage: { coveredLines: 8, totalLines: 10, percentage: 80 },
          currencies: empty ? [] : [{ currency: 'EGP', orderCount: 4, lineCount: 8, totals }],
        },
      },
    });
  });
  await page.route('**/api/v1/analytics/timeseries', async (route: Route) => {
    requestBodies.push(route.request().postDataJSON() as Record<string, unknown>);
    await route.fulfill({
      json: {
        timeseries: {
          source: 'combined',
          items: empty
            ? []
            : [
                {
                  date: '2026-08-29',
                  currency: 'EGP',
                  source: 'woo',
                  orderCount: 2,
                  lineCount: 4,
                  totals,
                },
                {
                  date: '2026-08-30',
                  currency: 'EGP',
                  source: 'manual',
                  orderCount: 2,
                  lineCount: 4,
                  totals,
                },
              ],
        },
      },
    });
  });
  await page.route('**/api/v1/analytics/breakdown', async (route: Route) => {
    const request = route.request().postDataJSON() as Record<string, unknown>;
    requestBodies.push(request);
    await route.fulfill({
      json: {
        breakdown: {
          dimension: request.dimension ?? 'source',
          source: 'combined',
          items: empty
            ? []
            : request.dimension === 'governorate'
              ? [{ key: 'EGC', currency: 'EGP', orderCount: 4, lineCount: 8, totals }]
              : [
                  { key: 'manual', currency: 'EGP', orderCount: 2, lineCount: 4, totals },
                  { key: 'woo', currency: 'EGP', orderCount: 2, lineCount: 4, totals },
                ],
        },
      },
    });
  });
  return requestBodies;
}

async function openAnalytics(page: Page) {
  await page.goto('/');
  await page.getByRole('button', { name: 'English' }).click();
  await page.getByRole('button', { name: 'Analytics' }).click();
  await expect(page.getByTestId('analytics-workspace')).toBeVisible();
}

test('renders revenue, profit, sources and explainable analytics in English layout @analytics', async ({
  page,
}) => {
  const requestBodies = await mockAnalyticsApi(page);
  await openAnalytics(page);
  await expect(page.locator('html')).toHaveAttribute('dir', 'ltr');
  await expect(page.getByRole('heading', { name: 'Sales analytics dashboard' })).toBeVisible();
  await expect(page.getByTestId('analytics-revenue')).toContainText('1,600.00 EGP');
  await expect(page.getByTestId('analytics-profit')).toContainText('680.00 EGP');
  await expect(page.getByText('WooCommerce data')).toBeVisible();
  await expect(page.getByText('Formulas and exclusions')).toBeVisible();
  await expect(page.getByText('80% (8/10)')).toBeVisible();
  await expect(page.getByTestId('analytics-trend')).toBeVisible();
  await expect(page.getByTestId('analytics-breakdown')).toBeVisible();
  await expect(page.getByRole('tab', { name: 'Product' })).toBeVisible();
  await page.getByRole('tab', { name: 'Category' }).click();
  await expect(page.getByRole('tab', { name: 'Category' })).toHaveAttribute(
    'aria-selected',
    'true',
  );
  await page.getByRole('tab', { name: 'Customer' }).click();
  await expect(page.getByRole('tab', { name: 'Customer' })).toHaveAttribute(
    'aria-selected',
    'true',
  );
  await page.getByRole('tab', { name: 'Governorate' }).click();
  await expect(page.getByText('Cairo (EGC)')).toBeVisible();

  await page.getByLabel('Currency').fill('EGP');
  await page.getByRole('button', { name: 'Apply filters' }).click();
  await expect
    .poll(() => requestBodies.some((body) => body.currency === 'EGP' && body.source === 'woo'))
    .toBe(true);
});

test('isolates currency values from Arabic RTL reordering @analytics', async ({ page }) => {
  await mockAnalyticsApi(page);
  await page.goto('/');
  await page.getByRole('button', { name: 'التحليلات' }).click();
  await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
  const revenue = page.getByTestId('analytics-revenue').locator('[dir="ltr"]');
  const profit = page.getByTestId('analytics-profit').locator('[dir="ltr"]');
  await expect(revenue).toHaveText('1,600.00 EGP');
  await expect(profit).toHaveText('680.00 EGP');
});

test('manual analytics stays isolated, uses manual statuses and survives refresh and filter resets @analytics', async ({
  page,
}) => {
  const bodies = await mockAnalyticsApi(page);
  await page.goto('/analytics?source=manual');
  await page.getByRole('button', { name: 'English', exact: true }).click();
  await expect(page.getByRole('tab', { name: 'Manual orders', exact: true })).toHaveAttribute(
    'aria-selected',
    'true',
  );
  await expect(
    page.getByText(
      'Metrics and breakdowns below only include local manual orders. WooCommerce orders are excluded.',
    ),
  ).toBeVisible();
  await expect.poll(() => bodies.length).toBeGreaterThanOrEqual(3);
  expect(bodies.every((body) => body.source === 'manual')).toBe(true);
  await page.getByLabel('Order status', { exact: true }).click();
  await page.getByRole('option', { name: 'Confirmed', exact: true }).click();
  await page.getByRole('button', { name: 'Apply filters' }).click();
  await expect
    .poll(() => bodies.some((body) => body.source === 'manual' && body.status === 'confirmed'))
    .toBe(true);
  await page.getByRole('button', { name: 'Reset', exact: true }).click();
  await expect(page.getByRole('tab', { name: 'Manual orders', exact: true })).toHaveAttribute(
    'aria-selected',
    'true',
  );
  await page.reload();
  await expect(page.getByRole('tab', { name: 'Manual orders', exact: true })).toHaveAttribute(
    'aria-selected',
    'true',
  );
  await page.getByRole('tab', { name: 'WooCommerce', exact: true }).click();
  await expect(page).toHaveURL(/source=woo/u);
  await expect.poll(() => bodies.at(-1)?.source).toBe('woo');
});

test('book sales search spans all products and uses exact IDs, active filters and the selected source @analytics', async ({
  page,
}) => {
  const dashboard = await mockAnalyticsApi(page);
  const requests: Record<string, unknown>[] = [];
  await page.route('**/api/v1/analytics/breakdown', async (route) => {
    const body = route.request().postDataJSON() as Record<string, unknown>;
    requests.push(body);
    const book = {
      key: '15',
      label: 'Biology',
      sku: 'BIO-555',
      orderCount: 3,
      lineCount: 5,
      currency: 'EGP',
      totals,
    };
    const items = body.dailyProductKey
      ? [{ ...book, date: '2026-08-29' }]
      : [
          ...Array.from({ length: 105 }, (_, i) => ({
            ...book,
            key: 'other' + i,
            sku: 'X' + i,
            label: 'Biology',
            lineCount: 9,
          })),
          book,
        ];
    await route.fulfill({ json: { breakdown: { items } } });
  });
  await openAnalytics(page);
  await page.getByLabel('From date').fill('2026-08-01');
  await page.getByRole('button', { name: 'Apply filters' }).click();
  await expect.poll(() => requests.at(-1)?.from).toBe('2026-08-01');
  const search = page.getByRole('combobox', { name: /Search by book title/ });
  await search.fill('BIO-555');
  await page.getByRole('option', { name: /BIO-555/ }).click();
  await expect(page.getByTestId('book-sales-totals')).toContainText('1,450.00 EGP');
  await expect(page.getByTestId('book-sales-trend')).toContainText('2026-08-29');
  expect(requests.at(-1)).toMatchObject({
    dailyProductKey: '15',
    currency: 'EGP',
    source: 'woo',
    from: '2026-08-01',
  });
  const before = dashboard.length;
  await page.getByRole('tab', { name: 'Category', exact: true }).click();
  await expect.poll(() => requests.at(-1)?.dimension).toBe('category');
  expect(dashboard.length).toBe(before);
  await page.getByRole('tab', { name: 'Manual orders', exact: true }).click();
  await expect(page.getByTestId('book-sales-totals')).toHaveCount(0);
  await search.fill('Biology');
  await page.getByRole('option', { name: /BIO-555/ }).click();
  await expect(page.getByTestId('book-sales-trend')).toBeVisible();
  expect(requests.at(-1)).toMatchObject({ dailyProductKey: '15', source: 'manual' });
  await page.setViewportSize({ width: 375, height: 740 });
  const card = page.getByTestId('book-sales');
  expect(await card.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true);
});

test('shows an explicit empty state when filters have no facts @analytics', async ({ page }) => {
  await mockAnalyticsApi(page, true);
  await openAnalytics(page);
  await expect(page.getByTestId('analytics-empty')).toBeVisible();
  await expect(page.getByText('No analytics facts match these filters')).toBeVisible();
});

test('mobile breakdown scrolls inside its card without widening Arabic or English pages @analytics', async ({
  page,
}, testInfo) => {
  await mockAnalyticsApi(page);
  await page.route('**/api/v1/analytics/breakdown', (route) =>
    route.fulfill({
      json: {
        breakdown: {
          dimension: 'product',
          items: [
            {
              key: 'long-product',
              label:
                'اسم منتج طويل لاختبار التمرير الأفقي على الهاتف — Product with a long descriptive name',
              currency: 'EGP',
              orderCount: 4,
              lineCount: 8,
              totals,
            },
          ],
        },
      },
    }),
  );
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/analytics');
  const scroll = page.getByTestId('analytics-breakdown-scroll');
  await expect(scroll.getByText('اسم منتج طويل', { exact: false })).toBeVisible();
  for (const locale of ['ar', 'en'] as const) {
    if (locale === 'en') {
      await page.getByRole('button', { name: 'فتح القائمة' }).click();
      await page.getByRole('button', { name: 'English', exact: true }).click();
    }
    await expect(page.locator('html')).toHaveAttribute('dir', locale === 'ar' ? 'rtl' : 'ltr');
    const widths = await scroll.evaluate((element) => ({
      client: element.clientWidth,
      content: element.scrollWidth,
    }));
    expect(widths.content).toBeGreaterThan(widths.client);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
      390,
    );
    await scroll.evaluate((element) => {
      element.scrollLeft = getComputedStyle(element).direction === 'rtl' ? -200 : 200;
    });
    expect(await scroll.evaluate((element) => Math.abs(element.scrollLeft))).toBeGreaterThan(0);
    await scroll.scrollIntoViewIfNeeded();
    await page.screenshot({
      path: testInfo.outputPath(`breakdown-mobile-${locale}.png`),
      animations: 'disabled',
    });
  }
});

test('analytics workspace has no automated accessibility violations @a11y @analytics', async ({
  page,
}) => {
  await mockAnalyticsApi(page);
  await openAnalytics(page);
  const results = await new AxeBuilder({ page }).analyze();
  expect(results.violations).toEqual([]);
});

test('keeps a deterministic analytics dashboard visual baseline @visual @dashboard', async ({
  page,
}) => {
  await mockAnalyticsApi(page);
  await openAnalytics(page);
  await expect(page.getByTestId('analytics-breakdown')).toBeVisible();
  await expect(page).toHaveScreenshot('analytics-dashboard.png', {
    animations: 'disabled',
    fullPage: true,
  });
});
