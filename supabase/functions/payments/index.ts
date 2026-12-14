// Customer-facing checkout endpoint. Actions:
//   start  { hold_id }      -> create/reuse a PayMongo hosted checkout for the caller's hold
//   status { checkout_id }  -> authoritative PayMongo check (covers delayed webhooks)
//   cancel { checkout_id }  -> expire the PayMongo session so it cannot be paid later
// Amounts and payment status always come from the database / PayMongo, never the browser.
import { admin, json, paymentsConfigured, paymongo, syncPaidCheckout } from '../_shared/payments.ts';

// Bearer-token auth (no cookies), so a wildcard origin is safe here.
const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};
const reply = (body: unknown, status = 200) => json(body, status, CORS);

const SITE_URL = (Deno.env.get('SITE_URL') ?? '').replace(/\/$/, '');
const METHODS = (Deno.env.get('PAYMONGO_PAYMENT_METHODS') ?? 'card,gcash,qrph')
  .split(',').map((m) => m.trim()).filter(Boolean);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function ownCheckout(userId: string, checkoutId: string) {
  const { data } = await admin.from('payment_checkouts')
    .select('id, provider_checkout_id, status, customer_user_id')
    .eq('id', checkoutId).maybeSingle();
  return data && data.customer_user_id === userId ? data : null;
}

async function checkoutJson(checkoutId: string) {
  const res = await admin.from('payment_checkouts')
    .select('id, status, reconciliation_reason, checkout_url, reservation_id, amount_php, court_reservations(reference_code, starts_at, ends_at, total_price_php, courts(name))')
    .eq('id', checkoutId).single();
  return res.data;
}

// PayMongo sessions never expire by themselves. Once the hold behind an open
// checkout has ended, expire the session so it cannot be paid late; if PayMongo
// refuses because it is already paid/processing, record the payment instead.
async function retireIfHoldEnded(checkoutId: string) {
  const { data } = await admin.from('payment_checkouts')
    .select('id, status, provider_checkout_id, booking_holds(status, expires_at)')
    .eq('id', checkoutId).single();
  const hold = data?.booking_holds as unknown as { status: string; expires_at: string } | null;
  if (!data || data.status !== 'open' || !hold) return;
  if (hold.status === 'active' && Date.parse(hold.expires_at) > Date.now()) return;
  if (data.provider_checkout_id) {
    const expired = await paymongo(`/v1/checkout_sessions/${data.provider_checkout_id}/expire`, { method: 'POST' });
    if (!expired.ok) return void await syncPaidCheckout(data.provider_checkout_id);
  }
  await admin.rpc('payment_mark_expired', { p_checkout_id: data.id });
}

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  if (req.method !== 'POST') return reply({ error: 'Method not allowed' }, 405);
  if (!paymentsConfigured() || !SITE_URL) {
    return reply({ error: 'Online payment is not configured yet.' }, 503);
  }

  const token = (req.headers.get('Authorization') ?? '').replace(/^Bearer\s+/i, '');
  const { data: auth } = await admin.auth.getUser(token);
  const user = auth?.user;
  if (!user) return reply({ error: 'Sign in is required.' }, 401);

  let body: { action?: string; hold_id?: string; checkout_id?: string };
  try { body = await req.json(); } catch { return reply({ error: 'Invalid request' }, 400); }

  try {
    if (body.action === 'start') {
      if (!UUID.test(body.hold_id ?? '')) return reply({ error: 'Invalid hold' }, 400);
      const { data: checkout, error } = await admin.rpc('payment_begin_checkout', {
        p_user_id: user.id, p_hold_id: body.hold_id,
      });
      if (error) return reply({ error: error.message }, 409);
      if (checkout.status !== 'open' || checkout.checkout_url) {
        await retireIfHoldEnded(checkout.id);
        return reply(await checkoutJson(checkout.id));
      }

      const hold = checkout.hold;
      const when = new Date(hold.starts_at).toLocaleString('en-PH', {
        timeZone: 'Asia/Manila', dateStyle: 'medium', timeStyle: 'short',
      });
      const created = await paymongo('/v2/checkout_sessions', {
        method: 'POST',
        body: JSON.stringify({ data: { attributes: {
          line_items: [{
            name: `PADDLE TOP ${hold.court_name} court booking, ${when}`,
            amount: Math.round(Number(checkout.amount_php) * 100),
            currency: 'PHP',
            quantity: 1,
          }],
          payment_method_types: METHODS,
          success_url: `${SITE_URL}/booking?checkout=${checkout.id}`,
          cancel_url: `${SITE_URL}/booking?checkout=${checkout.id}&cancelled=1`,
          reference_number: checkout.id,
          send_email_receipt: true,
          metadata: { checkout_id: checkout.id, hold_id: hold.id },
        } } }),
      });
      const session = created.body?.data;
      if (!created.ok || !session?.id || !session?.attributes?.checkout_url) {
        console.error('PayMongo checkout creation failed', created.status, JSON.stringify(created.body?.errors ?? ''));
        return reply({ error: 'Could not start payment. Please try again.' }, 502);
      }
      const { data: stored, error: attachError } = await admin.rpc('payment_attach_checkout', {
        p_checkout_id: checkout.id,
        p_provider_checkout_id: session.id,
        p_checkout_url: session.attributes.checkout_url,
        p_livemode: session.attributes.livemode ?? null,
      });
      if (attachError) throw new Error(attachError.message);
      if (stored.provider_checkout_id !== session.id || stored.status !== 'open') {
        // A concurrent start attached first, or a cancel won the race: retire our session.
        await paymongo(`/v1/checkout_sessions/${session.id}/expire`, { method: 'POST' });
      }
      return reply(await checkoutJson(checkout.id));
    }

    if (body.action === 'status' || body.action === 'cancel') {
      if (!UUID.test(body.checkout_id ?? '')) return reply({ error: 'Invalid checkout' }, 400);
      const own = await ownCheckout(user.id, body.checkout_id!);
      if (!own) return reply({ error: 'Checkout not found' }, 404);

      if (own.status === 'open' && own.provider_checkout_id) {
        if (body.action === 'cancel') {
          const expired = await paymongo(`/v1/checkout_sessions/${own.provider_checkout_id}/expire`, { method: 'POST' });
          if (expired.ok) {
            await admin.rpc('payment_mark_expired', { p_checkout_id: own.id });
          } else {
            // Already paid or a payment is processing: record it if paid.
            await syncPaidCheckout(own.provider_checkout_id);
          }
        } else {
          await syncPaidCheckout(own.provider_checkout_id);
          await retireIfHoldEnded(own.id);
        }
      } else if (own.status === 'open' && body.action === 'cancel') {
        await admin.rpc('payment_mark_expired', { p_checkout_id: own.id });
      }
      return reply(await checkoutJson(own.id));
    }

    return reply({ error: 'Unknown action' }, 400);
  } catch (e) {
    console.error('payments function error', e instanceof Error ? e.message : e);
    return reply({ error: 'Payment service error. Please try again.' }, 500);
  }
});
