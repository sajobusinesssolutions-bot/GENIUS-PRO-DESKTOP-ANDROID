# SALJOE Hub

The shared customer system. One place that knows which businesses use our
software, what they agreed to hear from us, and who recommended us.

It is **not a separate service**. It is two files inside the account server that
already runs at `api.saljoe.tech`:

- `src/hub.js` — the tables and the API
- `src/senders.js` — the one door every message leaves by
- `src/hubadminpage.js` — the dashboard, as one self-contained page

`hub.saljoe.tech` is a second nginx vhost onto the same process. There is one
licence server, one database and one thing to keep running, which is the whole
reason for doing it this way.

---

## What it holds, and what it must never hold

It holds who a business is, how to reach the person who agreed to be reached,
which of our products they have installed, and what they consented to.

It does **not** hold anything out of a customer's own books. No sales, no
members, no loans, no pupils, no patients. The apps send their version, plan,
licence status and last activity date, and nothing else. If you are ever adding
a column here and the answer to "whose data is this?" is "the customer's
customers'", stop.

Every table is prefixed `hub_`, and no code in `hub.js` writes to a table it did
not create — one exception, described below. It shares a database with live
licences and sync data and cannot disturb them.

---

## The API

Apps authenticate with a per-product API key in `x-api-key`, and then with a
per-install bearer token issued at registration.

| | |
|---|---|
| `POST /v1/register` | first-run registration: business, contact, install, consents, optional referral code |
| `GET /v1/messages` | the in-app messages due to this install |
| `GET /v1/referral/code` | this business's referral code — **minted here**, on first ask |
| `POST /v1/consent` | change marketing preferences, per channel |
| `POST /v1/optout` | turn one channel off, or all of them |
| `POST /v1/leads` | a form on saljoe.tech |
| `POST /v1/sms/inbound` | the SMS gateway's webhook; STOP opts that number out |
| `POST /v1/privacy/request` | ask for a copy of your data, a correction, or its deletion |
| `POST /v1/checkin` | for a product whose licence lives elsewhere — see below |

## The dashboard

`https://hub.saljoe.tech/v1/admin/hub` — one self-contained page, served by
`hub.js` from `src/hubadminpage.js`. No build step, no bundle, no CDN: nothing
to deploy but the one extra `.js` file, and it loads on a phone on a bad
connection. The brief asked for React; this server has no frontend toolchain
and adding one would have meant a second deploy target for a page of tables.

Signing in takes two steps: the ordinary account password, then a six-digit
code emailed to the developer’s own address. **Every screen that shows customer
data requires both.** A stolen password alone opens nothing — this page lists
every customer’s name and phone number, which is the data the Act expects us to
guard most carefully. The session lasts `HUB_ADMIN_SESSION_HOURS` (12 by
default) and lives in the tab, so closing it signs you out.

Screens: Overview, Customers (search, open one, full consent history), Campaigns
(pick a segment, see who it really reaches, write it, send or schedule),
Referrals (leaderboard and what is owed), Privacy (requests to answer), Message
log (every send and every refusal), Who looked (the audit trail).

The “reaches N people” figure is asked of the server, counted by the same rules
as the send. It is not worked out in the page, where it could flatter itself.

Every search, every customer opened, every campaign and every CSV export is
written to `hub_admin_log` with the developer’s address against it.

Admin, all behind the two-step login: `/v1/admin/hub` (the page), `/summary`,
`/customers`, `/customers/:id`, `/campaigns`, `/campaigns/reach`,
`/campaigns/send`, `/referrals`, `/referrals/:id/reward`, `/privacy`,
`/privacy/:id/done`, `/messages`, `/messages/log`, `/export.csv`, `/audit`.
`/step2/request`, `/step2/verify` and `/signout` need the password step only —
they are how the second step is passed.

### Two ways in, and they are not equal

Most products check their licence in at `POST /v1/guard/lease` every few hours.
That handler writes what it learns through to `hub_installs`, so those apps make
one call on start, not two, and the hub cannot drift from the licence server.
Plan and licence status arriving that way are marked **`facts_from = licence`**:
this server worked them out from a signed key.

**Genius POS on Windows is different.** It checks its licence against its own
server (`licences.saljo.tech`), so there is no signed key here to read a plan
from. It reports through `POST /v1/checkin` instead, authenticated with its
install token, and its figures are marked **`facts_from = app`** — the copy’s own
account of itself.

An `app` figure can never overwrite a `licence` one. The dashboard shows which
is which, labelled “checked” or “told”, because a figure we were told is not a
figure we checked and presenting them alike would be a quiet lie that gets
believed. Do not use `/v1/checkin` for a product that already comes through the
licence server.
### The client is never believed about plan or licence status

`plan`, `licence_status` and `trial_ends_at` are written **only** from the lease
handler, decided from the signed key. An app that posts `plan: "lifetime"` to
`/v1/register` is ignored, and there is a test that says so.

### Referral codes are minted on invite, not at registration

A code is created the first time a business opens "Invite a business", which is
what calls `GET /v1/referral/code`. Registering creates no code. So
`hub_referral_codes` holds only businesses that meant to invite somebody, and
the leaderboard is a list of people who actually did.

Codes avoid `O/0` and `I/1/l`, because they get read out over a phone.

A business can be referred **once**, by one person. That is a unique index, not
a check — two admins, or two retries, cannot both succeed.

---

## The sending rules

These are in `senders.js`, at the single chokepoint, **not** in the dashboard. A
rule enforced in a screen is a rule a future script, a cron job or a hurried
admin walks around. There is no other way out of the building.

- Marketing goes only to a contact with a current consent for that channel
- Nothing marketing leaves between 8pm and 8am East Africa Time
- At most `HUB_WEEKLY_CAP` marketing messages per contact per week
- Every marketing SMS ends with `Reply STOP to opt out`, whether whoever wrote
  the campaign remembered it or not
- An opt-out takes effect from the moment it is recorded

Service messages — licence expiry, payment receipts, security notices — are a
different kind of message. They are not consent-gated and not held back at
night, because a customer is owed news of their own licence whatever they think
of our offers. They are still logged.

**`HUB_DRY_RUN` is on unless it is set to exactly `0`.** Until you turn it off,
every send is written to `hub_message_log` with status `dry_run` and nothing
leaves the server. Leave it on until you have watched the log fill with the
messages you expected.

`hub_message_log` records what was **actually sent**, including the appended
opt-out line, and records refusals too. A refusal is an outcome worth keeping.

---

## Deploying it

Nothing here is automatic. You run these.

### 1. DNS

An `A` record for `hub.saljoe.tech` pointing at the same VPS as
`api.saljoe.tech`.

### 2. The files

Copy `src/hub.js`, `src/hubadminpage.js`, `src/senders.js`, `src/appguard.js`
and `src/index.js` to `/tmp` on the server, then:

```bash
bash /tmp/hub-install.sh
```

It backs up what it replaces, syntax-checks each file, installs them, and
restarts `genius-api`. It does not touch nginx.

### 3. The settings

Add the `SALJOE Hub` and `senders` blocks from `.env.example` to
`/etc/genius/api.env`. Generate each API key separately:

```bash
openssl rand -hex 32
```

Leave `HUB_DRY_RUN=1`. Then `systemctl restart genius-api`.

### 4. nginx and HTTPS

```nginx
server {
  server_name hub.saljoe.tech;
  location / {
    proxy_pass http://127.0.0.1:8080;
    proxy_set_header Host $host;
    proxy_set_header X-Real-IP $remote_addr;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto $scheme;
  }
}
```

```bash
nginx -t && systemctl reload nginx
certbot --nginx -d hub.saljoe.tech
```

The process itself stays bound to `127.0.0.1` and is never reachable from the
internet directly, as with `api.saljoe.tech`.

### 5. Check it

```bash
curl -s https://hub.saljoe.tech/health
curl -s https://hub.saljoe.tech/v1/admin/hub/summary -H "authorization: Bearer <developer token>"
```

`dryRun: true` in that summary is the server telling you it cannot yet message
anybody. That is the correct state until you decide otherwise.

The tables are created lazily on the first hub request, the same way every other
module on this server does it. There is no migration to run by hand.

---

## Tests

```bash
npm test                                                   # everything
node --experimental-test-module-mocks --test test/hub.test.mjs   # just the hub
```

72 checks. The ones worth knowing about are not the API surface but the rules:
marketing without consent is refused, quiet hours are refused, `STOP` takes
effect at once, the weekly cap holds, a referral is rewarded once and only after
it paid, a retried registration neither duplicates the business nor withdraws a
consent already given, and a dry run cannot report a real send.

---

## The apps, and the website

| Where | What it does | Install id | Plan & licence |
|---|---|---|---|
| **Genius POS (Windows)** `backend/modules/hub/` | register, consent, notices, invite, `/v1/checkin` | its own, in `hub.json` | **told** — its licence server is separate |
| **SACCO Manager** `backend/modules/hub/` | the same | **the machine code**, so it is the same row the licence lease writes | **checked** via `/v1/guard/lease` |
| **Tallix** `backend/src/modules/hub.js` | the same | the machine code | **checked** via `/v1/guard/lease` |
| **Genius POS (Android)** `src/data/saljoeHub.ts` | the same | the app’s existing `installId()` | **told** |
| **saljoe.tech** `assets/saljoe-leads.js` | each enquiry form also posts to `/v1/leads` | — | — |

Each app needs its product key in the packaged build’s environment:
`SALJOE_HUB_KEY` (desktop) or `EXPO_PUBLIC_SALJOE_HUB_KEY` (Android), matching
`HUB_KEY_<PRODUCT>` on the server. **Without it nothing registers**, and that is
the safe failure: a build shipped without the key never reaches the hub rather
than reaching it wrongly.

Three rules hold in all four apps, and there are tests for each:

1. **They work offline.** Registration is written to disk first and sent when
   the network next appears. A shop that registers with no signal has
   registered.
2. **They never block the app.** Every call swallows its own failure. A hub
   that is down, unreachable or switched off shows nothing and says nothing.
3. **Nothing from the customer’s books ever leaves.** No sale, member, pupil or
   patient. A test in each app asserts that no field name in the payload names
   that kind of data.

A registration the hub refuses outright (a 4xx) is dropped — retrying a
malformed one for ever would never succeed and would hammer the server while it
failed. A 503 is retried.

Each app has one setting to switch the whole thing off, and off means **silent
on the wire**, not merely hidden from the screens.

### The website may post to exactly two routes

The server allows no browser origins at all (`index.js`: `origin: false`),
because the apps are not web pages. `/v1/leads` and `/v1/privacy/request` are
the exception, allowed **by path** for the saljoe.tech origins only, with no
credentials. A wildcard would have made the licence routes, the sync routes and
the developer console reachable from any page a customer happened to be
reading. The preflight has a route of its own, because an unmatched `OPTIONS`
is a 404 before any hook runs and the browser would never send the POST.

## What is still ours to do by hand

The code answers to the Data Protection and Privacy Act, 2019 as far as code
can. These are not code, and nobody else will do them:

- [ ] **Register with the Personal Data Protection Office** as a data collector
      and processor. This is a legal requirement, not a formality, and it is not
      something the server can do.
- [ ] Name the person responsible for data protection in the business.
- [ ] Publish the updated `privacy.html` and `delete-account.html`. They are in
      the site archive now and **replace** the ones on the live server, which were
      never in the archive and so were never compared — read both before
      uploading. Publish them before the apps start collecting, since
      telling people what we collect at the point we collect it is the whole
      basis of the consent we are recording.
- [ ] Put the SMS, WhatsApp and email providers' names in that privacy page.
      They are processors acting for us, and customers are entitled to know who
      sees their number.
- [ ] Decide and write down how long we keep a contact who stops using our
      software, and set something to act on it. Keeping data "just in case" is
      the thing the Act is about.
- [ ] Get WhatsApp templates approved by Meta before any WhatsApp campaign.
      `senders.js` refuses a business-started message without one, so an
      unapproved campaign fails closed rather than sending badly.
- [ ] Confirm database backups are encrypted, and that a restore has actually
      been tried.
- [ ] Answer access and deletion requests. They are recorded in
      `hub_privacy_requests` with status `open`, and emailed to
      `HUB_PRIVACY_INBOX` if that is set — a form deliberately cannot delete a
      business unseen.
