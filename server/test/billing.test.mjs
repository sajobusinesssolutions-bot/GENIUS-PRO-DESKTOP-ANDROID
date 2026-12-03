/**
 * Subscriptions into SALJOE TECH's books (src/saljoebilling.js): a sign-up is a customer, a plan
 * bought is an invoice with its receipt, a licence the developer issues is an invoice left owing,
 * a payment the developer records settles the newest invoice — written as the same operations a
 * phone writes, into the business the developer chose. Nothing is billed twice, and nothing is
 * lost while no business is chosen or it has no copy here yet.
 *
 *   node --experimental-test-module-mocks --test test/billing.test.mjs
 */
import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { newDb } from 'pg-mem';

const mem = newDb();
mem.public.registerFunction({ name: 'hashtext', args: ['text'], returns: 'integer', implementation: (s) => s.length });
mem.public.registerFunction({ name: 'pg_advisory_xact_lock', args: ['integer'], returns: 'text', implementation: () => '', impure: true });
const { Pool } = mem.adapters.createPg();
const pool = new Pool();
const q = (text, params) => pool.query(text, params);

const DEV = '99999999-9999-4999-8999-999999999999', OWNER = '11111111-1111-4111-8111-111111111111', SCHOOL = '22222222-2222-4222-8222-222222222222';
await q('create table accounts (id uuid primary key, email text, name text, phone text, status text, created_at timestamptz default now())');
await q(`insert into accounts (id, email, name, phone) values ($1, 'dev@saljoe.tech', 'SALJOE TECH', null), ($2, 'shop@x.ug', 'Kato Stores', '0772123456'), ($3, 'head@school.ug', 'St Mary', '0701000000')`, [DEV, OWNER, SCHOOL]);
await q(`create table businesses (id text primary key, name text, account_id uuid, status text default 'active', archive_of text)`);
await q(`insert into businesses (id, name, account_id) values ('biz-saljoe', 'SALJOE TECH', $1), ('biz-shop', 'Kato Stores', $2)`, [DEV, OWNER]);
await q('create table business_snapshots (business_id text primary key, data jsonb, gz bytea)');
await q(`create table devices (id uuid primary key, account_id uuid, name text, kind text, platform text, refresh_hash text, last_seen timestamptz, session_id uuid, install_id text)`);
await q(`create table ops (seq serial primary key, business_id text, op_id text, branch_local text, device_id text, user_local text, kind text,
  client_ts timestamptz, lamport int, schema_v int, payload jsonb, unique (business_id, op_id))`);

mock.module('../src/db.js', { namedExports: { pool, q } });
mock.module('../src/admin.js', { namedExports: {
  developer: async (req, reply) => (req.headers['x-who'] === 'dev' ? { id: DEV, email: 'dev@saljoe.tech' } : (reply.code(404).send({ error: 'server' }), null)),
} });
const woken = [];
mock.module('../src/sync.js', { namedExports: { wakeWaiters: (b, seq, dev) => woken.push([b, seq, dev]) } });

const billing = await import('../src/saljoebilling.js');
const Fastify = (await import('fastify')).default;
const app = Fastify();
await app.register(billing.default);
await app.ready();
const call = async (method, url, payload, who = 'dev') => { const r = await app.inject({ method, url, payload, headers: { 'x-who': who } }); return { status: r.statusCode, body: r.json() }; };
const opsOf = async () => (await q(`select op_id, kind, payload from ops where business_id = 'biz-saljoe' order by seq`)).rows.map((r) => ({ ...r, payload: typeof r.payload === 'string' ? JSON.parse(r.payload) : r.payload }));
const event = async (ref) => (await q('select * from billing_events where ref = $1', [ref])).rows[0];
const balanced = (j) => Math.abs(j.lines.reduce((t, l) => t + (l.dr || 0) - (l.cr || 0), 0)) < 0.005;

test('only the developer sees the billing settings, and may choose only their own business', async () => {
  assert.equal((await call('GET', '/v1/admin/billing', null, 'shop')).status, 404);
  const r = await call('GET', '/v1/admin/billing');
  assert.deepEqual(r.body.businesses.map((b) => b.id), ['biz-saljoe']);
  assert.equal((await call('PUT', '/v1/admin/billing', { businessId: 'biz-shop' })).status, 400);
});

test('with no business chosen, a sign-up waits instead of being lost', async () => {
  await billing.bill({ product: 'genius', kind: 'signup', accountId: OWNER, ref: `genius_signup:${OWNER}` });
  await billing.drain();
  assert.equal((await event(`genius_signup:${OWNER}`)).status, 'pending');
  assert.equal((await opsOf()).length, 0);
});

test('a business with no copy here yet keeps it waiting, and says why', async () => {
  await call('PUT', '/v1/admin/billing', { businessId: 'biz-saljoe' });
  await billing.drain();
  const e = await event(`genius_signup:${OWNER}`);
  assert.equal(e.status, 'pending');
  assert.match(e.error, /no copy on the server yet/);
});

test('once the business has its copy, the waiting sign-up arrives as a customer with their details', async () => {
  await q(`insert into business_snapshots (business_id, data) values ('biz-saljoe', $1)`, [JSON.stringify({
    session: { warehouse: 'wh_kla' }, warehouses: [{ id: 'wh_kla', name: 'Kampala' }],
    users: [{ id: 'usr_amar', role: 'owner' }], accounts: [{ id: 'acc_cash', type: 'cash' }, { id: 'acc_momo', type: 'wallet' }, { id: 'acc_bank', type: 'bank' }],
  })]);
  await call('POST', '/v1/admin/billing/retry');
  assert.equal((await event(`genius_signup:${OWNER}`)).status, 'sent');
  const ops = await opsOf();
  const p = ops.find((o) => o.kind === 'record.upsert' && o.payload.coll === 'parties')?.payload;
  assert.ok(p, 'the subscriber arrives as a customer');
  assert.match(p.doc.name, /Kato Stores \(Genius Pro\)/);
  assert.deepEqual([p.doc.type, p.doc.phone, p.doc.email], ['customer', '0772123456', 'shop@x.ug']);
  /* A sign-up used to raise a UGX 0 invoice "to be priced". It should not: a
     free trial is not a sale, and in the books it showed as a zero invoice plus
     a zero journal entry against AR and Sales. One customer taking a SACCO
     licence came out as THREE invoices — a genius sign-up, a SACCO trial, and
     the one licence actually sold. The customer still arrives (asserted just
     above) with the plan on their card; only the invoice is gone. */
  assert.ok(!ops.some((o) => o.kind === 'sale.commit'), 'a sign-up raises no invoice');
  assert.ok(!ops.some((o) => o.kind === 'journal.post'), 'and no journal entry for nothing');
  assert.ok(woken.length >= 1 && woken.at(-1)[2] === 'saljoe-billing', 'devices waiting on the business are woken');
});

test('a plan bought by mobile money is an invoice, its journal and the receipt that settles it', async () => {
  await billing.bill({ product: 'genius', kind: 'purchase', accountId: OWNER, plan: 'Pro 1 year', amount: 600000, paid: 600000, method: 'momo', note: 'MTN 0772123456 · 555', ref: 'genius_purchase:7' });
  await billing.drain();
  const all = await opsOf();
  const pid = (await event('genius_purchase:7')).id;
  const sale = all.find((o) => o.kind === 'sale.commit' && o.payload.ref === 'genius_purchase:7')?.payload;
  assert.ok(sale, 'the purchase is an invoice');
  assert.equal(sale.no, 'SUB-' + String(pid).padStart(5, '0'));
  assert.deepEqual([sale.total, sale.due, sale.method, sale.warehouse, sale.userId], [600000, 600000, 'credit', 'wh_kla', 'usr_amar']);
  assert.match(sale.lines[0].name, /Genius Pro — Pro 1 year/);
  assert.ok(all.some((o) => o.kind === 'record.upsert' && o.payload.coll === 'products' && o.payload.doc.kind === 'service'), 'a service product is used');
  const sj = all.find((o) => o.kind === 'journal.post' && o.payload.ref === sale.no)?.payload;
  assert.ok(sj && balanced(sj) && sj.lines.some((l) => l.acc === 'n_ar' && l.dr === 600000), 'the sale journal');
  const pay = all.find((o) => o.kind === 'payment.record' && o.payload.allocations?.[0]?.docId === sale.id)?.payload;
  assert.ok(pay, 'the receipt');
  assert.deepEqual([pay.amount, pay.direction, pay.accountId, pay.allocations[0].amount], [600000, 'in', 'acc_momo', 600000]);
  const pj = all.find((o) => o.kind === 'journal.post' && o.payload.id === `jnl_bill_${pid}_p`)?.payload;
  assert.ok(pj && balanced(pj) && pj.lines.some((l) => l.acc === 'acc_momo' && l.dr === 600000), 'the receipt journal');
});

test('the same purchase is never billed twice', async () => {
  const before = (await opsOf()).length;
  await billing.bill({ product: 'genius', kind: 'purchase', accountId: OWNER, plan: 'Pro 1 year', amount: 600000, paid: 600000, method: 'momo', ref: 'genius_purchase:7' });
  await billing.drain();
  assert.equal((await opsOf()).length, before);
  assert.equal((await q(`select count(*)::int as n from billing_events where ref = 'genius_purchase:7'`)).rows[0].n, 1);
});

test('a licence the developer issues is an invoice left owing; a payment recorded later settles it', async () => {
  await billing.bill({ product: 'tallix', kind: 'licence', accountId: SCHOOL, plan: 'Pro 1 year', amount: 450000, ref: 'tallix_licence:3' });
  await billing.drain();
  let ops = await opsOf();
  const sale = ops.filter((o) => o.kind === 'sale.commit').at(-1).payload;
  assert.deepEqual([sale.total, sale.due], [450000, 450000]);
  assert.match(sale.lines[0].name, /Tallix — Pro 1 year/);
  assert.ok(ops.some((o) => o.kind === 'record.upsert' && o.payload.coll === 'parties' && /St Mary \(Tallix\)/.test(o.payload.doc.name)), 'the school becomes a customer with its first bill');
  assert.ok(!ops.slice(-3).some((o) => o.kind === 'payment.record'), 'nothing received yet');

  await billing.bill({ product: 'tallix', kind: 'payment', accountId: SCHOOL, paid: 200000, method: 'bank', note: 'Stanbic deposit', ref: 'licence_payment:9' });
  await billing.drain();
  ops = await opsOf();
  const pay = ops.filter((o) => o.kind === 'payment.record').at(-1).payload;
  assert.deepEqual([pay.amount, pay.accountId, pay.allocations[0].docId], [200000, 'acc_bank', sale.id]);
  const parties = ops.filter((o) => o.kind === 'record.upsert' && o.payload.coll === 'parties' && /St Mary/.test(o.payload.doc.name));
  assert.equal(parties.length, 1, 'the customer is written once');
});

test('the console lists what was sent', async () => {
  const r = await call('GET', '/v1/admin/billing');
  assert.equal(r.body.config.business_id, 'biz-saljoe');
  assert.ok(r.body.events.length >= 4);
  assert.ok(r.body.events.every((e) => e.status === 'sent'));
});

test('a licence carries its expiry, and the customer card shows the plan and when it runs out', async () => {
  const ACC = '55555555-5555-4555-8555-555555555555';
  await q(`insert into accounts (id, email, name, phone) values ($1, 'mgr@victoria-sacco.ug', 'Victoria SACCO', '0781234567')`, [ACC]);
  const until = new Date(Date.now() + 365 * 864e5);
  await billing.bill({ product: 'sacco', kind: 'licence', accountId: ACC, plan: 'Professional 1 year', amount: 900000, expires: until, ref: 'sacco_licence:777' });
  await billing.drain();
  const e = await event('sacco_licence:777');
  assert.equal(e.status, 'sent');
  assert.ok(e.expires_at && Math.abs(new Date(e.expires_at) - until) < 2000, 'the event keeps the expiry date');
  const ops = await opsOf();
  const card = ops.filter((o) => o.kind === 'record.upsert' && o.payload.coll === 'parties' && /Victoria SACCO/.test(o.payload.doc.name)).at(-1).payload.doc;
  assert.match(card.note, /SACCO Manager · Professional 1 year · expires/);
  assert.match(card.address, /SACCO Manager · Professional 1 year · expires/);
  assert.equal(card.subscriptionExpires, until.toISOString().slice(0, 10));
  const r = await call('GET', '/v1/admin/billing');
  assert.ok(r.body.events.some((x) => x.plan === 'Professional 1 year' && x.expires_at), 'the console lists the licence with its plan and expiry');
});

test('the billing device is registered so ops pass the devices foreign key', async () => {
  const dev = (await q(`select id, account_id, kind, name from devices where name = 'SALJOE billing'`)).rows;
  assert.equal(dev.length, 1, 'exactly one billing device, created once');
  assert.equal(dev[0].kind, 'server');
  // every billing op points at that device id
  const ops = (await q(`select distinct device_id from ops where business_id = 'biz-saljoe'`)).rows;
  assert.ok(ops.every((o) => o.device_id === dev[0].id), 'every billing op uses the registered device');
});

test('a licence with no fee set yet still becomes an invoice, so it can be priced later', async () => {
  const ACC = '66666666-6666-4666-8666-666666666666';
  await q(`insert into accounts (id, email, name) values ($1, 'head@green-sacco.ug', 'Green SACCO')`, [ACC]);
  await billing.bill({ product: 'sacco', kind: 'licence', accountId: ACC, plan: 'Professional 1 year', amount: 0, ref: 'sacco_licence:900' });
  await billing.drain();
  assert.equal((await event('sacco_licence:900')).status, 'sent');
  const ops = (await q(`select op_id, kind, payload from ops where business_id = 'biz-saljoe' order by seq`)).rows.map((r) => ({ kind: r.kind, payload: typeof r.payload === 'string' ? JSON.parse(r.payload) : r.payload }));
  const sale = ops.filter((o) => o.kind === 'sale.commit' && o.payload.ref === 'sacco_licence:900').at(-1);
  assert.ok(sale, 'an invoice (sale.commit) was created even though the fee is 0');
  assert.equal(sale.payload.total, 0);
  assert.equal(sale.payload.due, 0);
});

test('the invoice line shows the licence expiry, so the service reads "… (until date)"', async () => {
  const ACC = '77777777-7777-4777-8777-777777777777';
  await q(`insert into accounts (id, email, name) values ($1, 'mgr@lake-sacco.ug', 'Lake SACCO')`, [ACC]);
  const until = new Date(Date.now() + 200 * 864e5);
  await billing.bill({ product: 'sacco', kind: 'licence', accountId: ACC, plan: 'Professional 1 year', amount: 500000, expires: until, ref: 'sacco_licence:950' });
  await billing.drain();
  const sale = (await q(`select op_id, kind, payload from ops where business_id = 'biz-saljoe' order by seq`)).rows
    .map((r) => ({ kind: r.kind, payload: typeof r.payload === 'string' ? JSON.parse(r.payload) : r.payload }))
    .find((o) => o.kind === 'sale.commit' && o.payload.ref === 'sacco_licence:950')?.payload;
  assert.ok(sale, 'the invoice exists');
  assert.match(sale.lines[0].name, /until \d{4}-\d{2}-\d{2}/, 'the line name carries the expiry');
  assert.equal(sale.lines[0].expiresAt && sale.lines[0].expiresAt.slice(0, 10), until.toISOString().slice(0, 10));
});

test('move-plan: dry run reports, apply re-points the invoice to its per-plan item keeping the amount', async () => {
  // a book with one invoice under the old shared item, 500k with 200k paid
  const sale = { id: 'sal_bill_500', no: 'SUB-00500', status: 'complete', partyId: 'cus_x', total: 500000, paid: 200000, due: 300000,
    lines: [{ productId: 'prd_saljoe_genius', name: 'Genius Pro subscription', qty: 1, price: 500000 }] };
  await q(`update business_snapshots set data = $2 where business_id = 'biz-saljoe'`, ['biz-saljoe', JSON.stringify({
    session: { warehouse: 'wh_kla' }, warehouses: [{ id: 'wh_kla', name: 'Kampala' }], users: [{ id: 'usr_amar', role: 'owner' }],
    accounts: [{ id: 'acc_cash', type: 'cash' }], parties: [{ id: 'cus_x', name: 'X (Genius Pro)' }],
    products: [{ id: 'prd_saljoe_genius', name: 'Genius Pro subscription' }], sales: [sale],
  })]);
  await q(`insert into billing_events (product, kind, account_id, name, plan, amount, ref, status, business_id, sale_id, sale_no)
           values ('genius','licence','acc-500','X','pro yearly',500000,'genius_licence:500','sent','biz-saljoe','sal_bill_500','SUB-00500')`);

  const dry = await call('GET', '/v1/admin/billing/move-plan');
  assert.equal(dry.status, 200);
  assert.equal(dry.body.dryRun, true);
  const row = dry.body.invoices.find((r) => r.invoice === 'SUB-00500');
  assert.ok(row && row.status === 'move', 'the invoice is reported as a move');
  assert.match(row.target, /Genius Pro — pro yearly/);
  assert.equal(row.amount, 500000);

  const did = await call('POST', '/v1/admin/billing/move-plan', { apply: true });
  assert.equal(did.body.applied, true);
  assert.ok(did.body.moved >= 1);
  // the re-stated sale keeps its amount but now points at the per-plan item
  const ops = (await q(`select kind, payload from ops where business_id = 'biz-saljoe' order by seq desc`)).rows
    .map((r) => ({ kind: r.kind, payload: typeof r.payload === 'string' ? JSON.parse(r.payload) : r.payload }));
  const restated = ops.find((o) => o.kind === 'sale.commit' && o.payload.no === 'SUB-00500');
  assert.ok(restated, 'a sale.commit re-states the invoice');
  assert.equal(restated.payload.id, 'sal_bill_500');
  assert.equal(restated.payload.total, 500000);
  assert.equal(restated.payload.paid, 200000);
  assert.equal(restated.payload.lines[0].productId, 'prd_saljoe_genius_pro_yearly');
  assert.match(restated.payload.lines[0].name, /Genius Pro — pro yearly/);
});
