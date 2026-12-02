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
  await pin.fill('000000');
  await page.getByRole('button', { name: 'Unlock' }).click();
  await expect(page.getByText('Incorrect finance PIN.')).toBeVisible();
  await pin.fill('573921');
  await page.getByRole('button', { name: 'Unlock' }).click();
  await expect(page.getByText('Main cash')).toBeVisible();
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
