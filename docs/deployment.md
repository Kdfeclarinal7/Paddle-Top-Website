# Deployment (Supabase + Cloudflare Pages)

Every step here changes hosted infrastructure and needs the owner's explicit approval.
Nothing in this branch has been applied to a hosted project.

> As of 2026-12-14 the project `ofznfywgvkwlvxzahezd` exists but is **paused**. Restore it from
> the Supabase dashboard (Project → Restore). Do not create a new project; use this ref below.

## 1. Database migrations

Eight migrations, applied in order. The hosted project previously had the first three.

```bash
npx supabase login                                   # owner's account
npx supabase link --project-ref ofznfywgvkwlvxzahezd
npx supabase migration list                          # confirm which are already applied
npx supabase db push --dry-run                       # review exactly what will run
npx supabase db push                                 # applies 20261214010000 … 050000 (five files)
```

Migration 5 seeds five **hidden, unpriced** sample paddles (stock 0). They are never shown publicly until the owner prices and publishes them; delete them in the Owner Desk if unwanted.

After applying, re-provision owners if this is a new project (`docs/auth-setup.md`), for the two approved accounts only.

## 2. Edge Functions and secrets

See `docs/payments.md` → Configuration. Without PayMongo secrets the site works; online payment shows as unavailable.

## 3. Auth URLs (Supabase → Authentication → URL Configuration)

- Site URL: the production site origin.
- Redirect URLs: `https://<site>/**` (and the `*.pages.dev` preview pattern if previews should allow sign-in).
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

## 5. Smoke test after deploy

1. Home, `/paddles`, `/policies` load with no console errors.
2. Owner signs in with Google → `/admin` → Settings: enter real rate, hours, rules, contact details and the paddle pickup window.
3. A second Google account books and (sandbox) pays → reservation appears on the Today view.

## Costs (verify current pricing before committing)

- Cloudflare Pages: free tier covers this site.
- Supabase: Free plan works for testing but pauses inactive projects (which is likely what happened to the current project). Production should use the paid Pro plan (about USD 25/month at the time of writing).
- PayMongo: no monthly fee; per-transaction fees vary by method — check PayMongo's pricing page.
- GitHub Actions: free minutes cover the CI workflow for a private repo of this size in normal use.
