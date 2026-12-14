import { test as base, expect } from '@playwright/test';

const test = base.extend({
  page: async ({ page }, use) => {
    const errors = [];
    page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
    page.on('pageerror', (e) => errors.push(e.message));
    await use(page);
    expect(errors, 'browser console errors').toEqual([]);
  },
});

for (const path of ['/', '/paddles', '/policies', '/account']) {
  test(`${path} renders`, async ({ page }) => {
    await page.goto(path);
    await page.waitForLoadState('networkidle');
    await expect(page.locator('body')).toContainText('PADDLE');
  });
}

test('/admin opens the Owner Desk sign-in, not another page', async ({ page }) => {
  await page.goto('/admin');
  await expect(page.getByText('Sign In to Owner Desk')).toBeVisible();
  expect(new URL(page.url()).pathname).toBe('/admin');
});

test('Google sign-in returns to the page it started from', async ({ page }) => {
  await page.goto('/admin');
  const expected = page.url();
  const authorize = page.waitForRequest((r) => r.url().includes('/auth/v1/authorize'));
  await page.getByRole('button', { name: /Continue with Google/ }).click();
  const url = new URL((await authorize).url());
  expect(url.searchParams.get('provider')).toBe('google');
  expect(url.searchParams.get('redirect_to')).toBe(expected);
  await page.waitForURL(/accounts\.google\.com/);
  await expect(page.getByText(/redirect_uri_mismatch|invalid_client/i)).toHaveCount(0);
});

test('booking page loads live settings and all four courts', async ({ page }, testInfo) => {
  await page.goto('/booking');
  await page.waitForLoadState('networkidle');
  await expect(page.getByText('Online booking is not configured yet.')).toHaveCount(0);
  for (const n of [1, 2, 3, 4]) await expect(page.getByText(`Court ${n}`).filter({ visible: true }).first()).toBeVisible();
  if (testInfo.project.name === 'desktop') {
    await page.getByRole('button', { name: 'Next Day' }).click();
    await expect(page.getByRole('button', { name: /^Available/ }).first()).toBeVisible();
  }
});
