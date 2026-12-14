# Release readiness — branch `feature/paddle-top-phase-4-operations`

Snapshot as of 2026-12-14. This branch builds on the unmerged Phase 3 branch.

## What was verified, and how

| Area | Status | Evidence |
| --- | --- | --- |
| Migrations 1–6 apply cleanly | Verified locally | Disposable Postgres 17 and the local Supabase stack |
| Authorization (owner vs customer vs anon), RLS, grants | Verified locally | `supabase/tests/*_assertions.sql` |
| No double booking under concurrency (holds vs walk-ins) | Verified locally | `phase3_concurrency.sh`, `phase4_concurrency.sh` |
| Last-paddle race (no overselling) | Verified locally | `phase4_concurrency.sh` |
| Walk-ins, extensions, status changes, closures, settings | Verified locally | SQL assertions + Playwright owner specs |
| Paddle catalog, stock, counter sale, pickup orders | Verified locally | SQL assertions + Playwright |
| Payment handling: idempotency, forged webhook, delayed webhook, cancel/expire, late payment → reconciliation, amount mismatch | Verified with **simulated** PayMongo | `payments.integration.mjs`, SQL assertions |
| Customer hold → hosted checkout → confirmation → My bookings | Verified in browser with **simulated** PayMongo | `booking.spec.mjs` (desktop) |
| Public pages, light/dark, desktop/mobile, no console errors, no fabricated content | Verified in browser | `public.spec.mjs` |
| Edge Function type check | Verified | `deno check` (Deno 2.5 in Docker) |
| Production dependencies | `npm audit --omit=dev`: 0 vulnerabilities | |
| PayMongo **sandbox** (real test API) | **Not done** — needs test keys | `docs/payments.md` → Sandbox verification |
| Real money / live mode | **Not done** — owner decision | |
| Hosted Supabase migrations | **Not applied** — project ref does not resolve; needs owner approval | `docs/deployment.md` |
| Cloudflare Pages deploy | **Not done** — needs owner's Cloudflare account | `docs/deployment.md` |
| Google sign-in end to end | Not re-tested (needs hosted project); tests use local email fixtures | `docs/auth-setup.md` |
| CI workflow | Written; not yet run on GitHub | `.github/workflows/verify.yml` |
| Independent security review (SQL + Edge Functions) | Done; 6 of 8 findings fixed in `20261214040000_payment_hardening.sql` and the `payments` function, with tests; 2 accepted below | `phase6_hardening_assertions.sql`, integration case 6 |

## Acceptance checklist (for the owner/reviewer)

- [ ] Hosted project restored or recreated; migrations reviewed and applied (`supabase db push --dry-run` first).
- [ ] Owners provisioned (two approved Google accounts only).
- [ ] Settings filled with real values; policy text reviewed.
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
- Online paddle orders reserve stock immediately with no payment and no automatic expiry (cap: 3 open orders × 5 units per account; Google sign-in required). The owner can cancel orders to return stock. Add auto-expiry of pending orders if this is abused.
- The webhook verifies the signature but not the age of its timestamp. Replayed deliveries are harmless (every delivery re-fetches the session from PayMongo, and recording is idempotent).
- Abandoned PayMongo sessions are expired when the customer's app next calls start/status/cancel, not by a scheduled job. A customer who pays much later on an old page lands in the reconciliation queue, never in a double booking.

## Asset audit

- Court and hero visuals: original inline SVG artwork in `src/assets/CourtImages.tsx`. Paddle visuals: generated SVG labeled "Illustration · not actual product".
- Logo/favicon: the existing PADDLE TOP monogram SVG (`src/components/brand/Logo.tsx`, `public/favicon.svg`).
- Fonts: Outfit, Plus Jakarta Sans, JetBrains Mono from Google Fonts (SIL Open Font License); loaded from Google's servers.
- `public/assets/aistudio/Logo1_copy_54a669ae.png` and `Logo2_3d25c677.png` show another brand ("AC Paddle Hub Co."), are not referenced anywhere, and have no license record. Recommend deleting them; left in place for the owner to decide.
- No external stock photos are used or hotlinked.

## Remaining human actions

Restore the Supabase project, approve and apply migrations, deploy functions with secrets, run the PayMongo sandbox checklist, connect Cloudflare Pages, and review policy text. Each needs account access or an owner decision.
