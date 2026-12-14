import { test, expect } from './fixtures.mjs';

const FORBIDDEN = /\b(mock|demo data|lorem ipsum|sample metrics|fake)\b/i;

for (const path of ['/', '/paddles', '/policies', '/booking', '/account']) {
  test(`public page ${path} renders without fabricated content`, async ({ page }) => {
    await page.goto(path);
    await expect(page.locator('body')).not.toBeEmpty();
    await page.waitForLoadState('networkidle');
    const text = await page.locator('body').innerText();
    expect(text).not.toMatch(FORBIDDEN);
    expect(text).toContain('PADDLE');
  });
}

test('new venue shows no fabricated contact details', async ({ page }) => {
  await page.goto('/');
  await page.waitForLoadState('networkidle');
  const text = await page.locator('body').innerText();
  // Test venue has no phone/address configured, so none may appear.
  expect(text).not.toMatch(/\+63|09\d{2}[- ]?\d{3}[- ]?\d{4}/);
});

test('account page asks guests to sign in', async ({ page }) => {
  await page.goto('/account');
  await expect(page.getByText(/sign in/i).first()).toBeVisible();
});

test('owner desk denies signed-out visitors', async ({ page }) => {
  await page.goto('/admin');
  await expect(page.getByText(/sign in/i).first()).toBeVisible();
  await expect(page.getByText('Today (Live Desk)')).toHaveCount(0);
});
