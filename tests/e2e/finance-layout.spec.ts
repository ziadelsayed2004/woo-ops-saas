import { expect, test, type Locator, type Page } from '@playwright/test';
import { AxeBuilder } from '@axe-core/playwright';

const copies = {
  ar: {
    overview: 'الملخص',
    orders: 'مبيعات الطلبات',
    payroll: 'المرتبات',
    currency: 'العملة',
    source: 'المصدر',
    menu: 'فتح القائمة',
  },
  en: {
    overview: 'Overview',
    orders: 'Order sales',
    payroll: 'Payroll',
    currency: 'Currency',
    source: 'Source',
    menu: 'Open menu',
  },
};

const summary = {
  income: '25000',
  expenses: '65125',
  wooSales: '3240345',
  manualSales: '501235',
  refunds: '2249',
  outstanding: '87500123',
  collected: '250000',
  fees: '63',
  variance: '15',
  payroll: '12000',
};

async function openFinance(page: Page, locale: 'ar' | 'en', theme: 'dark' | 'light') {
  await page.addInitScript(
    ({ locale, theme }) => {
      localStorage.setItem('woo-ops-locale', locale);
      localStorage.setItem('codzhub-ops-theme', theme);
    },
    { locale, theme },
  );
  await page.route('**/api/v1/**', (route) => {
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
              {
                id: 'cash-egp',
                name: 'Main cash',
                kind: 'cash',
                currency: 'EGP',
                balance: '1741234',
              },
              { id: 'bank-egp', name: 'Main bank', kind: 'bank', currency: 'EGP', balance: '0' },
              {
                id: 'cash-usd',
                name: 'US dollars',
                kind: 'cash',
                currency: 'USD',
                balance: '-14075',
              },
            ],
            employees: [],
          },
        });
      case 'summary':
        return route.fulfill({
          json: [
            { ...summary, currency: 'EGP', balance: '1741234' },
            { ...summary, currency: 'USD', balance: '-14075' },
          ],
        });
      case 'categories':
        return route.fulfill({
          json: [{ category: 'Utilities', currency: 'EGP', kind: 'expense', amount: '6500' }],
        });
      case 'orders':
        return route.fulfill({
          json: {
            rows: [
              {
                id: 'order-1',
                orderNumber: 'MAN-001',
                source: 'manual',
                status: 'confirmed',
                date: '2026-12-01',
                currency: 'EGP',
                total: '3000',
                refund: '0',
                shipping: '0',
                tax: '0',
                discount: '0',
                collected: '0',
                outstanding: '3000',
                collectionState: 'open',
              },
            ],
            nextCursor: null,
          },
        });
      case 'entries':
        return route.fulfill({ json: { rows: [], nextCursor: null } });
      default:
        return route.fulfill({ json: { items: [] } });
    }
  });
  await page.goto('/finance');
  await expect(page.getByTestId('finance-workspace')).toBeVisible({ timeout: 15_000 });
  await expect(page.locator('html')).toHaveAttribute('dir', locale === 'ar' ? 'rtl' : 'ltr');
  await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
  await expect(page.getByRole('tab', { name: copies[locale].overview })).toBeVisible();
}

async function expectViewportWidth(page: Page, width: number, sections: Locator[]) {
  await expect
    .poll(() => page.evaluate(() => document.documentElement.scrollWidth))
    .toBeLessThanOrEqual(width);
  for (const section of sections) {
    await expect(section).toBeVisible();
    const bounds = (await section.boundingBox())!;
    expect(bounds.x).toBeGreaterThanOrEqual(-1);
    expect(bounds.x + bounds.width).toBeLessThanOrEqual(width + 1);
  }
}

async function expectSeparatedControls(controls: Locator) {
  const boxes = await controls.evaluateAll((nodes) =>
    nodes.map((node) => node.getBoundingClientRect().toJSON()),
  );
  expect(boxes.length).toBeGreaterThan(1);
  for (const [index, first] of boxes.entries()) {
    expect(first.height).toBeGreaterThanOrEqual(36);
    for (const second of boxes.slice(index + 1)) {
      const inlineGap = Math.max(second.left - first.right, first.left - second.right);
      const blockGap = Math.max(second.top - first.bottom, first.top - second.bottom);
      expect(Math.max(inlineGap, blockGap)).toBeGreaterThanOrEqual(7);
    }
  }
}

async function expectActiveTabInsideStrip(tab: Locator) {
  await expect(tab).toHaveAttribute('aria-selected', 'true');
  await expect
    .poll(() =>
      tab.evaluate((element) => {
        const scroller = element.closest('.MuiTabs-scroller');
        if (!scroller) return false;
        const outer = scroller.getBoundingClientRect();
        const selected = element.getBoundingClientRect();
        return selected.left >= outer.left - 1 && selected.right <= outer.right + 1;
      }),
    )
    .toBe(true);
}

for (const viewport of [
  { width: 320, height: 740, locale: 'ar', theme: 'light' },
  { width: 360, height: 800, locale: 'ar', theme: 'dark' },
  { width: 390, height: 844, locale: 'en', theme: 'light' },
  { width: 768, height: 1024, locale: 'ar', theme: 'light' },
  { width: 1280, height: 900, locale: 'en', theme: 'dark' },
  { width: 1440, height: 900, locale: 'ar', theme: 'dark' },
  { width: 1920, height: 1080, locale: 'ar', theme: 'light' },
] as const) {
  test(`Finance fits ${viewport.width}px in ${viewport.locale} with ${viewport.theme} appearance`, async ({
    page,
  }, testInfo) => {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await openFinance(page, viewport.locale, viewport.theme);
    const copy = copies[viewport.locale];
    const tabs = page.getByTestId('finance-tabs');
    const filters = page.getByTestId('finance-filters');
    const actions = page.getByTestId('finance-quick-actions');
    await expect(filters.getByRole('textbox', { name: copy.currency })).toBeVisible();
    await expect(filters.getByRole('combobox', { name: copy.source })).toBeVisible();
    const balances = page.getByTestId('finance-balances');
    await expect(balances.getByText(/17,412\.34 EGP/u)).toBeVisible();
    await expect(balances.getByText(/-140\.75 USD/u)).toBeVisible();
    await expect(page.getByText('875,001.23 EGP')).toBeVisible();
    await expect(page.locator('html')).toHaveCSS('background-image', 'none');
    await expectSeparatedControls(page.locator('.finance-results .finance-metric'));
    await expectViewportWidth(page, viewport.width, [
      page.getByTestId('finance-overview-header'),
      balances,
      actions,
      filters,
      tabs,
    ]);
    if (viewport.width === 360 || viewport.width === 1920) {
      await page.screenshot({
        path: testInfo.outputPath('finance-overview.png'),
        fullPage: true,
        animations: 'disabled',
      });
    }
    await expectSeparatedControls(actions.getByRole('button'));
    await expectSeparatedControls(filters.locator('.MuiFormControl-root, button[type="submit"]'));
    await expectActiveTabInsideStrip(tabs.getByRole('tab', { name: copy.overview }));

    const payroll = tabs.getByRole('tab', { name: copy.payroll });
    await tabs.getByRole('tab', { name: copy.overview }).focus();
    await page.keyboard.press('End');
    await expect(payroll).toBeFocused();
    await page.keyboard.press('Enter');
    await expectActiveTabInsideStrip(payroll);

    const orders = tabs.getByRole('tab', { name: copy.orders });
    await orders.click();
    await expectActiveTabInsideStrip(orders);
    await expect(page.getByRole('button', { name: 'MAN-001' })).toBeVisible();
    const table = page.locator('.finance-table');
    await expectViewportWidth(page, viewport.width, [tabs, filters, table]);
    if (viewport.width < 600) {
      expect(await table.evaluate((node) => node.scrollWidth - node.clientWidth)).toBeGreaterThan(
        0,
      );
      const openMenu = page.getByRole('button', { name: copy.menu });
      await openMenu.click();
      const mobileDrawer = page.locator('.workspace-shell__mobile-drawer .MuiDrawer-paper');
      const navigation = mobileDrawer.getByTestId('navigation-finance');
      await expect(navigation).toHaveAttribute('aria-current', 'page');
      const drawer = (await mobileDrawer.boundingBox())!;
      if (viewport.locale === 'ar') expect(drawer.x + drawer.width).toBeCloseTo(viewport.width, 0);
      else expect(drawer.x).toBeCloseTo(0, 0);
      await page.keyboard.press('Escape');
      await expect(mobileDrawer).toBeHidden();
      await expect(openMenu).toBeFocused();
    }
  });
}

test('Finance quick actions open the requested movement and the collections tab', async ({
  page,
}) => {
  await openFinance(page, 'en', 'light');
  const quickActions = page.getByTestId('finance-quick-actions');
  for (const [action, kind] of [
    ['Record income', 'Other income'],
    ['Record expense', 'Expense'],
    ['Transfer', 'Transfer'],
  ]) {
    await quickActions.getByRole('button', { name: action, exact: true }).click();
    const editor = page.getByRole('dialog');
    await expect(editor.getByRole('combobox', { name: 'Type' })).toHaveText(kind!);
    await editor.getByRole('button', { name: 'Close', exact: true }).click();
    await expect(editor).toHaveCount(0);
  }
  await quickActions.getByRole('button', { name: 'Review collections', exact: true }).click();
  const orders = page.getByRole('tab', { name: 'Order sales' });
  await expectActiveTabInsideStrip(orders);
  await expect(page.getByRole('button', { name: 'MAN-001' })).toBeVisible();
});

async function backgroundPixels(page: Page, field: Locator) {
  const image = await field.screenshot({ scale: 'css', caret: 'hide' });
  return page.evaluate(async (base64) => {
    const bitmap = await createImageBitmap(
      await (await fetch('data:image/png;base64,' + base64)).blob(),
    );
    const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
    const context = canvas.getContext('2d')!;
    context.drawImage(bitmap, 0, 0);
    return [0.35, 0.5, 0.65, 0.8].map((position) => [
      ...context.getImageData(
        Math.floor(bitmap.width * position),
        Math.floor(bitmap.height * 0.25),
        1,
        1,
      ).data,
    ]);
  }, image.toString('base64'));
}

for (const theme of ['dark', 'light'] as const) {
  test(`Finance fields keep transparent focus and Chromium autofill in ${theme} mode`, async ({
    page,
    context,
  }) => {
    await openFinance(page, 'en', theme);
    const currency = page.getByRole('textbox', { name: 'Currency' });
    const inputRoot = currency.locator('..');
    const clear = 'rgba(0, 0, 0, 0)';
    if (theme === 'dark') await expect(inputRoot).toHaveCSS('background-color', clear);
    await currency.fill('EGP');
    await expect(currency).toBeFocused();
    await expect(inputRoot).toHaveCSS('background-color', clear);
    await expect(currency).toHaveCSS('background-color', clear);
    const before = await backgroundPixels(page, currency);
    const session = await context.newCDPSession(page);
    try {
      await session.send('DOM.enable');
      await session.send('CSS.enable');
      const { root } = await session.send('DOM.getDocument');
      const id = await currency.getAttribute('id');
      const { nodeId } = await session.send('DOM.querySelector', {
        nodeId: root.nodeId,
        selector: `[id="${id}"]`,
      });
      await session.send('CSS.forcePseudoState', { nodeId, forcedPseudoClasses: ['autofill'] });
      await expect
        .poll(() => currency.evaluate((input) => input.matches(':-webkit-autofill')))
        .toBe(true);
      expect(await backgroundPixels(page, currency)).toEqual(before);
    } finally {
      await session.detach();
    }

    const select = page.getByRole('combobox', { name: 'Source' });
    await select.click();
    const expanded = page
      .getByTestId('finance-filters')
      .locator('[role="combobox"][aria-expanded="true"]');
    await expect(expanded).toHaveCount(1);
    await expect(expanded).toHaveCSS('background-color', clear);
    await expect(expanded.locator('..')).toHaveCSS('background-color', clear);
    await page.getByRole('option', { name: 'WooCommerce', exact: true }).click();
    await expect(select).toHaveText('WooCommerce');
  });
}

test('Finance has a dedicated navigation accent that respects reduced motion @a11y', async ({
  page,
}) => {
  await openFinance(page, 'ar', 'dark');
  const financeNavigation = page.getByTestId('navigation-finance').filter({ visible: true });
  await expect(financeNavigation).toHaveClass(/workspace-shell__navigation-item--finance/u);
  await expect(financeNavigation).toHaveAttribute('aria-current', 'page');
  const animation = () =>
    financeNavigation.evaluate((element) => getComputedStyle(element, '::after').animationName);
  await expect.poll(animation).toBe('finance-navigation-outline');
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await expect.poll(animation).toBe('none');
  const audit = await new AxeBuilder({ page })
    .include('.finance-workspace')
    .withTags(['wcag2a', 'wcag2aa'])
    .analyze();
  expect(audit.violations).toEqual([]);
});
