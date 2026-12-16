# Online payments

`venue_settings.payment_mode` chooses the checkout: `manual_qr`, `paymongo` (default, unchanged) or `off`.
Owner Desk → Settings → Online Payment switches it.

## Manual QR payments (owner-verified)

Status: implemented and tested on the local stack (SQL assertions, concurrency, Playwright). Migration
`20261216120000_manual_qr_payments.sql`.

1. Customer holds hours, clicks **Pay by QR**, picks an account (owner-uploaded QR, bucket `payment-qr`, public read,
   owner-only write) and ticks the policy box. `begin_manual_payment` copies the amount **from the hold**, stores a
   snapshot of the policy text and the time, makes a code like `PT-7K3Q`, and extends the hold to the payment window.
   It refuses a hold that already started a PayMongo checkout. `cancel_manual_payment` (only before any proof) also
   releases the hold, so cancel + begin cannot keep hours held for free.
2. Customer pays in their own app, then submits reference number, amount sent and a screenshot (bucket
   `payment-proofs`, private, uploads only into `<user id>/…`, read only by owners through 5-minute signed URLs).
   `submit_manual_payment` refuses a reference already used on a live payment (compared without spaces and
   punctuation) and, on the first proof of a round, extends the hold to `least(start, now + verify window)`.
   A lapsed hold is not revived.
3. Owner → **Payments**: types the amount that actually arrived (`admin_confirm_manual_payment`):
   - below the price → `partially_paid`; the customer submits a top-up with a second reference. Each confirm adds
     the money that arrived since the last review and sends the "received so far" the owner saw, so a double click or
     a second tab is refused instead of counted twice. A part payment can't be confirmed before its first proof;
   - price or more → same slot checks as `payment_record_paid`; confirmed reservation, one ledger row for the
     **price** (method `gcash`/`bank_transfer`, `recorded_by` = owner), excess marked `to_return`;
   - hours gone / start passed / court closed → `needs_reconciliation`, whole amount `to_return`, hold released.
4. `admin_reject_manual_payment` (reason required, shown to the customer) releases the hold; any partial amount is `to_return`.
   `admin_resolve_manual_reconciliation` records how money was returned. Nothing is ever kept as credit.

Customers never read `manual_payments` directly (only through `list_my_manual_payments`, which omits internal notes).
Confirm and reject take the court lock, then the payment row lock, so they cannot both succeed.

## PayMongo hosted checkout

Status: implemented and tested against a **local PayMongo simulator** only.
Not yet verified with PayMongo sandbox keys, and not activated for real money.

### Flow

1. Customer selects consecutive hours and creates a hold (`create_booking_hold`).
2. **Proceed to Payment** calls the `payments` Edge Function (`action: start`) with the customer's Supabase session.
   - `payment_begin_checkout` validates the hold belongs to the caller and is active, records a `payment_checkouts` row and extends the hold once by the hold duration so the customer has time to pay.
   - The function creates a PayMongo Checkout Session (`POST /v2/checkout_sessions`, amount in centavos from the **database** price) and redirects the browser to PayMongo's hosted page. Card data never touches our site.
3. PayMongo sends `checkout_session.payment.paid` to the `paymongo-webhook` function.
   - The raw body is verified against `Paymongo-Signature` (HMAC-SHA256 of `t.body`, `te` for test mode, `li` for live, constant-time compare) before anything else.
   - No timestamp age limit, on purpose: PayMongo retries failed deliveries with exponential backoff and lets the owner resend events from the dashboard for two weeks with the same event data. A replayed delivery cannot do harm because the function trusts only the session it re-fetches from PayMongo, and recording is idempotent.
   - If a `paid` event arrives before PayMongo's session shows the payment, the function answers `503` so PayMongo retries later; any other processing error answers `500` (also retried). Only verified, handled or irrelevant events get `200`.
   - The function re-fetches the session from PayMongo and calls `payment_record_paid`, which converts the hold into a confirmed, paid reservation and a ledger row — exactly once (event ids are recorded; duplicates are no-ops).
4. The customer returns to `/booking?checkout=…`; the page polls `action: status`, which performs the same server-side re-fetch, so a late or missing webhook still confirms the booking.

Cancel (customer clicks cancel on PayMongo, releases the hold, or the hold expires) expires the PayMongo session first (`POST /v1/checkout_sessions/{id}/expire`); if PayMongo says it was already paid, the payment is recorded instead. PayMongo sessions never expire on their own, so `start` and `status` also expire any open session whose hold has ended, and a cancel that races a start never leaves a payable session behind.

### Payments that cannot be honored automatically

`payment_record_paid` never double-books. If money arrives but:

- the paid amount or currency differs from the checkout → `amount_mismatch`
- the hold expired and the slot was taken meanwhile → `slot_unavailable`
- the booking start time already passed → `booking_time_passed`
- the court was closed or disabled for that time when the payment arrived → `court_closed`

the checkout becomes `needs_reconciliation` and appears at the top of **Owner Desk → Transactions**. The owner contacts the customer, rebooks manually or refunds from the PayMongo dashboard, then records a resolution note. **Refunds are never automatic.**

## Configuration (Supabase function secrets — never Vite env)

| Secret | Value |
| --- | --- |
| `PAYMONGO_SECRET_KEY` | `sk_test_…` for sandbox; `sk_live_…` only when the owner approves going live |
| `PAYMONGO_WEBHOOK_SECRET` | `whsk_…` shown when the webhook is created |
| `SITE_URL` | Public site origin, e.g. `https://paddletop.pages.dev` (no trailing slash) |
| `PAYMONGO_PAYMENT_METHODS` | Optional, default `card,gcash,qrph`; only methods activated on the merchant account |

`SUPABASE_URL` and the Supabase secret key are injected by the platform. Without the PayMongo secrets the functions answer `503` and the booking page shows that online payment is unavailable.

```bash
npx supabase secrets set --project-ref <ref> PAYMONGO_SECRET_KEY=sk_test_xxx PAYMONGO_WEBHOOK_SECRET=whsk_xxx SITE_URL=https://<site>
npx supabase functions deploy payments --project-ref <ref>
npx supabase functions deploy paymongo-webhook --project-ref <ref>
```

`supabase/config.toml` sets `verify_jwt = false` for both functions: `payments` authenticates the user itself; the webhook authenticates by signature.

### Register the webhook (PayMongo dashboard → Developers → Webhooks, test mode)

- URL: `https://<project-ref>.supabase.co/functions/v1/paymongo-webhook`
- Event: `checkout_session.payment.paid`
- Copy the webhook secret into `PAYMONGO_WEBHOOK_SECRET`. Live mode needs its own webhook and secret.

## Sandbox verification (human step, not yet done)

With test keys configured on a **non-production** project:

1. Book a slot, pay with a PayMongo test card on the hosted page → confirmation shows a `PT-` reference; Owner Desk shows the reservation and a paid `PayMongo · Card` ledger row.
2. Repeat with GCash test flow; confirm `paymongo_gcash`.
3. Resend the same webhook event from the dashboard → no duplicate reservation or ledger row.
4. Start checkout, then click cancel → hold released, session expired.
5. Start checkout, let the hold expire, pay anyway → appears under "Online payments needing review".
6. Temporarily set a wrong `PAYMONGO_WEBHOOK_SECRET` → webhook returns 401 and nothing is recorded; restore it.

Only after these pass should `docs/release-readiness.md` mark payments as sandbox-verified.

## Going live (owner decision)

Requires PayMongo account activation (business verification, settlement bank account) by the owner, then: live webhook, `sk_live_` secret, one small real transaction refunded from the dashboard. Do not do this without explicit approval.

## Paddle orders

Online paddle orders are **pay at pickup** (cash/GCash/card at the counter, recorded by the owner). Online payment for paddles is not implemented.

An online paddle order holds stock until its pickup deadline (`created_at` + the owner's **Paddle Pickup Window**, 1–336 hours; online paddle orders are refused until it is set). Unpaid orders past the deadline are cancelled with reason `expired` and their stock is returned exactly once, by `release_expired_paddle_orders()`, which runs before every paddle order, the public shop load and Owner Desk paddle screens. Paid orders never expire. Recording a payment on an expired order is refused; the owner records a counter sale instead (if stock remains).
