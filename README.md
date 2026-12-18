# Ko roti – Drone Show Spin & Win

A mobile-first campaign site for collecting customer mobile numbers and birthdays.

## Pages (customer flow)
| Step | URL | What it does |
|---|---|---|
| 1. Spin the wheel | `/` | 6-gift wheel in Ko roti brand colours |
| 2. Questionnaire + claim | `/survey` | 5-point Likert survey, then mobile number + birthday to claim the gift |
| 3. Voucher | `/voucher/KR-XXXXXX` | Black & gold coupon with the code to show at the counter |
| Admin | `/admin` | Password-protected dashboard (see below) |

## Admin panel (`/admin`)
- **Dashboard** – surveys, spins, customers captured, conversion, redeemed vouchers, birthdays this month, survey averages. Open/close the campaign.
- **Gifts & winning %** – edit the 6 gift names, descriptions, colours, winning % (must total 100), stock limits, and how many days each voucher is valid.
- **Customers** – search, filter by birth month (for birthday campaigns), export everything to CSV/Excel.
- **Redeem voucher** – staff type the code to mark it used (stops double use).
- **Survey questions** – edit the Likert statements.

## Fair-play rules built in
- The prize is decided on the server, not in the browser, so the winning % can't be tampered with.
- One spin per visitor (refreshing shows the same result) and one gift per mobile number.
- Sri Lankan numbers like `0771234567` are saved as `+94771234567`.

## Voucher QR code
Each coupon shows a QR code. Staff scan it with their phone camera; it opens `/admin?redeem=KR-XXXXXX`
(log in once), shows the gift, name and number, and they tap **Mark as redeemed**. A voucher can only be redeemed once.

## SMS
The voucher is sent by SMS when a customer claims (toggle and message text in Admin → SMS, which also has a **Send test SMS** button and a log).
Choose a provider with Railway variables, then redeploy:

| Provider | Variables |
|---|---|
| Test mode (default) | none – messages are only logged, nothing is sent |
| Notify.lk | `SMS_PROVIDER=notifylk`, `NOTIFYLK_USER_ID`, `NOTIFYLK_API_KEY`, `SMS_SENDER_ID` (use `NotifyDEMO` while testing) |
| Text.lk | `SMS_PROVIDER=textlk`, `TEXTLK_API_KEY`, `SMS_SENDER_ID` |
| Twilio | `SMS_PROVIDER=twilio`, `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `TWILIO_FROM` |

Optional: `PUBLIC_URL` (e.g. your custom domain) for links in SMS and QR codes.

## Run it
Requires Node.js 22.13 or newer (uses Node's built-in SQLite, no database server needed).

```bash
npm install
ADMIN_PASSWORD="choose-a-strong-password" npm start
# open http://localhost:3000  and  http://localhost:3000/admin
```

Environment variables: `ADMIN_PASSWORD` (required for live use), `PORT` (default 3000), `DB_FILE` (default `./koroti.db`), `NODE_ENV=production` (when served over HTTPS).

## Deploy
Any host that runs Node or Docker with a persistent disk works (Render, Railway, Fly.io, a VPS, DigitalOcean App Platform).
The database is the single file `koroti.db`; make sure it lives on a persistent volume and back it up.

```bash
docker build -t koroti .
docker run -p 3000:3000 -e ADMIN_PASSWORD=... -v koroti-data:/data koroti
```

### Railway
1. New Project → Deploy from GitHub repo → pick this repo (it builds from the Dockerfile).
2. Variables: add `ADMIN_PASSWORD`.
3. Right-click the service → Attach Volume → mount path `/data` (keeps the customer database across deploys).
4. Settings → Networking → Generate Domain.

Put the site behind HTTPS and print a QR code of the URL on the drone-show banners.
