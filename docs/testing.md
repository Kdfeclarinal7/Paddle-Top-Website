# Testing

Every suite runs against disposable or local infrastructure only. None of them
touch the hosted Supabase project or the real PayMongo API.

| Suite | What it proves | Command |
| --- | --- | --- |
| Type check + build | Frontend compiles; no Deno code leaks into the bundle | `npm run lint && npm run build` |
| SQL | All migrations apply in order; authorization, validation, walk-ins, extensions, closures, paddles, paddle reservation expiry, payments (duplicates, late, amount mismatch), reconciliation; concurrent hold/walk-in and last-paddle races have exactly one winner; concurrent expiry cleanups restore stock once | see below |
| Edge Function types | Deno type check of both functions | `deno check supabase/functions/payments/index.ts supabase/functions/paymongo-webhook/index.ts` |
| Payment integration | Functions + DB + **simulated** PayMongo: auth, happy path, session reuse, early `paid` event (503 so PayMongo retries), duplicate, forged and 10-day-old webhooks, foreign checkout, delayed webhook, cancel/expire | `node tests/e2e/payments.integration.mjs` |
| Browser (Playwright) | Desktop/light and mobile/dark: public pages, access control, hold → checkout → confirmation → My bookings, paddle reservation with pickup deadline, owner walk-in/payment/settings (incl. pickup window)/paddles/closures/analytics; fails on any console error | `npx playwright test` |

CI (`.github/workflows/verify.yml`) runs all of them on `feature/**` pushes and pull requests to `main`.

## SQL suite

Needs Docker. Use a fresh container each time (the runner creates the auth fixture):

```bash
docker rm -f pt-sqltest; docker run -d --name pt-sqltest -e POSTGRES_PASSWORD=test postgres:17-alpine
PG_CONTAINER=pt-sqltest bash supabase/tests/run_sql_tests.sh
```

## Local stack for integration and browser tests

```bash
npx supabase start                                                      # local Postgres/Auth/API on :54321
npx supabase functions serve --env-file tests/e2e/functions.test.env    # keep running
node tests/e2e/mock-paymongo.mjs                                        # simulator on :4010 (Playwright starts it if absent)
node tests/e2e/payments.integration.mjs
npx playwright test
```

- `tests/e2e/functions.test.env` contains mock values only (`sk_test_mock`, `whsk_mock`) and points the functions at the simulator.
- Test users are local email/password fixtures created by `tests/e2e/local-stack.mjs`; the app itself only offers Google sign-in. The helper refuses any non-local Supabase URL.
- Playwright starts Vite with the local stack's URL and publishable key, overriding `.env.local` without changing it.
- Playwright reuses whatever already listens on :3000. If another checkout's dev server holds that port, run with `PW_PORT=3001` and serve the functions with an env file whose `SITE_URL` is `http://localhost:3001` (the checkout return URL).
- The 10 skipped tests are intentional: the owner-desk operations, the desktop booking grid flows and the QR/pasalo flows run in the desktop project only; the mobile project covers those pages with render checks.
- `supabase/config.toml` enables Storage (QR images and payment proofs). After pulling this change run `npx supabase stop && npx supabase start`, then `npx supabase db reset` (local only).
- `tests/e2e/ui/qr-payments.spec.mjs` switches the local venue to time-of-day rates and QR mode, then restores the defaults (`setupVenue`): flat ₱500, 8 AM – midnight, PayMongo. It uploads a 1×1 test PNG as the QR image and as proofs.
- The SQL runner fakes the parts of Supabase Storage the policies need (`storage.buckets`, `storage.objects`, `storage.foldername`).

## Simulated vs sandbox

Everything above uses `tests/e2e/mock-paymongo.mjs`, which implements the documented
PayMongo endpoints and signs webhooks the documented way. It proves our handling,
not PayMongo's behavior. Sandbox verification with real PayMongo test keys is a
separate manual step in `docs/payments.md` and has **not** been performed yet.
