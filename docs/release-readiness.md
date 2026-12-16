# Release readiness

Snapshot as of 2026-12-14. Live site: https://paddle-top-website.pages.dev (Cloudflare Pages, `main`),
backend: Supabase `ofznfywgvkwlvxzahezd`.

## What was verified, and how

| Area | Status | Evidence |
| --- | --- | --- |
| Migrations 1–8 apply cleanly | Verified locally | Disposable Postgres 17 and the local Supabase stack |
| Authorization (owner vs customer vs anon), RLS, grants | Verified locally | `supabase/tests/*_assertions.sql` |
| No double booking under concurrency (holds vs walk-ins) | Verified locally | `phase3_concurrency.sh`, `phase4_concurrency.sh` |
| Last-paddle race (no overselling) | Verified locally | `phase4_concurrency.sh` |
| Paddle reservation expiry: abandoned orders release stock exactly once (also under concurrent cleanups), paid orders never expire, late payment on an expired order refused | Verified locally | `phase7_paddle_expiry_assertions.sql`, `phase4_concurrency.sh`, `paddles.spec.mjs` |
| Walk-ins, extensions, status changes, closures, settings | Verified locally | SQL assertions + Playwright owner specs |
| Paddle catalog, stock, counter sale, pickup orders | Verified locally | SQL assertions + Playwright |
| Payment handling: idempotency, forged webhook, delayed webhook, early `paid` event (503 → retry), validly signed delivery 10 days old, cancel/expire, late payment → reconciliation, amount mismatch | Verified with **simulated** PayMongo | `payments.integration.mjs`, SQL assertions |
| Customer hold → hosted checkout → confirmation → My bookings | Verified in browser with **simulated** PayMongo | `booking.spec.mjs` (desktop) |
| Public pages, light/dark, desktop/mobile, no console errors, no fabricated content | Verified in browser | `public.spec.mjs` |
| Edge Function type check | Verified | `deno check` (Deno 2.5 in Docker) |
| Production dependencies | `npm audit --omit=dev`: 0 vulnerabilities | |
| PayMongo **sandbox** (real test API) | **Not done** — needs test keys | `docs/payments.md` → Sandbox verification |
| Real money / live mode | **Not done** — owner decision | |
| Hosted Supabase migrations | **Applied** to `ofznfywgvkwlvxzahezd` by the owner (all 11: the first 8, local filenames renamed to match the hosted history, contents unchanged; the 3 launch migrations on 2026-12-16). Checked 2026-12-16: 4 enabled courts, both owner accounts kept, RLS on all 18 app tables, no reservations/payments/orders/ledger rows (DEMO records removed), 5 hidden sample paddles, `payment_*` RPCs service_role only | `docs/deployment.md` |
| Hosted Edge Functions | **Deployed** (`payments`, `paymongo-webhook`, `verify_jwt=false`, `SITE_URL` set). Without PayMongo secrets both answer 503 "not configured"; the booking page says online payment is not configured yet | `docs/payments.md` → Configuration |
| PayMongo secrets | **Not set** — waiting on PayMongo owner identity verification | `docs/payments.md` |
| Cloudflare Pages deploy | **Live**, builds `main` automatically; deploy commit checked with `wrangler pages deployment list` | `docs/deployment.md` |
| Hosted read-only smoke suite (desktop + mobile) | 14/14 pass | `npx playwright test -c playwright.hosted.config.ts` |
| Google sign-in on the hosted site | Verified for an approved owner: `/admin` returns to `/admin` and opens the Owner Desk (cause of the earlier redirect: hosted URL missing from the Supabase redirect list, fixed by the owner) | Playwright on the live site |
| Owner Desk on the hosted site | Verified with DEMO records: settings save, walk-in (unpaid → paid), extension, closure (add → reopen), paddle create/publish, ±1 stock, counter sale, pickup order Confirm → Ready → Paid → Picked Up, transactions, analytics (paid only) | Playwright on the live site |
| Booking on the hosted site | Verified: 4 courts, 14 days, rate and hours from Supabase, consecutive-hour selection and summary, 10-minute hold with correct countdown, release, expiry after exactly 10 minutes, refusal of booked/closed/past/out-of-window slots and of anonymous holds | Playwright on the live site |
| Non-owner customer on the hosted site | **Pending** a second (non-owner) Google account sign-in: `/admin` refusal and My bookings as a plain customer | |
| CI workflow | Runs on GitHub for pushes and the PR | `.github/workflows/verify.yml` |
| Independent security review (SQL + Edge Functions) | Done; 6 of 8 findings fixed in `20261214031455_payment_hardening.sql` and the `payments` function, with tests; 2 accepted below | `phase6_hardening_assertions.sql`, integration case 6 |
| Independent review of paddle expiry + webhook changes | Done; no blockers; customer-side pickup notice and My Bookings refresh fixed; 2 low-impact items accepted below | |

## Acceptance checklist (for the owner/reviewer)

- [x] Hosted project `ofznfywgvkwlvxzahezd` restored (not recreated); all 8 migrations applied.
- [x] Owners provisioned (the two existing approved accounts were preserved).
- [x] Edge Functions deployed (PayMongo **test** secrets and webhook still to do).
- [ ] Settings filled with real values (temporary demo values are in place: PHP 300/h, 8 AM–10 PM, 14 days, 0-min lead, 10-min hold, 48-h paddle pickup); policy text reviewed.
- [x] DEMO records removed before launch with `supabase/manual/remove_demo_records.sql` (rolls back unless you change it to COMMIT). Done 2026-12-16.
- [ ] Sample paddles priced/published or removed; product photos licensed.
- [ ] PayMongo test keys set; sandbox checklist in `docs/payments.md` passes.
- [x] Cloudflare Pages connected; deep links work; Google sign-in redirect URLs updated.
- [ ] Supabase → Authentication → Sign In / Providers → **Email** turned off (still on as of 2026-12-14; the site only offers Google).
- [ ] Smoke test from `docs/deployment.md` passes on the deployed site.
- [ ] Decide on going live with PayMongo (business verification, live keys).
- [x] Launch changes branch (`feature/launch-pricing-qr-payments`) reviewed; its three migrations pushed to hosted (see `docs/deployment.md` → "Launch changes"). Pushed 2026-12-16 with owner approval after a dry run.
- [ ] Rates by time of day entered (e.g. 8 AM–4 PM ₱200, 4 PM–12 AM ₱300); closing time set to Midnight.
- [ ] No-refund policy text written and reviewed (see owner guide, item 7, including the legal caution).
- [ ] GCash QR uploaded (BDO when available); payment mode switched to QR; payment/verify windows confirmed by the owner.
- [ ] One real ₱-small QR payment made, verified in the Desk, and the test booking cancelled.

## Known limitations

- Online payment exists for court bookings only; paddle orders are pay-at-pickup.
- Refunds, rescheduling and cancellations are owner-handled; customers have no self-service except pasalo (hand a paid booking to another player).
- QR payments are confirmed only by the owner; nothing notifies the owner except the Payments badge while the Desk is open. Customers see status updates by polling (20 s) on the booking page and in My Bookings.
- QR proofs and QR images stay in Storage; nothing deletes old proofs yet.
- `payment_mode` is enforced only on the QR side: the PayMongo Edge Function does not check it, so a customer calling it directly while the mode is `manual_qr` could still start a PayMongo checkout if PayMongo secrets are set. Today they are not set on the hosted project, so it fails closed. QR refuses a hold that already has a PayMongo checkout; the reverse is not checked. Even if both were paid, the slot claim allows one booking and the other payment lands in reconciliation, never a double booking.
- Closures warn about overlapping bookings but never cancel or notify players automatically.
- Analytics aggregate in the browser over at most 5,000 ledger rows per range (fine for one venue; move to a SQL view if exceeded).
- No email/SMS notifications beyond PayMongo's own receipt.
- `auto_mark_completed` exists in settings but nothing acts on it yet; sessions are completed manually.
- The Policies page includes a draft privacy notice marked as pending owner approval.
- The browser suite runs the full booking flow on desktop only; mobile is covered by page-render checks.
- Build emits a >500 kB chunk warning (single bundle); acceptable for now.
- Online paddle orders reserve stock for the owner's pickup window (Settings → Paddle Pickup Window; online paddle orders stay closed until it is set). Unpaid orders past the deadline are released lazily — whenever the shop, the Owner Desk or a new order touches paddles — not by a scheduled job, so stock shows as reserved until the next visit after the deadline. Cap remains 3 open orders × 5 units per account.
- Paddle orders created before migration `20261214031457` would have no deadline; the hosted database had no paddle orders when it was applied, so none are affected. Saving Settings is two calls (venue settings, then pickup window): if the second fails the first is already saved; the error is shown and saving again fixes it.
- The webhook verifies the signature over the raw body but deliberately has no timestamp age limit: PayMongo retries failed deliveries with backoff and allows dashboard resends for two weeks using the same event data, and a window would drop those. Replays are harmless (each delivery re-fetches the session from PayMongo; event ids are deduplicated; recording is idempotent).
- Abandoned PayMongo sessions are expired when the customer's app next calls start/status/cancel, not by a scheduled job. A customer who pays much later on an old page lands in the reconciliation queue, never in a double booking.

## Asset audit

- Court and hero visuals: original inline SVG artwork in `src/assets/CourtImages.tsx`. Paddle visuals: generated SVG labeled "Illustration · not actual product".
- Logo/favicon: the existing PADDLE TOP monogram SVG (`src/components/brand/Logo.tsx`, `public/favicon.svg`).
- Fonts: Outfit, Plus Jakarta Sans, JetBrains Mono from Google Fonts (SIL Open Font License); loaded from Google's servers.
- Two unreferenced, unlicensed logo files of another brand ("AC Paddle Hub Co.") under `public/assets/aistudio/` were deleted.
- No external stock photos are used or hotlinked.

## Remaining human actions

Deploy the Edge Functions with PayMongo test secrets and register the webhook, set Auth redirect URLs, run the PayMongo sandbox checklist, connect Cloudflare Pages, and review policy text. Each needs account access or an owner decision.
