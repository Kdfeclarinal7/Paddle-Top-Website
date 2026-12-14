// Payment integration test against the LOCAL Supabase stack + PayMongo simulator.
// Prereqs: `npx supabase start`, `node tests/e2e/mock-paymongo.mjs`,
// `npx supabase functions serve --env-file tests/e2e/functions.test.env`.
// Run: node tests/e2e/payments.integration.mjs
// This is a SIMULATED provider test, not a PayMongo sandbox test.
import assert from 'node:assert/strict';
import { localStack, setupVenue, newCustomer } from './local-stack.mjs';

const MOCK = 'http://localhost:4010';
const { url, admin } = await localStack();
await setupVenue();

const day = new Date(Date.now() + (40 + Math.floor(Math.random() * 300)) * 86400000)
  .toLocaleDateString('en-CA', { timeZone: 'Asia/Manila' });
const court = `court-${1 + Math.floor(Math.random() * 4)}`;

async function call(token, body) {
  const res = await fetch(`${url}/functions/v1/payments`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  return { status: res.status, body: await res.json() };
}
async function holdAndStart(customer, start, end) {
  const { data: hold, error } = await customer.client.rpc('create_booking_hold', {
    p_court_id: court, p_date: day, p_start_time: start, p_end_time: end,
  });
  assert.ifError(error);
  const started = await call(customer.token, { action: 'start', hold_id: hold.id });
  assert.equal(started.status, 200, JSON.stringify(started.body));
  assert.match(started.body.checkout_url, /^http:\/\/localhost:4010\/checkout\/cs_mock_/);
  return { hold, checkout: started.body };
}
const sessionId = (checkout) => checkout.checkout_url.split('/').pop();
const pay = (checkout, webhook = true) =>
  fetch(`${MOCK}/checkout/${sessionId(checkout)}/pay${webhook ? '' : '?webhook=0'}`,
    { method: 'POST', redirect: 'manual' });

// 1. Unauthenticated requests are rejected.
assert.equal((await call('not-a-token', { action: 'start', hold_id: crypto.randomUUID() })).status, 401);

// 2. Happy path: webhook confirms; repeat start reuses the same checkout.
const a = await newCustomer('pay-a');
const first = await holdAndStart(a, '10:00', '12:00');
assert.equal(Number(first.checkout.amount_php), 1000);
const again = await call(a.token, { action: 'start', hold_id: first.hold.id });
assert.equal(again.body.checkout_url, first.checkout.checkout_url, 'repeat start must reuse session');
// An early "paid" event (session not paid yet) must ask PayMongo to retry.
const early = await (await fetch(`${MOCK}/test/replay/${sessionId(first.checkout)}`, { method: 'POST' })).json();
assert.equal(early.status, 503, 'early paid event must be retried, not acknowledged');
const payRes = await pay(first.checkout);
assert.equal(payRes.status, 303);
assert.match(payRes.headers.get('location'), new RegExp(`/booking\\?checkout=${first.checkout.id}$`));
const status1 = await call(a.token, { action: 'status', checkout_id: first.checkout.id });
assert.equal(status1.body.status, 'paid', JSON.stringify(status1.body));
assert.match(status1.body.court_reservations.reference_code, /^PT-[0-9A-F]{8}$/);

// 3. Duplicate webhook delivery is harmless; forged signature is rejected.
const replay = await (await fetch(`${MOCK}/test/replay/${sessionId(first.checkout)}`, { method: 'POST' })).json();
assert.equal(replay.status, 200);
// A legitimate retry/resend signed long ago is still processed (idempotently).
const oldT = Math.floor(Date.now() / 1000) - 10 * 86400;
const oldDelivery = await (await fetch(`${MOCK}/test/replay/${sessionId(first.checkout)}?t=${oldT}`, { method: 'POST' })).json();
assert.equal(oldDelivery.status, 200, 'old but validly signed delivery must be accepted');
const forged = await (await fetch(`${MOCK}/test/forge/${sessionId(first.checkout)}`, { method: 'POST' })).json();
assert.equal(forged.status, 401);
const { data: ledger } = await admin.from('financial_transactions')
  .select('id').eq('reservation_id', status1.body.reservation_id);
assert.equal(ledger.length, 1, 'duplicate webhook must not duplicate ledger rows');

// 4. Another customer cannot read or cancel someone else's checkout.
const b = await newCustomer('pay-b');
assert.equal((await call(b.token, { action: 'status', checkout_id: first.checkout.id })).status, 404);

// 5. Webhook never arrives: the status check confirms with PayMongo directly.
const delayed = await holdAndStart(b, '14:00', '15:00');
await pay(delayed.checkout, false);
const { data: before } = await admin.from('payment_checkouts').select('status').eq('id', delayed.checkout.id).single();
assert.equal(before.status, 'open');
const status2 = await call(b.token, { action: 'status', checkout_id: delayed.checkout.id });
assert.equal(status2.body.status, 'paid', JSON.stringify(status2.body));

// 6. Cancelled checkout: session expired at the provider, cannot be paid later.
const c = await newCustomer('pay-c');
const cancelled = await holdAndStart(c, '16:00', '17:00');
const cancelRes = await call(c.token, { action: 'cancel', checkout_id: cancelled.checkout.id });
assert.equal(cancelRes.body.status, 'expired');
assert.equal((await pay(cancelled.checkout)).status, 400, 'expired session must refuse payment');
const { data: released } = await c.client.rpc('release_booking_hold', { p_hold_id: cancelled.hold.id });
assert.equal(released.status, 'released');

// 6. Abandoned checkout: once the hold has ended, a status check expires the
//    PayMongo session so it can no longer be paid late.
const d = await newCustomer('pay-d');
const abandoned = await holdAndStart(d, '18:00', '19:00');
await admin.from('booking_holds').update({
  created_at: new Date(Date.now() - 2 * 3600000).toISOString(),
  expires_at: new Date(Date.now() - 3600000).toISOString(),
}).eq('id', abandoned.hold.id);
const stale = await call(d.token, { action: 'status', checkout_id: abandoned.checkout.id });
assert.equal(stale.body.status, 'expired', JSON.stringify(stale.body));
assert.equal((await pay(abandoned.checkout)).status, 400, 'session of an ended hold must refuse payment');
assert.equal(stale.body.resolution_note, undefined, 'internal fields must not reach the browser');

console.log('Payment integration (simulated provider): all checks passed');
