# Simon's Snips booking system

Online booking for an at-home barber. One Cloudflare Worker, a D1 database, Twilio for texts.

- Customer page: `/`
- Simon's admin page: `/admin`

## What it does

**Customers** (no account): pick one or more people and services, choose a start time in 5-minute steps (adjustable in Settings),
give name and mobile (email optional), accept the 24-hour cancellation policy, and confirm with a
texted 6-digit code. They get a confirmation text and reminders 24 hours and 1 hour before.

**Simon:** private aliases for clients, import of phone contacts, add clients and book appointments himself (any time that doesn't overlap, with or without a confirmation text), weekly hours (with breaks), special hours, services and prices, notices, appointments
(completed / no show / cancelled), the service fee and tip for each visit with totals, client notes, automatic no-show and cancellation flags, and the
public intersection and city. The full address is private and only goes into texts if he ticks the box.

## Run it on your computer

Needs Node 22+.

```bash
npm install
cp .dev.vars.example .dev.vars    # then set ADMIN_PASSWORD
npm run db:local
npm run dev                       # http://localhost:8787
```

With `SMS_MODE=log` no texts are sent; codes and messages show under **Admin → Texts**.

## Put it online

```bash
npx wrangler login
npm run db:remote                         # apply any new database migrations
npx wrangler secret put ADMIN_PASSWORD    # Simon's password, long and unique
npx wrangler secret put SESSION_SECRET    # e.g. output of: openssl rand -hex 32
npx wrangler secret put TWILIO_ACCOUNT_SID
npx wrangler secret put TWILIO_API_KEY_SID      # starts with SK
npx wrangler secret put TWILIO_API_KEY_SECRET   # shown once when you create the key
npx wrangler secret put TWILIO_FROM       # your Twilio number, like +19055551234
npm run deploy
```

You can set `TWILIO_AUTH_TOKEN` instead of the two API key secrets. Do **not** set `SMS_MODE` in production. To use a Twilio Messaging Service instead of a single number,
set `TWILIO_MESSAGING_SERVICE_SID` rather than `TWILIO_FROM`.

The location starts as Main & Bronte, Milton. Open `/admin` → **Settings** to add the address and how to cancel.
Check **Services** (add prices there) and **Availability**: the starting values are examples.

### Before going live with Twilio

- US and Canadian carriers require sender registration (toll-free verification, or A2P 10DLC for
  local numbers). Unregistered texts may be blocked. Approval can take days, so start early.
- A trial Twilio account only texts numbers you have verified with Twilio.
- In Twilio, limit SMS geographic permissions to Canada/US and set a spending alert.

## Install Simon's admin as an app

The admin has its own link, `https://<your-address>/admin`, and installs as a separate app:

- **iPhone/iPad:** open the link in Safari → Share → **Add to Home Screen**.
- **Android/Chrome:** open the link → menu → **Install app**.

It updates itself after each deployment: it checks when reopened and every minute while open.
If something is half-typed, it shows an **Update available** button instead of reloading.
It needs a connection and stores no client data on the phone.

## Good to know

- Customers see start times only within 90 minutes of each day's first opening, so days fill from the
  front. Change or switch off (0) under Settings → Booking rules. Simon's own bookings aren't limited.
- Aliases are only ever shown in the admin, never on the booking page or in texts.
- Importing: export contacts as `.vcf` (iPhone) or Google CSV, then Admin → Clients → Import contacts.

- Only Canadian and US (+1) numbers are accepted.
- Customers can't cancel online; they contact Simon, who marks it in the admin.
- A time is reserved when the code is confirmed, not before.
- Reminders only go out between 8 AM and 9 PM (shop time). A 1-hour reminder that would fall outside that is skipped; a day-before one moves to that morning or evening.
- Moving or cancelling an appointment from the admin can text the client what changed (on by default). Moved appointments get fresh reminders.
- Changing hours or adding special hours does not move or cancel existing appointments.
- Code texts are limited per phone, per IP and per day (150) to protect the Twilio bill.
- "Client cancelled" flags the client; "I cancelled" does not, and does not text them.

## Tests

```bash
npm test            # time zones, slots, phone numbers, message contents
npm run typecheck
npm run test:e2e    # needs `npm run dev` running on a fresh local database, SMS_MODE=log
```
