// PayMongo webhook receiver (verify_jwt = false; authenticated by signature).
// 1. Verify Paymongo-Signature over the raw body before acting on anything.
// 2. Only checkout_session.payment.paid is handled; the session is then
//    re-fetched from PayMongo so the stored amount/status are authoritative.
// 3. payment_record_paid is idempotent, so duplicate or replayed deliveries
//    cannot create duplicate reservations or ledger rows.
// Non-2xx responses make PayMongo retry, so processing errors return 500.
import { isLiveKey, json, paymentsConfigured, syncPaidCheckout, verifySignature } from '../_shared/payments.ts';

const WEBHOOK_SECRET = Deno.env.get('PAYMONGO_WEBHOOK_SECRET') ?? '';

Deno.serve(async (req) => {
  if (req.method !== 'POST') return json({ error: 'Method not allowed' }, 405);
  if (!paymentsConfigured() || !WEBHOOK_SECRET) return json({ error: 'Not configured' }, 503);

  const raw = await req.text();
  const valid = await verifySignature(raw, req.headers.get('Paymongo-Signature'), WEBHOOK_SECRET, isLiveKey());
  if (!valid) return json({ error: 'Invalid signature' }, 401);

  let event: any;
  try { event = JSON.parse(raw); } catch { return json({ error: 'Invalid JSON' }, 400); }

  // PayMongo documents two envelope shapes; read both.
  const data = event?.data ?? {};
  const type = data.attributes?.type ?? data.type;
  const session = data.attributes?.data ?? data.data;
  if (type !== 'checkout_session.payment.paid') return json({ received: true, ignored: type ?? null });
  if (typeof session?.id !== 'string') return json({ error: 'Missing checkout session' }, 400);

  try {
    const result = await syncPaidCheckout(session.id, { id: String(data.id ?? `${type}:${session.id}`), type });
    // The event says paid but PayMongo's session does not show it yet: answer
    // non-2xx so PayMongo retries instead of the payment going unrecorded.
    if (!result) return json({ error: 'Payment not visible yet' }, 503);
    return json({ received: true, status: result.status });
  } catch (e) {
    console.error('webhook processing failed', e instanceof Error ? e.message : e);
    return json({ error: 'Processing failed' }, 500);
  }
});
