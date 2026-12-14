// Shared server-side helpers for the PayMongo Edge Functions.
// Secrets come only from Edge Function environment variables.
import { createClient } from 'npm:@supabase/supabase-js@2.79.0';

export const PAYMONGO_API = Deno.env.get('PAYMONGO_API_BASE') ?? 'https://api.paymongo.com';
const SECRET_KEY = Deno.env.get('PAYMONGO_SECRET_KEY') ?? '';

export const paymentsConfigured = () => SECRET_KEY.startsWith('sk_');
export const isLiveKey = () => SECRET_KEY.startsWith('sk_live_');

function serviceKey(): string {
  const keys = Deno.env.get('SUPABASE_SECRET_KEYS');
  if (keys) return JSON.parse(keys).default;
  return Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
}

export const admin = createClient(Deno.env.get('SUPABASE_URL')!, serviceKey(), {
  auth: { persistSession: false, autoRefreshToken: false },
});

export async function paymongo(path: string, init: RequestInit = {}) {
  const res = await fetch(PAYMONGO_API + path, {
    ...init,
    headers: {
      Authorization: 'Basic ' + btoa(SECRET_KEY + ':'),
      'Content-Type': 'application/json',
      Accept: 'application/json',
      ...(init.headers ?? {}),
    },
  });
  const body = await res.json().catch(() => ({}));
  return { ok: res.ok, status: res.status, body };
}

// Retrieves the checkout session from PayMongo (authoritative) and, if it has a
// paid payment, records it. Returns the stored checkout JSON or null if unpaid.
export async function syncPaidCheckout(
  providerCheckoutId: string,
  event?: { id: string; type: string },
) {
  const session = await paymongo(`/v1/checkout_sessions/${encodeURIComponent(providerCheckoutId)}`);
  if (!session.ok) throw new Error(`PayMongo session lookup failed (${session.status})`);
  const attrs = session.body?.data?.attributes ?? {};
  const paid = (attrs.payments ?? []).find((p: any) => p?.attributes?.status === 'paid');
  if (!paid) return null;
  const { data, error } = await admin.rpc('payment_record_paid', {
    p_provider_checkout_id: providerCheckoutId,
    p_provider_payment_id: paid.id,
    p_amount_centavos: paid.attributes.amount,
    p_currency: paid.attributes.currency,
    p_method: paid.attributes.source?.type ?? null,
    p_livemode: attrs.livemode ?? null,
    p_event_id: event?.id ?? null,
    p_event_type: event?.type ?? null,
  });
  if (error) throw new Error(error.message);
  return data;
}

// Paymongo-Signature: t=<ts>,te=<test sig>,li=<live sig>; HMAC-SHA256 over "<t>.<raw body>".
export async function verifySignature(rawBody: string, header: string | null, secret: string, live: boolean) {
  if (!header || !secret) return false;
  const parts = Object.fromEntries(header.split(',').map((kv) => {
    const i = kv.indexOf('=');
    return [kv.slice(0, i).trim(), kv.slice(i + 1).trim()];
  }));
  const expected = live ? parts.li : parts.te;
  // No max-age check on t: PayMongo retries failed deliveries up to 12 times with
  // backoff and allows dashboard resends for 2 weeks, without documenting whether t
  // is re-issued. Replays are harmless: each delivery re-fetches the session from
  // PayMongo and payment_record_paid is idempotent per checkout and event id.
  if (!/^\d+$/.test(parts.t ?? '') || !expected) return false;
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret),
    { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const mac = new Uint8Array(await crypto.subtle.sign('HMAC', key,
    new TextEncoder().encode(`${parts.t}.${rawBody}`)));
  const hex = Array.from(mac, (b) => b.toString(16).padStart(2, '0')).join('');
  if (hex.length !== expected.length) return false;
  let diff = 0;
  for (let i = 0; i < hex.length; i++) diff |= hex.charCodeAt(i) ^ expected.charCodeAt(i);
  return diff === 0;
}

export function json(body: unknown, status = 200, headers: Record<string, string> = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', ...headers },
  });
}
