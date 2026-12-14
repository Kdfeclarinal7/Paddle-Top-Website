import { test, expect, signInAs } from './fixtures.mjs';
import { localStack } from '../local-stack.mjs';

test('customer reserves a paddle and sees the pickup deadline', async ({ page }) => {
  const name = `Pickup Paddle ${Date.now()}`;
  const { admin } = await localStack();
  const { error } = await admin.from('paddle_products').insert({
    slug: name.toLowerCase().replace(/\s+/g, '-'), name, price_php: 3000, stock_quantity: 2, visible: true,
  });
  if (error) throw error;

  await signInAs(page, 'customer');
  await page.goto('/paddles');
  const card = page.locator('div').filter({ hasText: name }).filter({ has: page.getByRole('button', { name: /Buy Now/ }) }).last();
  await card.getByRole('button', { name: /Buy Now/ }).click();
  await page.getByPlaceholder('e.g. Maria Santos').fill('Test Buyer');
  await page.getByPlaceholder('0917 123 4567').fill('0917 000 0000');
  await page.getByRole('button', { name: /Review Order/ }).click();
  await expect(page.getByText(/Pick up and pay within 24 hours/)).toBeVisible();
  await page.getByRole('button', { name: /Reserve for Pickup/ }).click();
  await expect(page.getByText(/Pick up and pay by .*, or the reservation is released\./)).toBeVisible();

  await page.goto('/account');
  await expect(page.getByText(name)).toBeVisible();
  await expect(page.getByText(/Pick up and pay by/)).toBeVisible();
});
