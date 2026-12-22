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

test('hours that already started today are shown as past, not bookable', async ({ page }) => {
  const manilaHour = Number(new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Manila', hour: '2-digit', hourCycle: 'h23' }).format(new Date()));
  test.skip(manilaHour < 9, 'no past hours yet today (test venue opens 08:00)');
  await page.goto('/booking');
  await expect(page.getByText('Past', { exact: true }).filter({ visible: true }).first()).toBeVisible();
  await expect(page.getByRole('button', { name: /^8:00 AM/ })).toHaveCount(0);
});

test('date cards follow the selected day into January and stop at the venue limit', async ({ page }) => {
  // Already Dec 19 in Manila, still Dec 18 UTC.
  await page.clock.setFixedTime(new Date('2026-12-18T16:30:00Z'));
  await page.route('**/rest/v1/venue_settings*', async route => {
    const response = await route.fetch();
    const settings = await response.json();
    const limit = row => ({ ...row, max_booking_days_ahead: 14 });
    await route.fulfill({ response, json: Array.isArray(settings) ? settings.map(limit) : limit(settings) });
  });
  const requested = [];
  await page.route('**/rest/v1/rpc/get_court_availability', async route => {
    requested.push(route.request().postDataJSON().p_date);
    await route.fulfill({ json: {
      configured: true, hold_duration_minutes: 10,
      courts: [{ court_id: 'court-1', court_name: 'Court 1',
        slots: [{ time: '08:00', status: 'booked', price_php: 200 }] }],
    } });
  });
  await page.goto('/booking');
  const button = name => page.getByRole('button', { name, exact: true });
  const jan2 = page.getByRole('button', { name: /Sat\s*2\s*Jan/i, pressed: true });
  await expect(button('Previous Day')).toBeDisabled();
  await page.getByRole('button', { name: /Fri\s*1\s*Jan/i }).click();
  await expect(page.getByText('Friday, Jan 1, 2027')).toBeVisible();
  await button('Next Day').click();
  await expect(page.getByText('Saturday, Jan 2, 2027')).toBeVisible();
  await expect(jan2).toBeInViewport({ ratio: 0.95 });
  await expect(button('Next Day')).toBeDisabled();
  await expect(page.getByText('All Courts Fully Booked')).toBeVisible();
  await expect(button('Browse Next Available Date')).toHaveCount(0);
  expect(requested.at(-1)).toBe('2027-01-02');

  await button('Previous Day').click();
  await button('Browse Next Available Date').click();
  await expect(jan2).toBeVisible();
  await button('Today').click();
  await expect(button('Previous Day')).toBeDisabled();
  await expect(page.getByText('Saturday, Dec 19, 2026')).toBeVisible();
});

test('closed hours show a public reason even when no hours are bookable', async ({ page }) => {
  let allClosed = false;
  await page.route('**/rest/v1/rpc/get_court_availability', route => route.fulfill({ json: {
    configured: true, hold_duration_minutes: 10,
    courts: [{ court_id: 'court-1', court_name: 'Court 1', slots: [
      { time: '08:00', status: 'closed', closure_reason: allClosed ? 'Holiday' : 'Maintenance', price_php: 200 },
      { time: '09:00', status: allClosed ? 'closed' : 'booked', closure_reason: allClosed ? 'Holiday' : null, price_php: 200 },
    ] }],
  } }));
  await page.goto('/booking');
  const visible = pattern => page.getByText(pattern).filter({ visible: true });
  await expect(visible(/Maintenance/)).toHaveCount(1);
  await expect(visible(/^Closed$/).last()).toBeVisible();
  await expect(visible(/^Booked$/).last()).toBeVisible();
  allClosed = true;
  await page.getByRole('button', { name: 'Next Day' }).click();
  await expect(visible(/Holiday/)).toHaveCount(2);
  await expect(page.getByRole('button', { name: /^Available/ })).toHaveCount(0);
});
