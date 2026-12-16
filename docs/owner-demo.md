# Owner demonstration walkthrough

About 15 minutes. Site: **https://paddle-top-website.pages.dev** · Owner Desk: **/admin**

Temporary demo settings are in place (PHP 300/hour, 8 AM–10 PM, bookable 14 days ahead, 10-minute
checkout hold, 48-hour paddle pickup window). Records named **DEMO …** are test data and will be removed
before launch with `supabase/manual/remove_demo_records.sql`. Online payment is not switched on yet (PayMongo
verification pending), so checkout shows "Online payment is not configured yet."

Have two browsers ready: one signed in with an **owner** Google account, one with a **customer** (non-owner)
Google account or a private window.

## 1. Public site (customer browser, signed out)

1. Home → scroll: courts, how it works, location. Only details entered in Settings are shown; blank ones stay hidden.
2. **Paddles**: the shop lists only published paddles ("DEMO Paddle").
3. **Policies**: shows "not published yet" until policy text is entered in Settings.
4. Open `/admin`: asks for owner sign-in; nothing of the desk is visible.

## 2. Booking a court (customer browser)

1. **Book a Court** → pick tomorrow. All four courts, hourly blocks from 8 AM; hours already passed today show **Past**.
2. Tap a free hour, then **+ Extend** for the next hour → the summary shows the price per hour, e.g. 2 × ₱300 = ₱600.
   With time-of-day rates set (Settings → Rates by Time of Day), 3–5 PM shows 1 × ₱200 + 1 × ₱300 = ₱500.
   With closing time **Midnight**, the 11 PM – 12 AM hour is bookable.
3. **Continue to Reserve** → sign in with Google (customer account) → the slot is **held for 10 minutes** with a countdown.
   In the owner browser the same hours now show as held; nobody else can take them.
4. **Proceed to Payment** → "Online payment is not configured yet" (expected until PayMongo is live).
5. **Release Hold** → the hours are free again. (Left alone, a hold expires by itself after 10 minutes.)
6. Customer opens `/admin` → "Owner access required". Customers can never reach the desk.

## 3. Paddle pickup order (customer browser)

1. **Paddles** → DEMO Paddle → **Buy Now** → name + mobile → **Review Order**: "Pick up and pay within 48 hours".
2. **Reserve for Pickup** → reference code and pick-up deadline. **My Bookings** (`/account`) lists it.

## 4. Owner Desk (owner browser, `/admin`)

1. **Today**: courts free/in use, today's timeline, collected vs awaiting payment. The DEMO walk-in sits on Court 4 at 6–8 PM.
2. **Register Walk-In**: court, date, start, hours, name, how they paid (or *Not yet paid*) → it appears on the timeline and blocks those hours online.
3. **Reservations**: search "DEMO" → **Manage** → Mark Paid, Check In, Extend Session, Mark Completed / No-Show, Cancel.
4. **Closures**: **Add Court Closure** for a court or the whole venue → those hours disappear from online booking → **Reopen Court** ends it.
5. **Paddles & Orders**: add or edit a paddle, publish it, ±1 stock, **Sell** at the counter. Under **Customer Pickup Orders** take
   the customer's order through Confirm → Mark Ready → Record Payment → Mark Picked Up. Unpaid orders past the deadline expire and the
   paddle goes back on sale automatically.
6. **Transactions**: every payment recorded; only *paid* entries count as revenue.
7. **Analytics**: paid revenue split into courts and paddles, utilization per court, busiest hours.
8. **Settings**: rates by time of day, hours (incl. Midnight), booking window, lead time, hold length, pickup window,
   pasalo cutoff, online payment mode, QR accounts, public contact details and policy text.
9. **Payments** (after the QR migration and QR mode are on): customer pays by QR and sends proof → the badge counts it →
   type the amount received → Confirm, or Reject with a reason. Overpayments show as *to return*.
10. **Pasalo**: in the customer browser, My Bookings → **Pasalo / Transfer booking** → share the code; a second customer
   opens the link, signs in and accepts. The Desk shows *Transferred from X → Y*.
   Leave a field blank and it is simply not shown on the site.

## 5. Shipping a change afterwards

Push a `feature/…` branch → CI and a Cloudflare preview build run → merge to `main` → Cloudflare deploys the live
site in a minute or two → `npx playwright test -c playwright.hosted.config.ts` checks it. Full steps and rollback:
`docs/deployment.md` → "Shipping an update".

## Before launch

- Enter real settings and policy text; publish real paddles; remove the DEMO records (`supabase/manual/remove_demo_records.sql`).
- Turn off the Email sign-in provider in Supabase (the site uses Google only).
- After PayMongo verification: set the test keys, run the sandbox checklist in `docs/payments.md`, then decide on going live.
