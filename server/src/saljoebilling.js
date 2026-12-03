/**
 * saljoebilling.js — every subscription to Genius Pro, SACCO Manager or Tallix lands in
 * SALJOE TECH's own books.
 *
 * The developer chooses one business (Developer console → Billing), owned by a developer
 * account. From then on:
 *
 *   · a sign-up or trial          → the subscriber, as a customer of that business
 *   · a plan bought in an app     → an invoice for what was paid, and the receipt against it
 *   · a licence the developer issues → an invoice for its fee, left owing
 *   · a payment the developer records → a receipt against the newest invoice still owing
 *
 * They arrive as ordinary sync operations, in the same shape a phone writes when it rings
 * up a credit sale and takes a payment (src/data/logic.ts commitSale / recordPayment), so
 * the phones and computers of that business apply them like any other device's work. In
 * the business, the invoice can then be edited (the amount billed) and further payments
 * recorded as usual.
 *
 * Each event is written to billing_events first and sent afterwards, so a business with no
 * copy on the server yet, or a moment's error, loses nothing: it is sent on the next try
 * (every event, and every ten minutes). The same source (a purchase, a licence) is never
 * billed twice: `ref` is unique.
 */
import zlib from 'node:zlib';
import crypto from 'node:crypto';
import { q, pool } from './db.js';
import { developer } from './admin.js';

/* The ops table keys its rows by a uuid op_id, and device_id is a uuid too, so the billing device's
   operations must carry real uuids (not readable tags like "bill-19-1" — that was rejected with
   "invalid input syntax for type uuid"). A deterministic uuid from the stable tag keeps a retry free:
   the same event makes the same op_id, which the unique (business_id, op_id) index dedupes. */
function uuidFrom(tag) {
  const h = crypto.createHash('sha1').update('saljoe-billing:' + tag).digest('hex');
  const y = ((parseInt(h[16], 16) & 0x3) | 0x8).toString(16);   // uuid variant
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-5${h.slice(13, 16)}-${y}${h.slice(17, 20)}-${h.slice(20, 32)}`;
}
const DEVICE_UUID = uuidFrom('device');   // the billing "device", as a uuid for ops.device_id

/* The plan's standard price, from the developer's own Prices, used to fill an invoice whose fee was
   not set. Best-effort: a product whose price table or keys differ comes back 0 (the developer prices
   it by hand). Genius term keys (year/month/quarter) differ from its licence term (yearly/monthly…). */
async function listPrice(product, plan, term) {
  try {
    if (!plan) return 0;
    if (product === 'sacco') return Number((await q('select price from sacco_prices where tier = $1 and term = $2', [plan, term || '1y'])).rows[0]?.price) || 0;
    if (product === 'tallix') return Number((await q('select price from school_prices where plan = $1 and term = $2', [plan, term || '1y'])).rows[0]?.price) || 0;
    if (product === 'genius') {
      const t = term === 'yearly' ? 'year' : term === 'monthly' ? 'month' : term === 'quarterly' ? 'quarter' : (term || 'year');
      return Number((await q('select price from genius_prices where plan = $1 and term = $2', [plan, t])).rows[0]?.price) || 0;
    }
  } catch { /* table/keys differ: leave it for the developer to price */ }
  return 0;
}

const PRODUCTS = {
  genius: 'Genius Pro',
  sacco: 'SACCO Manager',
  tallix: 'Tallix',
};
const DEVICE = 'saljoe-billing';
const fail = (reply, status, error, message) => reply.code(status).send({ error, message });

let migrated = false;
async function migrate() {
  if (migrated) return;
  await q(`create table if not exists billing_config (
    id int primary key default 1 check (id = 1),
    business_id text,
    enabled boolean not null default true,
    updated_at timestamptz not null default now(),
    updated_by text)`);
  await q(`create table if not exists billing_events (
    id bigserial primary key,
    product text not null,
    kind text not null,               -- signup | purchase | licence | payment
    account_id text,
    name text, email text, phone text,
    plan text,
    amount numeric not null default 0, -- billed
    paid numeric not null default 0,   -- received with it
    method text,                       -- momo | cash | bank
    ref text,
    note text,
    status text not null default 'pending',   -- pending | sent | skipped
    error text,
    business_id text,
    sale_id text, sale_no text,
    created_at timestamptz not null default now(),
    sent_at timestamptz)`);
  await q(`alter table billing_events add column if not exists expires_at timestamptz`);   // when the plan/trial runs out
  /* each source billed once; several events with no ref are allowed (a unique index lets nulls repeat) */
  await q('create unique index if not exists billing_events_ref on billing_events (ref)');
  /* which customer (and service item) each business already has, so they are written once */
  await q(`create table if not exists billing_parties (
    business_id text not null, product text not null, account_id text not null, party_id text not null,
    primary key (business_id, product, account_id))`);
  await q(`create table if not exists billing_items (
    business_id text not null, product text not null, item_id text not null, primary key (business_id, product))`);
  migrated = true;
}

/** Which app a request came from: the body's `app`, else Genius Pro. */
export function productOf(app) {
  const a = String(app || '').toLowerCase();
  if (/sacco/.test(a)) return 'sacco';
  if (/tallix|school/.test(a)) return 'tallix';
  return 'genius';
}

/**
 * Records one billing event and tries to send it. Never throws: billing must never
 * stop a sign-up, a purchase or a licence.
 *   { product, kind, accountId, plan, amount, paid, method, ref, note }
 */
export async function bill(ev) {
  try {
    await migrate();
    const acc = ev.accountId ? (await q('select id, email, name, phone from accounts where id = $1', [ev.accountId])).rows[0] : null;
    await q(
      `insert into billing_events (product, kind, account_id, name, email, phone, plan, amount, paid, method, ref, note, expires_at)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)
       on conflict (ref) do nothing`,
      [PRODUCTS[ev.product] ? ev.product : 'genius', ev.kind, acc ? String(acc.id) : (ev.accountId ? String(ev.accountId) : null),
        (acc && acc.name) || ev.name || null, (acc && acc.email) || ev.email || null, ev.phone || (acc && acc.phone) || null,
        ev.plan || null, Math.max(0, Math.round(Number(ev.amount) || 0)), Math.max(0, Math.round(Number(ev.paid) || 0)),
        ev.method || null, ev.ref || null, ev.note ? String(ev.note).slice(0, 300) : null,
        ev.expires ? new Date(ev.expires) : null]);
    drain().catch(() => {});
  } catch (e) {
    console.error('[billing] could not record', ev && ev.kind, e.message);
  }
}

/** The business that receives, if one is chosen and still there. */
async function target() {
  const c = (await q('select business_id, enabled from billing_config where id = 1')).rows[0];
  if (!c || !c.enabled || !c.business_id) return null;
  const b = (await q(`select id, name from businesses where id = $1 and status = 'active'`, [c.business_id])).rows[0];
  return b || null;
}

/** The business's latest copy on the server: its branch, money accounts and owner. */
async function bookOf(businessId) {
  const r = (await q('select data, gz from business_snapshots where business_id = $1', [businessId])).rows[0];
  if (!r) return null;
  if (r.data) return typeof r.data === 'string' ? JSON.parse(r.data) : r.data;
  if (r.gz) { const env = JSON.parse(zlib.gunzipSync(r.gz).toString('utf8')); return env.data || null; }
  return null;
}

/* Sends one after another: a second call waits its turn (and then sees what the first did not). */
let chain = Promise.resolve();
/** Sends what is waiting, oldest first. */
export function drain() {
  const run = chain.then(drainOnce, drainOnce);
  chain = run.catch(() => {});
  return run;
}
async function drainOnce() {
  await migrate();
  const biz = await target();
  if (!biz) return;
  const pending = (await q(`select * from billing_events where status = 'pending' order by id limit 100`)).rows;
  if (!pending.length) return;
  const book = await bookOf(biz.id);
  if (!book) {
    await q(`update billing_events set error = $1 where status = 'pending'`,
      [`${biz.name} has no copy on the server yet: open it on a phone or computer with sync on, then retry.`]);
    return;
  }
  for (const ev of pending) {
    try { await send(ev, biz, book); }
    catch (e) { await q('update billing_events set error = $2 where id = $1', [ev.id, String(e.message || e).slice(0, 300)]); }
  }
}

const iso = (d) => new Date(d).toISOString();

/** One event, as the operations a phone would have written. */
/* Write a batch of billing ops to a business, as the billing device (used by the plan-move). */
async function writeBillingOps(biz, ops) {
  if (!ops.length) return 0;
  const schema = Number((await q('select coalesce(max(schema_v), 6) as s from ops where business_id = $1', [biz.id])).rows[0].s) || 6;
  const ts = new Date().toISOString();
  const c = await pool.connect();
  try {
    await c.query('begin');
    await c.query('select pg_advisory_xact_lock(hashtext($1))', ['ops:' + biz.id]);
    await c.query(`insert into devices (id, account_id, name, kind, platform, refresh_hash, last_seen)
       select $1, b.account_id, 'SALJOE billing', 'server', 'billing', '', now() from businesses b where b.id = $2
       on conflict (id) do nothing`, [DEVICE_UUID, biz.id]);
    for (const o of ops) {
      await c.query(`insert into ops (business_id, op_id, branch_local, device_id, user_local, kind, client_ts, lamport, schema_v, payload)
         values ($1,$2,null,$3,null,$4,$5,0,$6,$7) on conflict (business_id, op_id) do nothing`,
        [biz.id, uuidFrom(o.opId), DEVICE_UUID, o.kind, ts, schema, JSON.stringify(o.payload)]);
    }
    await c.query('commit');
  } catch (e) { try { await c.query('rollback'); } catch { /* gone */ } throw e; } finally { c.release(); }
  const head = await q('select coalesce(max(seq),0)::bigint as seq from ops where business_id = $1', [biz.id]);
  try { const m = await import('./sync.js'); if (m.wakeWaiters) m.wakeWaiters(biz.id, Number(head.rows[0].seq), DEVICE); } catch { /* devices pull on their own */ }
  return ops.length;
}

async function send(ev, biz, book) {
  const label = PRODUCTS[ev.product] || 'Genius Pro';
  const warehouses = (book.warehouses || []).filter((w) => w.active !== false);
  const wh = (book.session && book.session.warehouse) || (warehouses[0] && warehouses[0].id) || 'wh_main';
  const owner = ((book.users || []).find((u) => u.role === 'owner') || {}).id || '';
  const accounts = book.accounts || [];
  const accFor = (method) => {
    const want = method === 'momo' ? ['acc_momo', 'wallet'] : method === 'bank' ? ['acc_bank', 'bank'] : ['acc_cash', 'cash'];
    const a = accounts.find((x) => x.id === want[0]) || accounts.find((x) => x.type === want[1]) || accounts[0];
    return a ? { id: a.id, type: a.type } : { id: want[0], type: want[1] };
  };
  const ts = iso(ev.created_at);
  const ops = [];
  let n = 0;
  // most ops are keyed per event; a party or product op gets a stable opId of its own so the same
  // record updates in place (a new opId only when its content changes) instead of being frozen on first write.
  const op = (kind, payload, opId) => ops.push({ opId: opId || `bill-${ev.id}-${++n}`, kind, payload });
  const expDay = ev.expires_at ? iso(ev.expires_at).slice(0, 10) : null;
  const slug = (s) => String(s || 'subscription').toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '').slice(0, 40) || 'subscription';
  const planTxt = ev.plan || (ev.kind === 'signup' ? 'Free trial' : 'subscription');

  /* the subscriber. The card under Parties carries the plan and when it runs out, right in its details,
     so you can tell clients apart and see the expiry. The opId is tied to that content, so re-running
     "Add everyone signed up so far" updates an existing client without disturbing invoices already
     priced or paid. A bare payment carries no plan/expiry, so it never rewrites the card. */
  let party = null;
  if (ev.account_id) {
    party = (await q('select party_id from billing_parties where business_id = $1 and product = $2 and account_id = $3',
      [biz.id, ev.product, ev.account_id])).rows[0]?.party_id || null;
    if (!party) party = `cus_${ev.product}_${String(ev.account_id).replace(/[^a-z0-9]/gi, '').slice(0, 24)}`;
    if (ev.kind !== 'payment') {
      const name = ev.name || (ev.email ? ev.email.split('@')[0] : 'Subscriber');
      const since = ((await q('select min(created_at) as t from billing_events where account_id = $1 and product = $2', [ev.account_id, ev.product])).rows[0]?.t) || ev.created_at;
      const expiryBit = expDay ? (new Date(ev.expires_at) < new Date() ? ` · expired ${expDay}` : ` · expires ${expDay}`) : '';
      const details = `${label} · ${planTxt}${expiryBit}${ev.email ? ' · ' + ev.email : ''}`;
      op('record.upsert', { coll: 'parties', recId: party, doc: {
        id: party, name: `${name} (${label})`, type: 'customer', phone: ev.phone || '', email: ev.email || '',
        address: details, note: details,
        subscriptionProduct: label, subscriptionPlan: ev.plan || null, subscriptionExpires: expDay,
        openingBalance: 0, creditLimit: 0, points: 0, active: true, openingDate: iso(since).slice(0, 10),
      }, }, `party-${party}-${slug(planTxt)}-${expDay || 'none'}`);
    }
  }

  /* the service item: one per product AND plan ("Genius Pro — Pro Yearly", "Genius Pro — Free trial"…),
     so the licence type shows on the invoice and the Services list tells them apart. */
  /* A SIGN-UP IS NOT A SALE. It used to be in this list, so every free trial
     wrote a UGX 0 invoice into SALJOE TECH's own sales books — and a journal
     entry debiting AR and crediting Sales for nothing. One customer taking a
     SACCO licence produced three invoices: a genius sign-up at 0, a SACCO
     trial sign-up at 0, and the licence that was actually sold. The sign-ups
     are still recorded as events and the customer still appears, with the plan
     they are trying on their card; they simply do not pretend to be sales.

     Invoices already written this way stay where they are: deleting a
     customer's invoice history is not something a code change should do
     quietly. */
  const needItem = (ev.kind === 'purchase' || ev.kind === 'licence');
  let item = null;
  if (needItem) {
    item = `prd_saljoe_${ev.product}_${slug(planTxt)}`;
    op('record.upsert', { coll: 'products', recId: item, doc: {
      id: item, sku: `SUB-${ev.product.toUpperCase()}`, name: `${label} — ${planTxt}`, unit: 'pcs', category: 'Subscriptions',
      cost: 0, price: 0, taxRate: 0, stock: {}, reorder: 0, warrantyMonths: 0, active: true,
      kind: 'service', trackInventory: false, priceChangeAllowed: true,
    }, }, `prod-${item}`);
  }

  let saleId = null, saleNo = null;
  if (needItem && party) {
    const A = Math.round(Number(ev.amount));
    saleId = `sal_bill_${ev.id}`;
    saleNo = `SUB-${String(ev.id).padStart(5, '0')}`;
    // the line carries the plan and when it runs out, so the service's expiry shows on the invoice and
    // in the item's sales history
    const lineName = `${label}${ev.plan ? ' — ' + ev.plan : ''}${expDay ? ` (until ${expDay})` : ''}`;
    const lineNote = [ev.note, expDay ? `Expires ${expDay}` : null].filter(Boolean).join(' · ') || null;
    op('sale.commit', {
      id: saleId, no: saleNo, ts, partyId: party, userId: owner, till: 'SALJOE billing', warehouse: wh,
      lines: [{ productId: item, name: lineName, sku: `SUB-${ev.product.toUpperCase()}`, unit: 'pcs', qty: 1, price: A, cost: 0, taxRate: 0,
        ...(lineNote ? { note: lineNote } : {}), ...(expDay ? { expiresAt: ev.expires_at } : {}) }],
      discount: 0, redeemed: 0, gross: A, tax: 0, total: A, cogs: 0,
      note: `${label} ${ev.kind === 'licence' ? 'licence issued' : ev.kind === 'signup' ? 'sign-up' : 'bought in the app'}${expDay ? ' · expires ' + expDay : ''}${ev.email ? ' · ' + ev.email : ''}`,
      method: 'credit', paid: 0, paidAtSale: 0, due: A,
      status: 'complete', synced: true, fiscal: 'off', fdn: null, ref: ev.ref || undefined,
    });
    op('journal.post', { id: `jnl_bill_${ev.id}_s`, ts, memo: 'Sale ' + saleNo, ref: saleNo, branch: wh, balanced: true,
      lines: [{ acc: 'n_ar', dr: A }, { acc: 'n_sales', cr: A }] });
  }

  /* money received: with a purchase, or recorded by the developer on its own */
  const P = Math.round(Number(ev.paid) || 0);
  if (P > 0 && party) {
    let docId = saleId, docNo = saleNo;
    if (!docId) {
      /* a payment on its own: against the newest invoice this subscriber still owes on, as sent from here */
      const owing = (await q(`select sale_id, sale_no from billing_events where business_id = $1 and product = $2 and account_id = $3
          and sale_id is not null and status = 'sent' order by id desc limit 1`, [biz.id, ev.product, ev.account_id])).rows[0];
      if (owing) { docId = owing.sale_id; docNo = owing.sale_no; }
    }
    const acc = accFor(ev.method);
    const payId = `pay_bill_${ev.id}`;
    const who = ev.name || ev.email || 'subscriber';
    op('payment.record', {
      id: payId, ts, partyId: party, amount: P, direction: 'in', accountId: acc.id, method: acc.type || 'cash',
      note: `${label}${docNo ? ' · ' + docNo : ''}${ev.note ? ' · ' + ev.note : ''}`.slice(0, 200),
      userId: owner, branch: wh, ...(docId ? { allocations: [{ docId, no: docNo, amount: P }] } : { unapplied: P }),
    });
    op('journal.post', { id: `jnl_bill_${ev.id}_p`, ts, memo: 'Receipt from ' + who, ref: 'RCT', branch: wh, balanced: true,
      lines: [{ acc: acc.id, dr: P }, { acc: 'n_ar', cr: P }] });
  }

  if (!ops.length) {
    await q(`update billing_events set status = 'skipped', error = null, business_id = $2, sent_at = now() where id = $1`, [ev.id, biz.id]);
    return;
  }

  /* written as one device's push: in order, under the business's lock, each op once */
  const schema = Number((await q('select coalesce(max(schema_v), 6) as s from ops where business_id = $1', [biz.id])).rows[0].s) || 6;
  const c = await pool.connect();
  try {
    await c.query('begin');
    await c.query('select pg_advisory_xact_lock(hashtext($1))', ['ops:' + biz.id]);
    // ops.device_id has a foreign key to devices(id): register the billing "device" once, under the
    // billing business's own account, so the operations below are accepted (a made-up id was rejected
    // with ops_device_id_fkey, leaving every event Waiting).
    await c.query(
      `insert into devices (id, account_id, name, kind, platform, refresh_hash, last_seen)
       select $1, b.account_id, 'SALJOE billing', 'server', 'billing', '', now() from businesses b where b.id = $2
       on conflict (id) do nothing`,
      [DEVICE_UUID, biz.id]);
    for (const o of ops) {
      await c.query(
        `insert into ops (business_id, op_id, branch_local, device_id, user_local, kind, client_ts, lamport, schema_v, payload)
         values ($1,$2,null,$3,null,$4,$5,0,$6,$7) on conflict (business_id, op_id) do nothing`,
        // op_id a real uuid (from its stable tag); device_id the billing uuid; user_local null
        // (the acting user rides in the payload, and this column is a uuid) — the books rebuild from payload.
        [biz.id, uuidFrom(o.opId), DEVICE_UUID, o.kind, ts, schema, JSON.stringify(o.payload)]);
    }
    if (party && ev.account_id) {
      await c.query(`insert into billing_parties (business_id, product, account_id, party_id) values ($1,$2,$3,$4) on conflict do nothing`,
        [biz.id, ev.product, ev.account_id, party]);
    }
    if (item) await c.query('insert into billing_items (business_id, product, item_id) values ($1,$2,$3) on conflict do nothing', [biz.id, ev.product, item]);
    await c.query(`update billing_events set status = 'sent', error = null, business_id = $2, sale_id = $3, sale_no = $4, sent_at = now() where id = $1`,
      [ev.id, biz.id, saleId, saleNo]);
    await c.query('commit');
  } catch (e) { try { await c.query('rollback'); } catch { /* the connection is gone */ } throw e; }
  finally { c.release(); }
  const head = await q('select coalesce(max(seq),0)::bigint as seq from ops where business_id = $1', [biz.id]);
  /* phones and tills waiting on this business pull at once (loaded here: tests stand in for sync.js) */
  try { const m = await import('./sync.js'); if (m.wakeWaiters) m.wakeWaiters(biz.id, Number(head.rows[0].seq), DEVICE); } catch { /* devices pull on their own */ }
}

/** The developer console: choose the business, see what was sent, send again. */
export default async function billingRoutes(app) {
  try { await migrate(); } catch (e) { app.log.error({ err: e.message }, 'billing migrate failed'); }
  const t = setInterval(() => drain().catch(() => {}), 10 * 60 * 1000);
  if (t.unref) t.unref();

  app.get('/v1/admin/billing', async (req, reply) => {
    const dev = await developer(req, reply); if (!dev) return reply;
    await migrate();
    const config = (await q('select business_id, enabled, updated_at, updated_by from billing_config where id = 1')).rows[0] || { business_id: null, enabled: true };
    /* the developer's own businesses: SALJOE TECH's books are one of them */
    const businesses = (await q(`select b.id, b.name from businesses b join accounts a on a.id = b.account_id
      where lower(a.email) = lower($1) and b.status = 'active' and b.archive_of is null order by b.name`, [dev.email])).rows;
    const events = (await q(`select id, product, kind, name, email, plan, amount, paid, method, status, error, sale_no, expires_at, created_at, sent_at
      from billing_events order by id desc limit 200`)).rows.map((e) => ({ ...e, amount: Number(e.amount), paid: Number(e.paid) }));
    const counts = (await q(`select status, count(*)::int as n from billing_events group by status`)).rows;
    return { config, businesses, events, counts: Object.fromEntries(counts.map((c) => [c.status, c.n])), products: PRODUCTS };
  });

  app.put('/v1/admin/billing', async (req, reply) => {
    const dev = await developer(req, reply); if (!dev) return reply;
    await migrate();
    const id = req.body?.businessId ? String(req.body.businessId) : null;
    if (id) {
      const own = (await q(`select b.id from businesses b join accounts a on a.id = b.account_id
        where b.id = $1 and lower(a.email) = lower($2) and b.status = 'active'`, [id, dev.email])).rows[0];
      if (!own) return fail(reply, 400, 'malformed', 'Choose one of your own businesses.');
    }
    await q(`insert into billing_config (id, business_id, enabled, updated_at, updated_by) values (1, $1, $2, now(), $3)
      on conflict (id) do update set business_id = excluded.business_id, enabled = excluded.enabled, updated_at = now(), updated_by = excluded.updated_by`,
      [id, req.body?.enabled !== false, dev.email]);
    drain().catch(() => {});
    return { ok: true };
  });

  app.post('/v1/admin/billing/retry', async (req, reply) => {
    if (!(await developer(req, reply))) return reply;
    await drain();
    return { ok: true };
  });

  /* every account already signed up, as clients — for the first time a business is chosen */
  /* Move existing subscription invoices onto their per-plan service item. GET is a dry run: it reads
     the business's books (the snapshot) and reports what it WOULD change, touching nothing. POST with
     { apply: true } does it, by re-stating each sale with only its line's item swapped — the amount,
     the payments and the invoice number are read from the books and kept. A sale that was edited by
     hand, voided, or not found is reported and left alone. */
  app.all('/v1/admin/billing/move-plan', async (req, reply) => {
    if (!(await developer(req, reply))) return reply;
    await migrate();
    const biz = await target();
    if (!biz) return reply.code(409).send({ error: 'noBusiness', message: 'Choose a billing business first.' });
    const snap = (await q('select data from business_snapshots where business_id = $1', [biz.id])).rows[0]?.data;
    const book = typeof snap === 'string' ? JSON.parse(snap) : snap;
    if (!book || !Array.isArray(book.sales)) return reply.code(409).send({ error: 'noSnapshot', message: 'This business has no copy on the server yet — open it on a device so it syncs, then try again.' });
    const prodName = new Map((book.products || []).map((p) => [p.id, p.name]));
    const activeByNo = new Map();   // the live (non-void) sale for each number
    for (const s of book.sales) if (s && s.no && s.status !== 'void') activeByNo.set(s.no, s);
    const slug = (x) => String(x || 'subscription').toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '').slice(0, 40) || 'subscription';
    const evs = (await q(`select id, product, plan, kind, sale_no, name, email, expires_at from billing_events where sale_no is not null and sale_no <> '' order by id`)).rows;
    const apply = req.method === 'POST' && (req.body?.apply === true);
    const plan = [], moves = [];
    for (const ev of evs) {
      const label = PRODUCTS[ev.product] || ev.product;
      const planTxt = ev.plan || (ev.kind === 'signup' ? 'Free trial' : 'subscription');
      const targetId = `prd_saljoe_${ev.product}_${slug(planTxt)}`;
      const targetName = `${label} — ${planTxt}`;
      const sale = activeByNo.get(ev.sale_no);
      const row = { invoice: ev.sale_no, customer: ev.name || ev.email || '—', plan: planTxt, target: targetName };
      if (!sale) { plan.push({ ...row, status: 'skip', why: 'no live invoice (deleted or not yet synced)' }); continue; }
      const line = (sale.lines || [])[0] || {};
      const fromName = prodName.get(line.productId) || line.name || '—';
      if (line.productId === targetId) { plan.push({ ...row, from: fromName, amount: Number(sale.total) || 0, status: 'already' }); continue; }
      plan.push({ ...row, from: fromName, amount: Number(sale.total) || 0, paid: Number(sale.paid) || 0, status: 'move' });
      moves.push({ sale, targetId, targetName, label, planTxt, expires_at: ev.expires_at });
    }
    if (!apply) return { dryRun: true, business: biz.name, total: plan.length, toMove: moves.length, invoices: plan };

    // apply: re-state each sale with the line's item swapped and the per-plan product written; amount,
    // payments and number are kept from the books. A fresh opId (not the original) so it updates in place.
    const ops = [];
    for (const m of moves) {
      ops.push({ opId: `prod-${m.targetId}`, kind: 'record.upsert', payload: { coll: 'products', recId: m.targetId, doc: {
        id: m.targetId, sku: `SUB-${(m.label[0] || 'S').toUpperCase()}`, name: m.targetName, unit: 'pcs', category: 'Subscriptions',
        cost: 0, price: 0, taxRate: 0, stock: {}, reorder: 0, warrantyMonths: 0, active: true, kind: 'service', trackInventory: false, priceChangeAllowed: true } } });
      const s = m.sale;
      const expDay = m.expires_at ? iso(m.expires_at).slice(0, 10) : null;
      const lines = (s.lines || []).map((l, i) => i === 0 ? { ...l, productId: m.targetId, name: `${m.targetName}${expDay ? ` (until ${expDay})` : ''}` } : l);
      ops.push({ opId: `repoint-${s.id}-${m.targetId}`, kind: 'sale.commit', payload: { ...s, lines } });
    }
    const n = await writeBillingOps(biz, ops);
    return { applied: true, moved: moves.length, opsWritten: n };
  });

  app.post('/v1/admin/billing/backfill', async (req, reply) => {
    if (!(await developer(req, reply))) return reply;
    await migrate();
    // re-send every subscriber event so each client's card refreshes with the current plan and expiry
    // and the per-plan service item is written. The invoice itself is not rewritten (its ops already
    // exist, so they are skipped), so amounts and payments already entered are left exactly as they are.
    await q(`update billing_events set status = 'pending', error = null where kind in ('signup','purchase','licence') and status = 'sent'`).catch(() => null);
    const has = async (sql, id) => { try { return !!(await q(sql, [id])).rows[0]; } catch { return false; } };
    const one = async (sql, id) => { try { return (await q(sql, [id])).rows[0] || null; } catch { return null; } };
    const termLabel = (t) => t === '1y' ? '1 year' : t === '3y' ? '3 years' : t === 'lifetime' ? 'lifetime' : (t || '');
    const accts = (await q('select id from accounts order by created_at')).rows;
    let n = 0, lic = 0;
    for (const a of accts) {
      const sacco = await has('select 1 from sacco_trials where account_id = $1 union select 1 from sacco_licences where account_id = $1 limit 1', a.id);
      const tallix = await has('select 1 from school_trials where account_id = $1 union select 1 from school_licences where account_id = $1 limit 1', a.id);
      if (sacco) await bill({ product: 'sacco', kind: 'signup', accountId: a.id, ref: `sacco_signup:${a.id}` });
      if (tallix) await bill({ product: 'tallix', kind: 'signup', accountId: a.id, ref: `tallix_signup:${a.id}` });
      if (!sacco && !tallix) await bill({ product: 'genius', kind: 'signup', accountId: a.id, ref: `genius_signup:${a.id}` });
      n++;

      // the current paid licence, so an already-active client shows its plan and expiry (same ref
      // as the live hooks, so a licence already billed is not billed again)
      const sl = await one(`select id, tier, term, amount, expires_at from sacco_licences where account_id = $1 and coalesce(status,'active') = 'active' order by expires_at desc nulls last limit 1`, a.id);
      if (sl) { await bill({ product: 'sacco', kind: 'licence', accountId: a.id, plan: `${sl.tier || ''} ${termLabel(sl.term)}`.trim(), amount: Number(sl.amount) || await listPrice('sacco', sl.tier, sl.term), expires: sl.expires_at, ref: `sacco_licence:${sl.id}` }); lic++; }
      const tl = await one(`select id, plan, term, amount, expires_at from school_licences where account_id = $1 and coalesce(status,'active') = 'active' order by expires_at desc nulls last limit 1`, a.id);
      if (tl) { await bill({ product: 'tallix', kind: 'licence', accountId: a.id, plan: `${tl.plan === 'basic' ? 'Basic' : 'Pro'} ${termLabel(tl.term)}`.trim(), amount: Number(tl.amount) || await listPrice('tallix', tl.plan, tl.term), expires: tl.expires_at, ref: `tallix_licence:${tl.id}` }); lic++; }
      const gl = await one(`select id, plan, term, expires_at from licences where account_id = $1 and coalesce(status,'active') = 'active' and plan is distinct from 'trial' order by started_at desc nulls last limit 1`, a.id);
      if (gl) { await bill({ product: 'genius', kind: 'licence', accountId: a.id, plan: `${gl.plan || ''} ${termLabel(gl.term)}`.trim(), amount: await listPrice('genius', gl.plan, gl.term), expires: gl.expires_at, ref: `genius_licence:${gl.id}` }); lic++; }
    }
    return { ok: true, accounts: n, licences: lic };
  });
}
