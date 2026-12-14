# Deployment (Supabase + Cloudflare Pages)

Every step here changes hosted infrastructure and needs the owner's explicit approval.

> Status 2026-12-14: site `https://paddle-top-website.pages.dev` (Cloudflare Pages, builds `main`);
> Supabase project `ofznfywgvkwlvxzahezd` has all eight migrations applied.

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

Deploying changes:

- Normal path: merge to `main`; Cloudflare builds and deploys automatically.
- CLI (after `npx wrangler login`):
  ```bash
  npx wrangler pages deployment list --project-name paddle-top-website    # which commit is live
  npm run build && npx wrangler pages deploy dist --project-name paddle-top-website --branch main
  ```
  A CLI deploy builds on your machine, so `VITE_SUPABASE_URL` / `VITE_SUPABASE_PUBLISHABLE_KEY` must point at the hosted project in your shell or `.env.production.local`, never at the local stack.

## 5. Smoke test after deploy

```bash
npx playwright test -c playwright.hosted.config.ts      # read-only; HOSTED_URL=... for a preview
```

It checks every public page and `/admin` on desktop and mobile with no console errors, that Google sign-in starts with the right return URL, and that booking shows all four courts with selectable slots. Then by hand:

1. Home, `/paddles`, `/policies` load with no console errors.
2. Owner signs in with Google → `/admin` → Settings: enter real rate, hours, rules, contact details and the paddle pickup window.
3. A second Google account books and (sandbox) pays → reservation appears on the Today view.

## Costs (verify current pricing before committing)

- Cloudflare Pages: free tier covers this site.
- Supabase: Free plan works for testing but pauses inactive projects (which is likely what happened to the current project). Production should use the paid Pro plan (about USD 25/month at the time of writing).
- PayMongo: no monthly fee; per-transaction fees vary by method — check PayMongo's pricing page.
- GitHub Actions: free minutes cover the CI workflow for a private repo of this size in normal use.
