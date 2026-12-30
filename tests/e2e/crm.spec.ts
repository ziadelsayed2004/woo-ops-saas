import { expect, test, type Page } from '@playwright/test';
import { crmDefaults, emptyCrmProfile } from '../../packages/contracts/src/crm';

async function prepare(page: Page) {
  let unlocked = false;
  let optedOut = false;
  const customer = {
    key: 'abc',
    name: 'Sample Buyer',
    phone: '01000000001',
    email: 'buyer@example.test',
    governorate: 'Cairo',
    orderCount: 1,
    purchaseCount: 1,
    spentMinor: '123400',
    averageMinor: '123400',
    currency: 'EGP',
    lastPurchase: '2026-03-01T00:00:00Z',
    daysSince: 20,
    books: ['Math'],
    segments: ['new'],
    revision: 0,
    profile: { ...emptyCrmProfile, assigneeId: 'owner' },
    points: 123,
  };
  const requested: string[] = [];
  await page.route('**/api/v1/**', async (route) => {
    const req = route.request();
    const path = new URL(req.url()).pathname.slice('/api/v1/'.length);
    const send = (json: unknown) => route.fulfill({ json });
    if (path === 'auth/session')
      return send({
        user: { id: 'owner', accountId: 'shop', email: 'owner@example.test', role: 'owner' },
      });
    if (!path.startsWith('crm/')) return send({});
    requested.push(path);
    if (path === 'crm/unlock') {
      if (req.postDataJSON().pin !== '719643')
        return route.fulfill({ status: 400, json: { error: { code: 'CRM_PIN_INVALID' } } });
      unlocked = true;
    }
    if (path === 'crm/lock') {
      unlocked = false;
      return route.fulfill({ status: 204 });
    }
    if (['crm/status', 'crm/unlock'].includes(path))
      return send({ unlocked, configured: true, idleMs: 900000 });
    if (!unlocked) return route.fulfill({ status: 403, json: { error: { code: 'CRM_LOCKED' } } });
    if (path === 'crm/config')
      return send({
        settings: crmDefaults,
        members: [{ id: 'owner', name: 'Owner' }],
        segments: [],
      });
    if (path === 'crm/search')
      return send({
        items: [customer],
        total: 1,
        nextCursor: null,
        analytics: {
          currency: 'EGP',
          current: {
            newCustomers: 1,
            returning: 0,
            buyers: 1,
            salesMinor: '123400',
            recoveredMinor: '0',
          },
          previous: null,
          top: [],
          staff: [],
          governorates: [],
          overdue: 0,
        },
      });
    if (path === 'crm/customers/abc')
      return send({
        customer: { ...customer, profile: { ...customer.profile, optedOut } },
        phones: [customer.phone],
        addresses: [],
        events: [],
        orders: [],
        totals: [],
        suggestions: { subjects: '', teachers: '', grade: '' },
      });
    if (path === 'crm/exports') return send({ items: [], nextCursor: null });
    return route.fulfill({ status: 404 });
  });
  return {
    requested,
    withdrawConsent: () => {
      optedOut = true;
    },
  };
}

async function checkWidth(page: Page) {
  await expect
    .poll(() =>
      page.evaluate(() =>
        [
          document.documentElement,
          ...document.querySelectorAll('main,[role=dialog],.MuiDialogContent-root,.crm-workspace'),
        ]
          .filter((node) => node.scrollWidth > node.clientWidth + 1)
          .map((node) => node.tagName + ' ' + node.className),
      ),
    )
    .toEqual([]);
}

for (const mobile of [false, true]) {
  test(
    'CRM pricing, gated workspace, profiles and private exports ' +
      (mobile ? 'mobile RTL' : 'desktop LTR'),
    async ({ page }) => {
      test.setTimeout(85000);
      const errors: string[] = [];
      page.on('pageerror', (e) => errors.push(e.message));
      await page.setViewportSize(
        mobile ? { width: 360, height: 800 } : { width: 1366, height: 768 },
      );
      const fixture = await prepare(page);
      await page.goto('/crm');
      if (!mobile) await page.getByRole('button', { name: 'English', exact: true }).click();
      const pin = page.locator('#crm-pin');
      await expect(pin).toBeEnabled();
      await page.getByRole('button', { name: /عرض الباقات|View plans/ }).click();
      const dialog = page.getByRole('dialog');
      await expect(dialog).toContainText('$75');
      await expect(dialog).toContainText('$600');
      const reduceTransparency = await page.evaluate(
        () => matchMedia('(prefers-reduced-transparency: reduce)').matches,
      );
      await expect(page.locator('.finance-plans__backdrop')).toHaveCSS(
        'backdrop-filter',
        reduceTransparency ? 'none' : 'blur(4px)',
      );
      const checkout = dialog.locator('a[href^="https://wa.me/201043355777"]');
      await expect(checkout).toHaveCount(2);
      for (const [index, price] of ['$75', '$600'].entries()) {
        const href = await checkout.nth(index).getAttribute('href');
        expect(new URL(href!).searchParams.get('text')).toContain(price);
      }
      await checkWidth(page);
      await page.keyboard.press('Escape');
      await expect(dialog).toHaveCount(0);
      if (!mobile) {
        await expect(
          page.getByTestId('navigation-crm').locator('.workspace-shell__plus-badge'),
        ).toHaveText('CRM');
      }
      await pin.fill('12');
      await page.getByRole('button', { name: /مجان|Try for free/ }).click();
      const trial = page.locator('.crm-workspace[data-preview="true"]');
      await expect(trial.locator('.crm-metrics strong').first()).toHaveCSS('filter', /blur/);
      await expect(trial.locator('.crm-metrics strong').first()).toBeInViewport();
      await expect(trial.getByTestId('crm-profile').first()).toHaveCSS('filter', /blur/);
      await expect(trial).not.toContainText('Sample Buyer');
      await checkWidth(page);
      await trial.getByTestId('crm-filter').click();
      for (const action of [
        'crm-profile',
        'crm-save-segment',
        'crm-export',
        'crm-history',
        'crm-settings',
      ]) {
        await trial.getByTestId(action).first().click();
        await expect(dialog).toContainText('$600');
        await page.keyboard.press('Escape');
        await expect(dialog).toHaveCount(0);
      }
      await trial.getByTestId('crm-filter').click();
      await trial.getByTestId('crm-analytics').click();
      await expect(trial.locator('tbody td:nth-child(2)').first()).toHaveCSS('filter', /blur/);
      await checkWidth(page);
      await trial.getByRole('button', { name: /الرجوع لإدخال|Back to PIN/ }).click();
      await expect(pin).toHaveValue('');
      expect(fixture.requested.every((path) => path === 'crm/status')).toBe(true);
      await pin.fill('111111');
      const unlock = page.getByRole('button', { name: /فتح CRM|Unlock CRM/ });
      await unlock.click();
      await expect(pin).toHaveAttribute('aria-invalid', 'true');
      expect(fixture.requested).not.toContain('crm/search');
      await pin.fill('719643');
      await unlock.click();
      await expect
        .poll(
          async () => (errors.length ? errors : await page.getByTestId('crm-profile').count()),
          { timeout: 18000 },
        )
        .toEqual(1);
      await expect(page.locator('.crm-metrics strong').first()).toHaveCSS('filter', 'none');
      await checkWidth(page);
      await page.getByTestId('crm-filter').click();
      await expect(page.getByTestId('crm-save-segment')).toBeVisible();
      await checkWidth(page);
      await page.getByTestId('crm-filter').click();
      await page.getByTestId('crm-profile').first().click();
      await expect(dialog).toContainText('Sample Buyer');
      await checkWidth(page);
      await dialog.getByRole('tab', { name: /المتابعة|Follow-up/ }).click();
      const whatsapp = dialog.getByRole('button', { name: /فتح واتساب|Open WhatsApp/ });
      await expect(whatsapp).toBeEnabled();
      await checkWidth(page);
      // A refusal from another session must prevent handing the number to WhatsApp.
      fixture.withdrawConsent();
      const popup = page.waitForEvent('popup');
      await whatsapp.click();
      const win = await popup;
      await expect.poll(() => win.isClosed()).toBe(true);
      await expect(dialog.getByRole('alert').first()).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(dialog).toHaveCount(0);
      for (const id of ['crm-export', 'crm-history', 'crm-settings']) {
        await page.getByTestId(id).click();
        await expect(dialog).toBeVisible();
        await checkWidth(page);
        await page.keyboard.press('Escape');
        await expect(dialog).toHaveCount(0);
      }
      await page.getByTestId('crm-analytics').click();
      await checkWidth(page);
      await page.getByRole('button', { name: /قفل CRM|Lock CRM/ }).click();
      await expect(pin).toBeEnabled();
      await expect(page.getByTestId('crm-workspace')).toHaveCount(0);
      expect(fixture.requested).toContain('crm/lock');
      expect(errors).toEqual([]);
    },
  );
}
