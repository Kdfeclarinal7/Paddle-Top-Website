// Full customer booking against the local stack and the SIMULATED PayMongo
// provider (tests/e2e/mock-paymongo.mjs). This is not PayMongo sandbox testing.
import { test, expect, signInAs, isMobile } from './fixtures.mjs';

test('customer holds a slot, pays via simulated checkout, and sees the booking', async ({ page }, testInfo) => {
  test.skip(isMobile(testInfo), 'desktop grid flow; mobile flow covered by render checks');
  await signInAs(page, 'customer');
  await page.goto('/booking');
  await page.getByRole('button', { name: 'Next Day' }).click();

  await page.getByRole('button', { name: /^Available/ }).first().click();
  await page.getByRole('button', { name: 'Continue to Reserve' }).first().click();

  await expect(page.getByRole('region', { name: 'Active court hold' })).toBeVisible();
  await page.getByRole('button', { name: 'Proceed to Payment' }).click();

  await page.waitForURL(/:4010\/checkout\//);
  await page.locator('#pay').click();

  await page.waitForURL(/\/booking\?checkout=/);
  const reference = page.getByTestId('booking-reference');
  await expect(reference).toBeVisible({ timeout: 30_000 });
  const code = (await reference.innerText()).trim();
  expect(code).toMatch(/^PT-/);

  await page.goto('/account');
  await expect(page.getByText(code)).toBeVisible();
});

test('customer can release a hold (countdown ignores a wrong device clock)', async ({ page }, testInfo) => {
  test.skip(isMobile(testInfo), 'desktop grid flow');
  await signInAs(page, 'customer');
  await page.clock.install({ time: Date.now() - 7 * 60_000 }); // device clock 7 minutes slow
  await page.goto('/booking');
  await page.getByRole('button', { name: 'Next Day' }).click();
  await page.getByRole('button', { name: /^Available/ }).first().click();
  await page.getByRole('button', { name: 'Continue to Reserve' }).first().click();
  const hold = page.getByRole('region', { name: 'Active court hold' });
  await expect(hold).toBeVisible();
  await expect(hold.getByText(/^(10:00|9:\d\d)$/)).toBeVisible(); // 10-minute hold, not 17:00
  await page.getByRole('button', { name: 'Release Hold' }).click();
  await expect(page.getByRole('region', { name: 'Active court hold' })).toHaveCount(0);
});
