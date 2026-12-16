# PADDLE TOP Owner Desk — getting started

The Owner Desk is at **yoursite/admin**. It is not linked from the public site.
Sign in with your approved Google account. Other accounts are refused.

## First-time setup (before opening online booking)

Open **Settings** and fill in:

1. **Hourly Court Rate** — what one court costs per hour.
2. **Opening / Closing Time** — whole hours; the last booking ends at closing time. Pick **Midnight (end of day)** to make the 11 PM – 12 AM hour bookable. Hours can't run past midnight.
3. **Advance Booking Window** — how many days ahead customers can book.
4. **Minimum Lead Time** — how many minutes before start online booking closes for a slot.
5. **Checkout Hold Duration** — how long a slot is reserved while a customer pays (10 minutes is typical).
6. **Public Venue Details** — name, phone, email, address. Anything left blank is simply not shown on the website.
7. **Booking, Rain & Refund Policy** — shown on the public Policies page. Have it reviewed before going live.
8. **Paddle Pickup Window** — how many hours a customer has to pick up and pay for a paddle reserved online (1–336). Online paddle reservations stay closed until you set it.

Online booking stays closed until items 1–5 are set; the Desk shows a reminder until then.

Under **Courts** you can disable a court long-term. For a few hours or days, use **Closures** instead.

## Daily use

- **Today (Live Desk)** — who is on which court now, what's next, today's paid and pending totals.
  - **Register Walk-In**: pick court, date, start time, hours, name. Choose how they paid, or *Not yet paid* if they'll pay later.
  - Click a booking to check in, mark completed or no-show, extend the session, record a payment, or cancel.
- **Reservations** — search by name, phone, email or reference code (searches all dates), or browse Today/Tomorrow/Upcoming/Past.
- **Closures** — block a court or the whole venue for maintenance, rain or events. Existing bookings in that window are listed so you can contact the players; they are not cancelled automatically.

## Money

- **Transactions** — every payment the system knows about. Only *paid* entries count as revenue. Pending entries can be marked paid when you collect.
- **Online payments needing review** (top of Transactions, only appears when needed): someone paid online but the booking could not be confirmed automatically (for example the slot was taken after their hold expired). Contact them, rebook or refund them from your PayMongo dashboard, then type what you did and press **Mark Resolved**.
- Cancelling a paid booking does **not** refund it. Refunds are done by you — in cash, or from the PayMongo dashboard for online payments.
- **Analytics** — paid revenue, utilization against your operating hours, busiest hours, payment-method totals.

## Paddles

- **Add Paddle Model**: name, price, stock, photo URL (only use photos you own or are licensed to use). New paddles start hidden; tick *Visible in Public Shop* when ready. A paddle cannot be published without a price.
- **Sell** records a counter sale and reduces stock. **+1 / −1** adjusts stock for deliveries or corrections.
- **Customer Pickup Orders**: customers reserve online and pay when they pick up. Confirm → Mark Ready → Record Payment → Mark Picked Up. Cancelling returns the stock.
- Each unpaid order shows its *Pick up by* deadline. After it passes, the order is marked **Expired** and the paddle goes back on sale automatically. If the customer turns up later, use **Sell** for a counter sale instead.
- The five sample paddles that came with the system are hidden drafts — edit them into real products or remove them.

## Access

Owner access is granted by a database entry, not by email address. To add or remove an owner, ask your developer (see `docs/auth-setup.md`).
