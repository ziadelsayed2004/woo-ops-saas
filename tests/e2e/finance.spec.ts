import { expect, test, type Page } from '@playwright/test';

const owner = { id: 'owner', accountId: 'shop', email: 'owner@example.test', role: 'owner' };
const date = '2026-12-01';
const accounts = [
  { id: 'cash', name: 'Main cash', kind: 'cash', currency: 'EGP', balance: '2000' },
  { id: 'pending', name: 'Paymob clearing', kind: 'wallet', currency: 'EGP', balance: '500' },
  { id: 'bank', name: 'Bank', kind: 'bank', currency: 'EGP', balance: '0' },
];
const routes = [
  {
    currency: 'EGP',
    companyAccountId: 'cash',
    paymobPendingAccountId: 'pending',
    paymobBankAccountId: 'bank',
  },
];
const summary = {
  currency: 'EGP',
  balanceMinor: '2500',
  availableBalanceMinor: '2000',
  pendingPaymobMinor: '500',
  periodMovementMinor: '2000',
  cashInMinor: '2000',
  cashOutMinor: '0',
  incomeMinor: '0',
  expensesMinor: '0',
  wooSalesMinor: '500',
  manualSalesMinor: '2000',
  wooNetSalesMinor: '500',
  manualNetSalesMinor: '2000',
  netSalesMinor: '2500',
  refundsMinor: '0',
  refundPayoutsMinor: '0',
  feesMinor: '0',
  payrollMinor: '0',
  settledMinor: '0',
  settledGrossMinor: '0',
  ownerContributionsMinor: '0',
  ownerWithdrawalsMinor: '0',
  adjustmentMinor: '0',
  operatingResultMinor: '2500',
};
const manual = {
  id: 'manual-order',
  source: 'manual',
  orderNumber: 'MAN-999',
  currency: 'EGP',
  date,
  status: 'awaiting-payment-proof',
  paymentMethod: 'cash',
  paymentRoute: 'company',
  ledgerId: 'cash',
  grossMinor: '2000',
  bookedMinor: '2000',
  refundMinor: '0',
  refundOutstandingMinor: '0',
  pendingMinor: '0',
  opening: false,
  reviewReasons: [],
};

async function mockFinance(page: Page, initialAccess: boolean) {
  const seen = {
    setup: 0,
    draft: null as Record<string, unknown> | null,
    report: null as Record<string, unknown> | null,
    salesQueries: [] as URLSearchParams[],
  };
  let unlocked = initialAccess;
  await page.route('**/api/v1/**', async (route) => {
    const url = new URL(route.request().url());
    const path = url.pathname.split('/api/v1/')[1]!;
    const write = route.request().method() === 'POST';
    if (path === 'auth/session') return route.fulfill({ json: { user: owner } });
    if (path === 'finance/status')
      return route.fulfill({ json: { unlocked, configured: true, idleMs: 900000 } });
    if (path === 'finance/unlock') {
      if (route.request().postDataJSON().pin !== '573921') {
        return route.fulfill({ status: 400, json: { error: { code: 'FINANCE_PIN_INVALID' } } });
      }
      unlocked = true;
      return route.fulfill({ json: { unlocked } });
    }
    if (path === 'finance/lock') {
      unlocked = false;
      return route.fulfill({ status: 204 });
    }
    if (path.startsWith('finance/') && !unlocked) {
      return route.fulfill({ status: 403, json: { error: { code: 'FINANCE_LOCKED' } } });
    }
    if (path === 'finance/v2/setup') {
      seen.setup++;
      return route.fulfill({
        json: {
          accounts,
          categories: [{ id: 'service', name: 'Services', kind: 'income', active: true }],
          employees: [],
          routing: {
            state: 'active',
            cutoff: date,
            processed: 1,
            total: 1,
            deferredOrders: 0,
            routes,
          },
        },
      });
    }
    if (path === 'finance/v2/overview') return route.fulfill({ json: [summary] });
    if (path === 'finance/v2/overview/breakdown') return route.fulfill({ json: [] });
    if (path === 'finance/v2/entries/preview') {
      return route.fulfill({
        json: {
          negativeBalance: false,
          balances: [
            { ledgerId: 'cash', beforeMinor: '2000', changeMinor: '12550', afterMinor: '14550' },
          ],
        },
      });
    }
    if (path === 'finance/v2/entries') {
      if (write) {
        seen.draft = route.request().postDataJSON() as Record<string, unknown>;
        return route.fulfill({ status: 201, json: { id: 'draft' } });
      }
      const rows = seen.draft
        ? [
            {
              ...seen.draft,
              id: 'draft',
              status: 'draft',
              currency: 'EGP',
              categoryName: 'Services',
              legs: [],
              hasAttachment: false,
            },
          ]
        : [];
      return route.fulfill({ json: { rows, nextCursor: null } });
    }
    if (path === 'finance/v2/sales') {
      seen.salesQueries.push(url.searchParams);
      return route.fulfill({
        json: {
          items: url.searchParams.get('pendingOnly') === 'true' ? [] : [manual],
          nextCursor: null,
        },
      });
    }
    if (path === 'finance/v2/refunds')
      return route.fulfill({ json: { items: [], nextCursor: null } });
    if (path === 'finance/v2/reports') {
      seen.report = route.request().postDataJSON() as Record<string, unknown>;
      return route.fulfill({ status: 202, json: { id: 'sales-export', status: 'queued' } });
    }
    if (path === 'finance/v2/reports/sales-export') {
      return route.fulfill({
        json: {
          id: 'sales-export',
          status: 'completed',
          progress: 100,
          filename: 'finance-sales.xlsx',
        },
      });
    }
    if (path === 'finance/v2/reports/sales-export.xlsx') {
      return route.fulfill({
        body: 'workbook',
        headers: { 'content-disposition': 'attachment; filename=finance-sales.xlsx' },
        contentType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      });
    }
    if (path === 'finance/setup') return route.fulfill({ json: { accounts, employees: [] } });
    if (path === 'finance/summary' || path === 'finance/categories')
      return route.fulfill({ json: [] });
    return route.fulfill({ json: { rows: [], items: [], nextCursor: null } });
  });
  return seen;
}

test('owner reviews a movement, saves the draft on mobile, and locks finance', async ({ page }) => {
  const seen = await mockFinance(page, false);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/finance');
  await expect(page.getByRole('heading', { name: 'المالية' })).toBeVisible();
  await page.getByRole('button', { name: 'English', exact: true }).click();
  expect(seen.setup).toBe(0);
  const pin = page.getByLabel('Finance PIN');
  await pin.fill('000000');
  await page.getByRole('button', { name: 'Unlock', exact: true }).click();
  await expect(page.getByText('Incorrect finance PIN.')).toBeVisible();
  await pin.fill('573921');
  await page.getByRole('button', { name: 'Unlock', exact: true }).click();
  await page.getByRole('tab', { name: 'Cash movements' }).click();
  await page.getByRole('button', { name: 'New movement' }).click();
  const editor = page.getByRole('dialog');
  await editor.getByRole('combobox', { name: 'Type' }).click();
  await page.getByRole('option', { name: 'Other income', exact: true }).click();
  await editor.getByRole('combobox', { name: 'Account', exact: true }).click();
  await page.getByRole('option', { name: 'Main cash · EGP' }).click();
  await editor.getByRole('textbox', { name: 'Amount', exact: true }).fill('125.50');
  await editor.getByRole('combobox', { name: 'Category or item', exact: true }).click();
  await page.getByRole('option', { name: 'Services' }).click();
  await editor.getByRole('textbox', { name: 'Reference', exact: true }).fill('REF1');
  await editor.getByRole('button', { name: 'Review movement' }).click();
  await expect(editor.getByText('Balance impact', { exact: true })).toBeVisible();
  await editor.getByRole('button', { name: 'Save draft' }).click();
  await expect(page.getByRole('cell', { name: 'REF1' })).toBeVisible();
  expect(seen.draft).toMatchObject({
    ledgerId: 'cash',
    kind: 'income',
    amountMinor: '12550',
    categoryId: 'service',
  });
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await page.getByRole('button', { name: 'Lock finance' }).click();
  await expect(pin).toBeVisible();
  await expect(page.getByText('REF1')).toHaveCount(0);
});

test('sales drill-down exports the same filters and opens settlements directly', async ({
  page,
}) => {
  const seen = await mockFinance(page, true);
  await page.goto('/finance');
  await page.getByRole('button', { name: 'English', exact: true }).click();
  await page.getByRole('button', { name: 'Net manual sales', exact: true }).click();
  await expect(page.getByRole('button', { name: 'MAN-999' })).toBeVisible();
  expect(seen.salesQueries.at(-1)?.get('source')).toBe('manual');
  await page.getByRole('button', { name: 'Prepare Excel report' }).click();
  const download = page.waitForEvent('download');
  await page.getByRole('link', { name: 'Download Excel', exact: true }).click();
  expect((await download).suggestedFilename()).toBe('finance-sales.xlsx');
  expect(seen.report).toMatchObject({
    resource: 'sales',
    filter: { source: 'manual' },
    locale: 'en',
  });
  await page.getByRole('dialog').getByRole('button', { name: 'Close', exact: true }).click();
  await page.getByRole('tab', { name: 'Settlements & refunds' }).click();
  await page.getByRole('button', { name: 'New settlement', exact: true }).click();
  await expect(page.getByRole('dialog')).toBeVisible();
  await page
    .getByRole('dialog')
    .getByRole('button', { name: 'Close', exact: true })
    .first()
    .click();
  await page.getByRole('button', { name: 'Previous finance records' }).click();
  await expect(
    page.getByText('These are the records saved before the new ledger was started.', {
      exact: false,
    }),
  ).toBeVisible();
  await expect(page.getByRole('button', { name: 'New movement' })).toHaveCount(0);
});
