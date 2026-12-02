/**
 * appguard.js — the server's word on every desktop copy of SACCO Manager, Genius POS and Tallix.
 *
 *  · POST /v1/guard/lease   An offline licence key (signed by SALJOE TECH, no account behind it)
 *                           must be checked here at least every 90 days. The signature, whether it
 *                           was revoked and the machine it is bound to are checked, the check-in is
 *                           recorded, and the answer is a lease signed by this server — the app saves
 *                           records only while it holds one in date. A key that is copied, revoked or
 *                           cracked stops at its next check-in.
 *  · POST /v1/guard/tamper  A copy whose sealed program files were changed, whose clock was wound
 *                           back or whose licence did not verify says so here; the developer console
 *                           lists every report.
 *  · /v1/admin/guard        The developer's view: reports, check-ins, revoked keys; revoke and restore.
 *
 * Account licences (bought or issued to an account) are already signed here with an offline window
 * (saccolicences.js / schoolbooks.js, 90 days); this covers the keys that have no account.
 */
import fs from 'node:fs';
import crypto from 'node:crypto';
import { SignJWT, importPKCS8 } from 'jose';
import { q } from './db.js';
import { developer } from './admin.js';
import { noteCheckin } from './hub.js';

const LEASE_DAYS = Number(process.env.LEASE_DAYS || 90);
/* the public half of each app's offline licence keys, as the apps carry it */
export const KEY_PUBLIC = {   // exported so the tests can put a test key in its place
  sacco: `-----BEGIN PUBLIC KEY-----
MCowBQYDK2VwAyEAgz8cnljzAKNV/hVr+RDHeFnLeDNtFiN481pfY1F8/Ck=
-----END PUBLIC KEY-----`,
};
const PRODUCTS = new Set(['sacco', 'genius', 'tallix']);
const fail = (reply, status, error, message) => reply.code(status).send({ error, message });
/* The guard knows three products; the hub counts the Windows till and the
   Android one separately, so the platform settles which of the two it is. */
const hubProduct = (product, platform) => (product !== 'genius' ? product
  : /android|ios|expo/i.test(String(platform || '')) ? 'genius_pro' : 'genius_pos');
const clip = (v, n) => (v === undefined || v === null ? null : String(v).slice(0, n));

let migrated = false;
async function migrate() {
  if (migrated) return;
  await q(`create table if not exists guard_checkins (id bigserial primary key, product text not null, license_id text, machine text,
    version text, core text, ip text, outcome text, at timestamptz not null default now())`);
  await q(`create table if not exists guard_tamper (id bigserial primary key, product text not null, version text, machine text,
    reason text, detail text, ip text, at timestamptz not null default now())`);
  await q(`create table if not exists guard_revoked (product text not null, license_id text not null, reason text, by_whom text,
    at timestamptz not null default now(), primary key (product, license_id))`);
  migrated = true;
}

let signer = null;
async function signingKey() {
  if (!signer) signer = await importPKCS8(fs.readFileSync(process.env.LICENCE_PRIVATE_KEY_PATH, 'utf8'), 'EdDSA');
  return signer;
}

/** An offline key: base64(payload JSON) "." base64(signature). The payload, or null. */
function readKey(product, key) {
  const pub = KEY_PUBLIC[product];
  const parts = String(key || '').trim().split('.');
  if (!pub || parts.length !== 2) return null;
  try {
    const json = Buffer.from(parts[0], 'base64').toString('utf8');
    if (!crypto.verify(null, Buffer.from(json), pub, Buffer.from(parts[1], 'base64'))) return null;
    return JSON.parse(json);
  } catch { return null; }
}

export default async function guardRoutes(app) {
  try { await migrate(); } catch (e) { app.log.error({ err: e.message }, 'guard migrate failed'); }

  app.post('/v1/guard/lease', { config: { rateLimit: { max: 30, timeWindow: '1 hour' } } }, async (req, reply) => {
    await migrate();
    const product = PRODUCTS.has(req.body?.product) ? req.body.product : null;
    if (!product) return fail(reply, 400, 'malformed', 'Which app?');
    const machine = clip(req.body?.machine, 120), version = clip(req.body?.version, 20), core = clip(req.body?.core, 80);
    const log = async (licenseId, outcome, plan = null, trialEndsAt = null) => {
      await q(`insert into guard_checkins (product, license_id, machine, version, core, ip, outcome) values ($1,$2,$3,$4,$5,$6,$7)`,
        [product, licenseId, machine, version, core, clip(req.ip, 60), outcome]).catch(() => null);
      /* The hub learns who is running what from here rather than from a second
         call the apps would have to make: one check-in on start, and the hub's
         idea of who is live cannot drift from the licence server's. The plan
         and the status come from the SIGNED key and from what we just decided
         — never from the body, which the client wrote. A hub that is unwell
         must never cost a paying customer their lease, so this cannot fail the
         request. */
      try {
        await noteCheckin({ product: hubProduct(product, req.body?.platform), installId: machine || licenseId,
          platform: clip(req.body?.platform, 80), version, plan, licenceStatus: outcome, trialEndsAt });
      } catch (e) { req.log.warn({ err: e.message }, 'hub check-in not recorded'); }
    };
    const p = readKey(product, req.body?.key);
    if (!p || !p.licenseId) { await log(null, 'bad_key'); return fail(reply, 400, 'badKey', 'This licence key is not one SALJOE TECH issued.'); }
    const id = String(p.licenseId);
    if (p.machineId && machine && p.machineId !== machine) { await log(id, 'other_machine'); return fail(reply, 403, 'otherMachine', 'This licence is for another computer.'); }
    if (p.expiresAt && new Date(p.expiresAt + 'T23:59:59Z') < new Date()) { await log(id, 'expired'); return fail(reply, 403, 'expired', 'This licence has expired.'); }
    const rev = (await q('select reason from guard_revoked where product = $1 and license_id = $2', [product, id])).rows[0];
    if (rev) { await log(id, 'revoked'); return fail(reply, 403, 'revoked', rev.reason || 'This licence was withdrawn. Contact SALJOE TECH.'); }
    const now = Math.floor(Date.now() / 1000);
    let lease;
    try {
      lease = await new SignJWT({ kind: 'lease', key: id, machine: machine || null })
        .setProtectedHeader({ alg: 'EdDSA' }).setSubject(id).setAudience(product).setIssuedAt(now)
        .setExpirationTime(now + LEASE_DAYS * 86400).setJti(crypto.randomBytes(9).toString('hex')).sign(await signingKey());
    } catch (e) { req.log.error({ err: e.message }, 'lease not signed'); return fail(reply, 503, 'server', 'The licence could not be checked just now. Try again later.'); }
    await log(id, 'ok', clip(p.plan || p.edition || p.tier, 40), p.trialEndsAt || null);
    return { lease, days: LEASE_DAYS };
  });

  app.post('/v1/guard/tamper', { config: { rateLimit: { max: 20, timeWindow: '1 hour' } } }, async (req) => {
    await migrate();
    const product = PRODUCTS.has(req.body?.product) ? req.body.product : 'unknown';
    await q(`insert into guard_tamper (product, version, machine, reason, detail, ip) values ($1,$2,$3,$4,$5,$6)`,
      [product, clip(req.body?.version, 20), clip(req.body?.machine, 120), clip(req.body?.reason, 60), clip(req.body?.detail, 500), clip(req.ip, 60)]).catch(() => null);
    return { ok: true };
  });

  app.get('/v1/admin/guard', async (req, reply) => {
    if (!(await developer(req, reply))) return reply;
    await migrate();
    const tamper = (await q('select * from guard_tamper order by id desc limit 300')).rows;
    const checkins = (await q('select * from guard_checkins order by id desc limit 300')).rows;
    const revoked = (await q('select * from guard_revoked order by at desc')).rows;
    return { tamper, checkins, revoked, leaseDays: LEASE_DAYS };
  });
  app.post('/v1/admin/guard/revoke', async (req, reply) => {
    const dev = await developer(req, reply); if (!dev) return reply;
    await migrate();
    const product = PRODUCTS.has(req.body?.product) ? req.body.product : null;
    const id = clip(req.body?.licenseId, 120);
    if (!product || !id) return fail(reply, 400, 'malformed', 'Which app and which licence?');
    await q(`insert into guard_revoked (product, license_id, reason, by_whom) values ($1,$2,$3,$4)
      on conflict (product, license_id) do update set reason = excluded.reason, by_whom = excluded.by_whom, at = now()`,
      [product, id, clip(req.body?.reason, 200), dev.email]);
    return { ok: true };
  });
  app.post('/v1/admin/guard/restore', async (req, reply) => {
    if (!(await developer(req, reply))) return reply;
    await migrate();
    await q('delete from guard_revoked where product = $1 and license_id = $2', [String(req.body?.product || ''), String(req.body?.licenseId || '')]);
    return { ok: true };
  });
}
