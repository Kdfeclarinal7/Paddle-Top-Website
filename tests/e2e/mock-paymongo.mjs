// LOCAL TEST SIMULATOR for PayMongo. Not a sandbox and never used in production.
// Implements only what the Edge Functions call, following PayMongo's documented
// shapes: POST /v2/checkout_sessions, GET /v1/checkout_sessions/:id,
// POST /v1/checkout_sessions/:id/expire, and signed checkout_session.payment.paid
// webhooks (Paymongo-Signature: t=..,te=..,li= ; HMAC-SHA256 over "t.body").
// Hosted page: GET /checkout/:id with Pay / Cancel buttons.
//   node tests/e2e/mock-paymongo.mjs
import http from 'node:http';
import crypto from 'node:crypto';

const PORT = Number(process.env.MOCK_PAYMONGO_PORT ?? 4010);
const SECRET_KEY = process.env.MOCK_PAYMONGO_SECRET_KEY ?? 'sk_test_mock';
const WEBHOOK_SECRET = process.env.MOCK_PAYMONGO_WEBHOOK_SECRET ?? 'whsk_mock';
const WEBHOOK_URL = process.env.MOCK_PAYMONGO_WEBHOOK_URL
  ?? 'http://127.0.0.1:54321/functions/v1/paymongo-webhook';
const PUBLIC_URL = process.env.MOCK_PAYMONGO_PUBLIC_URL ?? `http://localhost:${PORT}`;

const sessions = new Map();
// Run prefix keeps ids unique across simulator restarts (the local DB keeps old checkouts).
const run = Date.now().toString(36);
let seq = 0;

const send = (res, status, body, headers = {}) => {
  res.writeHead(status, { 'Content-Type': 'application/json', ...headers });
  res.end(typeof body === 'string' ? body : JSON.stringify(body));
};
const readBody = (req) => new Promise((resolve) => {
  let d = ''; req.on('data', (c) => { d += c; }); req.on('end', () => resolve(d));
});
const authorized = (req) =>
  req.headers.authorization === 'Basic ' + Buffer.from(SECRET_KEY + ':').toString('base64');
const sessionResource = (s) => ({
  data: { id: s.id, type: 'checkout_session', attributes: {
    status: s.status, livemode: false, reference_number: s.attrs.reference_number,
    metadata: s.attrs.metadata, payments: s.payments, line_items: s.attrs.line_items,
  } },
});

export async function deliverWebhook(s, { signatureSecret = WEBHOOK_SECRET, eventId, t = Math.floor(Date.now() / 1000) } = {}) {
  const body = JSON.stringify({ data: {
    id: eventId ?? `evt_mock_${run}_${++seq}`, type: 'event',
    attributes: { type: 'checkout_session.payment.paid', livemode: false,
      created_at: Math.floor(Date.now() / 1000), data: sessionResource(s).data },
  } });
  const sig = crypto.createHmac('sha256', signatureSecret).update(`${t}.${body}`).digest('hex');
  const res = await fetch(WEBHOOK_URL, {
    method: 'POST', body,
    headers: { 'Content-Type': 'application/json', 'Paymongo-Signature': `t=${t},te=${sig},li=` },
  });
  return { status: res.status, body: await res.text() };
}

http.createServer(async (req, res) => {
  const url = new URL(req.url, PUBLIC_URL);
  const parts = url.pathname.split('/').filter(Boolean);
  try {
    if (req.method === 'POST' && url.pathname === '/v2/checkout_sessions') {
      if (!authorized(req)) return send(res, 401, { errors: [{ code: 'unauthorized' }] });
      const attrs = JSON.parse(await readBody(req)).data.attributes;
      const id = `cs_mock_${run}_${++seq}`;
      sessions.set(id, { id, attrs, status: 'active', payments: [] });
      return send(res, 200, { data: { id, type: 'checkout_session', attributes: {
        checkout_url: `${PUBLIC_URL}/checkout/${id}`, livemode: false,
      } } });
    }
    if (parts[0] === 'v1' && parts[1] === 'checkout_sessions') {
      if (!authorized(req)) return send(res, 401, { errors: [{ code: 'unauthorized' }] });
      const s = sessions.get(parts[2]);
      if (!s) return send(res, 404, { errors: [{ code: 'resource_not_found' }] });
      if (req.method === 'GET' && parts.length === 3) return send(res, 200, sessionResource(s));
      if (req.method === 'POST' && parts[3] === 'expire') {
        if (s.status === 'expired' || s.payments.some((p) => p.attributes.status === 'paid')) {
          return send(res, 400, { errors: [{ code: 'invalid_state' }] });
        }
        s.status = 'expired';
        return send(res, 200, sessionResource(s));
      }
    }
    if (parts[0] === 'checkout' && sessions.has(parts[1])) {
      const s = sessions.get(parts[1]);
      const amount = s.attrs.line_items.reduce((t, li) => t + li.amount * li.quantity, 0);
      if (req.method === 'GET') {
        res.writeHead(200, { 'Content-Type': 'text/html' });
        return res.end(`<!doctype html><title>Mock PayMongo Checkout</title>
<body style="font-family:sans-serif;max-width:420px;margin:40px auto">
<p><strong>SIMULATED PAYMENT PROVIDER (local tests only)</strong></p>
<p>${s.attrs.line_items[0].name}</p><p>Amount: PHP ${(amount / 100).toFixed(2)}</p>
${s.status === 'expired' ? '<p id="expired">This checkout has expired.</p>' : `
<form method="post" action="/checkout/${s.id}/pay"><button id="pay">Pay (simulated)</button></form>
<form method="post" action="/checkout/${s.id}/pay?webhook=0"><button id="pay-no-webhook">Pay without webhook (simulated delay)</button></form>
<p><a id="cancel" href="${s.attrs.cancel_url}">Cancel and return</a></p>`}</body>`);
      }
      if (req.method === 'POST' && parts[2] === 'pay') {
        if (s.status === 'expired') return send(res, 400, { error: 'expired' });
        if (!s.payments.length) {
          s.payments.push({ id: `pay_mock_${run}_${++seq}`, type: 'payment', attributes: {
            amount, currency: 'PHP', status: 'paid', source: { type: 'gcash' } } });
        }
        if (url.searchParams.get('webhook') !== '0') {
          const r = await deliverWebhook(s);
          console.log('webhook ->', r.status, r.body);
        }
        res.writeHead(303, { Location: s.attrs.success_url });
        return res.end();
      }
    }
    // Test hooks: re-send (duplicate) or forge (bad signature) a webhook.
    if (req.method === 'POST' && parts[0] === 'test' && sessions.has(parts[2])) {
      const s = sessions.get(parts[2]);
      if (parts[1] === 'replay') return send(res, 200, await deliverWebhook(s, { eventId: url.searchParams.get('event') ?? undefined, t: Number(url.searchParams.get('t')) || undefined }));
      if (parts[1] === 'forge') return send(res, 200, await deliverWebhook(s, { signatureSecret: 'wrong' }));
    }
    if (url.pathname === '/test/sessions') return send(res, 200, [...sessions.values()]);
    send(res, 404, { errors: [{ code: 'not_found' }] });
  } catch (e) {
    send(res, 500, { error: String(e) });
  }
}).listen(PORT, () => console.log(`Mock PayMongo on ${PUBLIC_URL}`));
