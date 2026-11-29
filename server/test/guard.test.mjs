/**
 * The server's word on offline copies (src/appguard.js): an offline licence key is checked here at
 * least every 90 days — its signature, its machine binding and whether it was revoked — and the
 * answer is a lease this server signed. A revoked or wrong-machine key gets no lease; a tamper report
 * is recorded; the developer can see check-ins, reports and revocations and revoke or restore a key.
 *
 *   node --experimental-test-module-mocks --test test/guard.test.mjs
 */
import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { newDb } from 'pg-mem';
import { jwtVerify, importSPKI } from 'jose';

/* the lease signing key (what the app verifies leases with) */
const leaseKeys = crypto.generateKeyPairSync('ed25519');
const keyFile = path.join(os.tmpdir(), `guard-lease-${process.pid}.pem`);
fs.writeFileSync(keyFile, leaseKeys.privateKey.export({ type: 'pkcs8', format: 'pem' }));
process.env.LICENCE_PRIVATE_KEY_PATH = keyFile;

/* the offline-key signing key (what an offline licence key is signed with) */
const offlineKeys = crypto.generateKeyPairSync('ed25519');
const offlinePub = offlineKeys.publicKey.export({ type: 'spki', format: 'pem' });

const mem = newDb();
const { Pool } = mem.adapters.createPg();
const pool = new Pool();
const q = (text, params) => pool.query(text, params);

const DEV = '44444444-4444-4444-8444-444444444444';
mock.module('../src/db.js', { namedExports: { pool, q } });
mock.module('../src/admin.js', { namedExports: {
  developer: async (req, reply) => (req.headers['x-who'] === 'dev' ? { id: DEV, email: 'dev@saljoe.tech' } : (reply.code(404).send({ error: 'server' }), null)),
} });

const guardMod = await import('../src/appguard.js');
guardMod.KEY_PUBLIC.sacco = offlinePub;   // trust our test offline key

const Fastify = (await import('fastify')).default;
const app = Fastify();
await app.register(guardMod.default);
await app.ready();

const dev = { 'x-who': 'dev' };
const call = async (method, url, payload, headers = {}) => { const r = await app.inject({ method, url, payload, headers }); return { status: r.statusCode, body: r.json() }; };
/** an offline key as the app carries it: base64(payload) "." base64(signature) */
function makeKey(payload) {
  const json = Buffer.from(JSON.stringify(payload));
  const sig = crypto.sign(null, json, offlineKeys.privateKey);
  return json.toString('base64') + '.' + sig.toString('base64');
}

test('a good offline key gets a lease signed by this server, good for 90 days', async () => {
  const key = makeKey({ licenseId: 'LIC-001', machineId: 'PC-ABC' });
  const r = await call('POST', '/v1/guard/lease', { product: 'sacco', key, machine: 'PC-ABC', version: '1.14.33' });
  assert.equal(r.status, 200);
  assert.equal(r.body.days, 90);
  const { payload } = await jwtVerify(r.body.lease, await importSPKI(leaseKeys.publicKey.export({ type: 'spki', format: 'pem' }), 'EdDSA'), { audience: 'sacco' });
  assert.equal(payload.kind, 'lease');
  assert.equal(payload.key, 'LIC-001');
  assert.equal(payload.machine, 'PC-ABC');
  assert.ok(payload.exp - payload.iat >= 89 * 86400 && payload.exp - payload.iat <= 91 * 86400);
  const seen = (await q("select outcome from guard_checkins where license_id = 'LIC-001'")).rows;
  assert.deepEqual(seen.map((s) => s.outcome), ['ok']);
});

test('a key made with another key is refused, and the check-in is logged as a bad key', async () => {
  const stranger = crypto.generateKeyPairSync('ed25519');
  const json = Buffer.from(JSON.stringify({ licenseId: 'LIC-FAKE' }));
  const bad = json.toString('base64') + '.' + crypto.sign(null, json, stranger.privateKey).toString('base64');
  const r = await call('POST', '/v1/guard/lease', { product: 'sacco', key: bad, machine: 'PC-X' });
  assert.equal(r.status, 400);
  assert.equal(r.body.error, 'badKey');
  assert.ok((await q("select 1 from guard_checkins where outcome = 'bad_key'")).rows.length >= 1);
});

test('a key bound to one computer gets no lease on another', async () => {
  const key = makeKey({ licenseId: 'LIC-002', machineId: 'PC-ONE' });
  const r = await call('POST', '/v1/guard/lease', { product: 'sacco', key, machine: 'PC-TWO' });
  assert.equal(r.status, 403);
  assert.equal(r.body.error, 'otherMachine');
});

test('the developer can revoke a key; its next check-in is refused; a restore lets it in again', async () => {
  const key = makeKey({ licenseId: 'LIC-003', machineId: 'PC-3' });
  assert.equal((await call('POST', '/v1/guard/lease', { product: 'sacco', key, machine: 'PC-3' })).status, 200);

  assert.equal((await call('POST', '/v1/admin/guard/revoke', { product: 'sacco', licenseId: 'LIC-003', reason: 'refund' }, dev)).status, 200);
  const after = await call('POST', '/v1/guard/lease', { product: 'sacco', key, machine: 'PC-3' });
  assert.equal(after.status, 403);
  assert.equal(after.body.error, 'revoked');

  assert.equal((await call('POST', '/v1/admin/guard/restore', { product: 'sacco', licenseId: 'LIC-003' }, dev)).status, 200);
  assert.equal((await call('POST', '/v1/guard/lease', { product: 'sacco', key, machine: 'PC-3' })).status, 200);
});

test('a tamper report is recorded and listed for the developer; revoke needs the developer', async () => {
  assert.equal((await call('POST', '/v1/guard/tamper', { product: 'sacco', version: '1.14.33', machine: 'PC-9', reason: 'core_hash', detail: 'server.js changed' })).status, 200);
  assert.equal((await call('POST', '/v1/admin/guard/revoke', { product: 'sacco', licenseId: 'LIC-003' }, {})).status, 404);   // not the developer
  const r = await call('GET', '/v1/admin/guard', null, dev);
  assert.equal(r.status, 200);
  assert.ok(r.body.tamper.some((t) => t.reason === 'core_hash' && t.machine === 'PC-9'));
  assert.equal(r.body.leaseDays, 90);
});
