# Ko roti – Drone Show Spin & Win

A mobile-first campaign site for collecting customer mobile numbers and birthdays.

## Pages
| Page | URL | What it does |
|---|---|---|
| 1. Questionnaire | `/` | 5-point Likert survey (questions editable in admin) |
| 2. Spin the wheel | `/spin` | 6-gift wheel. After winning, customer enters mobile number + birthday to claim |
| 3. Voucher | `/voucher/KR-XXXXXX` | The customer's voucher code to show at the counter |
| 4. Admin | `/admin` | Password-protected dashboard (see below) |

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
