# PADDLE TOP Owner Desk — getting started

The Owner Desk is at **yoursite/admin**. It is not linked from the public site.
Sign in with your approved Google account. Other accounts are refused.

## Multi-court QR bookings

Players can select up to four courts on one date. Each court can have different consecutive hours. The summary shows the individual prices and one combined total. All courts share a countdown and one QR payment code. PayMongo checkout remains single-court.

In **Payments**, review the courts, hours and combined amount. Enter the amount actually received once. If any slot becomes unavailable before confirmation, the full payment goes to review. Partial payments need a top-up before any court is confirmed.

**My Bookings** and the Owner Desk show each court under the same booking reference. Check-in, extensions, transfers and cancellations apply to the individual court. The ledger splits the payment by court for revenue reporting. Each allocation counts once.

## First-time setup (before opening online booking)

Open **Settings** and fill in:

1. **Court rates** — under *Rates by Time of Day*, add one row per price band (e.g. 8:00 AM → 4:00 PM ₱200, 4:00 PM → Midnight ₱300). Each hour is charged by the band it **starts** in, so 3–5 PM costs ₱200 + ₱300. The bands must cover every open hour or online booking stays closed. *Default Hourly Rate* is used only while no bands exist.
2. **Opening / Closing Time** — whole hours; the last booking ends at closing time. Pick **Midnight (end of day)** to make the 11 PM – 12 AM hour bookable. Hours can't run past midnight.
3. **Advance Booking Window** — how many days ahead customers can book.
4. **Minimum Lead Time** — how many minutes before start online booking closes for a slot.
5. **Checkout Hold Duration** — how long a slot is reserved while a customer pays (10 minutes is typical).
6. **Public Venue Details** — name, phone, email, address. Anything left blank is simply not shown on the website.
7. **Booking, Rain & Refund Policy** — shown on the public Policies page; Court QR customers must tick that they accept it (the exact text they accepted is stored with each payment). It should say plainly: customer cancellations, no-shows and late arrivals are not refunded; pasalo is allowed until the cutoff; if the venue cancels, the player is rebooked, or refunded if rebooking isn't possible; payments that don't produce a booking are returned; and whether rescheduling is allowed.
   *Legal caution:* DTI treats "no return, no exchange"-style notices as not overriding consumer rights under the Consumer Act (RA 7394). A no-refund rule for the customer's own cancellations is a business policy; it does not cover cases where the venue fails to provide the court. Have the final wording checked by a lawyer before going live.
8. **Paddle Pickup Window** — how many hours a customer has to pick up and pay for a Pay at Pickup order (1–336). Online paddle reservations stay closed until you set it.
9. **Pasalo Cutoff** — players can hand a paid booking to someone else (pasalo) until this many minutes before it starts (default 60).
10. **Online Payment** — *QR code* (you check each payment), *PayMongo checkout*, or *Off*. QR mode needs a policy (item 7) and at least one account under **QR Payment Accounts**: upload the QR from your GCash or bank app, give it a label (e.g. "GCash", "BDO"), and replace the image any time. *Time to pay* and *Time to verify* (defaults 30 and 120 minutes) control how long the hours stay held.

Online booking stays closed until items 1–5 are set; the Desk shows a reminder until then.

Under **Courts** you can disable a court long-term. For a few hours or days, use **Closures** instead.

## Daily use

- **Today (Live Desk)** — who is on which court now, what's next, today's paid and pending totals.
  - **Register Walk-In**: pick a court, date and start time. Choose a duration by its end time, then enter the player name. You can include the current hour and continue until closing or the next booking, hold or closure. Use **Refresh** to recheck openings. If another booking takes the slot before confirmation, choose a new time. Choose how they paid, or *Not yet paid* if they'll pay later.
  - Click a booking to check in, mark completed or no-show, extend the session, record a payment, or cancel.
- **Reservations** — search by name, phone, email or reference code (searches all dates), or browse Today/Tomorrow/Upcoming/Past.
- **Closures** — block a court or the whole venue for maintenance, rain or events. Customers see **Closed** and the chosen reason on the affected hours. Choose **Other** to write your own public explanation, such as “Holiday hours”. Keep personal information out of it. A staff note entered with a preset reason stays private. Existing bookings in that window are listed so you can contact the players; they are not cancelled automatically.

## Money

- **Transactions** — every payment the system knows about. Only *paid* entries count as revenue. Pending entries can be marked paid when you collect.
- **Payments** (badge = work waiting): QR payments customers have sent proof for. For each one, open your GCash/bank app, find the transfer by its reference (and the `PT-XXXX` code in the message), click **View screenshot** if needed, and **type the amount that actually arrived** — it is never pre-filled.
  - Less than the price → the customer is asked to send the rest; their next proof appears here again.
  - The price or more → the active booking or order is confirmed. the ledger records only the price and the extra is listed as *to return*.
  - The hours were taken meanwhile → no booking; the whole amount is listed as *to return*.
  - **Reject** (reason required, shown to the customer) releases reserved hours or stock. Anything already received is listed as *to return*.
  - After sending money back, type how in **Mark returned**. Money is never kept as credit.
  - **Find by payment code** looks up any QR payment, finished or not.
- **Online payments needing review** (top of Transactions, PayMongo mode only): someone paid by PayMongo but the booking could not be confirmed automatically. Contact them, rebook or refund them from your PayMongo dashboard, then type what you did and press **Mark Resolved**.
- Customer cancellations and no-shows are not refunded (your policy). Cancelling a paid booking in the Desk does **not** refund it; any refund you decide to give (for example when *you* have to cancel and can't rebook) is done by you — in cash, by GCash/bank transfer, or from the PayMongo dashboard.
- **Pasalo**: a player can hand their paid booking to another signed-in player from My Bookings. The booking then shows *Transferred from X → Y*. The payment stays with the booking; no money moves through the venue.
- **Emergencies**: if you must close a court that already has bookings, contact the players and rebook them by hand (Reservations → Manage).
- **Analytics** — paid revenue, utilization against your operating hours, busiest hours, payment-method totals.

## Paddles

- **Add Paddle Model**: enter the name, price and stock. New paddles with a price default to **Visible in Public Shop**. Uncheck it before saving to keep a draft. Existing drafts stay hidden until you choose **Publish**. Select **Hide from shop** at any time to unpublish a listing. A paddle cannot be published without a price.
- In **Add** or **Edit**, scroll below Description to **Product Specifications**. Enter confirmed details with units, then save. Clear a value to hide it. The shop card shows weight and core when provided. Open the product for all saved specifications.
- **Product photo** — upload a JPG, PNG or WebP up to 20 MB, or paste an HTTPS image link. Preview the photo and save. Choose **Replace photo** to change the file or **Remove photo** to return to the illustration or enter a link. Use only photos you own or have permission to share. Uploaded photos have public URLs even when the product is hidden.
- The shop uses a smaller thumbnail. Customers can open the larger image in the paddle details. Uploads keep their proportions up to 2,000 pixels on the longest side. Keep your original for future edits.
- **Sell** records a counter sale and reduces stock. **+1 / −1** adjusts stock for deliveries or corrections.
- **Pay at Pickup** is the default. In **Customer Pickup Orders**, customers pay at the counter. Confirm → Mark Ready → Record Payment → Mark Picked Up. Cancelling returns the stock.
- Each unpaid counter pickup shows its *Pick up by* deadline. After it passes, the order is marked **Expired** and the paddle goes back on sale automatically. If the customer turns up later, use **Sell** for a counter sale instead.
- **Pay by QR** uses your enabled QR payment accounts when Online Payment is set to QR. The customer has the configured time to pay and submit proof. They can reopen the payment under **My Bookings → Paddle orders → View QR payment**.
- A timely receipt holds stock for review. In **Payments**, look for **Paddle pickup**, check the amount in your actual bank or GCash account, and confirm only money received. A screenshot alone does not confirm payment. Use the payment code shown under **Customer Pickup Orders** to find a particular request.
- Full payment confirms the order and records one paddle sale. In **Paddles & Orders**, select **Mark Ready → Mark Picked Up**. Do not collect again. Paid orders no longer expire.
- Rejection or expiry releases stock. For a late transfer, verify the proof and return the money manually. Use **Mark returned** after sending it back. For an expired partial payment, reject with a reason to queue the received amount for return.
- The five sample paddles that came with the system are hidden drafts — edit them into real products or remove them.

## Access

Owner access is granted by a database entry, not by email address. To add or remove an owner, ask your developer (see `docs/auth-setup.md`).

## Selling a model in multiple colors

1. In **Paddles & Orders**, add a paddle or edit an existing one. Check **Sell this paddle by color**. Start a new model, give the current stock a color name and swatch, and save. Use the model name without the color.
2. Choose **+ Add color** next to that inventory item. Enter the new color, upload its photo and enter only its own stock. Leave the price override empty to use the model price. Save each color separately.
3. If the other color already has its own inventory row, edit that row instead. Check **Sell this paddle by color** and select the first model under **Group with**. This replaces shared details with the selected model’s details and retains this row’s inventory and photo. Check the price before saving. Do not add the same units twice.
4. Edit any linked row to update the whole model’s name, description, series, specifications or base price. Photos, taglines, visibility, overrides and quantities belong to individual colors. Mark a preferred color to show it first when available. Hide a discontinued color using its visibility control. An item with zero stock stays visible as sold out.
