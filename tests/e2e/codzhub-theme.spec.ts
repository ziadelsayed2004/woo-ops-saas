import { expect, test, type Page } from '@playwright/test';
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

test('mobile header groups controls beside a compact logo opposite the menu in both languages', async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.setViewportSize({ width: 390, height: 844 });
  await openWorkspace(page);
  const header = page.getByRole('banner');
  const wordmark = header.getByRole('img', { name: 'CodzHub WOO' });
  await header.locator('.ops-theme-toggle').click();
  await expect(wordmark.locator('.codzhub-brand__mark')).toHaveAttribute(
    'src',
    /Mark_Light\.svg$/u,
  );
  for (const [dir, switchTo] of [
    ['rtl', 'English'],
    ['ltr', 'العربية'],
  ]) {
    const language = header.getByRole('button', { name: switchTo, exact: true });
    await expect(page.locator('html')).toHaveAttribute('dir', dir);
    await expect(language).toHaveText('');
    for (const width of [320, 360, 390, 420, 600, 899, 900, 1280]) {
      await page.setViewportSize({ width, height: 844 });
      await expect(wordmark).toBeVisible({ visible: width < 900 });
      await page.evaluate(() => document.fonts.ready);
      const layout = await header.evaluate((bar) => {
        const rect = (selector: string) => bar.querySelector(selector)!.getBoundingClientRect();
        const bounds = bar.getBoundingClientRect();
        const logo = rect('.codzhub-brand');
        const menu = rect('.workspace-shell__mobile-menu');
        const controls = rect('.workspace-shell__toolbar-actions');
        const rtl = document.documentElement.dir === 'rtl';
        const items = Array.from(bar.querySelectorAll('button, .codzhub-brand'))
          .map((el) => el.getBoundingClientRect())
          .filter((box) => box.width)
          .sort((a, b) => a.left - b.left);
        const sizes = ['.workspace-shell__language', '.ops-theme-toggle'].map((selector) => {
          const { width, height } = rect(selector);
          return [width, height, rect(selector + ' svg').width];
        });
        return {
          logoInset: rtl ? logo.left - bounds.left : bounds.right - logo.right,
          menuInset: rtl ? bounds.right - menu.right : menu.left - bounds.left,
          controlsGap: rtl ? controls.left - logo.right : logo.left - controls.right,
          markWidth: rect('.codzhub-brand__mark').width,
          fits: items.every(
            (box, i) =>
              box.left >= (items[i - 1]?.right ?? bounds.left) &&
              box.right <= bounds.right &&
              box.top >= bounds.top &&
              box.bottom <= bounds.bottom,
          ),
          sizes,
        };
      });
      expect(layout.fits, dir + ' ' + width + 'px').toBe(true);
      expect(layout.sizes[0]).toEqual(layout.sizes[1]);
      if (width < 900) {
        expect(layout.logoInset).toBeLessThanOrEqual(24);
        expect(layout.menuInset).toBeLessThanOrEqual(24);
        expect(layout.controlsGap).toBeGreaterThanOrEqual(0);
        expect(layout.controlsGap).toBeLessThanOrEqual(24);
        expect(layout.markWidth).toBeGreaterThan(0);
        expect(layout.markWidth).toBeLessThan(42);
      }
    }
    await page.setViewportSize({ width: 390, height: 844 });
    await language.click();
  }

  await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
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

  await page.getByTestId('sidebar-account-toggle').click();
  await expect(brand).toHaveAttribute('src', '/brand/CodzHub_WOO_32.png');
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
