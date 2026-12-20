# Miami Rescue 24/7: dispatch platform (pilot)

The smallest version of our own platform that runs real jobs:

1. **Customer request form** (English/Spanish): name, phone, street, unit, ZIP, service, description. Goes straight into the system. The address is checked (see below).
2. **Dispatch board** (login): requests by status (New, Assigned, On the way, Arrived, Done, Cancelled), manual assignment, technicians with trades and Florida licenses.
3. **Technician view** (mobile web, no app): assigned jobs, big status buttons, one tap to call the customer or open Maps.
4. **Customer tracking link** (sent by WhatsApp): technician photo, name and trade, plus the job status.

Not in the pilot: payments, native apps, automatic dispatch, customer accounts, Service Fusion, live GPS.

## The Florida license rule

Electrical, plumbing, HVAC and **mold** jobs can **never** be assigned to a technician without a valid,
verified Florida license on record. (Water mitigation has no state license, so it isn't covered.) A technician can be licensed for a trade in either of two ways:

| How they're licensed | What's recorded | Example |
|---|---|---|
| **Their own license** | The license, in their name | A plumber with their own CFC license |
| **Covered by a company's license** | A **company license** (company name, class, number) entered once under Technicians, then **Company licenses**, and linked to every technician it covers | Ernesto works under Homero's license at Shama Construction |

Either one counts, as long as it is on DBPR, current, and verified by the owner. One company license
can cover many technicians; a technician can have their own license for one trade and company coverage
for another. **Journeyman cards** (county certificates) are recorded per technician and watched for
expiry, but they don't unlock jobs on their own: only a DBPR license does. A general contractor license
(CGC, CBC, CRC) isn't accepted for these trades, because in Florida electrical, plumbing and HVAC work
needs its own license class.

This is enforced in the backend (`backend/app/licensing.py`), not just hidden in the screen, and no one
can override it, emergencies included. Company licenses follow the same rules as personal ones: format
checked, DBPR checked, verified by the owner, unverified again after any change, and they can't be
changed, unlinked or removed while a technician they cover has an open job that needs them. It also blocks the
ways around it:

- changing an assigned job's service to a licensed trade the technician isn't licensed for
- removing a license, or changing its expiry or trade, while the technician has an open job that needs it
- reopening a closed job for a technician whose license has since expired

**Licenses are checked against Florida's own record.** Florida publishes its licensee lists as free
public-records downloads; there is no API, these flat files are the official channel. A copy is
pulled every day into `dbpr_licenses` (the electrical, construction and mold files: `lic08el.csv`,
`CONSTRUCTIONLICENSE_1.csv`, `lic07mold.csv`), and a license is refused unless the state's list agrees:

- the number has to **exist** on the public record, so an invented one can't be entered at all
- its class has to match the trade (an EC number can't be saved as a plumbing license)
- it has to read **Current and Active**, which is what rules out the suspended, on-probation and
  inactive licenses that still carry a future expiry date
- the **expiry is taken from the state's row**, not from what was typed, so a date edited to look
  current never gets stored

The daily sync re-checks every license already on file, so one that is suspended or lapses stops
counting on its own and the technician is blocked without anyone having to notice.

If the download fails or the copy goes stale (`DBPR_MAX_AGE_DAYS`, 14 by default), licenses are
accepted on their format alone, exactly as before — a state website being down must never stop the
company dispatching an emergency — and the Technicians page says the automatic check is off.
Run one by hand with `docker compose exec api python -m app.cli sync-dbpr`.

**And verified by the owner.** The automatic check proves the license exists and is live; it cannot
prove it belongs to *this* technician. That is still the **owner** account's job: Ernesto looks it
up and marks it verified, and his name and the time are recorded. On top of that:

- the class must match the trade (EC/ER electrical, CFC/RF plumbing, CAC/CMC/RA/RM HVAC, MRSR mold) and the
  number must have that class's format (e.g. `EC13008123`), so made-up or mistyped numbers are refused.
  Mold numbers are short, as DBPR lists them (`MRSR4`, `MRSR1342`); leading zeros typed from a card are
  dropped (`MRSR0000017` is saved as `MRSR17`). Only **Mold Remediator (MRSR)** counts for mold jobs: a
  Mold Assessor (MRSA) license allows inspecting and testing, not removal
- any change to a license (number, class, trade, expiry) makes it **unverified** again, so pushing an
  expired date forward doesn't work
- an expiry more than ~2 years ahead is refused (Florida contractor licenses renew every 2 years)
- a personal license number can be on only one technician, so licenses can't be copied between people
  (people who share a company's license are linked to the one company license instead)
- every technician and license change is kept in a permanent **History** (who, what, when)

Every refused attempt is recorded in the job's Activity log. A license is valid through its
expiry date on the Miami calendar. Water and mold jobs need no license; assigning one to a technician
who doesn't list that trade asks the dispatcher to confirm first.

## Address and phone checks

1. **Service area:** the ZIP must be 5 digits and listed in `backend/app/data/service_area.json`:
   every home-delivery ZIP in **Miami-Dade (80), Broward (55), Lee (32) and Hillsborough (51)** counties,
   218 in all. PO-box ZIPs are left out. Customers outside it see a clear message with the phone number.
   Each job shows its county on the dispatch board, in the job panel and in the assign dialog, so a
   Tampa job doesn't go to a Miami technician by mistake.
2. **House number:** the street must start with the house or building number (`123 SW 8th St`).
3. **Street lookup:** the address is checked in the free US Census Bureau geocoder (no API key).
   With `ADDRESS_STRICT=true` (default), customers can only send an address it finds; otherwise they're
   asked to check it or **call**, and the dispatcher enters the job by phone. If the street exists but
   in a ZIP outside the area, it's refused as out of area.
4. **Never blocking on an outage:** if the Census service is slow or down, requests go through as
   "Address not checked".
5. **Dispatchers** can enter any address for a phone job; anything the lookup can't confirm or that is
   outside the area is flagged on the board, with an **I confirmed it with the customer** button.
6. **Phone numbers** must be real, dialable US numbers for customers, technicians and phone jobs alike:
   +1, a valid area code and exchange, no N11 codes (911…), and no 555 numbers (555-0100 to 555-0199
   are the fictional numbers used in films and examples). Set `ALLOW_INTERNATIONAL_PHONES=true` to accept
   foreign numbers. The test suites set `ALLOW_TEST_PHONES=true` so they can use fictional 555-01xx
   numbers and never message a real person: **never set it on a real server.**
7. **Coordinates:** verified addresses store latitude/longitude, ready for the map and GPS phase.

## How it's built

| Part | Tech |
|---|---|
| Backend | Python 3.12, FastAPI, SQLAlchemy 2, Alembic migrations |
| Database | PostgreSQL 16 |
| Frontend | React 18, Vite, Tailwind CSS |
| Web server | Caddy (automatic HTTPS, serves the app, proxies `/api`) |
| Hosting | One DigitalOcean droplet, Docker Compose |
| WhatsApp | Manual pre-filled links now; Twilio when approved (one setting) |

```
backend/
  app/
    main.py            app setup; syncs services on start
    models.py          users, services, technicians, licenses, jobs, job_events
    licensing.py       the Florida license rule (the only place that decides)
    jobs.py            status changes
    notify.py          WhatsApp messages (manual links + Twilio)
    routers/           public (form, tracking), auth, staff (board), tech (technician view)
    data/services.json the services customers can pick (edit this file to change them)
    cli.py             create dispatcher logins
  migrations/          Alembic database migrations
  tests/               pytest suite (runs against PostgreSQL)
frontend/
  src/pages/           RequestPage, TrackPage, TechPage, dispatch/*
  src/api/http.js      talks to the backend
  src/api/demo.js      in-browser stand-in backend for the clickable demo only
deploy/Caddyfile
deploy/postgres.conf     database settings tuned for the droplet
deploy/backup/           dump, verify, restore (the backup sidecar)
deploy/db/               creates the mr_test database for the local stack
docker-compose.yml       the droplet
docker-compose.dev.yml   the whole stack locally, PostgreSQL included
docs/whatsapp-templates.md
```

Addresses: the request form lives at `request.miamirescue247.com`; the dispatch board at
`app.miamirescue247.com` (also `/dispatch`). Technicians get `app.miamirescue247.com/t/<private-code>`;
customers get `request.miamirescue247.com/track/<private-code>`.

## Deploy on the DigitalOcean droplet

1. **Droplet:** Ubuntu 24.04, Basic Regular, 2 vCPU / 4 GB ($24/month), US East region
   (New York or Atlanta). Add your SSH key. DigitalOcean's paid droplet backups are optional:
   the app makes its own encrypted off-site backups (step 10).
2. **DNS:** in the domain's DNS settings, add two **A records** pointing to the droplet's IPv4 address:

   | Type | Name | Value | TTL |
   |---|---|---|---|
   | A | `request` | droplet IP | 300 |
   | A | `app` | droplet IP | 300 |

   - **Don't change** the existing records for the bare domain (`@`), `www`, or `MX`: those are the
     company's current website and email. The pilot only adds the two subdomains.
   - If the domain uses **Cloudflare**, set both records to **DNS only** (grey cloud), so Caddy can get
     its HTTPS certificates directly.
   - If there are **AAAA** (IPv6) records for `request` or `app`, remove them or point them at the
     droplet's IPv6 too. If the domain has **CAA** records, they must allow `letsencrypt.org`.
   - Before step 6, check from your computer that both answer with the droplet IP:
     `dig +short request.miamirescue247.com` and `dig +short app.miamirescue247.com`.
     Caddy keeps retrying certificates, so starting a bit early is harmless; it just won't be on
     HTTPS until DNS has caught up.
3. **Docker and firewall** (SSH into the droplet):
   ```bash
   curl -fsSL https://get.docker.com | sh
   ufw allow OpenSSH && ufw allow 80/tcp && ufw allow 443/tcp && ufw allow 443/udp && ufw --force enable
   ```
4. **Code:**
   ```bash
   git clone git@github.com:<company-org>/<repo>.git /opt/miami-rescue && cd /opt/miami-rescue
   cp .env.example .env
   ```
5. **Settings:** edit `.env`. Generate `POSTGRES_PASSWORD` and `SECRET_KEY` with `openssl rand -hex 32`,
   and set `COMPANY_PHONE`.
6. **Start:**
   ```bash
   docker compose up -d --build
   docker compose logs -f web api      # Ctrl+C to stop watching
   ```
7. **Dispatcher logins** (one per person; you'll be asked for a password):
   ```bash
   docker compose exec api python -m app.cli create-dispatcher --name "Ernesto Oliva" --email info@miamirescue247.com --owner
   docker compose exec api python -m app.cli create-dispatcher --name "Coordinator Name" --email coordinator@miamirescue247.com
   ```
   `--owner` gives Ernesto the one extra power: verifying technicians' licenses. Other commands:
   `set-role --email … --role owner|dispatcher`, `set-password --email …`, `disable-dispatcher --email …`,
   `list-dispatchers`.
8. **Team:** log in at `https://app.miamirescue247.com`, open **Technicians**, add each technician with
   trades, photo and Florida licenses, then press **Send by WhatsApp** to give them their private link
   (ask them to add it to their iPhone home screen).
9. **Test run:** submit a request from your phone, assign it, tap through the technician view, and watch
   the tracking page update.
10. **Backups:** follow the one-time setup in [docs/backups.md](docs/backups.md): encryption keys,
    off-site storage, email alerts. Then confirm:
    ```bash
    docker compose exec backup backup.sh now
    docker compose exec backup restore.sh --verify
    docker compose exec backup backup-health.sh      # must say ok
    ```

### Updating

```bash
cd /opt/miami-rescue && git pull && docker compose up -d --build
```
Database migrations run automatically when the API starts.

**One-off step when upgrading to license verification.** That release adds owner and dispatcher
roles, and only the owner can verify a license. Existing logins all become dispatchers, so if you
have more than one, nobody can verify and licensed-trade jobs can't be assigned until you run:

```bash
docker compose exec api python -m app.cli set-role --email info@miamirescue247.com --role owner
```

The same migration tidies the licenses already on record: it stores the class code on its own
(`EC`), removes spaces and dashes from numbers, and where a renewal was entered as a second row
with the same number it keeps the later one and notes the other in that technician's History.
If the same number is on two different technicians it stops and names them, because only you can
say whose it is; sort that out in the Technicians tab and deploy again. Licenses stay unverified
until you check each on myfloridalicense.com and mark it verified.

## The database in production

PostgreSQL runs in the `db` container with settings in [deploy/postgres.conf](deploy/postgres.conf),
tuned for a 2 vCPU / 4 GB droplet sharing the machine with the API and Caddy. The file is commented;
the choices worth knowing are:

- **Commits are flushed to disk** (`synchronous_commit = on`). A job the dispatcher accepted survives
  a power cut. Don't turn this off to make writes faster.
- **Page checksums are on**, so disk corruption becomes a clear error instead of a wrong answer.
  This can only be set when the data directory is first created — see the warning below.
- **512 MB of shared buffers** and an SSD-aware planner (`random_page_cost = 1.1`), rather than the
  defaults, which assume a much smaller machine with spinning disks.
- **50 connections**, against the API's pool of at most 10 ([backend/app/db.py](backend/app/db.py)),
  leaving room for psql and the backups.
- **Queries slower than 500 ms are logged**, along with checkpoints and lock waits:
  `docker compose logs db`.

The API sets its own `statement_timeout`, `lock_timeout` and `idle_in_transaction_session_timeout`,
so one runaway request can't hold a connection or its locks all night. Those limits apply only to the
API's connections — backups and migrations open their own and are never cut short.

> **Before the first start:** page checksums are applied by `initdb`, which only runs when the data
> directory is empty. Starting the stack once without them means turning them on later requires taking
> the database offline. Check with
> `docker compose exec db psql -U mr -d mr -c "show data_checksums"` — it should say `on`.

### Backups

Every 30 minutes the database, technician photos and `.env` are backed up, checked, kept on the
droplet, and (once storage is set up) **encrypted and copied off-site**. A restore is tested
automatically every day, and the `backup` container turns unhealthy whenever any of this stops
working. Setup, alarms, rollback and full disaster recovery: **[docs/backups.md](docs/backups.md)**.

The setup takes about 20 minutes and should be done before real jobs start. Until it is,
`docker compose ps` shows the backup container as unhealthy on purpose: without off-site copies,
losing the droplet would lose every backup with it.

### Upgrading PostgreSQL

The image is pinned to an exact version (`postgres:16.15-alpine`) so a rebuild never moves the database
underneath you. Patch releases within 16.x are a safe swap: change the tag and
`docker compose up -d db`. Moving to 17 needs a dump and reload — take a backup, verify it with
`restore.sh --verify`, then restore it into the new version.

### Not covered yet

Continuous point-in-time recovery. Today the worst case is losing up to 30 minutes of data.
WAL archiving would close that to seconds; it is worth adding when the platform carries real volume.

## Daily operation notes

- New requests play a sound on the dispatch board and show in the browser tab title. Keep the
  board open in a tab at night, and click the page once after opening it so the browser allows sound.
- A New request that has waited 10 minutes or more is flagged in orange.
- On a phone, the board shows one status at a time, with tabs (New, Assigned, …) and their counts.
- **Technicians are alerted to new jobs** three ways: a phone notification even with the page closed
  (see Phone notifications), a beep, vibration and banner while the page is open, and the WhatsApp
  message (tap **Send job to …** in manual mode; automatic once Twilio is on).
- The WhatsApp buttons open the WhatsApp **app** with the message ready. On a computer without the app,
  use the **WhatsApp Web** link under the button.
- Phone calls can be entered with **New phone job**.
- If a technician's link is shared by mistake, open the technician and press **New link**. The old one
  stops working immediately.
- Technician photos are cropped square automatically.

## Changing the service area

`backend/app/data/service_area.json` has two parts: `areas` (each county's ZIPs, used to show the county)
and `zips` (all of them together, used by the address check). Keep both in step, then redeploy. The lists
come from USPS ZIP data in the `zipcodes` Python package, keeping only home-delivery (`STANDARD`) ZIPs:

```python
import zipcodes
sorted(z["zip_code"] for z in zipcodes.filter_by(state="FL", county="Broward County")
       if z["zip_code_type"] == "STANDARD")
```

A few ZIPs cross a county line; each is listed under its main county. Also update the copy in
`frontend/src/api/demo.js` so the clickable demo matches (production doesn't use that copy);
`backend/tests/test_areas.py` fails if the two ever differ.

## Changing the services list

Edit `backend/app/data/services.json` (English and Spanish names, and the trade each belongs to), then
redeploy. Removed services disappear from the form but old jobs keep them.

## Phone notifications

Technicians get a notification for every job assigned to them, and dispatchers can get one for every
new request, **even with the page closed**. It's Web Push: free, no Twilio, no app store.

**Turn it on (once, on the server):**
```bash
docker compose exec api python -m app.cli generate-push-keys   # prints two lines
# paste them into .env, then:
docker compose up -d
```
Keep `VAPID_PRIVATE_KEY` secret. If the keys ever change, everyone has to turn notifications on again.

**Technicians:** open their job link and tap **Turn on job alerts**, then allow notifications.
- **Android:** that's all.
- **iPhone (iOS 16.4 or newer):** Apple only allows notifications for pages added to the Home Screen.
  The page shows the steps: Share, Add to Home Screen, then open **My jobs** from the Home Screen and turn
  alerts on there. The Home Screen icon opens that technician's own jobs.

**Dispatchers:** on the board, **Phone alerts** turns on notifications for new requests on that device
(phone or computer). On iPhone, add the board to the Home Screen first.

Notes:
- Each phone can **Send a test**. Turning alerts off removes that phone.
- Phones that uninstall or block notifications are cleaned up automatically.
- Only real browser push services (Apple, Google, Mozilla, Microsoft) are accepted as notification
  addresses, so a subscription can't be used to make the server contact anything else.
- Phones can delay notifications in battery-saving or Focus modes. For a job that needs a reply, the
  WhatsApp message (and a call) is still the backup.

## Phone apps

The site is also wrapped as a phone app on both platforms. Neither holds any app logic: both are
a shell around the live site, so shipping a change here reaches them without a new build. A build
is only needed when the domain, the app name, or the icon changes.

There are two apps on each platform, built from one project: a **customer** app around the
request page, and a **technician** app around `/app`.

- **Android** — Trusted Web Activities, built and signed in CI:
  **[docs/RELEASING.md](docs/RELEASING.md)**. The signing key can never be replaced, so that
  document is worth reading before touching anything about it.
- **iPhone** — `WKWebView` shells, built on GitHub's macOS runners and shipped through
  TestFlight: **[ios/README.md](ios/README.md)**.

The technician app needed one thing the customer app does not. **Web Push does not work inside a
`WKWebView`** — iOS delivers it only to Safari or a page added to the Home Screen — so a wrapped
`/app` would have cost technicians their job alerts. The technician app therefore goes to Apple
directly over APNs (`backend/app/apns.py`), while the Home-Screen page keeps using Web Push.
Both transports are tried, so a technician with the app *and* the page installed gets the alert
twice — the rarer wrong answer than one silently missing a job.

Getting an App Store reviewer into the technician app needs its own door, because our setup
codes are single use and expire in fifteen minutes:
**[docs/APP-REVIEW.md](docs/APP-REVIEW.md)**.

**[docs/INSTALLING-THE-APPS.md](docs/INSTALLING-THE-APPS.md)** is the one to hand to Ernesto:
how the apps get onto a phone on either platform, what only he can do in App Store Connect, and
how a technician is signed in afterwards. Written for him, so it has no commands in it.

## Technician card (customer side)

From the moment a job is assigned, the customer's tracking page shows who is coming: photo, **first name**,
role ("Electrician", "Plumber"…), **License verified** (only when the technician passes the license check for
this job's trade; trades with no state license show no badge), **jobs completed in Rescue**, stars and review
count (from customer ratings; "No reviews yet" until then), the arrival time while on the way, and recent reviews.
The card ends with "Contact only through Miami Rescue" and the company number, the job's fixed price, and the
warranty line.

**Never on the customer side:** the technician's surname, phone, WhatsApp, address, or any way to hire them
directly (`backend/tests/test_tech_card.py` checks every status). The customer's WhatsApp message also uses the
technician's first name only. Rescue assigns the technician; there is no directory, no "choose your technician"
screen and no comparison between technicians.

## Ratings (the automatic rating card)

When a job is **Done**, a rating card appears by itself on the customer's tracking page and waits there until it's
sent: stars (1 to 5), quick tags (good ones for 4-5 stars: On time, Professional, Quality work, Clean, Explained
everything; problem ones for 1-3: Late, Unprofessional, Poor quality, Messy, Didn't explain), an optional comment,
one Submit. One rating per job, only through the customer's own tracking link.

- **Reputation is calculated, never edited:** the technician card's stars, review count and recent reviews come
  straight from ratings (`reviews` table). Jobs completed counts finished Rescue jobs.
- **1-2 stars = same-day call:** a phone notification to every dispatcher with Phone alerts on, a red banner on Jobs
  and a red count on **Reviews**. A dispatcher calls the customer and presses **Mark called** (with a note).
- **Reviews page:** every rating with its job, customer, technician, tags and comment; **By technician** shows
  averages and how often each tag comes up, so patterns (repeated "Late") stand out over single ratings.
- **Privacy:** technicians see their average, tag counts and comments only from ratings at least a week old, and only
  once there are 3 or more, with no names, dates or job numbers, so no rating can be traced to a customer. On the
  public card, phone numbers, emails and links in comments are removed. The owner can hide a review from the public
  card (its stars still count). A rated job can't be deleted.

## Keeping payments in sync with PayPal

Refunds and late changes reach the app three ways, so a dropped webhook can never leave a refunded job showing Paid:

| Layer | When | Delay |
|---|---|---|
| **Webhook** | PayPal sends an event | Instant |
| **On view** | Opening a job (or the customer's tracking page) re-checks its payments in the background | Seconds |
| **paypal-sync service** | `python -m app.cli reconcile-payments --loop 60`: every minute for payments up to 7 days old, every 10 minutes up to 30 days, every 6 hours up to 180 days (PayPal's refund window) | ≤ 1 minute |

**Refunds are itemized.** Each PayPal refund is stored on its own (`refunds` table) with PayPal's refund ID, amount and
status, and counted once however it arrives (webhook, scheduled check, or **Check with PayPal now**; without a webhook
the check reads PayPal's refund list from the order details). The payment's state is calculated from its completed
refunds: **partly refunded** ("$50.00 refunded, $300.00 still paid") or **refunded** ("$350.00 in 2 refunds"). Each
refund gets its own activity entry with its refund ID. Pending refunds count once they complete. Refunds come out of
the service first and the tip last, so a partial refund leaves the technician's tip alone unless it goes beyond the
service amount. Payments marked refunded before refunds were itemized are re-read from PayPal once and rebuilt.

**A fully refunded job is closed** (Ernesto's rule): no new payment on it, from any route (the customer's page, an old
checkout started before the refund, or the background check finishing an approved checkout), no tip, and no amount
change. If the customer wants the service again, open a new job. A partial refund leaves the job paid. A refunded tip
is settled, so the customer is never asked to pay it again.

A check can also record: a **pending payment that cleared**, a **declined/failed** payment (no longer counted as paid),
an **abandoned checkout** the customer approved in PayPal before closing the page (the capture they approved is
finished), and a checkout PayPal voided or expired (closed, so the job stays payable). Every change is logged on the
job as "PayPal (check)". The job panel shows when payments were last checked and has **Check with PayPal now**.

- Run one pass by hand: `docker compose exec api python -m app.cli reconcile-payments` ("Everything matches PayPal."
  or what it corrected). Logs: `docker compose logs paypal-sync`.
- No database transaction is held open while calling PayPal; a lock on its own connection keeps two checkers from
  overlapping (`backend/app/reconcile.py`).

## Tips (100% to the technician)

The rating card ends with a tip: No tip (default), $10, $20, $30 or Other ($1 to $500), with "100% goes to <first name>".

- **Paid through the live PayPal flow:** if the customer hasn't paid yet, the service and the tip are **one** PayPal
  payment, with separate lines on PayPal's receipt ("MR-1042: …" and "Tip for Jose (100% to the technician)"). If they
  already paid, the tip is a separate tip-only payment (PayPal invoice `MR-1042-TIP`). The customer's receipt on the
  tracking page shows "Paid $2,520.00: service $2,500.00 + tip $20.00".
- **Counted only when paid.** A refund (PayPal webhook) takes the tip back out.
- **Technician:** "Your tips" on their jobs page: earned, paid out to them, still owed, and the tip per job.
- **Payouts:** until a payout bank is connected, the owner records each payout on the technician's profile (Tips
  section: amount and how, for example Zelle). It can never exceed what's owed, and every payout is in the history.

## Favorite technician

A preference inside dispatch, never a contact path. Customers have no accounts, so a favorite belongs to the
customer's **phone number** (one favorite per customer).

- **Save:** on a finished job's tracking page, "Save Jose as my favorite" (only the technician who did that job, only by
  that customer). It can be changed or removed. The browser remembers it so the request form can offer it.
- **Request:** the form shows "Request my favorite first (Jose)". The server applies it only if the favorite belongs to the
  phone number on the request. On phone jobs, the dispatcher types the caller's number and sees their favorite
  (staff only, name only) with "Ask for them first".
- **Dispatch:** auto-dispatch offers the job to the favorite first, with exactly the same rules as everyone (license,
  county, available, open-job limit). If he doesn't fit, it assigns another verified technician and logs why
  ("The customer's favorite, Jose, is busy on another job…"). With auto-dispatch off, the assign dialog lists the
  favorite first among those who can take it, tagged **Customer's favorite**.
- **Customer is told:** "Your favorite, Jose, is on this job" or "Jose wasn't available, so we assigned another verified
  technician".
- **Technician:** "Saved as a favorite by N customers" on his page; the Technicians list shows the count too.

## Leakage signals (owner only)

Two simple flags (brief rule 7) under **Signals**, visible only to the owner. They're signals, not proof: each shows its
evidence, and the owner marks it reviewed with a note (recorded in the audit trail).

- **Repeat client went quiet:** a customer had 2+ finished jobs with the same technician, their last job was with him,
  and they haven't requested anything for 60 days (`QUIET_DAYS` in `backend/app/signals.py`).
- **Cancelled, but looks completed:** a job cancelled after the technician arrived, or after it was marked done. This reads
  the job's activity log, so it still counts if the job was reopened before being cancelled. Shows time on site, who
  cancelled and the reason.

A reviewed signal stays quiet unless something new happens (for example, the same pair has another job and goes quiet
again).

## Payments (PayPal)

When a job is **Done**, the customer's tracking page shows the amount and PayPal's button (PayPal account,
or a debit or credit card). The price is the service's fixed price from `backend/app/data/services.json`
(`price_usd`); a dispatcher can change a job's amount in the job panel until it's paid (logged on the job).

- **Safe by design:** our server creates the PayPal order with the amount from our records (the browser can't
  change it), then captures it and checks PayPal's answer itself (COMPLETED, the expected amount, USD, our job id)
  before marking the job paid. The job number is PayPal's invoice number, so PayPal refuses a second payment.
- **Webhook (recommended):** PayPal also tells us about completed payments and refunds, even if the customer
  closes the page. Every webhook's signature is checked with PayPal before it counts.
- **Records:** every attempt is kept in `payments` (order, transaction, payer email, sandbox or live). A job with
  payment records can't be deleted. Payments are in every backup.
- **Board:** paid jobs are tagged **Paid**; the job panel shows the transaction, and **Test payment** for sandbox.

**Setup**
1. `.env`: `PAYPAL_MODE=sandbox`, `PAYPAL_TEST_CLIENT_ID`, `PAYPAL_TEST_SECRET`. Check the keys are sandbox keys:
   ```bash
   docker compose exec api python -c "from app import payments; print(payments.mode(), payments.access_token()[:8] + '…')"
   ```
   A token means PayPal's sandbox accepted the keys; an error means they're wrong or they're live keys.
2. Webhook: PayPal Developer dashboard, your app, **Add webhook**: URL `https://<app domain>/api/paypal/webhook`,
   events `PAYMENT.CAPTURE.COMPLETED`, `PAYMENT.CAPTURE.PENDING`, `PAYMENT.CAPTURE.REFUNDED`,
   `PAYMENT.CAPTURE.REVERSED`, `PAYMENT.CAPTURE.DENIED`. Put its **Webhook ID** in `PAYPAL_WEBHOOK_ID`.
3. Test with a sandbox **personal** account (Developer dashboard, Sandbox accounts), never a real card.
4. Going live: create a Live app, fill `PAYPAL_LIVE_CLIENT_ID` / `PAYPAL_LIVE_SECRET`, add the webhook to the live
   app too, set `PAYPAL_MODE=live`, and replace the test prices in `services.json`.

## Auto-dispatch (with manual override)

Switch it on with **Auto-assign** on the Jobs page. Every new job, from the website or by phone, is then
assigned straight away to the best technician:

1. **Who can get it:** active technicians who pass the Florida license rule and list the job's trade (no
   "assign anyway" cases), **cover the job's county** (set on each technician: "Counties they cover") and are
   **available** (their own switch on their jobs page, or the checkbox on their profile).
2. **Busy limit:** by default only technicians with **no open job** (an emergency shouldn't wait behind another
   job). The board's menu allows up to 2 or 3 open jobs each.
3. **Which one:** fewest open jobs first, then whoever has waited longest since their last assignment.

If nobody fits, the job stays in **Needs a technician** with the reason in the Technician column (for example
"Every Plumbing technician in Broward is busy right now"). It is retried automatically when a technician finishes
a job, comes back on duty, has a license verified or company coverage added, their counties or trades change,
or the settings change. Jobs outside our counties are always left for a person.

**Manual override:** assigning, reassigning or unassigning by hand puts that job **on hold** (tagged
**Manual**): auto-dispatch never touches it again until someone presses **Let auto-assign pick** in the job
panel. Auto-assigned jobs are tagged **Auto**, and the job's activity shows "Auto-dispatch" with the reason.
Turning the switch on or off, and changing the limit, is recorded in the audit trail.

Automatic assignment sends the same notifications as a manual one (phone notification to the technician, and
the WhatsApp messages automatically once Twilio is on). In manual WhatsApp mode, someone still taps the
WhatsApp buttons for auto-assigned jobs.

## Live location (GPS)

While a job is **On the way**, the technician's jobs page shares their phone's position (about every
10 seconds while moving, every 30 seconds when stopped). The customer's tracking page then shows a map
with the technician and their home, and "Arrives in about N min". Dispatchers see everyone on the way
under **Map**, and the job panel shows the arrival time.

- **Privacy:** positions are shared only while a job is On the way. Only the latest position is stored
  (`tech_locations`, one row per technician). It is deleted as soon as they arrive, finish or the job is
  cancelled, anything older than a day is purged, and it is never included in backups. A customer sees the
  position only for their own job.
- **Arrival time:** Google's Routes API with live traffic when `GOOGLE_ROUTES_SERVER_KEY` is set (cached for a
  minute per job, so refreshes don't each cost a request); otherwise an estimate from the distance. If Google
  fails, the estimate is used.
- **Maps:** Google Maps JavaScript API with `GOOGLE_MAPS_BROWSER_KEY`. If the key is missing or refused, pages
  show the arrival time without a map.
- **The iPhone limit:** a website can only use the location while its page is on screen. If the technician
  switches to Google Maps or Waze to navigate, sharing pauses and the customer sees "Last known location,
  N min ago". Continuous tracking during navigation needs a native technician app (planned for the full
  platform).

## WhatsApp

The pilot starts in manual mode (pre-filled WhatsApp buttons). To make it automatic through Twilio,
with delivery reports and customer replies on the dispatch board, follow
[docs/twilio-setup.md](docs/twilio-setup.md). The template texts are in
[docs/whatsapp-templates.md](docs/whatsapp-templates.md).

## Design

Calm and professional: easy to read at 3 a.m., nothing competing for attention.

- **Type:** one family, **Public Sans** (designed for US government public-service sites), bundled with
  the app in `frontend/src/fonts.js`. Sizes stay modest; weight and spacing do the work.
- **Color:** dark buttons for actions; **red** only for the brand mark and urgent things (new requests,
  long waits, errors); status colors on small pills. Every color has a dark-mode version.
- **Layout:** page title with its actions on the right, then tabs, then an aligned table (cards on phones).
  Details live in side panels, not on every row. Secondary things (activity, history, edit forms) are folded.
- **Jobs page:** three tabs (Needs a technician, In progress, Closed). Every waiting job has an **Assign**
  button that opens the eligible technicians first, then the WhatsApp step.
- **No hand-written CSS.** Everything is Tailwind classes. `frontend/src/index.css` holds only the three
  `@tailwind` lines; the theme (colors as variables, the font, the `ease-snap` curve, the `animate-…`
  animations) lives in `frontend/tailwind.config.js`. Build screens from the components in
  `components/ui.jsx` (`Button`, `Input`, `Select`, `Textarea`, `Field`, `Modal`, `Tabs`, `StatusPill`,
  `ConfirmWithPassword`, `Empty`). Add a token to the config rather than writing CSS.
- **Accessibility:** every action is a real button (no clickable rows without one), Escape closes the top
  dialog first, focus rings are visible, and motion stops for "reduce motion".

## Deleting

Only the **owner** can delete, and only after typing their **own password** again:

- **Cancelled jobs** (from the Closed tab or the job panel). Open or finished jobs can't be deleted.
- **Technicians, once deactivated** (Technicians, then the technician, then Delete). Their licenses, link and
  phone alerts go with them; jobs they worked keep their name.

Each deletion is recorded in the audit trail (who, what, when). Wrong passwords are limited to 8 tries
per 10 minutes.

## Testing

| What | Where | How |
|---|---|---|
| Backend unit tests | `backend/tests` | `pytest -q` against a `*_test` database |
| Backups end to end | `deploy/backup/test-backups.sh` | runs in CI |
| **Every user-facing rule** (82 checks: form, service area, address, tracking, logins, licenses and their tricks, assignment, technician view, dispatcher actions) | `frontend/src/tests/cases.js` | both ways below |

The 82 checks are one shared list, run two ways:

- **Against the real server:** start the API (with `scripts/fake-census.py` as `CENSUS_URL` if census.gov
  isn't reachable), create an owner and a coordinator login, then
  `node scripts/run-server-tests.mjs http://127.0.0.1:8000 owner@… pass coord@… pass "notes"`.
  It writes `src/tests/server-results.json`.
- **In a browser:** `npm run build:tests` makes `dist-tests/tests.html`, a page that runs the same checks
  against the demo backend when you press Run, next to the recorded server results, and flags any check
  where the two disagree.

## Development

### Everything in Docker (recommended)

`docker-compose.dev.yml` runs the whole stack locally — PostgreSQL, the API and the app — with
nothing installed on your machine but Docker. It is separate from `docker-compose.yml`
(the droplet) and keeps its own containers and volumes, so the two never share data.

```bash
docker compose -f docker-compose.dev.yml up --build     # Ctrl+C to stop
```

| | |
|---|---|
| App | <http://localhost:5173> (also `/dispatch`) |
| API docs | <http://localhost:8000/api/docs> |
| Database | `localhost:5432`, user `mr`, password `mr`, databases `mr` and `mr_test` |

Both halves reload as you edit: the app through Vite, the API through `uvicorn --reload`.
The app calls `/api` on its own origin and Vite forwards that to the `api` container, so there
is no CORS setup and cookies behave as they do in production. Migrations run on every start.

```bash
# A dispatcher login, so you can open the board (you'll be asked for a password)
docker compose -f docker-compose.dev.yml exec api python -m app.cli create-dispatcher --name "Your Name" --email you@example.com

docker compose -f docker-compose.dev.yml exec -e DATABASE_URL=postgresql+psycopg://mr:mr@db:5432/mr_test api pytest -q  # tests
docker compose -f docker-compose.dev.yml logs -f api web                     # logs
docker compose -f docker-compose.dev.yml down                                # stop
docker compose -f docker-compose.dev.yml down -v                             # stop + erase the database
```

Rebuild the images after changing `requirements.txt` or `package.json`:
`docker compose -f docker-compose.dev.yml up --build`.

### On your machine, without Docker

```bash
# Backend (needs a local PostgreSQL; create a database 'mr' and a test database 'mr_test')
cd backend
pip install -r requirements-dev.txt
export DATABASE_URL=postgresql+psycopg://mr:mr@localhost:5432/mr
alembic upgrade head
uvicorn app.main:app --reload            # http://localhost:8000/api/docs
DATABASE_URL=postgresql+psycopg://mr:mr@localhost:5432/mr_test pytest -q

# Frontend (proxies /api to localhost:8000)
cd frontend
npm install
npm run dev                              # http://localhost:5173
npm run build:demo                       # clickable demo as one HTML file, no backend
```

After changing `backend/app/models.py`, create a migration:
`alembic revision --autogenerate -m "describe the change"` and commit it.

GitHub Actions (`.github/workflows/ci.yml`) runs the backend tests and the frontend build on every push.
