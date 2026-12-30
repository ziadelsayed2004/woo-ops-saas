import { expect, test } from '@playwright/test';

test('owner unlocks Finance, records a draft movement, and can lock it again', async ({ page }) => {
  let unlocked = false;
  let requests = 0;
  let draft: Record<string, unknown> | null = null;
  await page.route('**/api/v1/auth/session', (route) =>
    route.fulfill({
      json: {
        user: { id: 'owner', accountId: 'shop', email: 'owner@example.test', role: 'owner' },
      },
    }),
  );
  await page.route('**/api/v1/**', async (route) => {
    const path = new URL(route.request().url()).pathname.split('/').at(-1);
    switch (path) {
      case 'session':
        return route.fallback();
      case 'status':
        return route.fulfill({ json: { unlocked, configured: true, idleMs: 900000 } });
      case 'unlock':
        if (route.request().postDataJSON().pin !== '573921')
          return route.fulfill({ status: 400, json: { error: { code: 'FINANCE_PIN_INVALID' } } });
        unlocked = true;
        return route.fulfill({ json: { unlocked } });
      case 'lock':
        unlocked = false;
        return route.fulfill({ status: 204 });
      case 'setup':
        requests++;
        return route.fulfill({
          json: {
            accounts: [
              { id: 'cash', name: 'Main cash', kind: 'cash', currency: 'EGP', balance: '0' },
            ],
            employees: [],
          },
        });
      case 'balances':
        return route.fulfill({ json: { balances: [] } });
      case 'summary':
      case 'categories':
        return route.fulfill({ json: [] });
      case 'entries':
        if (route.request().method() === 'POST') {
          draft = route.request().postDataJSON() as Record<string, unknown>;
          return route.fulfill({ status: 201, json: { id: 'draft' } });
        }
        return route.fulfill({
          json: {
            rows: draft
              ? [
                  {
                    id: 'draft',
                    accountId: 'cash',
                    kind: 'income',
                    status: 'draft',
                    date: '2026-12-01',
                    category: 'Service',
                    currency: 'EGP',
                    amount: '12550',
                    fee: '0',
                    reference: 'REF1',
                    notes: '',
                    lines: [],
                    allocations: [],
                  },
                ]
              : [],
            nextCursor: null,
          },
        });
      default:
        return route.fulfill({ json: { items: [] } });
    }
  });
  await page.goto('/finance');
  await expect(page.getByRole('heading', { name: 'المالية' })).toBeVisible();
  await page.getByRole('button', { name: 'English', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Finance', exact: true })).toBeVisible();
  expect(requests).toBe(0);
  const pin = page.getByLabel('Finance PIN');
  const cells = page.locator('.finance-pin__cell');
  await expect(cells).toHaveCount(6);
  await pin.pressSequentially('123');
  await expect(cells.filter({ has: page.locator('.finance-pin__dot') })).toHaveCount(3);
  await expect(cells.first().locator('.finance-pin__dot')).toHaveCSS(
    'animation-name',
    'finance-pin-fill',
  );
  await expect(page.getByRole('button', { name: 'Unlock' })).toBeDisabled();
  await pin.fill('000000');
  await page.getByRole('button', { name: 'Unlock' }).click();
  await expect(page.getByText('Incorrect finance PIN.')).toBeVisible();
  await expect(pin).toHaveAttribute('aria-invalid', 'true');
  await pin.fill('٥٧٣ ٩٢١');
  await expect(pin).toHaveValue('573921');
  await expect(pin).toHaveAttribute('aria-invalid', 'false');
  await page.getByRole('button', { name: 'Unlock' }).click();
  const accounts = page.getByTestId('finance-account-balances');
  await expect(accounts.getByRole('button', { name: 'Main cash', exact: true })).toBeVisible();
  await page.getByRole('tab', { name: 'Movements' }).click();
  await page.getByRole('button', { name: 'Add movement' }).click();
  const editor = page.getByRole('dialog');
  await editor.getByRole('combobox', { name: 'Account' }).click();
  await page.getByRole('option', { name: 'Main cash (EGP)' }).click();
  await editor.getByRole('textbox', { name: 'Amount' }).fill('125.50');
  await editor.getByRole('textbox', { name: 'Category or item' }).fill('Service');
  await editor.getByRole('textbox', { name: 'Reference' }).fill('REF1');
  await editor.getByRole('button', { name: 'Save draft' }).click();
  await expect(page.getByRole('cell', { name: 'REF1' })).toBeVisible();
  expect(draft).toMatchObject({
    ledgerId: 'cash',
    kind: 'income',
    amount: '12550',
    category: 'Service',
  });
  await page.getByRole('button', { name: 'Details' }).click();
  await expect(page.getByRole('button', { name: 'Post movement' })).toBeVisible();
  await page.getByRole('button', { name: 'Close', exact: true }).click();
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.getByRole('cell', { name: 'REF1' })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await page.getByRole('button', { name: 'Lock finance' }).click();
  await expect(pin).toBeVisible();
  await expect(page.getByText('REF1')).toHaveCount(0);
});

test('finance overview traces category totals and filters order reports in both languages', async ({
  page,
}) => {
  const reports: URLSearchParams[] = [];
  const orderQueries: URLSearchParams[] = [];
  const excelQueries: URLSearchParams[] = [];
  const day = '2026-12-01';
  const wooOrder = {
    id: 'order-1',
    orderNumber: 'A001',
    source: 'woo',
    status: 'completed',
    date: day,
    currency: 'EGP',
    total: '3000',
    refund: '500',
    shipping: '0',
    tax: '0',
    discount: '0',
    collected: '1500',
    outstanding: '1000',
    collectionState: 'partial',
  };
  const confirmedOrder = {
    ...wooOrder,
    id: 'manual-confirmed',
    orderNumber: 'MAN-CONFIRMED',
    source: 'manual',
    status: 'confirmed',
    refund: '0',
  };
  const cancelledOrder = {
    ...confirmedOrder,
    id: 'manual-cancelled',
    orderNumber: 'MAN-CANCELLED',
    status: 'cancelled',
    collected: '0',
    outstanding: null,
    collectionState: 'ineligible',
  };
  const original = {
    id: 'expense-1',
    date: '2026-11-25',
    accountId: 'cash',
    currency: 'EGP',
    kind: 'expense',
    category: 'Shared category',
    reference: 'REF-EXPENSE',
    amount: '725',
    fee: '0',
    status: 'reversed',
    reversedAt: day + 'T10:00:00Z',
    reversalReason: 'Duplicate charge',
    lines: [],
    allocations: [],
  };
  await page.route('**/api/v1/**', async (route) => {
    const url = new URL(route.request().url());
    switch (url.pathname.split('/').at(-1)) {
      case 'session':
        return route.fulfill({
          json: {
            user: { id: 'owner', accountId: 'shop', email: 'owner@example.test', role: 'owner' },
          },
        });
      case 'status':
        return route.fulfill({ json: { unlocked: true, configured: true, idleMs: 900000 } });
      case 'setup':
        return route.fulfill({
          json: {
            accounts: [
              { id: 'cash', name: 'Main cash', kind: 'cash', currency: 'EGP', balance: '2000' },
              { id: 'bank', name: 'Other ledger', kind: 'bank', currency: 'USD', balance: '500' },
            ],
            employees: [],
          },
        });
      case 'balances':
        return route.fulfill({
          json: {
            balances: [
              {
                currency: 'EGP',
                wooSales: '2500',
                manualSales: '3000',
                spent: '725',
                balance: '4775',
                gatewayCollected: '0',
                gatewayRecorded: '0',
              },
            ],
          },
        });
      case 'summary':
        return route.fulfill({
          json: [
            {
              currency: 'EGP',
              balance: '2000',
              income: '2500',
              expenses: '-725',
              wooSales: '2500',
              manualSales: '3000',
              refunds: '500',
              outstanding: '1000',
              collected: '1500',
              fees: '0',
              variance: '0',
              payroll: '0',
            },
          ],
        });
      case 'categories':
        return route.fulfill({
          json: [
            { category: original.category, currency: 'EGP', kind: 'income', amount: '2500' },
            { category: original.category, currency: 'EGP', kind: 'expense', amount: '-725' },
          ],
        });
      case 'contributions':
        reports.push(url.searchParams);
        return route.fulfill({
          json: {
            rows: [
              {
                ...original,
                id: 'expense-1-reversal',
                entryId: original.id,
                date: day,
                amount: '-725',
                reversal: true,
              },
            ],
            nextCursor: null,
          },
        });
      case original.id:
        return route.fulfill({ json: original });
      case 'orders': {
        orderQueries.push(url.searchParams);
        const metric = url.searchParams.get('orderMetric');
        const source = url.searchParams.get('source');
        const rows = [wooOrder, confirmedOrder, cancelledOrder]
          .filter((order) => !source || order.source === source)
          .filter((order) => {
            if (!metric) return true;
            if (order.outstanding === null) return false;
            if (metric === 'refunds') return order.refund !== '0';
            return metric === 'sales' || BigInt(order.outstanding) > 0n;
          });
        return route.fulfill({ json: { rows, nextCursor: null } });
      }
      case 'orders.xlsx':
        excelQueries.push(url.searchParams);
        return route.fulfill({
          body: 'workbook',
          contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        });
      default:
        return route.fulfill({ json: { items: [] } });
    }
  });
  await page.goto('/finance');
  await expect(
    page.getByRole('button', { name: 'المصروفات التشغيلية', exact: true }),
  ).toBeVisible();
  await page.getByRole('button', { name: 'English', exact: true }).click();
  const balance = page.getByTestId('finance-operating-balance-EGP');
  await expect(balance).toContainText('47.75');
  await expect(page.getByRole('button', { name: 'Other ledger', exact: true })).toBeVisible();
  await page.getByLabel('From', { exact: true }).fill(day);
  await page.getByLabel('To', { exact: true }).fill(day);
  await page.getByRole('combobox', { name: 'Account' }).click();
  await page.getByRole('option', { name: 'Main cash' }).click();
  await page.getByRole('button', { name: 'Apply', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Other ledger', exact: true })).toHaveCount(0);
  await expect(balance).toContainText('47.75');

  await page.getByTestId('finance-category-breakdown').locator('summary').click();
  const expenseCategory = page.getByRole('row').filter({
    has: page.getByRole('cell', { name: 'Expense', exact: true }),
  });
  await expenseCategory.getByRole('button', { name: original.category }).click();
  const report = page.getByRole('dialog', { name: 'Contributing movements · Operating expenses' });
  const reversal = report.getByRole('row').filter({ hasText: original.reference });
  await expect(reversal.getByRole('cell', { name: '-7.25 EGP' })).toBeVisible();
  await expect(reversal.getByRole('cell', { name: day })).toBeVisible();
  await expect(reversal.getByText('Reversal', { exact: true })).toBeVisible();
  expect(Object.fromEntries(reports[0]!)).toEqual({
    metric: 'expenses',
    currency: 'EGP',
    ledgerId: 'cash',
    category: original.category,
    from: day,
    to: day,
  });
  await reversal.getByRole('button', { name: 'Details' }).click();
  const details = page.getByRole('dialog', { name: 'Expense · Reversed' });
  await expect(details.getByText(original.reversalReason, { exact: false })).toBeVisible();
  await details.getByRole('button', { name: 'Close' }).click();

  await page.getByTestId('finance-detail-metrics').locator('summary').click();
  await page.getByRole('button', { name: 'Refunds', exact: true }).click();
  await expect(page.getByText('Partially collected', { exact: true })).toBeVisible();
  expect(orderQueries.at(-1)?.get('orderMetric')).toBe('refunds');
  expect(orderQueries.at(-1)?.get('ledgerId')).toBeNull();
  const downloadPromise = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Download Excel' }).click();
  expect((await downloadPromise).suggestedFilename()).toBe('finance-orders.xlsx');
  expect(Object.fromEntries(excelQueries[0]!)).toEqual(Object.fromEntries(orderQueries.at(-1)!));
  await page.getByRole('tab', { name: 'Overview' }).click();
  const manualSales = page.getByRole('button', { name: 'Net manual sales' });
  if (!(await manualSales.isVisible()))
    await page.getByTestId('finance-detail-metrics').locator('summary').click();
  await page.getByRole('button', { name: 'Net manual sales' }).click();
  await expect(page.getByText('Orders included in sales')).toBeVisible();
  await expect(page.getByRole('button', { name: confirmedOrder.orderNumber })).toBeVisible();
  expect(orderQueries.at(-1)?.get('source')).toBe('manual');
  expect(orderQueries.at(-1)?.get('orderMetric')).toBe('sales');

  await page.getByRole('tab', { name: 'Overview' }).click();
  await page.getByRole('tab', { name: 'Order sales' }).click();
  await expect.poll(() => orderQueries.at(-1)?.get('orderMetric')).toBeNull();
  const cancelled = page.getByRole('row').filter({ hasText: cancelledOrder.orderNumber });
  await expect(cancelled.getByText('Cancelled', { exact: true })).toBeVisible();
  await expect(cancelled.getByText('Not eligible for collection')).toBeVisible();
  await expect(cancelled.getByRole('cell', { name: '—', exact: true })).toBeVisible();
  await expect(cancelled.getByRole('button', { name: 'Select' })).toBeDisabled();
  await expect(page.getByText(/total after refunds.+posted finance settlements/u)).toBeVisible();
  await page.getByRole('button', { name: 'العربية', exact: true }).click();
  await expect(page.getByText('تحصيل جزئي', { exact: true })).toBeVisible();
  await expect(cancelled.getByText('غير مؤهل للتحصيل')).toBeVisible();
});

for (const viewport of [
  { width: 360, height: 780, motion: 'reduce' },
  { width: 1440, height: 900, motion: 'no-preference' },
] as const) {
  test(
    'finance preview shares the workspace and gates real actions at ' + viewport.width + 'px',
    async ({ page }) => {
      await page.setViewportSize(viewport);
      await page.emulateMedia({ reducedMotion: viewport.motion });
      await page.route('**/api/v1/auth/session', (route) =>
        route.fulfill({
          json: {
            user: { id: 'owner', accountId: 'shop', email: 'owner@example.test', role: 'owner' },
          },
        }),
      );
      const financeRequests: string[] = [];
      await page.route('**/api/v1/finance/**', (route) => {
        const request = route.request();
        const path = new URL(request.url()).pathname;
        financeRequests.push(request.method() + ' ' + path);
        return path.endsWith('/status')
          ? route.fulfill({ json: { unlocked: false, configured: true, idleMs: 900000 } })
          : route.fulfill({ status: 403 });
      });
      await page.goto('/finance');
      const plans = page.getByRole('dialog', { name: 'باقات المالية' });
      const closePlans = async () => {
        await expect(plans).toBeVisible();
        await page.keyboard.press('Escape');
        await expect(plans).toBeHidden();
      };
      const pin = page.locator('#finance-pin');
      await pin.fill('123456');
      const viewPlans = page.getByRole('button', { name: 'عرض الباقات', exact: true });
      if (process.env.PLANS_SHOTS)
        await page.screenshot({
          path: 'artifacts/T0998-finance-' + viewport.width + '.png',
          animations: 'disabled',
        });
      await viewPlans.click();
      await expect(plans.getByText('$50', { exact: true })).toBeVisible();
      await expect(plans.getByText('$400', { exact: true })).toBeVisible();
      await closePlans();
      await expect(viewPlans).toBeFocused();
      await expect(pin).toHaveValue('123456');
      expect([...new Set(financeRequests)]).toEqual(['GET /api/v1/finance/status']);
      await page.getByRole('button', { name: 'جرّب مجانًا' }).click();
      const workspace = page.getByTestId('finance-workspace');
      await expect(workspace.getByText(/تجربة مجانية بأرقام تجريبية مموّهة/)).toBeVisible();
      await expect(
        workspace.getByTestId('finance-balances').locator('.finance-amount').first(),
      ).toHaveCSS('filter', 'blur(5px)');
      for (const tab of ['الملخص', 'الحركات', 'مبيعات الطلبات', 'التسويات', 'المرتبات']) {
        await expect(workspace.getByRole('tab', { name: tab })).toBeVisible();
      }

      await workspace.getByRole('button', { name: 'تسجيل مصروف' }).click();
      await expect(plans).toBeVisible();
      await expect(page.locator('.finance-plans__backdrop')).toHaveCSS('backdrop-filter', 'none');
      await expect(plans.getByRole('heading', { name: 'المزايا في كل الباقات' })).toBeVisible();
      await expect(plans.getByRole('listitem')).toHaveCount(5);
      await expect(plans.getByRole('article')).toHaveCount(2);
      await expect(plans.getByText('مدى الحياة')).toHaveCount(0);
      for (const [plan, price] of [
        ['شهري', '$50'],
        ['سنوي', '$400'],
      ] as const) {
        const card = plans
          .getByRole('article')
          .filter({ has: page.getByRole('heading', { name: plan, exact: true }) });
        await expect(card.getByText(price, { exact: true })).toBeVisible();
        const link = card.getByRole('link');
        const destination = new URL((await link.getAttribute('href'))!);
        expect(destination.origin + destination.pathname).toBe('https://wa.me/201043355777');
        expect(destination.searchParams.get('text')).toContain('المالية');
        expect(destination.searchParams.get('text')?.match(/\$[\d,]+/g)).toEqual([price]);
        expect(destination.searchParams.get('text')).toContain(plan);
      }
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(
        viewport.width,
      );
      await closePlans();

      await workspace.getByRole('button', { name: 'تسجيل تحصيل بوابة الدفع' }).click();
      await closePlans();
      await workspace.getByRole('button', { name: 'تطبيق', exact: true }).click();
      await closePlans();
      await workspace.getByRole('tab', { name: 'الحركات' }).click();
      await expect(workspace.getByText('DEMO-EXP-04')).toBeVisible();
      await workspace.getByRole('button', { name: 'تنزيل Excel' }).click();
      await closePlans();
      await workspace.getByRole('button', { name: 'التفاصيل', exact: true }).first().click();
      await closePlans();
      await workspace.getByRole('tab', { name: 'مبيعات الطلبات' }).click();
      await workspace.getByRole('button', { name: 'DEMO-1046' }).click();
      await closePlans();
      await workspace.getByRole('tab', { name: 'التسويات' }).click();
      await expect(workspace.getByText('DEMO-SET-12')).toBeVisible();
      await workspace.getByRole('button', { name: /تسوية جديدة/ }).click();
      await closePlans();
      await workspace.getByRole('tab', { name: 'المرتبات' }).click();
      await expect(workspace.getByText('DEMO-PAY-09')).toBeVisible();
      await workspace.getByRole('button', { name: 'إضافة موظف' }).click();
      await closePlans();
      await workspace.getByRole('button', { name: 'الرجوع لإدخال الـPIN' }).click();
      await expect(page.locator('#finance-pin')).toBeVisible();

      await page.route('**/api/v1/analytics/**', (route) => route.fulfill({ status: 503 }));
      await page.goto('/overview');
      const banner = page.getByRole('region', { name: 'جرّب قسم المالية' });
      await expect(banner).toBeVisible();
      if (viewport.motion === 'no-preference') {
        const nav = page.getByTestId('navigation-finance');
        await expect(nav).toHaveCSS('animation-name', 'finance-navigation-pop');
        await nav.hover();
        await expect(nav.locator('.workspace-shell__finance-sparkles')).toHaveCSS(
          'animation-name',
          'finance-navigation-sparkle',
        );
      }
      await banner.getByRole('button', { name: 'جرّب مجانًا' }).click();
      await expect(page).toHaveURL(/\/finance\?preview=1$/);
      await expect(workspace.getByTestId('finance-tabs')).toBeVisible();
      await workspace.getByRole('button', { name: 'الرجوع لإدخال الـPIN' }).click();
      await expect(page).toHaveURL(/\/finance$/);
      await expect(page.locator('#finance-pin')).toBeVisible();
      expect([...new Set(financeRequests)]).toEqual(['GET /api/v1/finance/status']);
    },
  );
}
