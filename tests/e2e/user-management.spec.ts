import { expect, test } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';

const owner = {
  id: 'owner',
  accountId: 'account',
  email: 'owner@example.test',
  role: 'owner',
  permissions: null,
};

test('Super Admin creates an admin, edits module access and revokes access in Arabic and English', async ({
  page,
}, testInfo) => {
  const members = [
    {
      userId: owner.id,
      email: owner.email,
      role: 'owner',
      status: 'active',
      displayName: '',
      permissions: null as string[] | null,
    },
  ];
  let created: Record<string, unknown> | null = null;
  let updated: Record<string, unknown> | null = null;
  await page.route('**/api/v1/**', (route) => route.fulfill({ json: { items: [] } }));
  await page.route('**/api/v1/auth/session', (route) => route.fulfill({ json: { user: owner } }));
  await page.route('**/api/v1/members', (route) => {
    if (route.request().method() === 'POST') {
      created = route.request().postDataJSON() as Record<string, unknown>;
      members.push({
        userId: 'lura',
        email: String(created.email),
        displayName: String(created.displayName),
        role: 'admin',
        status: 'active',
        permissions: created.permissions as string[],
      });
      return route.fulfill({ status: 201, json: { member: members[1] } });
    }
    return route.fulfill({ json: { items: members } });
  });
  await page.route('**/api/v1/members/lura/access', (route) => {
    updated = route.request().postDataJSON() as Record<string, unknown>;
    Object.assign(members[1]!, updated);
    return route.fulfill({ json: { member: members[1] } });
  });
  await page.route('**/api/v1/members/lura', (route) => {
    members[1]!.status = 'revoked';
    return route.fulfill({ status: 204 });
  });
  await page.goto('/users');
  await page.getByRole('button', { name: 'English', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Users & permissions' })).toBeVisible();
  const ownerRow = page.getByRole('row').filter({ hasText: owner.email });
  await expect(ownerRow.getByText('Super Admin', { exact: true })).toBeVisible();
  await expect(ownerRow.getByRole('button')).toHaveCount(0);
  await page.getByRole('textbox', { name: 'Name', exact: true }).fill('Lura');
  await page.getByRole('textbox', { name: 'Email', exact: true }).fill('lura@example.test');
  await page.getByRole('button', { name: 'Generate password', exact: true }).click();
  const password = page.locator('input[autocomplete="new-password"]');
  await expect(password).toHaveValue(/.{24}/u);
  const exports = page.getByRole('group', { name: 'Excel exports', exact: true });
  await exports.getByRole('checkbox', { name: 'Create & change' }).check();
  await expect(exports.getByRole('checkbox', { name: 'View', exact: true })).toBeChecked();
  await exports.getByRole('checkbox', { name: 'View', exact: true }).uncheck();
  await expect(exports.getByRole('checkbox', { name: 'Create & change' })).not.toBeChecked();
  await exports.getByRole('checkbox', { name: 'Create & change' }).check();
  await page.getByRole('button', { name: 'Create admin', exact: true }).click();
  const lura = page.getByRole('row').filter({ hasText: 'lura@example.test' });
  await expect(lura).toBeVisible();
  expect(created).toMatchObject({
    displayName: 'Lura',
    email: 'lura@example.test',
    permissions: expect.arrayContaining([
      'orders:read',
      'catalog:read',
      'exports:read',
      'exports:write',
    ]),
  });
  expect(created).not.toHaveProperty('role');
  await expect(password).toHaveValue('');
  await lura.getByRole('button', { name: 'Edit permissions' }).click();
  await page
    .getByRole('group', { name: 'Excel exports' })
    .getByRole('checkbox', { name: 'View', exact: true })
    .uncheck();
  await page.getByRole('button', { name: 'Save changes', exact: true }).click();
  await expect(page.getByText('Admin account saved. Permissions apply immediately.')).toBeVisible();
  expect(updated).toMatchObject({
    displayName: 'Lura',
    permissions: ['orders:read', 'catalog:read'],
  });
  await lura.getByRole('button', { name: 'Revoke access' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Cancel' }).click();
  await expect(lura.getByText('Active', { exact: true })).toBeVisible();
  await lura.getByRole('button', { name: 'Revoke access' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Revoke access' }).click();
  await expect(lura.getByText('Revoked', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'العربية', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'المستخدمون والصلاحيات' })).toBeVisible();
  await page.getByRole('main').evaluate((main) => main.scrollTo(0, 0));
  const accessibility = await new AxeBuilder({ page })
    .include('[data-testid="user-management"]')
    .analyze();
  expect(accessibility.violations).toEqual([]);
  await page.screenshot({ path: testInfo.outputPath('users-ar-desktop.png'), fullPage: true });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/users');
  await expect(page.getByRole('heading', { name: 'المستخدمون والصلاحيات' })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await page.screenshot({ path: testInfo.outputPath('users-ar-mobile.png'), fullPage: true });
});

test('managed admins only see allowed navigation and cannot open the users screen', async ({
  page,
}) => {
  await page.route('**/api/v1/**', (route) =>
    route.fulfill({ json: { items: [], hasMore: false, nextCursor: null } }),
  );
  await page.route('**/api/v1/auth/session', (route) =>
    route.fulfill({
      json: {
        user: {
          ...owner,
          id: 'lura',
          role: 'admin',
          permissions: ['catalog:read', 'operations:read'],
        },
      },
    }),
  );
  await page.goto('/users');
  await page.getByRole('button', { name: 'English', exact: true }).click();
  await expect(page.getByText('You do not have access to this section.')).toBeVisible();
  await expect(page.getByTestId('navigation-users')).toHaveCount(0);
  await expect(page.getByTestId('navigation-woo-plus')).toHaveCount(0);
  await expect(page.getByTestId('navigation-finance')).toHaveCount(0);
  await expect(page.locator('[data-testid="navigation-operations"]:visible')).toHaveCount(1);
  await expect(page.getByTestId('navigation-orders')).toHaveCount(0);
  await expect(
    page.getByRole('button', { name: 'Create manual order', exact: true }),
  ).toBeDisabled();
  await page.locator('[data-testid="navigation-catalog"]:visible').click();
  await expect(page.getByTestId('catalog-workspace')).toBeVisible();
});

for (const module of ['exports', 'documents'] as const) {
  test(`read-only ${module} access opens its history without enabling creation or loading forbidden modules`, async ({
    page,
  }) => {
    let profileCalls = 0;
    let documentCalls = 0;
    await page.route('**/api/v1/**', (route) =>
      route.fulfill({ json: { items: [], hasMore: false, nextCursor: null } }),
    );
    await page.route('**/api/v1/auth/session', (route) =>
      route.fulfill({
        json: { user: { ...owner, id: 'lura', role: 'admin', permissions: [`${module}:read`] } },
      }),
    );
    await page.route('**/api/v1/export-profiles', (route) => {
      profileCalls += 1;
      return route.fulfill({ status: 403 });
    });
    await page.route('**/api/v1/document-jobs?*', (route) => {
      documentCalls += 1;
      return route.fulfill({ json: { items: [] } });
    });
    await page.goto('/exports');
    await page.getByRole('button', { name: 'English', exact: true }).click();
    await expect(page.getByTestId('exports-workspace')).toBeVisible();
    await expect(
      page.getByRole('tab', {
        name: module === 'exports' ? 'Excel' : 'Invoices & print',
        exact: true,
      }),
    ).toHaveAttribute('aria-selected', 'true');
    await expect(
      page.getByRole('tab', {
        name: module === 'exports' ? 'Invoices & print' : 'Excel',
        exact: true,
      }),
    ).toBeDisabled();
    if (module === 'exports') {
      await expect(page.getByRole('button', { name: 'Export Excel', exact: true })).toBeDisabled();
      await expect(page.getByRole('button', { name: 'Previous files', exact: true })).toBeEnabled();
    }
    expect(profileCalls).toBe(0);
    if (module === 'documents') expect(documentCalls).toBeGreaterThan(0);
    else expect(documentCalls).toBe(0);
  });
}
