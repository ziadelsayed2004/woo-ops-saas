import { test, expect, type Page } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';

const tabs = [
  'overview',
  'products',
  'stock',
  'categories',
  'authors',
  'brands',
  'media',
  'paymob',
  'history',
  'diagnostics',
];
const viewports = [
  [360, 800],
  [390, 844],
  [430, 932],
  [768, 1024],
  [1366, 768],
  [1920, 1080],
];

async function checkFit(page: Page) {
  expect(
    await page.evaluate(() => {
      const nodes = document.querySelectorAll(
        'html,main,.plus-workspace,[role=tabpanel],[role=dialog],.MuiDialogContent-root',
      );
      return Array.from(nodes)
        .filter((n) => n.scrollWidth > n.clientWidth + 1)
        .map((n) => [n.tagName, n.id, n.clientWidth, n.scrollWidth]);
    }),
  ).toEqual([]);
}

for (const [width, height] of viewports)
  for (const locale of ['ar', 'en'])
    for (const theme of ['dark', 'light']) {
      test(`Woo Plus preview ${width} ${locale} ${theme}`, async ({ page }) => {
        test.setTimeout(90000);
        await page.setViewportSize({ width, height });
        await page.addInitScript(
          ({ locale, theme }) => {
            localStorage.setItem('woo-ops-locale', locale);
            localStorage.setItem('codzhub-ops-theme', theme);
          },
          { locale, theme },
        );
        const unexpected: string[] = [];
        await page.route('**/api/v1/**', (route) => {
          const url = new URL(route.request().url());
          if (url.pathname === '/api/v1/auth/session')
            return route.fulfill({
              json: {
                user: {
                  id: 'owner-1',
                  accountId: 'store-1',
                  email: 'owner@example.test',
                  role: 'owner',
                },
              },
            });
          if (url.pathname === '/api/v1/woo-plus/access' && route.request().method() === 'GET')
            return route.fulfill({ json: { unlocked: false, configured: true, expiresAt: null } });
          unexpected.push(url.pathname);
          return route.fulfill({ status: 403, json: {} });
        });
        await page.goto('/woo-plus');
        await expect(page.locator('#plus-pin')).toBeVisible({ timeout: 25000 });
        await expect(page.locator('html')).toHaveAttribute('dir', locale === 'ar' ? 'rtl' : 'ltr');
        await checkFit(page);
        const viewPlans = page.getByRole('button', {
          name: locale === 'ar' ? 'عرض الباقات' : 'View plans',
          exact: true,
        });
        if (process.env.PLANS_SHOTS && [360, 1366].includes(width)) {
          await page.evaluate(() => document.fonts.ready.then(() => true));
          await page.screenshot({
            path: 'artifacts/T0998-store-' + width + '-' + locale + '-' + theme + '.png',
            animations: 'disabled',
          });
        }
        if (width === 1366) {
          const nav = page.getByTestId('navigation-woo-plus');
          const badge = nav.locator('.workspace-shell__plus-badge');
          await expect(nav).not.toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
          await expect(badge).toHaveCSS('animation-name', 'finance-navigation-pop');
          await nav.hover();
          await expect(badge).toHaveCSS('animation-name', /plus-badge-sparkle/);
          await page.emulateMedia({ reducedMotion: 'reduce' });
          await expect(badge).toHaveCSS('animation-name', 'none');
          await page.emulateMedia({ reducedMotion: 'no-preference' });
        }
        await viewPlans.click();
        const offers = page.getByRole('dialog');
        await expect(offers.getByText('$75', { exact: true })).toBeVisible();
        await expect(offers.getByText('$600', { exact: true })).toBeVisible();
        await checkFit(page);
        await page.keyboard.press('Escape');
        await expect(offers).toHaveCount(0);
        await expect(viewPlans).toBeFocused();
        await page
          .getByRole('button', {
            name: locale === 'ar' ? 'جرّب مجانًا' : 'Try for free',
            exact: true,
          })
          .click();
        await expect(page.getByTestId('woo-plus-workspace')).toHaveAttribute(
          'data-preview',
          'true',
        );
        await expect(page.locator('.plus-figure').first()).toHaveCSS('filter', /blur/);
        await page.evaluate(() => document.fonts.ready.then(() => true));
        const shot = process.env.PLUS_SHOTS && [390, 1366].includes(width);
        if (shot)
          await page.screenshot({
            path: `artifacts/T0992-${width}-${locale}-${theme}.png`,
            animations: 'disabled',
          });
        for (const tab of tabs) {
          const trigger = page.getByTestId('plus-tab-' + tab);
          await trigger.evaluate((el) =>
            el.scrollIntoView({ block: 'nearest', inline: 'center', behavior: 'instant' }),
          );
          await trigger.click();
          const panel = page.locator('#plus-panel-' + tab);
          await expect(panel).toBeVisible();
          await checkFit(page);
          if (width === 1366 && locale === 'ar' && theme === 'light') {
            const report = await new AxeBuilder({ page }).include('.plus-workspace').analyze();
            expect
              .soft(
                report.violations
                  .filter((v) => ['critical', 'serious'].includes(v.impact ?? ''))
                  .map((v) => [v.id, v.nodes.map((n) => n.target)]),
                tab,
              )
              .toEqual([]);
          }
          if (tab === 'products') {
            await page.getByTestId('plus-new-product').click();
            const dialog = page.getByRole('dialog');
            await expect(dialog.getByRole('article')).toHaveCount(2);
            await expect(dialog.getByText('$75', { exact: true })).toBeVisible();
            await expect(dialog.getByText('$600', { exact: true })).toBeVisible();
            await checkFit(page);
            if (shot)
              await page.screenshot({
                path: `artifacts/T0992-plans-${width}-${locale}-${theme}.png`,
                animations: 'disabled',
              });
            await page.keyboard.press('Escape');
            await expect(dialog).toHaveCount(0);
          }
        }
        expect(unexpected).toEqual([]);
      });
    }
