# PADDLE TOP — project instructions

Single-venue pickleball booking site (4 courts, Asia/Manila, PHP) with an
owner-only desk at `/admin`.

## Stack (do not add to it without a concrete reason)

- React 19 + TypeScript + Vite + Tailwind 4 + Motion + Lucide. No state library, no router library (App.tsx switches on `window.location.pathname`).
- Supabase: Postgres (RLS + RPCs), Auth (Google only), Edge Functions (Deno) for PayMongo.
- Cloudflare Pages hosts the static build (`public/_redirects` = SPA fallback).
- No Express/Node server, no extra auth providers, no paid infra.

## Where things live

- `supabase/migrations/` — schema and all business logic. Applied migrations are never edited; add a new timestamped file.
- `supabase/functions/payments` (start/status/cancel checkout) and `supabase/functions/paymongo-webhook`; shared code in `_shared/payments.ts`.
- `src/services/` — the only place the browser talks to Supabase (`bookingService`, `adminService`, `paddleService`, `venueService`).
- `src/components/admin/` — Owner Desk; `AdminStates.tsx` has the shared loading/error/empty states.
- `tests/e2e/` — local-stack helpers, PayMongo simulator, payment integration test, Playwright UI specs.
- `docs/` — architecture, payments, deployment, testing, owner guide, release readiness.

## SQL conventions

- Logic in `private.*` `SECURITY DEFINER` functions with `set search_path = ''`, fully qualified names.
- Exposed through `public.*` `SECURITY INVOKER` wrappers; revoke from `public, anon, authenticated`, then grant only the intended role (`authenticated` for customer/owner RPCs, `service_role` for `payment_*`).
- Supabase grants new public tables to anon/authenticated by default: every new table needs explicit revokes + RLS.
- Owner checks: `private.require_owner()` / `private.is_current_user_owner()` (table `owner_admin_users`). Never trust client metadata.
- Court writes take `pg_advisory_xact_lock(hashtextextended('paddle-top-court:'||court_id,0))` (multi-court in display order); `court_slot_claims (court_id, slot_start_at)` PK is the final double-booking barrier.
- Money: PHP `numeric(12,2)`; PayMongo amounts are centavos. Revenue = `financial_transactions` with `payment_status = 'paid'` only.
- No cron: expired state is cleaned lazily before reads/writes (booking holds; paddle orders via `release_expired_paddle_orders()`, called by paddle RPCs and the shop/Owner Desk services). Never "mark expired then raise" in one transaction: the raise rolls the marking back.

## Rules

- Never invent venue facts (address, phone, hours, rates, policies). They come from `venue_settings`, edited in the Owner Desk; unset values render nothing.
- Payment status and amounts come only from PayMongo via the Edge Functions, or from an owner verifying a manual QR payment in the Owner Desk (`admin_confirm_manual_payment`), never from the browser. Prices come only from `private.price_for_range` (owner-edited `venue_rate_periods`). No automatic refunds; QR overpayments and payments that can't become bookings are marked `to_return` for the owner.
- QR images and payment proofs live only in Supabase Storage (`payment-qr`, `payment-proofs`), uploaded through the app. Never put them in `public/`, `src/` or git.
- Secrets (`PAYMONGO_SECRET_KEY`, `PAYMONGO_WEBHOOK_SECRET`, Supabase secret keys) live in Supabase function secrets only. Only `VITE_SUPABASE_URL` and `VITE_SUPABASE_PUBLISHABLE_KEY` may appear in Vite env. Never commit `.env.local`.
- Tests run only against the local stack or disposable containers. Never run test scripts, resets or unreviewed migrations against the hosted project.

## Verify before claiming done

```bash
npm run lint && npm run build
docker run -d --name pt-sqltest -e POSTGRES_PASSWORD=test postgres:17-alpine   # fresh container each run
PG_CONTAINER=pt-sqltest bash supabase/tests/run_sql_tests.sh
```

Full browser and payment flow: see `docs/testing.md`.
