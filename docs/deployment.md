# Deployment (Supabase + Cloudflare Pages)

Every step here changes hosted infrastructure and needs the owner's explicit approval.

> Status 2026-12-14: site `https://paddle-top-website.pages.dev` (Cloudflare Pages, builds `main`);
> Supabase project `ofznfywgvkwlvxzahezd`: all eight migrations applied, both Edge Functions deployed,
> Google sign-in working. PayMongo secrets not set yet (online payment shows as not configured).

## Shipping an update (the normal path)

1. Work on a branch named `feature/<something>` and push it. GitHub Actions (`verify.yml`) runs the SQL, build and
   browser suites, and Cloudflare builds a preview at `https://<hash>.paddle-top-website.pages.dev`
   (shown by `npx wrangler pages deployment list --project-name paddle-top-website`).
   Previews talk to the same Supabase project, so don't create records there you don't want; Google sign-in on a
   preview returns to the production site unless you add the preview pattern in step 3 below.
2. When CI is green, open a pull request to `main` and merge it (or fast-forward `main`). Cloudflare builds and
   deploys production in a minute or two.
3. Confirm the live commit and run the read-only smoke suite:
   ```bash
   npx wrangler pages deployment list --project-name paddle-top-website   # top row = live commit
   npx playwright test -c playwright.hosted.config.ts
   ```
4. Only if the change touched them: redeploy Edge Functions (section 2) or push a new migration (section 1).
5. To undo a bad release: Cloudflare dashboard → Workers & Pages → `paddle-top-website` → Deployments →
   pick the previous production deployment → **Rollback to this deployment**. Then fix forward on a branch.
   Database migrations are not rolled back this way — write a new migration.

## 1. Database migrations

Eight migrations. Local filenames match the hosted migration history exactly
(`20261103163242` … `20261214031457`); never rename or edit an applied file — add a new one.

```bash
npx supabase login                                   # owner's account
npx supabase link --project-ref ofznfywgvkwlvxzahezd
npx supabase migration list                          # local and remote columns must match
npx supabase db push --dry-run                       # for future migrations: review first
npx supabase db push
```

Migration 5 seeds five **hidden, unpriced** sample paddles (stock 0). They are never shown publicly until the owner prices and publishes them; delete them in the Owner Desk if unwanted.

After applying, re-provision owners if this is a new project (`docs/auth-setup.md`), for the two approved accounts only.

### Launch changes (pricing, pasalo, QR payments)

Three new migrations, applied only after review, by the owner/developer:
`20261216100000_time_based_pricing`, `20261216110000_pasalo_transfers`, `20261216120000_manual_qr_payments`.
The QR migration creates the Storage buckets `payment-qr` and `payment-proofs` with their policies; no function
redeploy is needed (the Edge Functions did not change). Nothing changes for customers until the owner acts:
prices stay on the flat rate until rate bands are saved, and checkout stays on PayMongo until QR mode is switched on.

```bash
npx supabase link --project-ref ofznfywgvkwlvxzahezd
npx supabase migration list            # remote must end at 20261214031457
npx supabase db push --dry-run         # must list exactly the three files above
npx supabase db push
```

Then merge the branch to `main` (Cloudflare redeploys the site). Deploy the site **after** the migrations: the new
site calls RPCs the old database doesn't have. The old site keeps working against the new database; until the new
site is live its estimate uses the opening hour's rate, while holds are always priced by the server.

## 2. Edge Functions and secrets

See `docs/payments.md` → Configuration. Without PayMongo secrets the site works; online payment shows as unavailable.

Both functions are deployed (2026-12-14). Redeploy after changing `supabase/functions/`:

```bash
npx supabase functions deploy payments --project-ref ofznfywgvkwlvxzahezd --use-api
npx supabase functions deploy paymongo-webhook --project-ref ofznfywgvkwlvxzahezd --use-api
```

## 3. Auth URLs (Supabase → Authentication → URL Configuration)

- Site URL: `https://paddle-top-website.pages.dev` (the fallback when a redirect is not allowed).
- Redirect URLs: `https://paddle-top-website.pages.dev/**` (add `https://*.paddle-top-website.pages.dev/**` only if preview deployments should allow sign-in).
- If `/admin` (or any page) lands somewhere else after Google sign-in, the redirect URL list is missing that origin: Supabase silently falls back to the Site URL.
- Google provider settings stay as in `docs/auth-setup.md`.

## 4. Cloudflare Pages

Dashboard → Workers & Pages → Create → Pages → Connect to Git → this repository.

| Setting | Value |
| --- | --- |
| Production branch | `main` |
| Build command | `npm run build` |
| Build output directory | `dist` |
| Node version | env `NODE_VERSION=22` |
| Env (Production and Preview) | `VITE_SUPABASE_URL=https://<ref>.supabase.co`, `VITE_SUPABASE_PUBLISHABLE_KEY=sb_publishable_…` |

These two values are public by design (RLS protects the data). Never add secret keys here.
`public/_redirects` makes deep links like `/booking` and `/admin` load the SPA.

Custom domain: Pages project → Custom domains (DNS change — owner approval).

Deploying without GitHub (rarely needed; the normal path is above). After `npx wrangler login`:
  ```bash
  npm run build && npx wrangler pages deploy dist --project-name paddle-top-website --branch main
  ```
  A CLI deploy builds on your machine, so `VITE_SUPABASE_URL` / `VITE_SUPABASE_PUBLISHABLE_KEY` must point at the hosted project in your shell or `.env.production.local`, never at the local stack.

## 5. Smoke test after deploy

```bash
npx playwright test -c playwright.hosted.config.ts      # read-only; HOSTED_URL=... for a preview
```

It checks every public page and `/admin` on desktop and mobile with no console errors, that Google sign-in starts with the right return URL, and that booking shows all four courts with selectable slots. Then by hand:

1. Home, `/paddles`, `/policies` load with no console errors.
2. Owner signs in with Google → `/admin` opens the Owner Desk (not another page).
3. A second, non-owner Google account is refused at `/admin`, can hold a slot on `/booking` and sees it on `/account`.
4. Once PayMongo test keys are set: that account pays in sandbox → the reservation appears on the Today view.

## Costs (verify current pricing before committing)

- Cloudflare Pages: free tier covers this site.
- Supabase: Free plan works for testing but pauses inactive projects (which is likely what happened to the current project). Production should use the paid Pro plan (about USD 25/month at the time of writing).
- PayMongo: no monthly fee; per-transaction fees vary by method — check PayMongo's pricing page.
- GitHub Actions: free minutes cover the CI workflow for a private repo of this size in normal use.
