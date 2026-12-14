# Testing

Every suite runs against disposable or local infrastructure only. None of them
touch the hosted Supabase project or the real PayMongo API.

| Suite | What it proves | Command |
| --- | --- | --- |
| Type check + build | Frontend compiles; no Deno code leaks into the bundle | `npm run lint && npm run build` |
| SQL | All migrations apply in order; authorization, validation, walk-ins, extensions, closures, paddles, payments (duplicates, late, amount mismatch), reconciliation; concurrent hold/walk-in and last-paddle races have exactly one winner | see below |
| Edge Function types | Deno type check of both functions | `deno check supabase/functions/payments/index.ts supabase/functions/paymongo-webhook/index.ts` |
| Payment integration | Functions + DB + **simulated** PayMongo: auth, happy path, session reuse, duplicate and forged webhooks, foreign checkout, delayed webhook, cancel/expire | `node tests/e2e/payments.integration.mjs` |
| Browser (Playwright) | Desktop/light and mobile/dark: public pages, access control, hold → checkout → confirmation → My bookings, owner walk-in/payment/settings/paddles/closures/analytics; fails on any console error | `npx playwright test` |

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

## Simulated vs sandbox

Everything above uses `tests/e2e/mock-paymongo.mjs`, which implements the documented
PayMongo endpoints and signs webhooks the documented way. It proves our handling,
not PayMongo's behavior. Sandbox verification with real PayMongo test keys is a
separate manual step in `docs/payments.md` and has **not** been performed yet.
