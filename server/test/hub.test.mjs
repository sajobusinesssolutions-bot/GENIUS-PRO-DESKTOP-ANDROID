/**
 * SALJOE Hub (src/hub.js, src/senders.js).
 *
 * The API surface, and — the part worth having — the rules we would have to
 * defend: marketing without consent is refused, quiet hours are refused, STOP
 * takes effect at once, the weekly cap holds, and a referral is rewarded once.
 * Those are checked against the SENDER, not the dashboard, because the sender
 * is the only door out.
 *
 *   node --experimental-test-module-mocks --test test/hub.test.mjs
 */
import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { newDb } from 'pg-mem';

const mem = newDb();
const { Pool } = mem.adapters.createPg();
const pool = new Pool();
const q = (text, params) => pool.query(text, params);

/* pg-mem does not implement these, and nothing under test depends on what they
   return — only that a statement using them runs. */
mem.public.registerFunction({ name: 'string_agg', args: [], returns: 'text', implementation: () => '' });

const DEV = 'dev@saljoe.tech';
mock.module('../src/db.js', { namedExports: { pool, q } });
mock.module('../src/admin.js', { namedExports: {
  developer: async (req, reply) => (req.headers['x-who'] === 'dev' ? { id: '1', email: DEV } : (reply.code(404).send({ error: 'server' }), null)),
} });
/* no real SMTP in a test — but the emailed code is captured, because the whole
   point of the second step is that it goes somewhere only the developer reads */
let emailedCode = null;
mock.module('../src/mail.js', { namedExports: {
  mailConfigured: () => true,
  sendSummary: async () => true,
  sendCode: async (email, code) => { emailedCode = code; return true; },
} });

process.env.HUB_KEY_GENIUS_POS = 'test-key-genius-pos';
process.env.HUB_KEY_SACCO = 'test-key-sacco-0000';
process.env.HUB_DRY_RUN = '1';
process.env.HUB_WEEKLY_CAP = '2';

const hubMod = await import('../src/hub.js');
const senders = await import('../src/senders.js');

const Fastify = (await import('fastify')).default;
const app = Fastify();
await app.register(hubMod.default);
await app.ready();

const call = async (method, url, payload, headers = {}) => {
  const r = await app.inject({ method, url, payload, headers });
  let body = null;
  try { body = r.json(); } catch { body = r.body; }
  return { status: r.statusCode, body };
};
const KEY = { 'x-api-key': 'test-key-genius-pos' };
/* the password step alone */
const passwordOnly = { 'x-who': 'dev' };
/* the password step AND the emailed code — what the data screens require */
let asDev = { 'x-who': 'dev' };

/** Pass both steps, the way the dashboard does. */
async function signIn() {
  await call('POST', '/v1/admin/hub/step2/request', {}, passwordOnly);
  const v = await call('POST', '/v1/admin/hub/step2/verify', { code: emailedCode }, passwordOnly);
  assert.ok(v.body.session, 'the second step hands back a session');
  asDev = { 'x-who': 'dev', 'x-hub-session': v.body.session };
}

/* ── The dashboard's second step ─────────────────────────────────────────── */

test('the password alone does not open the customer list', async () => {
  const r = await call('GET', '/v1/admin/hub/customers', null, passwordOnly);
  assert.equal(r.status, 401);
  assert.equal(r.body.error, 'needSecondStep',
    'a stolen password must not be enough to read every customer\'s phone number');
});

test('the code goes to the developer\'s own address, not to the caller', async () => {
  emailedCode = null;
  const r = await call('POST', '/v1/admin/hub/step2/request', {}, passwordOnly);
  assert.equal(r.status, 200);
  assert.equal(r.body.sent_to, DEV);
  assert.ok(emailedCode, 'a code was emailed');
  assert.match(emailedCode, /^\d{6}$/);
  assert.ok(!JSON.stringify(r.body).includes(emailedCode),
    'the response must not carry the code, or the second step proves nothing');
});

test('a wrong code is refused, and spends the real one with it', async () => {
  const bad = await call('POST', '/v1/admin/hub/step2/verify', { code: '000000' }, passwordOnly);
  assert.equal(bad.status, 401);
  const reuse = await call('POST', '/v1/admin/hub/step2/verify', { code: emailedCode }, passwordOnly);
  assert.equal(reuse.status, 401, 'a code must not survive a wrong guess at it');
});

test('the right code opens the dashboard', async () => {
  await signIn();
  const r = await call('GET', '/v1/admin/hub/customers', null, asDev);
  assert.equal(r.status, 200);
});

test('a made-up session is no session', async () => {
  const r = await call('GET', '/v1/admin/hub/customers', null, { 'x-who': 'dev', 'x-hub-session': 'f'.repeat(64) });
  assert.equal(r.status, 401);
});

test('signing out ends it', async () => {
  const was = asDev;
  await call('POST', '/v1/admin/hub/signout', {}, was);
  assert.equal((await call('GET', '/v1/admin/hub/customers', null, was)).status, 401);
  await signIn();
});

test('the dashboard page itself is served', async () => {
  const r = await app.inject({ method: 'GET', url: '/v1/admin/hub' });
  assert.equal(r.statusCode, 200);
  assert.match(r.headers['content-type'], /text\/html/);
  assert.match(r.body, /SALJOE Hub/);
  assert.ok(!r.body.includes('x-api-key'), 'the page must not carry a product key');
});

/* ── Phone numbers ───────────────────────────────────────────────────────── */

test('the four ways a Ugandan number gets typed become one number', () => {
  const want = '+256772123456';
  for (const typed of ['0772123456', '772123456', '+256772123456', '256772123456', '0772 123 456', '(0772)-123-456']) {
    assert.equal(hubMod.e164(typed), want, `${typed} should normalise to ${want}`);
  }
  assert.equal(hubMod.e164(''), null);
  assert.equal(hubMod.e164('123'), null, 'too short to be a number');
});

/* ── Registration ────────────────────────────────────────────────────────── */

test('an app with no API key gets nowhere', async () => {
  const r = await call('POST', '/v1/register', { install_id: 'x', business_name: 'X', phone: '0772000000' });
  assert.equal(r.status, 401);
});

test('a bad phone number is refused in words a shopkeeper can act on', async () => {
  const r = await call('POST', '/v1/register', { install_id: 'i1', business_name: 'Mukisa Shop', phone: '12' }, KEY);
  assert.equal(r.status, 400);
  assert.match(r.body.message, /07/, 'the message should show the shape we want');
});

let token = null, businessId = null, contactId = null;

test('a first-run registration creates the business, the contact and the install', async () => {
  const r = await call('POST', '/v1/register', {
    install_id: 'install-1', business_name: 'Mukisa Hardware', business_type: 'hardware',
    district: 'Wakiso', contact_name: 'Joan', role: 'owner', phone: '0772123456',
    email: 'joan@example.com', marketing_consent: true, platform: 'win32', app_version: '1.14.41',
  }, KEY);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.ok(r.body.token, 'an install gets a token');
  token = r.body.token; businessId = r.body.business_id; contactId = r.body.contact_id;

  const b = (await q('select * from hub_businesses')).rows;
  assert.equal(b.length, 1);
  assert.equal(b[0].type, 'hardware');
  const c = (await q('select * from hub_contacts')).rows;
  assert.equal(c[0].phone, '+256772123456');
  assert.equal(c[0].whatsapp, '+256772123456', 'WhatsApp is the same number unless told otherwise');
});

test('the same queued registration arriving twice does not make a second business', async () => {
  const again = await call('POST', '/v1/register', {
    install_id: 'install-1', business_name: 'Mukisa Hardware', phone: '0772123456',
  }, KEY);
  assert.equal(again.status, 200);
  assert.equal((await q('select count(*)::int n from hub_businesses')).rows[0].n, 1,
    'an app that retries an offline registration must not duplicate the shop');
  assert.equal(again.body.token, null, 'and must not be handed a new token');
  assert.equal(again.body.token_kept, true, 'it is told the one it holds is still good');
});

test('a retry does not break the token the app is already using', async () => {
  /* /v1/messages rather than the referral code, which would mint one and spoil
     the next test's point */
  const r = await call('GET', '/v1/messages', null, { authorization: `Bearer ${token}` });
  assert.notEqual(r.status, 401,
    'a queued registration arriving twice must not quietly lock the app out');
});

test('a repeated registration does not quietly withdraw a consent already given', async () => {
  const c = (await q("select id from hub_contacts where phone = '+256772123456'")).rows[0];
  assert.equal(await senders.hasConsent(c.id, 'sms'), true,
    'a retry whose body says nothing about consent is saying nothing, not "no"');
});

test('an app that lost its token can ask for another', async () => {
  const r = await call('POST', '/v1/register', {
    install_id: 'install-1', business_name: 'Mukisa Hardware', phone: '0772123456', reissue_token: true,
  }, KEY);
  assert.ok(r.body.token, 'a fresh token on request');
  assert.notEqual(r.body.token, token);
  token = r.body.token;
});

test('an unticked consent box is recorded as not given, not as silence', async () => {
  await call('POST', '/v1/register', {
    install_id: 'install-2', business_name: 'Quiet Shop', phone: '0700111222', marketing_consent: false,
  }, KEY);
  const c = (await q("select id from hub_contacts where phone = '+256700111222'")).rows[0];
  const rows = (await q('select * from hub_consents where contact_id = $1', [c.id])).rows;
  assert.ok(rows.length >= 1, 'the answer is recorded either way');
  assert.ok(rows.every((x) => x.granted === false));
  assert.ok(rows.every((x) => x.wording_version), 'with the wording they saw');
  assert.equal(await senders.hasConsent(c.id, 'sms'), false);
});

test('the plan an app claims for itself is ignored', async () => {
  await call('POST', '/v1/register', {
    install_id: 'install-liar', business_name: 'Chancer Ltd', phone: '0788999888', plan: 'lifetime', licence_status: 'ok',
  }, KEY);
  const i = (await q("select * from hub_installs where install_id = 'install-liar'")).rows[0];
  assert.equal(i.plan, null, 'plan is the licence server\'s word, never the client\'s');
  assert.equal(i.licence_status, null);
});

/* ── The check-in write-through ──────────────────────────────────────────── */

test('the licence check-in is what sets plan and licence status', async () => {
  await hubMod.noteCheckin({ product: 'genius_pos', installId: 'install-1', platform: 'win32', version: '1.14.41', plan: 'standard', licenceStatus: 'ok' });
  const i = (await q("select * from hub_installs where install_id = 'install-1'")).rows[0];
  assert.equal(i.plan, 'standard');
  assert.equal(i.licence_status, 'ok');
  assert.ok(i.business_id, 'and it does not forget which business the install belongs to');
});

/* A Genius POS till on Windows: its licence is checked against a separate
   server, so nothing about it ever reaches the hub through appguard.js. */
let posToken = null;

test('a product with its own licence server reports through /v1/checkin', async () => {
  const reg = await call('POST', '/v1/register', {
    install_id: 'install-pos', business_name: 'Till Only Shop', business_type: 'shop', phone: '0772555444',
  }, KEY);
  posToken = reg.body.token;

  const r = await call('POST', '/v1/checkin',
    { app_version: '1.14.42', platform: 'win32', plan: 'standard', licence_status: 'trial' },
    { authorization: `Bearer ${posToken}` });
  assert.equal(r.status, 200);
  const i = (await q("select * from hub_installs where install_id = 'install-pos'")).rows[0];
  assert.equal(i.app_version, '1.14.42');
  assert.equal(i.plan, 'standard');
  assert.equal(i.facts_from, 'app', 'recorded as the copy\'s own account of itself');
});

test('and once the licence server speaks, the app cannot talk over it', async () => {
  await hubMod.noteCheckin({ product: 'genius_pos', installId: 'install-pos', version: '1.14.42', plan: 'pro', licenceStatus: 'active' });
  let i = (await q("select * from hub_installs where install_id = 'install-pos'")).rows[0];
  assert.equal(i.plan, 'pro');
  assert.equal(i.facts_from, 'licence');

  /* the copy now claims something better for itself */
  await call('POST', '/v1/checkin', { plan: 'lifetime', licence_status: 'active', app_version: '1.14.43' },
    { authorization: `Bearer ${posToken}` });
  i = (await q("select * from hub_installs where install_id = 'install-pos'")).rows[0];
  assert.equal(i.plan, 'pro', 'an app must not talk over a figure we checked');
  assert.equal(i.facts_from, 'licence');
  assert.equal(i.app_version, '1.14.43', 'but the version it reports is still worth having');
});

test('a check-in without a token gets nowhere', async () => {
  assert.equal((await call('POST', '/v1/checkin', { app_version: '1.0.0' })).status, 401);
});

/* ── Referral codes: minted on invite, never at registration ────────────── */

test('registering does not mint a referral code', async () => {
  assert.equal((await q('select count(*)::int n from hub_referral_codes')).rows[0].n, 0,
    'a code nobody asked for is a row that only gets in the way');
});

let code = null;

test('opening "Invite a business" is what mints it, and it is the same code next time', async () => {
  const r = await call('GET', '/v1/referral/code', null, { authorization: `Bearer ${token}` });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  code = r.body.code;
  assert.match(code, /^[ACDEFGHJKLMNPQRTUVWXY349]{6}$/, 'readable out loud: no O/0 or I/1/l');
  assert.ok(r.body.reward, 'the customer is told what they get');
  const again = await call('GET', '/v1/referral/code', null, { authorization: `Bearer ${token}` });
  assert.equal(again.body.code, code, 'asking twice must not mint a second code');
  assert.equal((await q('select count(*)::int n from hub_referral_codes')).rows[0].n, 1);
});

test('a token that is not ours reads nobody\'s code', async () => {
  const r = await call('GET', '/v1/referral/code', null, { authorization: 'Bearer not-a-token' });
  assert.equal(r.status, 401);
});

test('a new business that types the code is credited to its owner, once', async () => {
  const r = await call('POST', '/v1/register', {
    install_id: 'install-3', business_name: 'Referred Pharmacy', business_type: 'pharmacy',
    phone: '0755444333', referral_code: code.toLowerCase(), marketing_consent: true,
  }, KEY);
  assert.equal(r.body.referral, 'accepted', 'typed in lower case, and still accepted');
  const refs = (await q('select * from hub_referrals')).rows;
  assert.equal(refs.length, 1);
  assert.equal(String(refs[0].referrer_business_id), String(businessId));
  assert.equal(refs[0].status, 'signed_up');
});

test('the same shop cannot be referred a second time', async () => {
  /* a second install at the referred business, typing the code again */
  const r = await call('POST', '/v1/register', {
    install_id: 'install-3', business_name: 'Referred Pharmacy', phone: '0755444333', referral_code: code,
  }, KEY);
  assert.equal(r.body.referral, 'already referred');
  assert.equal((await q('select count(*)::int n from hub_referrals')).rows[0].n, 1);
});

test('your own code does not refer you', async () => {
  const r = await call('POST', '/v1/register', {
    install_id: 'install-1', business_name: 'Mukisa Hardware', phone: '0772123456', referral_code: code,
  }, KEY);
  assert.match(String(r.body.referral), /your own/);
});

test('a referral is rewarded only once it has paid, and then only once', async () => {
  const id = (await q('select id from hub_referrals limit 1')).rows[0].id;

  const early = await call('POST', `/v1/admin/hub/referrals/${id}/reward`, { reward: '1 month' }, asDev);
  assert.equal(early.status, 409, 'nothing is owed on a signup that never paid');

  await q("update hub_referrals set status = 'paid' where id = $1", [id]);
  const paid = await call('POST', `/v1/admin/hub/referrals/${id}/reward`, { reward: '1 month' }, asDev);
  assert.equal(paid.status, 200);

  const twice = await call('POST', `/v1/admin/hub/referrals/${id}/reward`, { reward: '1 month' }, asDev);
  assert.equal(twice.status, 409, 'a reward must not be claimable twice');
});

test('the referral admin screens are not open to the public', async () => {
  assert.equal((await call('GET', '/v1/admin/hub/referrals')).status, 404);
  assert.equal((await call('GET', '/v1/admin/hub/customers')).status, 404);
  assert.equal((await call('POST', '/v1/admin/hub/messages', { title: 'x' })).status, 404);
});

/* ── Consent and opt-out ────────────────────────────────────────────────── */

test('a customer can turn one channel off and leave the others alone', async () => {
  assert.equal(await senders.hasConsent(contactId, 'sms'), true);
  const r = await call('POST', '/v1/consent', { channel: 'sms', granted: false }, { authorization: `Bearer ${token}` });
  assert.equal(r.status, 200);
  assert.equal(await senders.hasConsent(contactId, 'sms'), false);
  assert.equal(await senders.hasConsent(contactId, 'whatsapp'), true, 'the others are untouched');
});

test('and turn it back on', async () => {
  await call('POST', '/v1/consent', { channel: 'sms', granted: true }, { authorization: `Bearer ${token}` });
  assert.equal(await senders.hasConsent(contactId, 'sms'), true);
  const hist = (await q('select * from hub_consents where contact_id = $1 and channel = $2 order by id', [contactId, 'sms'])).rows;
  assert.ok(hist.length >= 3, 'the history is kept, not overwritten — that is what we would have to show');
});

test('opting out with no channel named turns everything off', async () => {
  await call('POST', '/v1/optout', {}, { authorization: `Bearer ${token}` });
  for (const ch of ['sms', 'whatsapp', 'email', 'in_app']) {
    assert.equal(await senders.hasConsent(contactId, ch), false, `${ch} should be off`);
  }
  /* back on for the sending tests below */
  for (const ch of ['sms', 'email']) {
    await call('POST', '/v1/consent', { channel: ch, granted: true }, { authorization: `Bearer ${token}` });
  }
});

test('STOP from the gateway takes effect at once, on every row for that phone', async () => {
  const before = await senders.hasConsent(contactId, 'sms');
  assert.equal(before, true);
  const r = await call('POST', '/v1/sms/inbound', { from: '0772123456', text: 'STOP' });
  assert.equal(r.status, 200);
  assert.equal(r.body.acted, true);
  assert.equal(await senders.hasConsent(contactId, 'sms'), false);
  assert.equal(await senders.hasConsent(contactId, 'whatsapp'), false, 'a person who types STOP means their phone');
});

test('ordinary inbound text is not treated as an opt-out', async () => {
  await call('POST', '/v1/consent', { channel: 'sms', granted: true }, { authorization: `Bearer ${token}` });
  const r = await call('POST', '/v1/sms/inbound', { from: '0772123456', text: 'how much is the hardware module' });
  assert.equal(r.body.acted, false);
  assert.equal(await senders.hasConsent(contactId, 'sms'), true);
});

/* ── The sender: the rules, at the only door out ────────────────────────── */

/* a weekday mid-morning and a late evening, in EAT (UTC+3) */
const DAYTIME = new Date('2026-12-02T09:00:00Z');   // noon EAT
const NIGHT = new Date('2026-12-02T18:30:00Z');     // 9:30pm EAT

test('quiet hours are 8pm to 8am East Africa Time', () => {
  assert.equal(senders.inQuietHours(DAYTIME), false);
  assert.equal(senders.inQuietHours(NIGHT), true);
  assert.equal(senders.inQuietHours(new Date('2026-12-02T04:00:00Z')), true, '7am EAT is still quiet');
  assert.equal(senders.inQuietHours(new Date('2026-12-02T05:00:00Z')), false, '8am EAT is not');
  assert.equal(senders.inQuietHours(new Date('2026-12-02T16:59:00Z')), false, '7:59pm EAT is fine');
  assert.equal(senders.inQuietHours(new Date('2026-12-02T17:00:00Z')), true, '8pm EAT is not');
});

test('marketing to somebody who never agreed is refused', async () => {
  const c = (await q("select id from hub_contacts where phone = '+256700111222'")).rows[0];
  const r = await senders.send({ channel: 'sms', kind: 'marketing', to: '+256700111222', body: 'Offer', contactId: c.id, at: DAYTIME });
  assert.equal(r.sent, false);
  assert.match(r.detail, /no current consent/);
});

test('marketing with no contact at all is refused, because consent cannot be checked', async () => {
  const r = await senders.send({ channel: 'sms', kind: 'marketing', to: '+256772123456', body: 'Offer', at: DAYTIME });
  assert.equal(r.sent, false);
  assert.match(r.detail, /needs a contact/);
});

test('marketing at night is refused even to somebody who did agree', async () => {
  const r = await senders.send({ channel: 'sms', kind: 'marketing', to: '+256772123456', body: 'Offer', contactId, at: NIGHT });
  assert.equal(r.sent, false);
  assert.match(r.detail, /[Qq]uiet hours/);
});

test('a service message is not consent-gated and is not held back at night', async () => {
  const c = (await q("select id from hub_contacts where phone = '+256700111222'")).rows[0];
  const r = await senders.send({ channel: 'sms', kind: 'service', to: '+256700111222', body: 'Your licence expires on Friday.', contactId: c.id, at: NIGHT });
  assert.equal(r.sent, true, 'a customer is owed news of their own licence whatever they think of our offers');
});

test('every marketing SMS carries the opt-out line, whether the writer remembered it or not', async () => {
  await senders.send({ channel: 'sms', kind: 'marketing', to: '+256772123456', body: 'Half price this week', contactId, at: DAYTIME });
  const row = (await q("select * from hub_message_log where kind = 'marketing' and channel = 'sms' order by id desc limit 1")).rows[0];
  assert.match(row.body, /Reply STOP to opt out/);
});

test('the weekly cap holds, and the message that is refused says why', async () => {
  /* one has already gone this week, from the test above; the cap is 2 */
  const second = await senders.send({ channel: 'sms', kind: 'marketing', to: '+256772123456', body: 'Another', contactId, at: DAYTIME });
  assert.equal(second.sent, true);
  const third = await senders.send({ channel: 'sms', kind: 'marketing', to: '+256772123456', body: 'And another', contactId, at: DAYTIME });
  assert.equal(third.sent, false);
  assert.match(third.detail, /this week/);
});

test('nothing actually leaves the server while dry run is on', async () => {
  const rows = (await q("select distinct status from hub_message_log where kind = 'marketing'")).rows.map((r) => r.status);
  assert.ok(!rows.includes('sent'), 'a dry run must not report real sends');
  assert.ok(rows.includes('dry_run') || rows.includes('refused'));
  assert.equal(senders.dryRun(), true);
});

test('dry run is the default, so a server nobody configured cannot message customers', () => {
  const was = process.env.HUB_DRY_RUN;
  delete process.env.HUB_DRY_RUN;
  assert.equal(senders.dryRun(), true, 'silence must mean "do not send"');
  process.env.HUB_DRY_RUN = was;
});

test('every attempt is logged, refusals included', async () => {
  const n = (await q('select count(*)::int n from hub_message_log')).rows[0].n;
  assert.ok(n > 5, 'a refusal is an outcome worth keeping, not an error worth losing');
});

test('a WhatsApp message with no approved template is refused', async () => {
  process.env.HUB_DRY_RUN = '0';
  process.env.WHATSAPP_PHONE_ID = '1'; process.env.WHATSAPP_TOKEN = 'x';
  const r = await senders.send({ channel: 'whatsapp', kind: 'service', to: '+256772123456', body: 'hello' });
  assert.equal(r.sent, false);
  assert.match(r.detail, /template/);
  process.env.HUB_DRY_RUN = '1';
  delete process.env.WHATSAPP_PHONE_ID; delete process.env.WHATSAPP_TOKEN;
});

/* ── Leads, in-app messages, privacy ────────────────────────────────────── */

test('a website form is kept even though it also opens WhatsApp', async () => {
  const r = await call('POST', '/v1/leads', {
    name: 'Peter', phone: '0701234567', organisation: 'St Mary\'s', type: 'school',
    interests: ['Tallix', 'training'], message: 'Need a demo', consent: true,
  });
  assert.equal(r.status, 200);
  const l = (await q('select * from hub_leads')).rows[0];
  assert.equal(l.phone, '+256701234567');
  assert.equal(l.consent, true);
  assert.ok(l.wording_version);
});

test('a lead with no usable phone number is refused', async () => {
  assert.equal((await call('POST', '/v1/leads', { name: 'X', phone: 'nope' })).status, 400);
});

/* ── the website is allowed to post, and only to its two forms ───────────── */

test('the enquiry form on saljoe.tech may post from a browser', async () => {
  const r = await app.inject({
    method: 'POST', url: '/v1/leads',
    headers: { origin: 'https://saljoe.tech' },
    payload: { name: 'Web Visitor', phone: '0772456789', consent: true },
  });
  assert.equal(r.statusCode, 200);
  assert.equal(r.headers['access-control-allow-origin'], 'https://saljoe.tech');
  assert.match(String(r.headers.vary || ''), /Origin/);
});

test('the preflight is answered, or the browser never sends the post', async () => {
  const r = await app.inject({
    method: 'OPTIONS', url: '/v1/privacy/request',
    headers: { origin: 'https://saljoe.tech', 'access-control-request-method': 'POST' },
  });
  assert.equal(r.statusCode, 204);
  assert.equal(r.headers['access-control-allow-origin'], 'https://saljoe.tech');
  assert.match(String(r.headers['access-control-allow-methods'] || ''), /POST/);
});

test('somebody else\'s website gets no such permission', async () => {
  const r = await app.inject({
    method: 'POST', url: '/v1/leads',
    headers: { origin: 'https://not-us.example' },
    payload: { name: 'X', phone: '0772456789' },
  });
  /* the request is still handled — a browser is what refuses it, on the strength
     of the header we deliberately did NOT send */
  assert.equal(r.headers['access-control-allow-origin'], undefined);
});

test('and the rest of the server stays closed to every browser', async () => {
  for (const url of ['/v1/register', '/v1/checkin', '/v1/admin/hub/customers']) {
    const r = await app.inject({ method: 'POST', url, headers: { origin: 'https://saljoe.tech' }, payload: {} });
    assert.equal(r.headers['access-control-allow-origin'], undefined,
      url + ' must not be reachable from a web page: a wildcard here would open the licence and sync routes too');
  }
});

test('an in-app message reaches only the products and segment it was aimed at', async () => {
  await call('POST', '/v1/admin/hub/messages', {
    title: 'Hardware module', body: 'Now in Genius POS', products: ['genius_pos'],
  }, asDev);
  await call('POST', '/v1/admin/hub/messages', {
    title: 'For schools only', body: 'Tallix news', products: ['tallix'],
  }, asDev);
  const r = await call('GET', '/v1/messages', null, { authorization: `Bearer ${token}` });
  assert.equal(r.status, 200);
  const titles = r.body.messages.map((m) => m.title);
  assert.ok(titles.includes('Hardware module'));
  assert.ok(!titles.includes('For schools only'), 'a till must not be shown a school\'s notice');
});

test('a privacy request is recorded with a reference the customer can quote', async () => {
  const r = await call('POST', '/v1/privacy/request', { kind: 'deletion', email: 'joan@example.com', note: 'Please delete my data' });
  assert.equal(r.status, 200);
  assert.ok(r.body.reference);
  const rows = (await q('select * from hub_privacy_requests')).rows;
  assert.equal(rows[0].kind, 'deletion');
  assert.equal(rows[0].status, 'open', 'a form must not be able to delete a business unseen');
});

test('a privacy request with no way to reply is refused', async () => {
  assert.equal((await call('POST', '/v1/privacy/request', { kind: 'access' })).status, 400);
  assert.equal((await call('POST', '/v1/privacy/request', { email: 'a@b.c' })).status, 400);
});

test('looking at the customer list is logged, because we must be able to show who did', async () => {
  await call('GET', '/v1/admin/hub/customers', null, asDev);
  const rows = (await q("select * from hub_admin_log where action = 'customers:list'")).rows;
  assert.ok(rows.length >= 1);
  assert.equal(rows[0].who, DEV);
});

/* ── every dashboard screen, actually fetched ───────────────────────────────
   Each of these was written before anything called it, and three of them were
   broken: the queries used Postgres-only constructs. A screen nobody has
   fetched in a test is a screen that works by assumption. */

test('the customer page opens, with the consent history in full', async () => {
  const r = await call('GET', '/v1/admin/hub/customers/' + businessId, null, asDev);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.business.name, 'Mukisa Hardware');
  assert.ok(r.body.contacts.length >= 1);
  assert.ok(r.body.installs.length >= 1);
  assert.ok(r.body.consents.length >= 3, 'the history, not just where it stands');
  assert.ok(r.body.referralCode, 'and the code, since this one invited somebody');
  assert.ok(r.body.referred.length >= 1);
});

test('a business that does not exist says so rather than half-loading', async () => {
  assert.equal((await call('GET', '/v1/admin/hub/customers/999999', null, asDev)).status, 404);
});

test('the customer list carries products, phone and code', async () => {
  const r = await call('GET', '/v1/admin/hub/customers', null, asDev);
  assert.equal(r.status, 200);
  const mine = r.body.rows.find((x) => x.name === 'Mukisa Hardware');
  assert.ok(mine, 'the business is listed');
  assert.match(String(mine.products), /genius_pos/);
  assert.equal(mine.phone, '+256772123456');
  assert.ok(mine.code, 'the code it was issued');
  assert.ok(mine.last_seen, 'and when it last checked in');
});

test('searching narrows the list', async () => {
  const r = await call('GET', '/v1/admin/hub/customers?q=Wakiso', null, asDev);
  assert.equal(r.status, 200);
  assert.ok(r.body.rows.length >= 1);
  assert.ok(r.body.rows.every((x) => /wakiso/i.test(String(x.district || ''))));
});

test('the referrals board counts each business\'s own referrals', async () => {
  const r = await call('GET', '/v1/admin/hub/referrals', null, asDev);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.board.length, 1, 'one code has been issued, so one row');
  assert.equal(r.body.board[0].signed_up, 1);
  assert.equal(r.body.board[0].rewarded, 1, 'the one we rewarded earlier');
  assert.ok(Array.isArray(r.body.pending));
});

test('the reach figure is counted by the sending rules, not by the segment size', async () => {
  const r = await call('POST', '/v1/admin/hub/campaigns/reach',
    { channel: 'sms', segment: { products: ['genius_pos'] } }, asDev);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.ok(r.body.inSegment >= 1);
  assert.ok(r.body.reachable <= r.body.haveAddress,
    'it can never claim to reach more people than have a number');
  assert.equal(typeof r.body.quietHours, 'boolean');
});

test('a segment with nobody in it reaches nobody', async () => {
  const r = await call('POST', '/v1/admin/hub/campaigns/reach',
    { channel: 'sms', segment: { district: 'Nowhere At All' } }, asDev);
  assert.equal(r.body.inSegment, 0);
  assert.equal(r.body.reachable, 0);
});

test('a version is compared as numbers, not as text', () => {
  /* text comparison puts 1.14.40 before 1.9.0, which would aim an "update now"
     notice at exactly the people who already updated */
  assert.equal(hubMod.olderThan('1.9.0', '1.14.40'), true);
  assert.equal(hubMod.olderThan('1.14.40', '1.9.0'), false);
  assert.equal(hubMod.olderThan('1.14.40', '1.14.41'), true);
  assert.equal(hubMod.olderThan('1.14.41', '1.14.41'), false, 'the same version is not older');
  assert.equal(hubMod.olderThan('1.14', '1.14.1'), true);
  assert.equal(hubMod.olderThan('2.0', '1.99.99'), false);
});

test('each segment filter actually narrows, and they combine', async () => {
  const reach = (segment) => call('POST', '/v1/admin/hub/campaigns/reach', { channel: 'sms', segment }, asDev)
    .then((r) => { assert.equal(r.status, 200, JSON.stringify(r.body)); return r.body.inSegment; });

  const all = await reach({});
  assert.ok(all >= 4, 'several businesses are registered by now');

  assert.ok(await reach({ business_type: 'hardware' }) >= 1);
  assert.equal(await reach({ business_type: 'school' }), 0, 'no school has registered');
  assert.ok(await reach({ district: 'Wakiso' }) >= 1);
  assert.ok(await reach({ products: ['genius_pos'] }) >= 1);
  assert.equal(await reach({ products: ['tallix'] }), 0, 'no Tallix install exists');
  assert.ok(await reach({ plan: ['standard'] }) >= 1, 'the plan the check-in set');
  assert.equal(await reach({ plan: ['lifetime'] }), 0);
  assert.ok(await reach({ licence_status: ['ok'] }) >= 1);
  assert.ok(await reach({ inactive_days: 3650 }) === 0, 'nobody has been quiet for ten years');
  assert.equal(await reach({ version_older_than: '0.0.1' }), 0,
    'an install with no version reported must not count as older than everything');
  assert.ok(await reach({ version_older_than: '9.9.9' }) >= 1);
  assert.equal(await reach({ version_older_than: '1.9.0' }), 0,
    'the only install we know is 1.14.41, which is NEWER than 1.9.0');

  /* two filters that each match, but not the same business */
  assert.equal(await reach({ business_type: 'hardware', district: 'Nowhere' }), 0,
    'filters must narrow together, not widen');

  /* referred_by: only the pharmacy was referred */
  const byUs = await reach({ referred_by: businessId });
  assert.equal(byUs, 1, 'exactly the one business this code brought in');
});

test('a campaign cannot go out without a channel, or WhatsApp without a template', async () => {
  assert.equal((await call('POST', '/v1/admin/hub/campaigns/send', { body: 'hi' }, asDev)).status, 400);
  const w = await call('POST', '/v1/admin/hub/campaigns/send', { channel: 'whatsapp', body: 'hi' }, asDev);
  assert.equal(w.status, 400);
  assert.match(w.body.message, /template/i);
});

test('a campaign goes out through the sender, so the rules still refuse people', async () => {
  const r = await call('POST', '/v1/admin/hub/campaigns/send',
    { name: 'Test run', channel: 'sms', kind: 'marketing', body: 'Offer', segment: {} }, asDev);
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(typeof r.body.sent, 'number');
  assert.ok(r.body.refused >= 1, 'the contacts with no consent are refused, not sent to');
  /* the refusals are named, so the screen can say why rather than just a count */
  assert.ok(Object.keys(r.body.reasons).length >= 1);
  const log = await call('GET', '/v1/admin/hub/messages/log', null, asDev);
  assert.ok(log.body.rows.some((m) => m.campaign_id), 'and each attempt is tied to the campaign');
});

test('a scheduled campaign is recorded and not sent', async () => {
  const r = await call('POST', '/v1/admin/hub/campaigns/send',
    { name: 'Later', channel: 'sms', body: 'Offer', segment: {}, scheduled_at: '2027-01-05T09:00:00Z' }, asDev);
  assert.equal(r.body.scheduled, true);
  assert.equal(r.body.sent, undefined, 'nothing went out');
  const list = await call('GET', '/v1/admin/hub/campaigns', null, asDev);
  const mine = list.body.rows.find((c) => c.name === 'Later');
  assert.ok(mine && mine.scheduled_at && !mine.sent_at);
});

test('an export is a CSV, and is on the record', async () => {
  const r = await app.inject({ method: 'GET', url: '/v1/admin/hub/export.csv', headers: asDev });
  assert.equal(r.statusCode, 200);
  assert.match(r.headers['content-type'], /text\/csv/);
  assert.match(r.headers['content-disposition'], /saljoe-contacts\.csv/);
  assert.match(r.body.split('\n')[0], /^business,contact,phone/);
  assert.match(r.body, /Mukisa Hardware/);
  const a = await call('GET', '/v1/admin/hub/audit', null, asDev);
  assert.ok(a.body.rows.some((x) => x.action === 'export:csv'), 'an export must never be invisible');
});

test('an export nobody signed in for is refused', async () => {
  const r = await app.inject({ method: 'GET', url: '/v1/admin/hub/export.csv', headers: passwordOnly });
  assert.equal(r.statusCode, 401);
});

test('a comma in a business name does not break the CSV', async () => {
  await call('POST', '/v1/register', {
    install_id: 'install-comma', business_name: 'Mukasa, Sons & Co "The Shop"', phone: '0712000111',
  }, KEY);
  const r = await app.inject({ method: 'GET', url: '/v1/admin/hub/export.csv', headers: asDev });
  assert.match(r.body, /"Mukasa, Sons & Co ""The Shop"""/, 'quoted and escaped, not split into two columns');
});

test('the audit trail names who did what', async () => {
  const r = await call('GET', '/v1/admin/hub/audit', null, asDev);
  assert.equal(r.status, 200);
  const actions = r.body.rows.map((x) => x.action);
  for (const want of ['signin', 'customers:list', 'customer:open', 'campaign:send', 'export:csv']) {
    assert.ok(actions.includes(want), want + ' should be on the record');
  }
  assert.ok(r.body.rows.every((x) => x.who === DEV));
});

test('the summary tells the developer whether the server can actually send', async () => {
  const r = await call('GET', '/v1/admin/hub/summary', null, asDev);
  assert.equal(r.status, 200);
  assert.equal(r.body.dryRun, true);
  assert.ok(r.body.businesses >= 3);
  assert.equal(r.body.codesIssued, 1);
});
