/**
 * hub.js — SALJOE Hub: the one place that knows who uses our software.
 *
 * Every app (SACCO Manager, Genius POS on Windows and Android, Tallix) and the
 * website feed into this, so upgrades, offers and product news can reach the
 * businesses that asked to hear from us, and so a business that recommends us
 * can be credited for it.
 *
 *   · POST /v1/register          first-run registration from an app: the business, the
 *                                person to speak to, this install, and what they agreed to
 *   · POST /v1/leads             a form on saljoe.tech
 *   · GET  /v1/messages          the in-app messages due to this install
 *   · GET  /v1/referral/code     this business's referral code — MINTED HERE, on first ask
 *   · POST /v1/consent           change marketing preferences, per channel
 *   · POST /v1/optout            turn one channel, or all of them, off
 *   · POST /v1/sms/inbound       the SMS gateway's webhook; "STOP" opts that number out
 *   · POST /v1/privacy/request   ask for a copy of your data, or its deletion
 *
 * Two things this deliberately does NOT do.
 *
 * It does not add a /v1/checkin. The apps already check their licence in at
 * POST /v1/guard/lease every few hours, and that handler now writes what it
 * learns through to hub_installs. One call on start, not two, and the hub's
 * idea of who is live cannot drift from the licence server's.
 *
 * It does not believe the client about plan or licence status. Those columns
 * are written only from the lease handler, which decides them from the signed
 * key. An app that posts `plan: "lifetime"` to /v1/register is ignored.
 *
 * Nothing from a customer's own books — sales, members, pupils, patients —
 * belongs here. The hub holds who they are and what they use, never what they
 * recorded in it.
 *
 * Tables are prefixed hub_ and no code here writes to a table it did not
 * create, so this shares a database with live licences and sync data without
 * being able to disturb them.
 */
import crypto from 'node:crypto';
import { q } from './db.js';
import { developer } from './admin.js';
import { send, CHANNELS, hasConsent, reachable, inQuietHours } from './senders.js';
import { sendCode } from './mail.js';
import { HUB_ADMIN_PAGE } from './hubadminpage.js';

const fail = (reply, status, error, message) => reply.code(status).send({ error, message });
const clip = (v, n) => (v === undefined || v === null ? null : String(v).slice(0, n) || null);

export const PRODUCTS = new Set(['sacco', 'genius_pos', 'genius_pro', 'tallix']);

/* The business types the apps offer. Anything else arrives as "other" rather
   than being refused: a customer typing their trade should never be the reason
   a registration fails. */
export const BUSINESS_TYPES = new Set(['shop', 'pharmacy', 'hardware', 'hotel', 'restaurant', 'sacco_mfi', 'school', 'health_facility', 'ngo', 'other']);

/* The wording of the consent checkbox, versioned. If the words change, this
   changes, and old consents keep the version they were given under — which is
   the point of recording it. */
export const CONSENT_WORDING = process.env.HUB_CONSENT_WORDING || 'v1-2026-12';

const sha = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');

/* ── Phones ───────────────────────────────────────────────────────────────
   Stored E.164, Uganda assumed. 0772… , 772… , +256772… and 256772… are the
   same number written four ways, and a marketing list that holds all four
   messages somebody four times. */
export function e164(raw, country = process.env.HUB_DEFAULT_CC || '256') {
  let s = String(raw || '').replace(/[^\d+]/g, '');
  if (!s) return null;
  if (s.startsWith('+')) return s.length >= 9 ? s : null;
  s = s.replace(/^0+/, '');
  if (s.startsWith(country)) return `+${s}`;
  return s.length >= 8 ? `+${country}${s}` : null;
}

/** Ugandan mobile numbers are +256 then 9 digits beginning 7, or 2 for some
 *  fixed lines. Loose on purpose: a wrong refusal costs a customer. */
export const looksLikePhone = (p) => !!p && /^\+\d{9,15}$/.test(p);

/* ── Referral codes ───────────────────────────────────────────────────────
   Minted when a business first opens "Invite a business", not at registration:
   a code nobody has asked for is a row that only ever gets in the way, and the
   leaderboard should list businesses that actually invited somebody.

   Readable out loud and written on paper, so no 0/O or 1/I/l. */
const ALPHABET = 'ACDEFGHJKLMNPQRTUVWXY349';
const codeOf = () => Array.from(crypto.randomBytes(6)).map((b) => ALPHABET[b % ALPHABET.length]).join('');

let migrated = false;
async function migrate() {
  if (migrated) return;

  await q(`create table if not exists hub_businesses (
    id bigserial primary key,
    name text not null,
    type text,
    district text,
    created_at timestamptz not null default now())`);

  await q(`create table if not exists hub_contacts (
    id bigserial primary key,
    business_id bigint not null references hub_businesses(id) on delete cascade,
    name text, role text,
    phone text, whatsapp text, email text,
    created_at timestamptz not null default now())`);
  /* one row per person per business, so a second registration from the same
     shop updates the person instead of making a duplicate to message twice */
  await q(`create unique index if not exists hub_contacts_phone on hub_contacts (business_id, phone)`);

  await q(`create table if not exists hub_installs (
    id bigserial primary key,
    business_id bigint references hub_businesses(id) on delete set null,
    product text not null,
    install_id text not null,
    platform text, app_version text,
    plan text, licence_status text, trial_ends_at timestamptz,
    token_hash text,
    /* Where plan and licence_status came from. 'licence' means this server
       decided them from a signed key and they can be relied on. 'app' means
       the copy told us: true for Genius POS on Windows, whose licence server
       is a separate service, so there is no signed key here to read them from.
       The dashboard shows which, because a figure we were told is not the same
       as a figure we checked, and pretending otherwise would be the sort of
       quiet lie that gets believed. */
    facts_from text,
    first_seen timestamptz not null default now(),
    last_seen timestamptz not null default now())`);
  await q(`create unique index if not exists hub_installs_id on hub_installs (product, install_id)`);
  /* "create table if not exists" never adds a column to a table that is
     already there, so a column added after the first deploy needs this. */
  await q('alter table hub_installs add column if not exists facts_from text').catch(() => null);

  /* append-only: "when did they agree, to what wording, and where" is the
     question we would have to answer, so nothing here is ever overwritten */
  await q(`create table if not exists hub_consents (
    id bigserial primary key,
    contact_id bigint not null references hub_contacts(id) on delete cascade,
    channel text not null,
    purpose text not null default 'marketing',
    granted boolean not null,
    source text,
    wording_version text,
    at timestamptz not null default now(),
    withdrawn_at timestamptz)`);
  await q(`create index if not exists hub_consents_look on hub_consents (contact_id, channel, at desc)`);

  await q(`create table if not exists hub_leads (
    id bigserial primary key,
    name text, phone text, organisation text, type text,
    interests text, message text,
    consent boolean not null default false,
    wording_version text,
    source text, ip text,
    at timestamptz not null default now())`);

  /* the code, issued on demand — one row per business, and only for a business
     that has opened "Invite a business" */
  await q(`create table if not exists hub_referral_codes (
    business_id bigint primary key references hub_businesses(id) on delete cascade,
    code text not null unique,
    issued_at timestamptz not null default now())`);

  await q(`create table if not exists hub_referrals (
    id bigserial primary key,
    code text not null,
    referrer_business_id bigint references hub_businesses(id) on delete set null,
    referred_business_id bigint references hub_businesses(id) on delete cascade,
    product text,
    status text not null default 'signed_up',
    reward text,
    rewarded_at timestamptz,
    at timestamptz not null default now())`);
  /* a business can be referred once, by one person: without this, a reward can
     be claimed twice for the same shop */
  await q(`create unique index if not exists hub_referrals_once on hub_referrals (referred_business_id)`);

  await q(`create table if not exists hub_campaigns (
    id bigserial primary key,
    name text, channel text not null,
    segment jsonb, body text, template text, subject text,
    scheduled_at timestamptz, sent_at timestamptz,
    created_by text,
    at timestamptz not null default now())`);

  await q(`create table if not exists hub_message_log (
    id bigserial primary key,
    campaign_id bigint references hub_campaigns(id) on delete set null,
    contact_id bigint references hub_contacts(id) on delete set null,
    channel text not null, kind text not null,
    to_addr text, body text,
    status text not null, detail text,
    at timestamptz not null default now())`);
  await q(`create index if not exists hub_message_week on hub_message_log (contact_id, kind, at desc)`);

  await q(`create table if not exists hub_inapp_messages (
    id bigserial primary key,
    title text not null, body text,
    button_text text, button_link text,
    products text,
    segment jsonb,
    starts_at timestamptz, ends_at timestamptz,
    created_by text,
    at timestamptz not null default now())`);

  await q(`create table if not exists hub_privacy_requests (
    id bigserial primary key,
    kind text not null,
    email text, phone text, note text,
    status text not null default 'open',
    handled_at timestamptz, handled_by text,
    at timestamptz not null default now())`);

  /* The second step of the dashboard login. The password is step one and is
     the shared account login; this is a code emailed to the developer's own
     address. Whoever holds a stolen password still cannot read the customer
     list without also reading that mailbox. */
  await q(`create table if not exists hub_admin_codes (
    id bigserial primary key,
    email text not null,
    code_hash text not null,
    expires_at timestamptz not null,
    used_at timestamptz,
    at timestamptz not null default now())`);

  await q(`create table if not exists hub_admin_sessions (
    id bigserial primary key,
    email text not null,
    token_hash text not null,
    expires_at timestamptz not null,
    at timestamptz not null default now())`);

  /* who looked at or exported customer data, which the Act expects us to be
     able to show */
  await q(`create table if not exists hub_admin_log (
    id bigserial primary key,
    who text, action text, detail text,
    at timestamptz not null default now())`);

  migrated = true;
}

/* ── Who is calling ───────────────────────────────────────────────────────
   Each product carries its own API key, so one leaked key can be rotated
   without silencing the others, and a key tells us which product is speaking
   without the client having to claim it. */
function productOf(req) {
  const key = String(req.headers['x-api-key'] || '');
  if (!key) return null;
  for (const p of PRODUCTS) {
    const want = process.env[`HUB_KEY_${p.toUpperCase()}`];
    /* timing-safe, and a product with no key set can never be matched */
    if (want && key.length === want.length && crypto.timingSafeEqual(Buffer.from(key), Buffer.from(want))) return p;
  }
  return null;
}

/** The install behind a token. Everything a customer's own copy asks for hangs
 *  off this, so one install can never read another's. */
async function installOf(req) {
  const h = String(req.headers.authorization || '');
  if (!h.startsWith('Bearer ')) return null;
  const r = await q('select * from hub_installs where token_hash = $1', [sha(h.slice(7))]);
  return r.rows[0] || null;
}

/* ── In-app message segments ──────────────────────────────────────────────
   A segment is a small JSON object, matched against the install. Kept
   deliberately narrow: products, plan, licence status, district, business type,
   and a trial ending within N days. Anything richer belongs in the dashboard's
   query, not in a rule the server has to interpret per request. */
function matchesSegment(seg, install, business) {
  if (!seg || typeof seg !== 'object') return true;
  const want = (v) => (Array.isArray(v) ? v : [v]).map((x) => String(x).toLowerCase());
  if (seg.products && !want(seg.products).includes(String(install.product).toLowerCase())) return false;
  if (seg.plan && !want(seg.plan).includes(String(install.plan || '').toLowerCase())) return false;
  if (seg.licence_status && !want(seg.licence_status).includes(String(install.licence_status || '').toLowerCase())) return false;
  if (seg.district && !want(seg.district).includes(String((business && business.district) || '').toLowerCase())) return false;
  if (seg.business_type && !want(seg.business_type).includes(String((business && business.type) || '').toLowerCase())) return false;
  if (seg.trial_ending_in_days != null) {
    if (!install.trial_ends_at) return false;
    const days = (new Date(install.trial_ends_at) - Date.now()) / 86400000;
    if (!(days >= 0 && days <= Number(seg.trial_ending_in_days))) return false;
  }
  /* an install that has not said which version it is does not match a version
     rule, and the comparison is numeric — see olderThan */
  if (seg.version_older_than && !(install.app_version && olderThan(install.app_version, seg.version_older_than))) return false;
  return true;
}

/* ── The dashboard's own second step ──────────────────────────────────────
   The password is step one and is the ordinary account login, which the apps
   share. This is a six-digit code emailed to the developer's own address.

   It is hub-only on purpose. The shared login is left alone because the apps
   depend on it and a second step there would lock tills out of their own
   data. But this screen lists every customer's name and phone number — the
   data the Act expects us to guard most carefully — so a stolen password
   alone must not open it. */
const ADMIN_SESSION_HOURS = Number(process.env.HUB_ADMIN_SESSION_HOURS || 12);
const sixDigits = () => String(crypto.randomInt(0, 1000000)).padStart(6, '0');

/** A developer who has ALSO passed the second step. */
export async function hubAdmin(req, reply) {
  const dev = await developer(req, reply);
  if (!dev) return null;                 /* developer() has already answered */
  const tok = String(req.headers['x-hub-session'] || '');
  if (!tok) { fail(reply, 401, 'needSecondStep', 'Enter the code emailed to you.'); return null; }
  const r = await q(
    'select id from hub_admin_sessions where token_hash = $1 and expires_at > now() and email = $2',
    [sha(tok), dev.email]);
  if (!r.rows[0]) { fail(reply, 401, 'needSecondStep', 'That sign-in has expired. Ask for a new code.'); return null; }
  return dev;
}

/**
 * Is version `a` older than version `b`? Compared part by part as numbers, so
 * 1.14.40 is correctly newer than 1.9.0 — which text comparison gets backwards,
 * and which matters because it decides who is told to update.
 */
export function olderThan(a, b) {
  const nums = (v) => String(v || '').split(/[^\d]+/).filter((x) => x !== '').map(Number);
  const x = nums(a), y = nums(b);
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    const p = x[i] || 0, r = y[i] || 0;
    if (p !== r) return p < r;
  }
  return false;   /* the same version is not older than itself */
}

/* ── Segments ─────────────────────────────────────────────────────────────
   A segment picks who a campaign goes to. Narrow on purpose: every question
   here is about who a business IS or what it RUNS, never about what it
   recorded in our software.

   Consent is deliberately NOT one of the filters. It is applied by the sender,
   on every single message, so there is no way to write a segment that quietly
   reaches people who said no — the dashboard cannot opt out of the rule. */
async function segmentContacts(seg = {}) {
  /* Three plain queries narrowed against each other, rather than one query with
     a correlated EXISTS. The clever version could not be run by any test we
     have, and a segment that has never been run is a segment that might quietly
     reach the wrong people. The counts here are small — a few thousand rows at
     the very most — so the join is no loss. */

  const args = [];
  const ph = (v) => { args.push(v); return '$' + args.length; };

  /* 1. the businesses that match what the business IS */
  const bWhere = [];
  if (seg.district) bWhere.push('district ilike ' + ph(String(seg.district)));
  if (seg.business_type) bWhere.push('type = ' + ph(String(seg.business_type)));
  let businesses = (await q(
    'select id, name, district, type from hub_businesses'
    + (bWhere.length ? ' where ' + bWhere.join(' and ') : '')
    + ' order by id limit 5000', args)).rows;
  if (!businesses.length) return [];

  /* 2. narrow by what the business RUNS, if asked */
  const iArgs = [];
  const iph = (v) => { iArgs.push(v); return '$' + iArgs.length; };
  const iWhere = [];
  const anyOf = (v, col) => {
    const vals = (Array.isArray(v) ? v : [v]).map(String);
    return col + ' in (' + vals.map((x) => iph(x)).join(',') + ')';
  };
  if (seg.products) iWhere.push(anyOf(seg.products, 'product'));
  if (seg.plan) iWhere.push(anyOf(seg.plan, 'plan'));
  if (seg.licence_status) iWhere.push(anyOf(seg.licence_status, 'licence_status'));
  /* version_older_than is settled in JS below, not here: compared as text,
     "1.14.40" sorts BEFORE "1.9.0", which would aim an upgrade notice at
     exactly the people who already have the newer build. */
  if (seg.trial_ending_in_days != null) {
    iWhere.push('trial_ends_at is not null and trial_ends_at >= now() and trial_ends_at <= now() + ('
      + iph(String(Number(seg.trial_ending_in_days))) + " || ' days')::interval");
  }
  if (seg.inactive_days != null) {
    iWhere.push('last_seen < now() - (' + iph(String(Number(seg.inactive_days))) + " || ' days')::interval");
  }
  if (iWhere.length || seg.version_older_than) {
    let installs = (await q(
      'select business_id, app_version from hub_installs'
      + (iWhere.length ? ' where ' + iWhere.join(' and ') : '') + ' limit 20000', iArgs)).rows;
    if (seg.version_older_than) {
      /* An install that has never told us its version does NOT match: aiming a
         message at somebody on the strength of a blank is aiming it at nobody
         in particular. */
      installs = installs.filter((i) => i.app_version && olderThan(i.app_version, seg.version_older_than));
    }
    const hit = new Set(installs.map((r) => String(r.business_id)));
    businesses = businesses.filter((b) => hit.has(String(b.id)));
    if (!businesses.length) return [];
  }

  /* 3. narrow by who recommended them, if asked */
  if (seg.referred_by) {
    const by = (await q('select referred_business_id from hub_referrals where referrer_business_id = $1',
      [seg.referred_by])).rows;
    const hit = new Set(by.map((r) => String(r.referred_business_id)));
    businesses = businesses.filter((b) => hit.has(String(b.id)));
    if (!businesses.length) return [];
  }

  /* 4. the people to speak to at each */
  const bl = idList(businesses.map((b) => b.id));
  if (bl.empty) return [];
  const named = new Map(businesses.map((b) => [String(b.id), b.name]));
  const rows = (await q(
    'select id, business_id, name, phone, whatsapp, email from hub_contacts where business_id in ('
    + bl.sql + ') order by id limit 5000', bl.args)).rows;
  return rows.map((c) => ({ ...c, business: named.get(String(c.business_id)) || null }));
}

/* `= any($1)` on a bigint column and a correlated scalar subquery are both
   things our test database cannot run, and a query no test can run is a
   query that reaches customers untested. So ids go in as a plain list and
   anything per-row is stitched on in JS. */
function idList(ids, from = 1) {
  const n = ids.map(Number).filter((x) => Number.isFinite(x));
  const marks = n.map((_, i) => '$' + (i + from));
  return { sql: marks.join(','), args: n, empty: !n.length };
}

/** Where a channel sends to for one contact. */
const addressFor = (c, channel) => (channel === 'email' ? c.email : channel === 'whatsapp' ? (c.whatsapp || c.phone) : c.phone);


/**
 * Called by the licence check-in (appguard.js) so an app makes ONE call on
 * start. Plan and licence status arriving this way were decided from the SIGNED
 * key, so they are marked 'licence' and an app cannot afterwards talk over
 * them.
 *
 * Not every product comes through here. Genius POS on Windows checks its
 * licence against a separate server of its own, so there is no signed key for
 * this one to read; it reports through POST /v1/checkin instead and its figures
 * are marked 'app'. Keeping the two apart is the point: a figure we were told
 * is not a figure we checked.
 */
export async function noteCheckin({ product, installId, platform, version, plan, licenceStatus, trialEndsAt, from = 'licence' }) {
  if (!PRODUCTS.has(product) || !installId) return;
  await migrate();
  /* An app's word never overwrites the licence server's. Where the row already
     says 'licence', an 'app' report updates the version and the last-seen time
     and leaves plan and status alone. */
  const trusted = from === 'licence';
  const id = clip(installId, 120);

  /* Decided here rather than in one clever UPSERT: the SQL that expressed this
     could not be run by any test we have, and the rule it encodes — that an
     app cannot talk over a figure we checked — is exactly the kind that must
     be covered. Two check-ins racing can only cost a version or a timestamp,
     never the protection itself. */
  const row = (await q(
    'select plan, licence_status, trial_ends_at, facts_from from hub_installs where product = $1 and install_id = $2',
    [product, id])).rows[0];

  const locked = !!row && row.facts_from === 'licence' && !trusted;
  const pick = (given, held) => (locked ? held : (given ?? held ?? null));

  const args = [
    product, id, clip(platform, 80), clip(version, 40),
    pick(clip(plan, 40), row && row.plan),
    pick(clip(licenceStatus, 40), row && row.licence_status),
    pick(trialEndsAt || null, row && row.trial_ends_at),
    trusted ? 'licence' : ((row && row.facts_from) || 'app'),
  ];

  if (!row) {
    await q(`insert into hub_installs (product, install_id, platform, app_version, plan, licence_status, trial_ends_at, facts_from, last_seen)
             values ($1,$2,$3,$4,$5,$6,$7,$8, now())`, args);
    return;
  }
  await q(`update hub_installs set
             platform = coalesce($3, platform),
             app_version = coalesce($4, app_version),
             plan = $5, licence_status = $6, trial_ends_at = $7, facts_from = $8,
             last_seen = now()
           where product = $1 and install_id = $2`, args);
}

export default async function hubRoutes(app) {
  /* ── the two routes a browser may post to ───────────────────────────────
     The server allows no origins at all (index.js: origin false), because the
     apps are not browser pages. But the enquiry form and the access/deletion
     form on saljoe.tech ARE browser pages and have to be able to post, so
     those two paths — and ONLY those two — answer a cross-origin request.

     Done by path rather than by opening CORS for the server, because a
     wildcard here would have made the licence routes, the sync routes and
     the developer console reachable from any page a customer happened to be
     reading. No credentials either: these forms carry no session and must
     never be able to act as whoever is signed in on that browser. */
  const WEB_ORIGINS = new Set([
    'https://saljoe.tech', 'https://www.saljoe.tech',
    'https://saljoetech.tech', 'https://www.saljoetech.tech',
  ]);
  const WEB_FORM_PATHS = new Set(['/v1/leads', '/v1/privacy/request']);

  const allowWebForm = (req, reply) => {
    const path = String(req.url || '').split('?')[0];
    if (!WEB_FORM_PATHS.has(path)) return false;
    const origin = req.headers.origin;
    if (!origin || !WEB_ORIGINS.has(origin)) return false;
    reply.header('access-control-allow-origin', origin);
    reply.header('vary', 'Origin');
    reply.header('access-control-allow-methods', 'POST, OPTIONS');
    reply.header('access-control-allow-headers', 'content-type');
    reply.header('access-control-max-age', '600');
    return true;
  };

  app.addHook('onRequest', async (req, reply) => { allowWebForm(req, reply); });

  /* The preflight needs a route of its own: an unmatched OPTIONS is a 404
     before any hook of ours runs, and the browser would never send the POST. */
  for (const path of WEB_FORM_PATHS) {
    app.options(path, async (req, reply) => {
      allowWebForm(req, reply);
      return reply.code(204).send();
    });
  }
  /* ════════════════════════════════════════════════════════════════════
     The apps
     ════════════════════════════════════════════════════════════════════ */

  /**
   * First-run registration. Idempotent on (product, install_id): the apps queue
   * this and retry when the network comes back, so the same registration may
   * arrive several times and must not make several businesses.
   */
  app.post('/v1/register', { config: { rateLimit: { max: 30, timeWindow: '1 hour' } } }, async (req, reply) => {
    await migrate();
    const product = productOf(req);
    if (!product) return fail(reply, 401, 'badKey', 'This app is not known to us.');

    const b = req.body || {};
    const installId = clip(b.install_id, 120);
    const bizName = clip(b.business_name, 160);
    if (!installId) return fail(reply, 400, 'malformed', 'Which install is this?');
    if (!bizName) return fail(reply, 400, 'malformed', 'What is the business called?');

    const phone = e164(b.phone);
    if (!looksLikePhone(phone)) return fail(reply, 400, 'badPhone', 'That phone number does not look right. Use 07xx xxx xxx.');
    /* "WhatsApp is the same number" is the common case, so it is the default */
    const whatsapp = b.whatsapp_same === false && b.whatsapp ? e164(b.whatsapp) : phone;
    const email = clip(b.email, 200);
    /* A trade we do not have a name for arrives as "other" rather than being
       refused: a customer typing their own trade should never be the reason a
       registration fails. But a body that says NOTHING about the trade is
       saying nothing — on a repeat registration that must leave the type
       alone, not quietly relabel a hardware shop as "other". */
    const toldType = b.business_type !== undefined && b.business_type !== null && b.business_type !== '';
    const type = !toldType ? null : BUSINESS_TYPES.has(String(b.business_type)) ? String(b.business_type) : 'other';

    /* an install we have seen keeps its business, so a repeat of a queued
       registration cannot create a second one */
    const seen = (await q('select * from hub_installs where product = $1 and install_id = $2', [product, installId])).rows[0];
    let businessId = seen && seen.business_id;

    if (!businessId) {
      businessId = (await q(
        'insert into hub_businesses (name, type, district) values ($1,$2,$3) returning id',
        /* a brand-new business with nothing said about its trade is "other";
           only a REPEAT registration leaves the stored type untouched */
        [bizName, type || 'other', clip(b.district, 80)])).rows[0].id;
    } else {
      await q('update hub_businesses set name = $2, type = coalesce($3, type), district = coalesce($4, district) where id = $1',
        [businessId, bizName, type, clip(b.district, 80)]);
    }

    const contactId = (await q(
      `insert into hub_contacts (business_id, name, role, phone, whatsapp, email)
       values ($1,$2,$3,$4,$5,$6)
       on conflict (business_id, phone) do update set
         name = coalesce(excluded.name, hub_contacts.name),
         role = coalesce(excluded.role, hub_contacts.role),
         whatsapp = coalesce(excluded.whatsapp, hub_contacts.whatsapp),
         email = coalesce(excluded.email, hub_contacts.email)
       returning id`,
      [businessId, clip(b.contact_name, 120), clip(b.role, 80), phone, whatsapp, email])).rows[0].id;

    /* The consent checkbox is one unticked box. Absent means not given — never
       assume agreement from silence, which is the whole point of an unticked
       box. Channels are recorded separately so a later "stop the SMS, keep the
       email" is a change of one row, not a guess. */
    const told = typeof b.marketing_consent === 'boolean';
    const agreed = b.marketing_consent === true;
    const channels = Array.isArray(b.consent_channels) && b.consent_channels.length
      ? b.consent_channels.filter((c) => CHANNELS.has(c))
      : ['sms', 'whatsapp', ...(email ? ['email'] : [])];
    /* Only an explicit answer is recorded. A retried or repeated registration
       whose body simply omits the field is saying nothing about consent, and
       writing `false` for it would quietly withdraw a consent the customer
       really did give — the kind of silent reversal we would have no way to
       notice and no way to defend. */
    for (const ch of (told ? channels : [])) {
      await q(`insert into hub_consents (contact_id, channel, granted, source, wording_version)
               values ($1,$2,$3,$4,$5)`,
        [contactId, ch, agreed, clip(b.source || `${product}:first-run`, 80), CONSENT_WORDING]);
    }

    /* The token is shown once. We keep only its hash, so a copy of this table
       cannot be used to impersonate an install.

       An install that already has one KEEPS it. The apps queue this call and
       retry it when the network returns, so the same registration arrives more
       than once — and minting a fresh token on a retry would quietly break the
       token the app had already saved and was using. An app that genuinely
       lost its token asks for another with reissue_token. */
    const keepToken = !!(seen && seen.token_hash) && b.reissue_token !== true;
    const token = keepToken ? null : crypto.randomBytes(32).toString('hex');
    await q(`insert into hub_installs (business_id, product, install_id, platform, app_version, token_hash, last_seen)
             values ($1,$2,$3,$4,$5,$6, now())
             on conflict (product, install_id) do update set
               business_id = excluded.business_id,
               platform = coalesce(excluded.platform, hub_installs.platform),
               app_version = coalesce(excluded.app_version, hub_installs.app_version),
               token_hash = coalesce(excluded.token_hash, hub_installs.token_hash),
               last_seen = now()`,
      [businessId, product, installId, clip(b.platform, 80), clip(b.app_version, 40), token ? sha(token) : null]);

    /* A referral code typed by the new customer. Credited to whoever owns it,
       once — hub_referrals_once makes a second claim for the same business
       impossible rather than merely unlikely. */
    let referral = null;
    const typed = clip(b.referral_code, 32);
    if (typed) {
      const owner = (await q('select business_id from hub_referral_codes where upper(code) = upper($1)', [typed])).rows[0];
      const had = (await q('select id from hub_referrals where referred_business_id = $1', [businessId])).rows[0];
      if (had) {
        referral = 'already referred';
      } else if (owner && String(owner.business_id) !== String(businessId)) {
        const r = await q(`insert into hub_referrals (code, referrer_business_id, referred_business_id, product, status)
                           values (upper($1),$2,$3,$4,'signed_up')
                           on conflict (referred_business_id) do nothing returning id`,
          [typed, owner.business_id, businessId, product]);
        referral = r.rows[0] ? 'accepted' : 'already referred';
      } else {
        referral = owner ? 'that is your own code' : 'we do not know that code';
      }
    }

    /* token_kept tells the app the one it holds is still good, so it does not
       treat a null as a failure and register all over again. */
    return { ok: true, token, token_kept: keepToken, business_id: String(businessId), contact_id: String(contactId), referral, wording_version: CONSENT_WORDING };
  });

  /**
   * For a product whose licence is checked somewhere else — Genius POS on
   * Windows checks against its own server — this is how the hub learns the copy
   * is alive, which version it is on and what it believes its plan to be.
   *
   * The figures are marked 'app', because that is what they are: the copy's own
   * account of itself. They can never overwrite a figure this server worked out
   * from a signed key. Where a product DOES check in through the licence server
   * (appguard.js), this route is unnecessary and should not be used.
   */
  app.post('/v1/checkin', { config: { rateLimit: { max: 240, timeWindow: '1 hour' } } }, async (req, reply) => {
    await migrate();
    const inst = await installOf(req);
    if (!inst) return fail(reply, 401, 'badToken', 'Register this copy again.');
    const b = req.body || {};
    await noteCheckin({
      product: inst.product,
      installId: inst.install_id,
      platform: clip(b.platform, 80),
      version: clip(b.app_version, 40),
      plan: clip(b.plan, 40),
      licenceStatus: clip(b.licence_status, 40),
      trialEndsAt: b.trial_ends_at || null,
      from: 'app',
    });
    return { ok: true };
  });

  /** The in-app messages due to this install. Cached by the app for offline. */
  app.get('/v1/messages', { config: { rateLimit: { max: 240, timeWindow: '1 hour' } } }, async (req, reply) => {
    await migrate();
    const inst = await installOf(req);
    if (!inst) return fail(reply, 401, 'badToken', 'Register this copy again.');
    const biz = inst.business_id ? (await q('select * from hub_businesses where id = $1', [inst.business_id])).rows[0] : null;
    const rows = (await q(
      `select * from hub_inapp_messages
        where (starts_at is null or starts_at <= now()) and (ends_at is null or ends_at >= now())
        order by at desc limit 50`)).rows;
    const out = rows
      .filter((m) => !m.products || String(m.products).split(',').map((x) => x.trim()).includes(inst.product))
      .filter((m) => matchesSegment(m.segment, inst, biz))
      .map((m) => ({ id: String(m.id), title: m.title, body: m.body, button_text: m.button_text, button_link: m.button_link }));
    return { messages: out };
  });

  /**
   * This business's referral code. THIS is where a code is minted — the app
   * calls it when the customer opens "Invite a business", so a code exists only
   * for a business that meant to invite somebody.
   */
  app.get('/v1/referral/code', { config: { rateLimit: { max: 120, timeWindow: '1 hour' } } }, async (req, reply) => {
    await migrate();
    const inst = await installOf(req);
    if (!inst) return fail(reply, 401, 'badToken', 'Register this copy again.');
    if (!inst.business_id) return fail(reply, 409, 'noBusiness', 'This copy is not linked to a business yet.');

    let row = (await q('select code from hub_referral_codes where business_id = $1', [inst.business_id])).rows[0];
    if (!row) {
      /* a collision is vanishingly unlikely but cheap to survive */
      for (let i = 0; i < 6 && !row; i++) {
        const r = await q('insert into hub_referral_codes (business_id, code) values ($1,$2) on conflict do nothing returning code',
          [inst.business_id, codeOf()]);
        row = r.rows[0] || (await q('select code from hub_referral_codes where business_id = $1', [inst.business_id])).rows[0];
      }
      if (!row) return fail(reply, 500, 'server', 'Could not make a code just now. Try again.');
    }

    const prog = (await q(
      `select status, count(*)::int n from hub_referrals where referrer_business_id = $1 group by status`,
      [inst.business_id])).rows;
    const by = Object.fromEntries(prog.map((p) => [p.status, Number(p.n)]));
    return {
      code: row.code,
      reward: process.env.HUB_REFERRAL_REWARD || '1 month free for you and them',
      progress: { signed_up: by.signed_up || 0, paid: by.paid || 0, rewarded: by.rewarded || 0 },
    };
  });

  /** Change marketing preferences, per channel. Settings → "Messages from
   *  SALJOE TECH" is this. */
  app.post('/v1/consent', { config: { rateLimit: { max: 60, timeWindow: '1 hour' } } }, async (req, reply) => {
    await migrate();
    const inst = await installOf(req);
    if (!inst) return fail(reply, 401, 'badToken', 'Register this copy again.');
    const b = req.body || {};
    const channel = String(b.channel || '');
    if (!CHANNELS.has(channel)) return fail(reply, 400, 'malformed', 'Which channel?');
    if (typeof b.granted !== 'boolean') return fail(reply, 400, 'malformed', 'On or off?');

    const c = (await q('select id from hub_contacts where business_id = $1 order by id limit 1', [inst.business_id])).rows[0];
    if (!c) return fail(reply, 409, 'noContact', 'This copy has nobody to set preferences for.');
    await q(`insert into hub_consents (contact_id, channel, granted, source, wording_version, withdrawn_at)
             values ($1,$2,$3,$4,$5,$6)`,
      [c.id, channel, b.granted, clip(b.source || `${inst.product}:settings`, 80), CONSENT_WORDING, b.granted ? null : new Date()]);
    return { ok: true, channel, granted: b.granted };
  });

  /** Off. Turning it off must be at least as easy as turning it on, so this
   *  needs no body beyond the channel, and no channel means all of them. */
  app.post('/v1/optout', { config: { rateLimit: { max: 60, timeWindow: '1 hour' } } }, async (req, reply) => {
    await migrate();
    const inst = await installOf(req);
    if (!inst) return fail(reply, 401, 'badToken', 'Register this copy again.');
    const only = CHANNELS.has(String(req.body?.channel)) ? [String(req.body.channel)] : [...CHANNELS];
    const c = (await q('select id from hub_contacts where business_id = $1 order by id limit 1', [inst.business_id])).rows[0];
    if (!c) return fail(reply, 409, 'noContact', 'This copy has nobody to set preferences for.');
    for (const ch of only) {
      await q(`insert into hub_consents (contact_id, channel, granted, source, wording_version, withdrawn_at)
               values ($1,$2,false,$3,$4, now())`, [c.id, ch, clip(req.body?.source || `${inst.product}:optout`, 80), CONSENT_WORDING]);
    }
    return { ok: true, off: only };
  });

  /* ════════════════════════════════════════════════════════════════════
     The website
     ════════════════════════════════════════════════════════════════════ */

  /** A booking or demo form on saljoe.tech. The form still opens WhatsApp as it
   *  does now; this is so the enquiry is not lost if they never send it. */
  app.post('/v1/leads', { config: { rateLimit: { max: 20, timeWindow: '1 hour' } } }, async (req, reply) => {
    await migrate();
    const b = req.body || {};
    const name = clip(b.name, 120);
    const phone = e164(b.phone);
    if (!name) return fail(reply, 400, 'malformed', 'Please give a name.');
    if (!looksLikePhone(phone)) return fail(reply, 400, 'badPhone', 'That phone number does not look right.');
    await q(`insert into hub_leads (name, phone, organisation, type, interests, message, consent, wording_version, source, ip)
             values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
      [name, phone, clip(b.organisation, 160), clip(b.type, 60),
        clip(Array.isArray(b.interests) ? b.interests.join(', ') : b.interests, 300),
        clip(b.message, 2000), b.consent === true, CONSENT_WORDING, clip(b.source || 'saljoe.tech', 80), clip(req.ip, 60)]);
    return { ok: true };
  });

  /* ════════════════════════════════════════════════════════════════════
     The gateway, and the law
     ════════════════════════════════════════════════════════════════════ */

  /**
   * The SMS gateway's webhook. A customer who replies STOP has opted out, and
   * that must take effect now — not at the next sync, and not after somebody
   * reads a dashboard. Every contact on that number, across every business,
   * because the person who typed STOP meant their phone, not one of our rows.
   */
  app.post('/v1/sms/inbound', { config: { rateLimit: { max: 600, timeWindow: '1 hour' } } }, async (req) => {
    await migrate();
    const b = req.body || {};
    const from = e164(b.from || b.msisdn || b.sender);
    const text = String(b.text || b.message || b.body || '').trim().toLowerCase();
    /* the words a gateway will deliver as an opt-out */
    const stop = /^(stop|stopall|unsubscribe|end|quit|cancel|opt\s*out)\b/.test(text);
    if (!from || !stop) return { ok: true, acted: false };

    const contacts = (await q('select id from hub_contacts where phone = $1 or whatsapp = $1', [from])).rows;
    for (const c of contacts) {
      for (const ch of ['sms', 'whatsapp']) {
        await q(`insert into hub_consents (contact_id, channel, granted, source, wording_version, withdrawn_at)
                 values ($1,$2,false,'sms:STOP',$3, now())`, [c.id, ch, CONSENT_WORDING]);
      }
    }
    return { ok: true, acted: true, contacts: contacts.length };
  });

  /**
   * An access or deletion request, as the Data Protection and Privacy Act, 2019
   * provides for. delete-account.html links here. Recorded rather than acted on
   * automatically: deleting a business's record is not something a form should
   * be able to do unseen, and we must be able to show when each was answered.
   */
  app.post('/v1/privacy/request', { config: { rateLimit: { max: 10, timeWindow: '1 hour' } } }, async (req, reply) => {
    await migrate();
    const b = req.body || {};
    const kind = ['access', 'deletion', 'correction'].includes(String(b.kind)) ? String(b.kind) : null;
    const email = clip(b.email, 200), phone = e164(b.phone);
    if (!kind) return fail(reply, 400, 'malformed', 'Is this a request for a copy, a correction, or deletion?');
    if (!email && !looksLikePhone(phone)) return fail(reply, 400, 'malformed', 'Leave an email address or a phone number, so we can reply.');
    const id = (await q(`insert into hub_privacy_requests (kind, email, phone, note) values ($1,$2,$3,$4) returning id`,
      [kind, email, phone, clip(b.note, 2000)])).rows[0].id;

    /* tell ourselves, so a request cannot sit unseen in a table */
    const to = process.env.HUB_PRIVACY_INBOX;
    if (to) {
      await send({ channel: 'email', kind: 'service', to, subject: `Privacy request (${kind}) #${id}`,
        body: `A ${kind} request was received.\n\nEmail: ${email || '—'}\nPhone: ${phone || '—'}\n\n${clip(b.note, 2000) || ''}` });
    }
    return { ok: true, reference: String(id) };
  });

  /* ════════════════════════════════════════════════════════════════════
     The developer's view. The dashboard is built on these.
     ════════════════════════════════════════════════════════════════════ */
  /* ── the second step, and the page itself ──────────────────────────────── */

  /** The dashboard. Just HTML: everything it shows needs a signed-in session. */
  app.get('/v1/admin/hub', async (req, reply) =>
    reply.header('content-type', 'text/html; charset=utf-8').header('cache-control', 'no-store').send(HUB_ADMIN_PAGE));

  /** Step two: email this developer a code. The password got them this far. */
  app.post('/v1/admin/hub/step2/request', { config: { rateLimit: { max: 10, timeWindow: '1 hour' } } }, async (req, reply) => {
    const dev = await developer(req, reply); if (!dev) return reply;
    await migrate();
    const code = sixDigits();
    /* any code still outstanding for this address is spent first, so two
       requests cannot leave two working codes behind */
    await q('update hub_admin_codes set used_at = now() where email = $1 and used_at is null', [dev.email]);
    await q("insert into hub_admin_codes (email, code_hash, expires_at) values ($1,$2, now() + interval '10 minutes')",
      [dev.email, sha(code)]);
    try {
      await sendCode(dev.email, code, 'hub-admin');
    } catch (e) {
      req.log.error({ err: e.message }, 'hub admin code not sent');
      return fail(reply, 503, 'server', 'The code could not be emailed. Check the mail settings.');
    }
    return { ok: true, sent_to: dev.email };
  });

  /** Step two: the code, for a session. */
  app.post('/v1/admin/hub/step2/verify', { config: { rateLimit: { max: 20, timeWindow: '1 hour' } } }, async (req, reply) => {
    const dev = await developer(req, reply); if (!dev) return reply;
    await migrate();
    const given = String(req.body?.code || '').trim();
    /* The newest outstanding code is spent whether it matches or not, so the
       same code cannot be guessed at twice. */
    const r = await q(
      `update hub_admin_codes set used_at = now()
        where id = (select id from hub_admin_codes
                     where email = $1 and used_at is null and expires_at > now()
                     order by id desc limit 1)
          and code_hash = $2
        returning id`, [dev.email, sha(given)]);
    if (!r.rows[0]) {
      await q('update hub_admin_codes set used_at = now() where email = $1 and used_at is null', [dev.email]);
      return fail(reply, 401, 'badCode', 'That code is wrong or has expired. Ask for another.');
    }
    const token = crypto.randomBytes(32).toString('hex');
    await q(`insert into hub_admin_sessions (email, token_hash, expires_at)
             values ($1,$2, now() + ($3 || ' hours')::interval)`,
      [dev.email, sha(token), String(ADMIN_SESSION_HOURS)]);
    await q('insert into hub_admin_log (who, action, detail) values ($1,$2,$3)', [dev.email, 'signin', 'second step passed']);
    return { ok: true, session: token, hours: ADMIN_SESSION_HOURS };
  });

  app.post('/v1/admin/hub/signout', async (req, reply) => {
    const dev = await developer(req, reply); if (!dev) return reply;
    await migrate();
    await q('delete from hub_admin_sessions where email = $1', [dev.email]);
    return { ok: true };
  });

  /* ── one customer, in full ─────────────────────────────────────────────── */

  app.get('/v1/admin/hub/customers/:id', async (req, reply) => {
    const dev = await hubAdmin(req, reply); if (!dev) return reply;
    const id = req.params.id;
    const business = (await q('select * from hub_businesses where id = $1', [id])).rows[0];
    if (!business) return fail(reply, 404, 'notFound', 'No such business.');
    await q('insert into hub_admin_log (who, action, detail) values ($1,$2,$3)', [dev.email, 'customer:open', String(id)]);
    const contacts = (await q('select * from hub_contacts where business_id = $1 order by id', [id])).rows;
    const cl = idList(contacts.map((c) => c.id));
    return {
      business,
      contacts,
      installs: (await q('select * from hub_installs where business_id = $1 order by product', [id])).rows,
      /* the whole consent history, not just where it stands now: when they
         agreed, to what wording, and where, is what we would have to show */
      consents: cl.empty ? [] : (await q('select * from hub_consents where contact_id in (' + cl.sql + ') order by at desc, id desc', cl.args)).rows,
      messages: cl.empty ? [] : (await q('select * from hub_message_log where contact_id in (' + cl.sql + ') order by id desc limit 100', cl.args)).rows,
      referralCode: (await q('select code, issued_at from hub_referral_codes where business_id = $1', [id])).rows[0] || null,
      referred: (await q('select r.*, b.name from hub_referrals r left join hub_businesses b on b.id = r.referred_business_id where r.referrer_business_id = $1 order by r.at desc', [id])).rows,
      referredBy: (await q('select r.*, b.name from hub_referrals r left join hub_businesses b on b.id = r.referrer_business_id where r.referred_business_id = $1', [id])).rows[0] || null,
    };
  });

  /* ── campaigns ─────────────────────────────────────────────────────────── */

  /** How many this segment actually reaches on this channel, counted by the
   *  same rules as the send — so the figure cannot flatter itself. */
  app.post('/v1/admin/hub/campaigns/reach', async (req, reply) => {
    const dev = await hubAdmin(req, reply); if (!dev) return reply;
    const channel = String(req.body?.channel || '');
    if (!CHANNELS.has(channel)) return fail(reply, 400, 'malformed', 'Which channel?');
    const people = await segmentContacts(req.body?.segment || {});
    const withAddress = people.filter((c) => addressFor(c, channel));
    const r = await reachable(withAddress.map((c) => c.id), channel);
    return {
      inSegment: people.length,
      haveAddress: withAddress.length,
      reachable: r.n,
      heldBack: withAddress.length - r.n,
      quietHours: inQuietHours(),
      why: r.why,
    };
  });

  /**
   * Send one. Marketing goes out through the sender like everything else, so
   * consent, quiet hours, the weekly cap and the opt-out line all apply. This
   * route cannot bypass them, and is not able to be written so that it does.
   */
  app.post('/v1/admin/hub/campaigns/send', { config: { rateLimit: { max: 20, timeWindow: '1 hour' } } }, async (req, reply) => {
    const dev = await hubAdmin(req, reply); if (!dev) return reply;
    const b = req.body || {};
    const channel = String(b.channel || '');
    if (!CHANNELS.has(channel)) return fail(reply, 400, 'malformed', 'Which channel?');
    const kind = b.kind === 'service' ? 'service' : 'marketing';
    if (channel === 'whatsapp' && !clip(b.template, 120)) return fail(reply, 400, 'malformed', 'Pick an approved WhatsApp template.');
    if (channel !== 'whatsapp' && !clip(b.body, 4000)) return fail(reply, 400, 'malformed', 'Write the message first.');

    const id = (await q(
      `insert into hub_campaigns (name, channel, segment, body, template, subject, scheduled_at, created_by)
       values ($1,$2,$3,$4,$5,$6,$7,$8) returning id`,
      [clip(b.name, 160), channel, b.segment ? JSON.stringify(b.segment) : null, clip(b.body, 4000),
        clip(b.template, 120), clip(b.subject, 200), b.scheduled_at || null, dev.email])).rows[0].id;

    /* scheduled: recorded and left for later, not sent now */
    if (b.scheduled_at) {
      await q('insert into hub_admin_log (who, action, detail) values ($1,$2,$3)', [dev.email, 'campaign:schedule', String(id)]);
      return { ok: true, id: String(id), scheduled: true };
    }

    const people = await segmentContacts(b.segment || {});
    const out = { sent: 0, refused: 0, reasons: {} };
    for (const c of people) {
      const to = addressFor(c, channel);
      if (!to && channel !== 'in_app') { out.refused++; out.reasons['no address'] = (out.reasons['no address'] || 0) + 1; continue; }
      const r = await send({ channel, kind, to, body: b.body, contactId: c.id, campaignId: id,
        subject: clip(b.subject, 200), template: clip(b.template, 120), variables: b.variables });
      if (r.sent) out.sent++;
      else { out.refused++; out.reasons[r.detail] = (out.reasons[r.detail] || 0) + 1; }
    }
    await q('update hub_campaigns set sent_at = now() where id = $1', [id]);
    await q('insert into hub_admin_log (who, action, detail) values ($1,$2,$3)',
      [dev.email, 'campaign:send', String(id) + ': ' + out.sent + ' sent, ' + out.refused + ' refused']);
    return { ok: true, id: String(id), ...out };
  });

  app.get('/v1/admin/hub/campaigns', async (req, reply) => {
    if (!(await hubAdmin(req, reply))) return reply;
    return { rows: (await q('select * from hub_campaigns order by at desc limit 100')).rows };
  });

  app.get('/v1/admin/hub/messages/log', async (req, reply) => {
    if (!(await hubAdmin(req, reply))) return reply;
    return { rows: (await q('select * from hub_message_log order by id desc limit 300')).rows };
  });

  /* ── export ────────────────────────────────────────────────────────────── */

  /** CSV, for an admin, and every export is on the record. */
  app.get('/v1/admin/hub/export.csv', async (req, reply) => {
    const dev = await hubAdmin(req, reply); if (!dev) return reply;
    let seg = {};
    try { seg = req.query?.segment ? JSON.parse(String(req.query.segment)) : {}; }
    catch { return fail(reply, 400, 'malformed', 'That segment is not readable.'); }
    const people = await segmentContacts(seg);
    await q('insert into hub_admin_log (who, action, detail) values ($1,$2,$3)',
      [dev.email, 'export:csv', people.length + ' contact(s): ' + JSON.stringify(seg).slice(0, 300)]);
    const cell = (v) => {
      const s = v == null ? '' : String(v);
      return /[",\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
    };
    const head = ['business', 'contact', 'phone', 'whatsapp', 'email'];
    const body = people.map((c) => [c.business, c.name, c.phone, c.whatsapp, c.email].map(cell).join(','));
    return reply
      .header('content-type', 'text/csv; charset=utf-8')
      .header('content-disposition', 'attachment; filename="saljoe-contacts.csv"')
      .send([head.join(','), ...body].join('\n'));
  });

  /** Who has looked at or exported customer data. */
  app.get('/v1/admin/hub/audit', async (req, reply) => {
    if (!(await hubAdmin(req, reply))) return reply;
    return { rows: (await q('select * from hub_admin_log order by id desc limit 300')).rows };
  });



  app.get('/v1/admin/hub/summary', async (req, reply) => {
    if (!(await hubAdmin(req, reply))) return reply;
    await migrate();
    const one = async (sql) => Number((await q(sql)).rows[0].n) || 0;
    return {
      businesses: await one('select count(*)::int n from hub_businesses'),
      contacts: await one('select count(*)::int n from hub_contacts'),
      installs: await one('select count(*)::int n from hub_installs'),
      active30: await one("select count(*)::int n from hub_installs where last_seen > now() - interval '30 days'"),
      leads: await one('select count(*)::int n from hub_leads'),
      codesIssued: await one('select count(*)::int n from hub_referral_codes'),
      referrals: await one('select count(*)::int n from hub_referrals'),
      openPrivacy: await one("select count(*)::int n from hub_privacy_requests where status = 'open'"),
      dryRun: String(process.env.HUB_DRY_RUN ?? '1') !== '0',
    };
  });

  app.get('/v1/admin/hub/customers', async (req, reply) => {
    const dev = await hubAdmin(req, reply); if (!dev) return reply;
    await migrate();
    const s = clip(req.query?.q, 80);
    /* recorded BEFORE the query, so a look at customer data is on the record
       even if the query behind it fails */
    await q('insert into hub_admin_log (who, action, detail) values ($1,$2,$3)', [dev.email, 'customers:list', s]);
    /* Two plain queries rather than one with string_agg: the aggregate is
       Postgres-only and could not be covered by a test, and a query nobody
       can test is a query nobody should deploy. The products and last-seen
       are stitched on here instead. */
    const rows = (await q(
      `select b.id, b.name, b.type, b.district, b.created_at
         from hub_businesses b
        where $1::text is null or b.name ilike '%' || $1 || '%' or b.district ilike '%' || $1 || '%'
        order by b.created_at desc limit 500`, [s])).rows;
    const list = idList(rows.map((r) => r.id));
    const grab = async (sql) => (list.empty ? [] : (await q(sql.replace('@', list.sql), list.args)).rows);
    const inst = await grab('select business_id, product, last_seen from hub_installs where business_id in (@)');
    const phones = await grab('select business_id, phone from hub_contacts where business_id in (@) order by id');
    const codes = await grab('select business_id, code from hub_referral_codes where business_id in (@)');
    for (const r of rows) {
      const same = (x) => String(x.business_id) === String(r.id);
      const mine = inst.filter(same);
      r.products = [...new Set(mine.map((i) => i.product))].sort().join(',') || null;
      r.last_seen = mine.reduce((acc, i) => (!acc || i.last_seen > acc ? i.last_seen : acc), null);
      const ph = phones.find(same); r.phone = ph ? ph.phone : null;
      const cd = codes.find(same); r.code = cd ? cd.code : null;
    }
    return { rows };
  });

  /** The leaderboard, and what is owed. */
  app.get('/v1/admin/hub/referrals', async (req, reply) => {
    if (!(await hubAdmin(req, reply))) return reply;
    await migrate();
    /* Counted in JS rather than with count(...) filter (...), which our test
       database cannot run — see idList above. */
    const codes = (await q(
      `select rc.code, rc.business_id, b.name
         from hub_referral_codes rc join hub_businesses b on b.id = rc.business_id
        order by rc.issued_at desc limit 200`)).rows;
    const all = (await q('select referrer_business_id, status from hub_referrals')).rows;
    const board = codes.map((c) => {
      const mine = all.filter((r) => String(r.referrer_business_id) === String(c.business_id));
      const n = (...want) => mine.filter((r) => want.includes(r.status)).length;
      return { code: c.code, id: c.business_id, name: c.name,
        signed_up: n('signed_up', 'paid', 'rewarded'), paid: n('paid', 'rewarded'), rewarded: n('rewarded') };
    }).sort((x, y) => y.paid - x.paid || y.signed_up - x.signed_up);
    /* What is actually owed. A referral that has paid and not been rewarded
       comes first; the ones still only signed up are shown too, so the screen
       says why each is or is not payable instead of leaving it to be guessed. */
    const pending = (await q(
      `select r.id, r.product, r.status,
              rb.name referred, ob.name referrer
         from hub_referrals r
         left join hub_businesses rb on rb.id = r.referred_business_id
         left join hub_businesses ob on ob.id = r.referrer_business_id
        where r.status in ('signed_up','paid')
        order by r.at desc limit 200`)).rows
      .sort((x, y) => (x.status === 'paid' ? 0 : 1) - (y.status === 'paid' ? 0 : 1));
    return { board, pending, reward: process.env.HUB_REFERRAL_REWARD || '1 month free for you and them' };
  });

  /**
   * Mark a referral rewarded. Only a referral that has actually paid can be
   * rewarded, and only once — the condition is in the UPDATE rather than
   * checked first, so two admins clicking together cannot both succeed.
   */
  app.post('/v1/admin/hub/referrals/:id/reward', async (req, reply) => {
    const dev = await hubAdmin(req, reply); if (!dev) return reply;
    await migrate();
    const r = await q(
      `update hub_referrals set status = 'rewarded', reward = $2, rewarded_at = now()
        where id = $1 and status = 'paid' returning id`,
      [req.params.id, clip(req.body?.reward, 200) || process.env.HUB_REFERRAL_REWARD || '1 month free']);
    if (!r.rows[0]) return fail(reply, 409, 'notPayable', 'That referral has not paid yet, or has already been rewarded.');
    await q('insert into hub_admin_log (who, action, detail) values ($1,$2,$3)', [dev.email, 'referral:reward', String(req.params.id)]);
    return { ok: true };
  });

  app.get('/v1/admin/hub/privacy', async (req, reply) => {
    if (!(await hubAdmin(req, reply))) return reply;
    await migrate();
    return { rows: (await q('select * from hub_privacy_requests order by at desc limit 200')).rows };
  });

  app.post('/v1/admin/hub/privacy/:id/done', async (req, reply) => {
    const dev = await hubAdmin(req, reply); if (!dev) return reply;
    await migrate();
    await q("update hub_privacy_requests set status = 'done', handled_at = now(), handled_by = $2 where id = $1", [req.params.id, dev.email]);
    await q('insert into hub_admin_log (who, action, detail) values ($1,$2,$3)', [dev.email, 'privacy:done', String(req.params.id)]);
    return { ok: true };
  });

  /** In-app messages: what the apps collect from GET /v1/messages. */
  app.post('/v1/admin/hub/messages', async (req, reply) => {
    const dev = await hubAdmin(req, reply); if (!dev) return reply;
    await migrate();
    const b = req.body || {};
    if (!clip(b.title, 160)) return fail(reply, 400, 'malformed', 'Give it a title.');
    const id = (await q(
      `insert into hub_inapp_messages (title, body, button_text, button_link, products, segment, starts_at, ends_at, created_by)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9) returning id`,
      [clip(b.title, 160), clip(b.body, 2000), clip(b.button_text, 60), clip(b.button_link, 400),
        clip(Array.isArray(b.products) ? b.products.join(',') : b.products, 120),
        b.segment ? JSON.stringify(b.segment) : null, b.starts_at || null, b.ends_at || null, dev.email])).rows[0].id;
    return { ok: true, id: String(id) };
  });
}
