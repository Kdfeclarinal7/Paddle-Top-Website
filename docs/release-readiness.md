# Release readiness — branch `feature/paddle-top-phase-4-operations`

Snapshot as of 2026-12-14. This branch builds on the unmerged Phase 3 branch.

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
| Hosted Supabase migrations | **Applied** to `ofznfywgvkwlvxzahezd` by the owner (all 8; local filenames renamed to match the hosted history, contents unchanged). Owner-verified: 4 enabled courts, both owner accounts kept, RLS on all 13 app tables, no reservations/holds/payments/orders/ledger rows, 5 hidden sample paddles, `payment_*` RPCs service_role only | `docs/deployment.md` |
| Hosted Edge Functions and PayMongo secrets | **Not deployed** | `docs/payments.md` → Configuration |
| Cloudflare Pages deploy | **Not done** — needs owner's Cloudflare account | `docs/deployment.md` |
| Google sign-in end to end | Not re-tested (needs hosted project); tests use local email fixtures | `docs/auth-setup.md` |
| CI workflow | Runs on GitHub for pushes and the PR | `.github/workflows/verify.yml` |
| Independent security review (SQL + Edge Functions) | Done; 6 of 8 findings fixed in `20261214031455_payment_hardening.sql` and the `payments` function, with tests; 2 accepted below | `phase6_hardening_assertions.sql`, integration case 6 |
| Independent review of paddle expiry + webhook changes | Done; no blockers; customer-side pickup notice and My Bookings refresh fixed; 2 low-impact items accepted below | |

## Acceptance checklist (for the owner/reviewer)

- [x] Hosted project `ofznfywgvkwlvxzahezd` restored (not recreated); all 8 migrations applied.
- [x] Owners provisioned (the two existing approved accounts were preserved).
- [ ] Edge Functions deployed with PayMongo **test** secrets; webhook registered.
- [ ] Settings filled with real values, including the paddle pickup window; policy text reviewed.
- [ ] Sample paddles priced/published or removed; product photos licensed.
- [ ] PayMongo test keys set; sandbox checklist in `docs/payments.md` passes.
- [ ] Cloudflare Pages connected; deep links work; Google sign-in redirect URLs updated.
- [ ] Smoke test from `docs/deployment.md` passes on the deployed site.
- [ ] Decide on going live with PayMongo (business verification, live keys).

## Known limitations

- Online payment exists for court bookings only; paddle orders are pay-at-pickup.
- Refunds, rescheduling and cancellations are owner-handled; customers have no self-service.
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
