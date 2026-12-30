// Manual QR payments and time-of-day pricing against the LOCAL stack.
// The QR image and proofs are a 1x1 test PNG, uploaded like the owner/customer would.
import { test, expect, signInAs, isMobile } from './fixtures.mjs';
import { localStack, owner, setupVenue } from '../local-stack.mjs';

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
const proof = () => ({ name: 'receipt.png', mimeType: 'image/png', buffer: PNG });
const call = async (client, fn, args) => {
  const { data, error } = await client.rpc(fn, args);
  if (error) throw error;
  return data;
};

test.beforeAll(async () => {
  const o = await owner();
  await call(o.client, 'admin_set_rate_periods', { p_periods: [
    { start_time: '08:00', end_time: '16:00', hourly_rate_php: 200 },
    { start_time: '16:00', end_time: '24:00', hourly_rate_php: 300 },
  ] });
  const path = `test-${Date.now()}.png`;
  const up = await o.client.storage.from('payment-qr').upload(path, PNG, { contentType: 'image/png' });
  if (up.error) throw up.error;
  const { data: existing } = await o.client.from('payment_qr_accounts').select('id').eq('label', 'GCash (test)').maybeSingle();
  await call(o.client, 'admin_save_qr_account', {
    p_id: existing?.id ?? null, p_label: 'GCash (test)', p_account_name: 'Paddle Top Test',
    p_image_path: path, p_enabled: true, p_sort_order: 0,
  });
  await call(o.client, 'admin_set_payment_settings', { p_mode: 'manual_qr', p_payment_window_minutes: 30, p_verify_window_minutes: 120 });
});
test.afterAll(async () => { await setupVenue(); });

// A random day ahead keeps repeated local runs from colliding on the same hours.
async function openBookingDay(page) {
  await page.goto('/booking');
  for (let i = 2 + Math.floor(Math.random() * 9); i > 0; i--) await page.getByRole('button', { name: 'Next Day' }).click();
}
const row = (page, range) => page.getByRole('row').filter({ hasText: range });

async function holdAndOpenQr(page, range) {
  await row(page, range).getByRole('button', { name: /^Available/ }).first().click();
  await page.getByRole('button', { name: 'Continue to Reserve' }).first().click();
  await page.getByRole('button', { name: 'Pay by QR (GCash / bank)' }).click();
  await page.getByLabel(/I have read and agree to the booking policy/).check();
  await page.getByRole('button', { name: 'Show QR code' }).click();
  await expect(page.getByRole('img', { name: 'GCash (test) QR code' })).toBeVisible();
  return (await page.getByTestId('payment-code').innerText()).trim();
}

async function sendProof(page, amount) {
  await page.getByLabel('Reference number').fill(`GC${Date.now()}${Math.floor(Math.random() * 1e4)}`);
  await page.getByLabel('Amount you sent (₱)').fill(String(amount));
  await page.getByLabel(/Screenshot/).setInputFiles(proof());
  await page.getByRole('button', { name: /Send (payment proof|another payment)/ }).click();
  await expect(page.getByLabel('Reference number')).toHaveValue(''); // form clears once the proof is recorded
}

test('rates follow the time of day and the 11 PM hour can be held', async ({ page }, testInfo) => {
  test.skip(isMobile(testInfo), 'desktop grid flow');
  await signInAs(page, 'customer');
  await openBookingDay(page);
  await expect(row(page, '3:00 PM – 4:00 PM').getByRole('button', { name: /₱200/ }).first()).toBeVisible();
  await expect(row(page, '4:00 PM – 5:00 PM').getByRole('button', { name: /₱300/ }).first()).toBeVisible();
  await row(page, '11:00 PM – 12:00 AM').getByRole('button', { name: /^Available/ }).first().click();
  await expect(page.getByText('1 × ₱300').first()).toBeVisible();
  await page.getByRole('button', { name: 'Continue to Reserve' }).first().click();
  const hold = page.getByRole('region', { name: 'Active court hold' });
  await expect(hold.getByText('11:00 PM – 12:00 AM')).toBeVisible();
  await expect(hold.getByText('₱300.00')).toBeVisible();
  await page.getByRole('button', { name: 'Release Hold' }).click();
  await expect(hold).toHaveCount(0);
});

test('QR payment: proof, owner confirms in the Owner Desk, booking confirmed', async ({ page, browser }, testInfo) => {
  test.skip(isMobile(testInfo), 'desktop grid flow');
  test.setTimeout(120_000);
  await signInAs(page, 'customer');
  await openBookingDay(page);
  const code = await holdAndOpenQr(page, '10:00 AM – 11:00 AM');
  await sendProof(page, 200);
  await expect(page.getByText('Proof received.')).toBeVisible();

  const desk = await (await browser.newContext({ viewport: { width: 1366, height: 900 } })).newPage();
  await signInAs(desk, 'owner');
  await desk.goto('/admin?tab=payments');
  const card = desk.getByRole('listitem').filter({ hasText: code });
  await expect(card.getByText('Proof sent')).toBeVisible();
  await card.getByLabel('Amount that arrived in your account (₱)').fill('200');
  await card.getByRole('button', { name: 'Confirm received' }).click();
  await expect(card).toHaveCount(0);
  await desk.context().close();

  await expect(page.getByText('Booking confirmed')).toBeVisible({ timeout: 30_000 }); // customer page polls every 20 s
});

test('underpaid QR payment asks for a top-up, then confirms', async ({ page }, testInfo) => {
  test.skip(isMobile(testInfo), 'desktop grid flow');
  test.setTimeout(120_000);
  const o = await owner();
  await signInAs(page, 'customer');
  await openBookingDay(page);
  const code = await holdAndOpenQr(page, '11:00 AM – 12:00 PM');
  await sendProof(page, 100);
  const { data: payment, error } = await o.client.from('manual_payments').select('id').eq('payment_code', code).single();
  if (error) throw error;
  await call(o.client, 'admin_confirm_manual_payment', { p_payment_id: payment.id, p_received_amount: 100, p_method: 'gcash', p_expected_received_total: 0 });

  await expect(page.getByText('The venue received ₱100.00 of ₱200.00')).toBeVisible({ timeout: 30_000 });
  await sendProof(page, 100);
  await call(o.client, 'admin_confirm_manual_payment', { p_payment_id: payment.id, p_received_amount: 100, p_method: 'gcash', p_expected_received_total: 100 });
  await expect(page.getByText('Booking confirmed')).toBeVisible({ timeout: 30_000 });
});

test('pasalo: the holder shares a code and another player takes the booking', async ({ page, browser }, testInfo) => {
  test.skip(isMobile(testInfo), 'one viewport is enough for the transfer flow');
  const o = await owner();
  const holder = await signInAs(page, 'customer');
  // A paid booking, made through the same RPCs the QR screens use.
  const day = new Date(Date.now() + (20 + Math.floor(Math.random() * 300)) * 86400000)
    .toLocaleDateString('en-CA', { timeZone: 'Asia/Manila' });
  const hold = await call(holder.client, 'create_booking_hold',
    { p_court_id: 'court-1', p_date: day, p_start_time: '09:00', p_end_time: '10:00' });
  const { data: acct } = await o.client.from('payment_qr_accounts').select('id').eq('label', 'GCash (test)').single();
  const pay = await call(holder.client, 'begin_manual_payment', { p_hold_id: hold.id, p_qr_account_id: acct.id, p_policy_accepted: true });
  const proofPath = `${holder.user.id}/pasalo-${Date.now()}.png`;
  const up = await holder.client.storage.from('payment-proofs').upload(proofPath, PNG, { contentType: 'image/png' });
  if (up.error) throw up.error;
  await call(holder.client, 'submit_manual_payment',
    { p_payment_id: pay.id, p_payer_reference: `PAS${Date.now()}`, p_reported_amount: 200, p_proof_path: proofPath });
  await call(o.client, 'admin_confirm_manual_payment', { p_payment_id: pay.id, p_received_amount: 200, p_method: 'gcash', p_expected_received_total: 0 });

  await page.goto('/account');
  await page.getByRole('button', { name: 'Pasalo / Transfer booking' }).first().click();
  const code = (await page.getByLabel('Transfer code').innerText()).trim();
  expect(code).toMatch(/^[0-9A-F]{4}(-[0-9A-F]{4}){3}$/);

  const other = await (await browser.newContext({ viewport: { width: 1366, height: 900 } })).newPage();
  await signInAs(other, 'customer');
  await other.goto(`/pasalo?code=${code}`);
  await expect(other.getByText('From Test')).toBeVisible();
  await other.getByRole('button', { name: 'Accept booking' }).click();
  await expect(other.getByText('The booking is yours.')).toBeVisible();
  await other.context().close();

  await page.reload();
  await expect(page.getByText(/Transferred to Test on/)).toBeVisible();
});

test('one QR receipt confirms different hours on two courts with one reference', async ({ page, browser }, testInfo) => {
  test.setTimeout(120_000);
  const mobile = isMobile(testInfo);
  await signInAs(page, 'customer');
  await openBookingDay(page);
  await expect(page.getByText(/pay once by QR/)).toBeVisible();
  const slot = (court, hour) => page.locator(`button[data-court="court-${court}"][data-time="${hour}:00"]:visible`);
  const tab = id => page.getByRole('button', { name: new RegExp('^Court ' + id) }).first();
  if (mobile) await tab(3).click();
  await slot(3, 15).click();
  await slot(3, 16).click();
  if (mobile) await tab(4).click();
  await slot(4, 17).click();
  await page.getByRole('button', { name: 'Remove Court 4', exact: true }).click();
  await slot(4, 17).click();
  if (mobile) await tab(3).click();
  await expect(slot(3, 15)).toHaveAttribute('aria-pressed', 'true');
  await page.getByRole('button', { name: 'Continue to Reserve' }).first().click();
  const hold = page.getByRole('region', { name: 'Active court hold' });
  await expect(hold.getByText('₱800.00')).toBeVisible();
  await page.reload();
  await expect(hold.getByTestId('court-breakdown')).toContainText('Court 3 · 3:00 PM – 5:00 PM');
  await expect(hold.getByTestId('court-breakdown')).toContainText('Court 4 · 5:00 PM – 6:00 PM');
  if (mobile) {
    await page.getByRole('button', { name: 'Release Hold' }).click();
    await expect(hold).toHaveCount(0);
    return;
  }
  await page.getByRole('button', { name: 'Pay by QR (GCash / bank)' }).click();
  await page.getByLabel(/I have read and agree to the booking policy/).check();
  await page.getByRole('button', { name: 'Show QR code' }).click();
  const code = (await page.getByTestId('payment-code').innerText()).trim();
  await sendProof(page, 800);
  await expect(page.getByText('Proof received.')).toBeVisible();
  const desk = await (await browser.newContext({ viewport: { width: 1366, height: 900 } })).newPage();
  await signInAs(desk, 'owner');
  await desk.goto('/admin?tab=payments');
  const card = desk.getByRole('listitem').filter({ hasText: code });
  await expect(card.getByTestId('court-breakdown')).toContainText('Court 4');
  await card.getByLabel('Amount that arrived in your account (₱)').fill('800');
  await card.getByRole('button', { name: 'Confirm received' }).click();
  await expect(card).toHaveCount(0);
  await desk.context().close();
  await expect(page.getByText('Booking confirmed')).toBeVisible({ timeout: 30_000 });
  const ref = (await page.getByLabel('QR payment', { exact: true }).innerText()).match(/PT-[A-Z0-9-]+/)[0];
  await page.goto('/account');
  await expect(page.getByText('Group ref ' + ref, { exact: true })).toHaveCount(2);
});

test('paddle QR: resume, send proof, verify once and collect without another charge', async ({ page, browser }) => {
  test.setTimeout(120_000);
  const name = `QR Paddle ${Date.now()}`;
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
  await expect(page.getByRole('radio', { name: 'Pay at Pickup' })).toBeChecked();
  await page.getByRole('radio', { name: /Pay by QR.*GCash \(test\)/ }).check();
  await page.getByRole('button', { name: 'Reserve & show QR' }).click();
  await expect(page.getByRole('img', { name: 'GCash (test) QR code' })).toBeVisible();
  const code = (await page.getByTestId('payment-code').innerText()).trim();

  await page.goto('/account');
  await page.getByRole('button', { name: 'View QR payment' }).click();
  await expect(page.getByTestId('payment-code')).toHaveText(code);
  await page.getByLabel('Reference number').fill(`SHOP${Date.now()}`);
  await page.getByLabel('Amount you sent (₱)').fill('3000');
  await page.getByLabel(/Screenshot/).setInputFiles(proof());
  await page.getByRole('button', { name: 'Send payment proof' }).click();
  await expect(page.getByText('Proof received.')).toBeVisible();
  await expect(page.getByTestId('payment-code')).toHaveCount(0);

  const desk = await (await browser.newContext({ viewport: { width: 1366, height: 900 } })).newPage();
  try {
    await signInAs(desk, 'owner');
    await desk.goto('/admin?tab=paddles');
    await desk.getByRole('button', { name: /Customer Pickup Orders/ }).click();
    const order = desk.getByRole('row').filter({ hasText: name });
    await expect(order).toContainText(code);
    await expect(order.getByText('Record Payment')).toHaveCount(0);
    await desk.goto('/admin?tab=payments');
    const review = desk.getByRole('listitem').filter({ hasText: code });
    await expect(review).toContainText(name);
    await review.getByLabel('Amount that arrived in your account (₱)').fill('3000');
    await review.getByRole('button', { name: 'Confirm received' }).click();
    await expect(review).toHaveCount(0);
    await desk.goto('/admin?tab=paddles');
    await desk.getByRole('button', { name: /Customer Pickup Orders/ }).click();
    await order.getByRole('button', { name: 'Mark Ready' }).click();
    await order.getByRole('button', { name: 'Mark Picked Up' }).click();
    await expect(order).toContainText('Completed');
  } finally {
    await desk.context().close();
  }
  await page.reload();
  await page.getByRole('button', { name: 'View QR payment' }).click();
  await expect(page.getByText('Paddle payment confirmed')).toBeVisible();
  const { data: product } = await admin.from('paddle_products').select('stock_quantity').eq('name', name).single();
  expect(product.stock_quantity).toBe(1);
});

test('owner colors share a card, switch stock and price, and follow checkout', async ({ page }) => {
  const model = 'Color test ' + Date.now();
  await signInAs(page, 'owner');
  await page.goto('/admin?tab=paddles');
  await page.getByRole('button', { name: 'Add Paddle Model' }).click();
  await page.getByPlaceholder('e.g. PT Sample Paddle Apex').fill(model);
  await page.getByLabel('Sell this paddle by color').check();
  await page.getByLabel('Color name').fill('Pearl');
  await page.getByLabel('Price in PHP').fill('1500');
  await page.getByRole('button', { name: 'Create Paddle' }).click();
  const row = page.getByRole('row').filter({ hasText: model });
  await row.getByRole('button', { name: /Add color/ }).click();
  await page.getByLabel('Color name').fill('Ruby');
  await page.getByLabel('Stock quantity').fill('2');
  await page.getByLabel(/Color price override/).fill('1750');
  await page.getByRole('button', { name: 'Save Color' }).click();
  await expect(row).toHaveCount(2);
  await page.goto('/paddles');
  await expect(page.getByRole('heading', { name: model, exact: true })).toHaveCount(1);
  const card = page.locator('div').filter({ hasText: model }).filter({ has: page.getByRole('group', { name: 'Choose color' }) }).filter({ has: page.getByRole('button', { name: 'Specs & Details' }) }).last();
  await expect(card.getByRole('button', { name: 'Ruby' })).toHaveAttribute('aria-pressed','true');
  await card.getByRole('button', { name: /Pearl/ }).click();
  await expect(card.getByRole('button', { name: 'Sold Out', exact: true })).toBeDisabled();
  await card.getByRole('button', { name: 'Specs & Details' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('button', { name: 'Ruby' }).click();
  await expect(dialog.getByText('₱1,750')).toBeVisible();
  await dialog.getByRole('button', { name: 'Buy Now' }).click();
  await expect(page.getByText(model + ' — Ruby', { exact: true }).first()).toBeVisible();
});
