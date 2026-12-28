import { test, expect, signInAs } from './fixtures.mjs';

test('signed-in non-owner is refused at the owner desk', async ({ page }) => {
  await signInAs(page, 'customer');
  await page.goto('/admin');
  await expect(page.getByText(/not an approved Owner Desk member/i)).toBeVisible();
});

test('owner desk Today view loads live data', async ({ page, isMobile }) => {
  if (isMobile) await page.setViewportSize({ width: 320, height: 640 }); // smallest common phone width
  await signInAs(page, 'owner');
  await page.goto('/admin');
  await expect(page.getByText(/Live court occupancy/i)).toBeVisible();
  // The header must fit the screen; only the tab bar and timeline scroll sideways.
  // Mobile browsers zoom out to fit wide pages, so compare with the device width, not innerWidth.
  expect(await page.evaluate((m) => document.documentElement.scrollWidth - (m ? screen.width : window.innerWidth), isMobile))
    .toBeLessThanOrEqual(0);
});

test.describe('owner operations (desktop)', () => {
  test.skip(({ isMobile }) => isMobile, 'desktop owner desk');

  test.beforeEach(async ({ page }) => {
    await signInAs(page, 'owner');
    await page.goto('/admin');
    await expect(page.getByText(/Live court occupancy/i)).toBeVisible();
  });

  const tab = (page, name) => page.getByRole('button', { name }).first().click();

  test('register an unpaid walk-in, then mark it paid', async ({ page }) => {
    const name = `Walk-in ${Date.now()}`;
    await page.getByRole('button', { name: 'Register Walk-In' }).click();
    // Random future day so reruns never collide with earlier test bookings.
    const day = 30 + Math.floor(Math.random() * 300);
    await page.getByLabel('Date').fill(new Date(Date.now() + day * 86400000).toISOString().slice(0, 10));
    await page.getByLabel('Start time').selectOption({ index: 1 });
    await page.getByPlaceholder('e.g. Marco Valenzuela').fill(name);
    await page.getByRole('button', { name: 'Not yet paid' }).click();
    await page.getByRole('button', { name: 'Confirm Walk-In' }).click();
    await expect(page.getByRole('button', { name: 'Confirm Walk-In' })).toHaveCount(0);

    await tab(page, 'Reservations');
    await page.getByLabel('Search reservations').fill(name);
    await page.getByText(name).first().click();
    await page.getByRole('button', { name: 'Mark Paid' }).click();
    await expect(page.getByRole('button', { name: 'Mark Paid' })).toHaveCount(0);
    await expect(page.getByLabel('Search reservations')).toHaveValue(name); // view keeps its filters
    await page.getByText(name).first().click();
    await expect(page.getByRole('button', { name: 'Mark Paid' })).toHaveCount(0);
  });

  test('settings load and save', async ({ page }) => {
    await tab(page, 'Settings');
    await expect(page.getByLabel('Default Hourly Rate (PHP)')).toHaveValue('500');
    const pickup = page.getByLabel('Paddle Pickup Window');
    await expect(pickup).toHaveValue('24');
    await pickup.fill('48');
    await page.getByRole('button', { name: 'Save Venue Configuration' }).click();
    await expect(page.getByText('Venue settings saved.')).toBeVisible();
    await page.reload();
    await tab(page, 'Settings');
    await expect(page.getByLabel('Paddle Pickup Window')).toHaveValue('48');
    await page.getByLabel('Paddle Pickup Window').fill('24');
    await page.getByRole('button', { name: 'Save Venue Configuration' }).click();
    await expect(page.getByText('Venue settings saved.')).toBeVisible();
  });

  test('owner previews, uploads, replaces and removes a paddle photo', async ({ page }) => {
    const model = `Photo Test ${Date.now()}`;
    await tab(page, 'Paddles & Orders');
    await page.getByRole('button', { name: 'Add Paddle Model' }).click();
    await page.getByPlaceholder('e.g. PT Sample Paddle Apex').fill(model);
    await page.getByLabel('Price in PHP').fill('3500');
    await page.getByLabel('Stock quantity').fill('1');
    await expect(page.getByLabel('Visible in Public Shop')).toBeChecked();
    const file = page.getByLabel('Upload paddle photo');
    const preview = page.getByAltText('Paddle photo preview');
    const dimensions = img => img.evaluate(el => [el.naturalWidth, el.naturalHeight]);
    const choose = async width => {
      const png = await page.evaluate(w => {
        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = w / 2;
        canvas.getContext('2d').fillRect(0, 0, w / 2, w / 2);
        return canvas.toDataURL().split(',')[1];
      }, width);
      await file.setInputFiles({ name: 'test.png', mimeType: 'image/png', buffer: Buffer.from(png, 'base64') });
    };
    await file.setInputFiles({ name: 'bad.png', mimeType: 'image/png', buffer: Buffer.from('invalid') });
    await expect(page.getByText(/could not be opened/)).toBeVisible();
    await choose(2400);
    await expect.poll(() => dimensions(preview)).toEqual([2000, 1000]);
    await page.getByRole('button', { name: 'Create Paddle' }).click();

    const row = page.getByRole('row', { name: new RegExp(model) });
    const thumb = row.locator('img');
    await expect(thumb).toHaveAttribute('src', /paddle-photos\/.+\/thumb$/);
    await expect.poll(() => dimensions(thumb)).toEqual([640, 320]);

    const shop = await page.context().newPage();
    await shop.goto('/paddles');
    const cardPhoto = shop.getByAltText(model, { exact: true }).first();
    await expect(cardPhoto).toHaveAttribute('src', await thumb.getAttribute('src'));
    await cardPhoto.click();
    const full = shop.getByRole('link', { name: 'Open full-size paddle photo' });
    await expect(full).toHaveAttribute('href', /paddle-photos\/.+\/detail$/);
    await expect.poll(() => dimensions(full.locator('img'))).toEqual([2000, 1000]);
    await row.getByRole('button', { name: 'Hide from shop' }).click();
    await expect(row.getByText('Draft', { exact: true })).toBeVisible();
    await shop.reload();
    await expect(shop.getByText(/All Available/).first()).toBeVisible();
    await expect(shop.getByAltText(model)).toHaveCount(0);
    await row.getByRole('button', { name: 'Publish', exact: true }).click();
    await expect(row.getByText('Published', { exact: true })).toBeVisible();
    await shop.reload();
    await expect(cardPhoto).toBeVisible();
    await shop.close();

    await row.getByRole('button', { name: 'Edit' }).click();
    await expect(preview).toHaveAttribute('src', /paddle-photos\/.+\/detail$/);
    await choose(400);
    await expect.poll(() => dimensions(preview)).toEqual([400, 200]);
    await page.getByRole('button', { name: 'Save Changes' }).click();
    await expect.poll(() => dimensions(thumb)).toEqual([400, 200]);
    await row.getByRole('button', { name: 'Edit' }).click();
    await page.getByRole('button', { name: 'Remove photo', exact: true }).click();
    await expect(page.getByLabel('Product Photo URL (optional)')).toBeVisible();
    await page.getByRole('button', { name: 'Save Changes' }).click();
    await expect(preview).toHaveCount(0);
    await expect(thumb).toHaveCount(0);
    await expect(row).toBeVisible();
  });

  test('create a paddle, sell one at the counter, see it in the ledger', async ({ page }) => {
    const model = `Test Paddle ${Date.now()}`;
    await tab(page, 'Paddles & Orders');
    await page.getByRole('button', { name: 'Add Paddle Model' }).click();
    await page.getByPlaceholder('e.g. PT Sample Paddle Apex').fill(model);
    await page.getByLabel('Price in PHP').fill('4500');
    await page.getByLabel('Stock quantity').fill('3');
    await page.getByRole('button', { name: 'Create Paddle' }).click();
    const row = page.getByRole('row', { name: new RegExp(model) });
    await expect(row.getByText('3 units')).toBeVisible();

    await row.getByRole('button', { name: 'Sell' }).click();
    await page.getByRole('button', { name: 'Record Sale' }).click();
    await expect(row.getByText('2 units')).toBeVisible();

    await tab(page, 'Transactions');
    await expect(page.getByText(`${model} × 1`).first()).toBeVisible();
  });

  test('add and end a closure', async ({ page }) => {
    await tab(page, 'Closures');
    await page.getByRole('button', { name: 'Add Court Closure' }).click();
    await page.getByLabel('Closure start time').selectOption('20:00');
    await page.getByLabel('Closure end time').selectOption('24:00');
    await page.getByRole('button', { name: /Confirm & Apply Closure/ }).click();
    await expect(page.getByText(/Active Closures/)).toBeVisible();
  });

  test('analytics renders from the ledger', async ({ page }) => {
    await tab(page, 'Analytics');
    await expect(page.getByText(/Paid Revenue/)).toBeVisible();
    await expect(page.getByText('Paid by Method')).toBeVisible();
  });
});
