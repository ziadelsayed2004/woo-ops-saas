import { expect, test, type Locator, type Page } from '@playwright/test';
import { AxeBuilder } from '@axe-core/playwright';

test('CodzHub brand follows the saved appearance and reduced-motion preference @a11y', async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const media = await page.context().newCDPSession(page);
  await media.send('Emulation.setEmulatedMedia', {
    features: [{ name: 'prefers-reduced-transparency', value: 'no-preference' }],
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.route('**/api/v1/auth/session', (route) =>
    route.fulfill({ status: 401, json: { error: { code: 'AUTH_UNAUTHENTICATED' } } }),
  );
  await page.route('**/api/v1/auth/setup', (route) =>
    route.fulfill({ json: { registrationOpen: false } }),
  );
  await page.goto('/');
  await expect(page).toHaveTitle('CodzHub WOO');
  await expect(page.getByRole('img', { name: 'CodzHub WOO' })).toBeVisible();
  await expect(page.locator('link[rel="icon"][type="image/x-icon"]')).toHaveAttribute(
    'href',
    '/brand/CodzHub_WOO.ico',
  );

  for (const name of ['CodzHub_WOO.ico', 'CodzHub_WOO_32.png', 'CodzHub_WOO_256.png']) {
    const icon = await page.request.get('/brand/' + name);
    expect(icon.ok()).toBe(true);
    expect(icon.headers()['content-type']).toMatch(/^image\//u);
  }
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  const mark = page.locator('.ops-auth .codzhub-brand__mark');
  await expect(mark).toHaveAttribute('src', /Mark_Dark\.svg$/u);
  await expect
    .poll(() => mark.evaluate((image: HTMLImageElement) => image.naturalWidth))
    .toBeGreaterThan(0);
  expect(
    await page.locator('.ops-auth__card').evaluate((card) => getComputedStyle(card).animationName),
  ).toBe('none');
  await page.getByRole('button', { name: 'المظهر الفاتح' }).click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  await expect(mark).toHaveAttribute('src', /Mark_Light\.svg$/u);
  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  const a11y = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa']).analyze();
  expect(a11y.violations).toEqual([]);
});

async function openWorkspace(page: Page) {
  await page.route('**/api/v1/auth/session', (route) =>
    route.fulfill({
      json: {
        user: { id: 'user-1', accountId: 'store-1', email: 'owner@example.test', role: 'owner' },
      },
    }),
  );
  await page.goto('/');
}

async function expectOwnerNavigationOrder(drawer: Locator) {
  const ids = await drawer
    .locator('.workspace-shell__navigation-item')
    .evaluateAll((items) => items.map((item) => item.getAttribute('data-testid')));
  expect(ids.slice(-6)).toEqual([
    'navigation-members',
    'navigation-crm',
    'navigation-woo-plus',
    'navigation-finance',
    'navigation-operations',
    'navigation-users',
  ]);
}

test('mobile header keeps the mark at the outer edge and moves controls into the drawer in both languages', async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.setViewportSize({ width: 390, height: 844 });
  await openWorkspace(page);
  const header = page.getByRole('banner');
  const wordmark = header.getByRole('img', { name: 'CodzHub WOO' });
  const menu = header.locator('.workspace-shell__mobile-menu');
  const toolbar = header.locator('.workspace-shell__toolbar-actions');
  const drawer = page.locator('.workspace-shell__mobile-drawer');
  const actions = drawer.locator('.workspace-shell__toolbar-actions');

  for (const [dir, switchTo] of [
    ['rtl', 'English'],
    ['ltr', 'العربية'],
  ]) {
    await expect(page.locator('html')).toHaveAttribute('dir', dir);
    for (const width of [320, 360, 390, 420, 600, 899, 900, 1280]) {
      await page.setViewportSize({ width, height: 844 });
      const mobile = width < 900;
      await expect(wordmark).toBeVisible({ visible: mobile });
      await expect(menu).toBeVisible({ visible: mobile });
      await expect(toolbar).toBeVisible({ visible: !mobile });
      await expect(toolbar.getByRole('button')).toHaveCount(mobile ? 0 : 3);
      await page.evaluate(() => document.fonts.ready);
      const layout = await header.evaluate((bar, mobile) => {
        const rect = (selector: string) => bar.querySelector(selector)!.getBoundingClientRect();
        const bounds = bar.getBoundingClientRect();
        const mark = rect('.codzhub-brand__mark');
        const text = rect('.codzhub-brand__text');
        const menu = rect('.workspace-shell__mobile-menu');
        const rtl = document.documentElement.dir === 'rtl';
        const items = Array.from(bar.querySelectorAll('button, .codzhub-brand'))
          .map((el) => el.getBoundingClientRect())
          .filter((box) => box.width)
          .sort((a, b) => a.left - b.left);
        const sizes = mobile
          ? []
          : ['.workspace-shell__language', '.ops-theme-toggle'].map((selector) => {
              const { width, height } = rect(selector);
              return [width, height, rect(selector + ' svg').width];
            });
        return {
          markInset: rtl ? mark.left - bounds.left : bounds.right - mark.right,
          menuInset: rtl ? bounds.right - menu.right : menu.left - bounds.left,
          markGap: rtl ? text.left - mark.right : mark.left - text.right,
          markWidth: mark.width,
          fits: items.every(
            (box, i) =>
              box.left >= (items[i - 1]?.right ?? bounds.left) &&
              box.right <= bounds.right &&
              box.top >= bounds.top &&
              box.bottom <= bounds.bottom,
          ),
          sizes,
        };
      }, mobile);
      expect(layout.fits, dir + ' ' + width + 'px').toBe(true);
      if (mobile) {
        expect(layout.markInset).toBeLessThanOrEqual(24);
        expect(layout.menuInset).toBeLessThanOrEqual(24);
        expect(layout.markGap).toBeGreaterThanOrEqual(0);
        expect(layout.markGap).toBeLessThanOrEqual(24);
        expect(layout.markWidth).toBeGreaterThan(0);
        expect(layout.markWidth).toBeLessThan(42);
      } else {
        expect(layout.sizes[0]).toEqual(layout.sizes[1]);
        await expect(toolbar.getByRole('button', { name: switchTo, exact: true })).toHaveText('');
      }
    }
    await page.setViewportSize({ width: 390, height: 844 });
    await menu.click();
    await expect(actions.getByRole('button')).toHaveCount(3);
    await expect(actions.locator('.workspace-shell__logout')).toBeInViewport();
    await actions.locator('.ops-theme-toggle').click();
    await expect(page.locator('html')).toHaveAttribute(
      'data-theme',
      dir === 'rtl' ? 'light' : 'dark',
    );
    await actions.getByRole('button', { name: switchTo, exact: true }).click();
    await expect(page.locator('html')).toHaveAttribute('dir', dir === 'rtl' ? 'ltr' : 'rtl');
    await expect(drawer).toBeHidden();
    await expect(wordmark.locator('.codzhub-brand__mark')).toHaveAttribute(
      'src',
      dir === 'rtl' ? /Mark_Light\.svg$/u : /Mark_Dark\.svg$/u,
    );
  }

  await page.route('**/api/v1/auth/setup', (route) =>
    route.fulfill({ json: { registrationOpen: false } }),
  );
  await page.route('**/api/v1/auth/logout', (route) => route.fulfill({ status: 204 }));
  await menu.click();
  await Promise.all([
    page.waitForRequest(
      (request) => request.url().endsWith('/api/v1/auth/logout') && request.method() === 'POST',
    ),
    actions.locator('.workspace-shell__logout').click(),
  ]);
  await expect(page.locator('.ops-auth__card')).toBeVisible();
});

test('CodzHub WOO stays visible in the expanded sidebar, compact sidebar and mobile header', async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const media = await page.context().newCDPSession(page);
  await media.send('Emulation.setEmulatedMedia', {
    features: [{ name: 'prefers-reduced-transparency', value: 'no-preference' }],
  });
  await page.setViewportSize({ width: 1280, height: 900 });
  await openWorkspace(page);
  const sidebar = page.locator('.workspace-shell__desktop-drawer');
  const brand = sidebar.getByRole('img', { name: 'CodzHub WOO' });
  await expect(brand).toBeVisible();
  await expect(brand.locator('.codzhub-brand__edition')).toHaveText('WOO');
  await expectOwnerNavigationOrder(sidebar);

  await page.getByTestId('sidebar-account-toggle').click();
  await expect(brand).toHaveAttribute('src', '/brand/CodzHub_WOO_32.png');
  await expectOwnerNavigationOrder(sidebar);
  await expect.poll(() => brand.evaluate((image: HTMLImageElement) => image.naturalWidth)).toBe(32);

  await page.setViewportSize({ width: 390, height: 844 });
  const header = page.getByRole('banner');
  const wordmark = header.getByRole('img', { name: 'CodzHub WOO' });
  await expect(wordmark.locator('.codzhub-brand__edition')).toBeVisible();
  await expect(header).toHaveCSS('backdrop-filter', 'none');
  await expect(header).not.toHaveCSS('background-image', 'none');

  const menu = page.getByRole('button', { name: 'فتح القائمة' });
  await menu.click();
  const drawer = page.locator('.workspace-shell__mobile-drawer .MuiDrawer-paper');
  await expect(drawer.getByRole('img', { name: 'CodzHub WOO' })).toBeVisible();
  await expectOwnerNavigationOrder(drawer);
  await expect(drawer).toHaveCSS('backdrop-filter', 'none');
  await page.keyboard.press('Escape');
  await expect(drawer).toBeHidden();
  await expect(menu).toBeFocused();

  await media.send('Emulation.setEmulatedMedia', {
    features: [{ name: 'prefers-reduced-transparency', value: 'reduce' }],
  });
  await expect(header).toHaveCSS('background-image', 'none');
  await expect(header).toHaveCSS('backdrop-filter', 'none');
});
