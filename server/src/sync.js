/**
 * Devices, licences and the operation log.
 *
 * The rules that matter, and why they are where they are:
 *
 *  · **Seats are checked when a device registers, and nowhere else.** A till in
 *    the middle of a market day must never start failing because the owner
 *    added a phone at home.
 *  · **Pushing the same operation twice is free.** On the connections this is
 *    built for, a request can time out after the server committed it, and the
 *    device cannot know. Without idempotency its only options would be to lose
 *    the sale or to double it.
 *  · **Unknown operation kinds are stored, not rejected.** It is not this
 *    server's business to understand a sale in order to keep it safe, and an
 *    older server must never drop a newer app's work.
 */
import { q, tx } from './db.js';
import { minAppOf, writeSnapshot, sendSnapshot, migrateSnapshots } from './snapshotstore.js';
import { readAccess, issueLicence } from './tokens.js';

const fail = (reply, status, error, message) => reply.code(status).send({ error, message });

/**
 * What a licence really is right now, as opposed to what its row was last set to.
 *
 * A blocked account is blocked whatever its licence says; a licence past its
 * expiry is expired even if nobody has touched the row since. Exported so the
 * developer console reports exactly what the phones are being told.
 */
export function effectiveStatus(account, licence, now = new Date()) {
  if (!licence) return 'none';
  if (account && account.status === 'blocked') return 'blocked';
  if (licence.status === 'blocked' || licence.status === 'revoked') return licence.status;
  if (licence.expires_at && new Date(licence.expires_at) < now) return 'expired';
  return licence.status || 'active';
}

/** Pulls the account off the bearer token. Everything below is scoped by it. */
/** How many businesses a licence allows: what the developer set, else the plan's own number. */
export function businessLimit(lic) {
  if (lic?.max_businesses) return Number(lic.max_businesses);
  return lic?.plan === 'pro' || lic?.plan === 'lifetime' ? 3 : 1;
}

/** The account's current licence, with what it allows and how much of it is used. */
async function accountLicence(accountId) {
  const lic = await q(
    `select plan, edition, max_businesses from licences where account_id = $1 order by started_at desc limit 1`,
    [accountId],
  );
  /* a closed year kept for reference is not a business being run: it does not count */
  const owned = await q(`select count(*)::int as n from businesses where account_id = $1 and status = 'active' and archive_of is null`, [accountId]);
  const l = lic.rows[0];
  return {
    plan: l?.plan || null,
    edition: l?.edition || 'retail',
    maxBusinesses: businessLimit(l),
    owned: owned.rows[0].n,
  };
}

export async function whoami(req, reply) {
  const header = String(req.headers.authorization || '');
  if (!header.startsWith('Bearer ')) {
    fail(reply, 401, 'badCredentials', 'Sign in again.');
    return null;
  }
  let claims;
  try {
    claims = await readAccess(header.slice(7));
  } catch {
    fail(reply, 401, 'badCredentials', 'That session has expired. Sign in again.');
    return null;
  }
  // A token names its session. Once that session is ended — the device was
  // removed from the account — every call from it stops at once, rather than
  // when the access token runs out.
  if (claims.sid) {
    const s = await q('select revoked_at, revoked_reason from sessions where id = $1', [claims.sid]);
    const row = s.rows[0];
    if (!row || row.revoked_at) {
      fail(reply, 401, row?.revoked_reason === 'device_removed' ? 'deviceRemoved' : 'badCredentials',
        row?.revoked_reason === 'device_removed'
          ? 'This device was removed from your linked devices. Sign in to keep using it.'
          : 'That session has ended. Sign in again.');
      return null;
    }
  }
  return { id: claims.sub, email: claims.email, sid: claims.sid || null };
}

/**
 * The business a request may touch.
 *
 * Derived from the token, never from the body — a client that can name its own
 * tenant has no tenancy at all.
 */
async function businessFor(accountId, wanted) {
  const { rows } = await q(
    `select b.id, b.name,
            case when b.account_id = $1 then 'owner'
                 else coalesce(bm.role, 'staff') end as role
       from businesses b
       left join business_members bm on bm.business_id = b.id and bm.account_id = $1
      where b.status = 'active'
        and (b.account_id = $1 or bm.account_id is not null)
        and ($2::uuid is null or b.id = $2::uuid)
      order by b.created_at limit 1`,
    [accountId, wanted || null],
  );
  return rows[0] || null;
}

/** Plans that are paid for. A trial is not one of them. */
export const PAID_PLANS = ['starter', 'pro', 'lifetime'];

/**
 * Whether a business may sync: only while its owner holds a paid licence that
 * is in force. A trial gets the whole app on one device but not sync, and an
 * expired or blocked licence stops sync the same day it stops recording.
 * Judged on the business owner, since staff sync the owner's books.
 */
export async function syncAllowed(businessId, now = new Date()) {
  const { rows } = await q(
    `select a.status as account_status, l.plan, l.status, l.expires_at
       from businesses b
       join accounts a on a.id = b.account_id
       left join lateral (
         select plan, status, expires_at from licences
          where account_id = b.account_id order by started_at desc limit 1
       ) l on true
      where b.id = $1`,
    [businessId],
  );
  const r = rows[0];
  if (!r || !r.plan) return false;
  const status = effectiveStatus({ status: r.account_status }, r, now);
  return status === 'active' && PAID_PLANS.includes(r.plan);
}

async function refuseUnpaid(reply, businessId) {
  if (await syncAllowed(businessId)) return false;
  fail(reply, 402, 'paymentRequired',
    'Cloud sync is part of a paid plan. It is not included in the free trial, and it stops when a plan runs out.');
  return true;
}

/** -1, 0 or 1, comparing "1.10.2" style versions part by part. */
export function compareVersions(a, b) {
  const pa = String(a || '0').split('.').map((n) => parseInt(n, 10) || 0);
  const pb = String(b || '0').split('.').map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i += 1) {
    const d = (pa[i] || 0) - (pb[i] || 0);
    if (d) return d > 0 ? 1 : -1;
  }
  return 0;
}

/**
 * Books opened by a newer app must not be read or written by an older one —
 * it would not understand what changed and could damage them. The phone says
 * its version in a header; a phone app too old to say it (okhttp, no header)
 * counts as older than any book that names a version. The Windows till does
 * not send the header and is not okhttp, so it is not affected.
 */
async function refuseOldApp(req, reply, businessId) {
  // its own column (snapshotstore.js): reading it out of the copy unpacked the whole book on every pull
  const need = await minAppOf(businessId);
  if (!need) return false;
  const have = req.headers['x-app-version'];
  const oldPhone = !have && /okhttp/i.test(String(req.headers['user-agent'] || ''));
  if (oldPhone || (have && compareVersions(have, need) < 0)) {
    fail(reply, 426, 'updateRequired',
      'These books were opened with Genius Pro ' + need + '. Update the app to ' + need + ' or newer to continue.');
    return true;
  }
  return false;
}

/*
 * Waiting for a change, rather than asking every few seconds.
 *
 * A device calls GET /v1/sync/wait with the last seq it holds. If the log is
 * already past it, the answer comes at once; otherwise the request is held
 * until another device pushes to that business (or 25 seconds pass, and the
 * device simply asks again). A sale on the phone then reaches the computer —
 * and the computer's reaches the phone — in about a second instead of a poll
 * interval. One API process holds every waiter, so a push here wakes them.
 */
const waiters = new Map();   // business id -> Set of { device, wake }
export function wakeWaiters(businessId, seq, fromDevice) {   // exported for saljoebilling.js
  const set = waiters.get(businessId);
  if (!set) return;
  for (const w of [...set]) if (w.device !== fromDevice) w.wake(seq);
}

export default async function syncRoutes(app) {
  // the small facts' columns, filled once for copies already saved
  await migrateSnapshots();
  /* Closing a financial year: the closed year becomes a business of its own
     (archive_of names the business it came from, closed_to its last day), and
     the business carries on with closed_to and a year_epoch every device
     compares with its own, so each one closes its copy at the same day. */
  await q(`alter table businesses add column if not exists archive_of uuid`);
  await q(`alter table businesses add column if not exists closed_to date`);
  await q(`alter table businesses add column if not exists year_epoch int not null default 0`);
  /* ---------------------------------------------------------- devices */

  /*
   * Linking a device. The only way in is signing in on it: the request must
   * carry an access token from a session, and the device is tied to that
   * session. Asking again from the same session returns the same device, so a
   * reinstall or a retry never takes a second seat.
   *
   * When every seat is taken, nothing is removed behind the owner's back any
   * more (it used to drop the oldest device silently). The answer is
   * `tooManyDevices` with the list, and the phone asks which one to remove.
   */
  let installColumn = false;
  const ensureInstallColumn = async (db) => {
    if (installColumn) return;
    await db.query('alter table devices add column if not exists install_id text');
    installColumn = true;
  };

  app.post('/v1/devices', async (req, reply) => {
    const me = await whoami(req, reply);
    if (!me) return;
    if (!me.sid) {
      return fail(reply, 401, 'badCredentials', 'Sign in on this device to link it to your account.');
    }

    const lic = await q(
      `select seats, status from licences where account_id = $1
        order by started_at desc limit 1`,
      [me.id],
    );
    const seats = lic.rows[0]?.seats ?? 1;

    const out = await tx(async (db) => {
      // one claim at a time per account, so two phones cannot both take the last seat
      await db.query('select pg_advisory_xact_lock(hashtext($1))', ['devices:' + me.id]);
      const mine = await db.query(
        'select id from devices where account_id = $1 and session_id = $2 and revoked_at is null limit 1',
        [me.id, me.sid],
      );
      if (mine.rows[0]) {
        await db.query('update devices set last_seen = now() where id = $1', [mine.rows[0].id]);
        return { deviceId: mine.rows[0].id };
      }
      /* The same device signing in again (after an update, a reinstall, a
         sign-out) is a new session but not a new device. Each sign-in used to
         add a row, so one phone held three seats and a computer on the same
         account was refused for "all devices in use" — and synced nothing.
         Matched by the install id the app keeps, or, from an app too old to
         send one, by the same name and kind. */
      await ensureInstallColumn(db);
      const installId = String(req.body?.installId || '').slice(0, 80) || null;
      const again = installId
        ? await db.query('select id from devices where account_id = $1 and install_id = $2 and revoked_at is null order by last_seen desc nulls last limit 1', [me.id, installId])
        : await db.query(
          `select id from devices where account_id = $1 and revoked_at is null and name = $2 and kind = $3 and coalesce(platform,'') = coalesce($4,'')
            order by last_seen desc nulls last limit 1`,
          [me.id, req.body?.name || 'a device', req.body?.kind || 'phone', req.body?.platform || null]);
      if (again.rows[0]) {
        await db.query('update devices set session_id = $2, last_seen = now(), install_id = coalesce($3, install_id) where id = $1', [again.rows[0].id, me.sid, installId]);
        return { deviceId: again.rows[0].id };
      }
      const active = await db.query(
        `select id, name, kind, platform, last_seen, created_at from devices
          where account_id = $1 and revoked_at is null order by created_at`,
        [me.id],
      );
      if (active.rows.length >= seats) return { full: active.rows };
      const inserted = await db.query(
        `insert into devices (account_id, name, kind, platform, refresh_hash, last_seen, session_id, install_id)
         values ($1, $2, $3, $4, '', now(), $5, $6) returning id`,
        [me.id, req.body?.name || 'a device', req.body?.kind || 'phone', req.body?.platform || null, me.sid, installId],
      );
      return { deviceId: inserted.rows[0].id };
    });

    if (out.full) {
      return reply.code(409).send({
        error: 'tooManyDevices',
        message: 'Your plan allows ' + seats + ' device' + (seats === 1 ? '' : 's') + ' and all are in use. Remove one to use this device.',
        seats,
        devices: out.full,
      });
    }
    return { deviceId: out.deviceId, seats };
  });

  app.get('/v1/devices', async (req, reply) => {
    const me = await whoami(req, reply);
    if (!me) return;
    const { rows } = await q(
      `select id, name, kind, platform, last_seen, created_at,
              (session_id is not null and session_id = $2::uuid) as current
         from devices where account_id = $1 and revoked_at is null
        order by created_at`,
      [me.id, me.sid],
    );
    return { devices: rows };
  });

  /** Is this device still linked? The phone asks now and then; a removed one gets `deviceRemoved` from whoami. */
  app.get('/v1/devices/me', async (req, reply) => {
    const me = await whoami(req, reply);
    if (!me) return;
    if (!me.sid) return { linked: false };
    const { rows } = await q(
      'select id from devices where account_id = $1 and session_id = $2 and revoked_at is null limit 1',
      [me.id, me.sid],
    );
    if (rows[0]) await q('update devices set last_seen = now() where id = $1', [rows[0].id]);
    return { linked: !!rows[0], deviceId: rows[0]?.id || null };
  });

  /** Removing a device signs it out: its session ends, and the phone is told why. */
  app.delete('/v1/devices/:id', async (req, reply) => {
    const me = await whoami(req, reply);
    if (!me) return;
    const { rows } = await q(
      `update devices set revoked_at = now()
        where id = $1 and account_id = $2 and revoked_at is null
        returning session_id`,
      [req.params.id, me.id],
    );
    if (rows[0]?.session_id) {
      await q(
        `update sessions set revoked_at = now(), revoked_reason = 'device_removed'
          where id = $1 and account_id = $2 and revoked_at is null`,
        [rows[0].session_id, me.id],
      );
    }
    return { revoked: true };
  });

  /* ---------------------------------------------------------- licence */

  app.post('/v1/licence/heartbeat', async (req, reply) => {
    const me = await whoami(req, reply);
    if (!me) return;

    const acct = await q('select id, email, name, status from accounts where id = $1', [me.id]);
    const lic = await q(
      `select plan, edition, term, seats, status, expires_at, max_businesses from licences
        where account_id = $1 order by started_at desc limit 1`,
      [me.id],
    );
    if (!lic.rows[0]) return fail(reply, 404, 'server', 'No licence is on this account.');

    const biz = await q(`select b.id from businesses b
      where b.account_id = $1 or exists (select 1 from business_members bm where bm.business_id = b.id and bm.account_id = $1)`, [me.id]);
    const token = await issueLicence({
      account: acct.rows[0],
      licence: { ...lic.rows[0], status: effectiveStatus(acct.rows[0], lic.rows[0]) },
      businesses: biz.rows.map((b) => b.id),
    });
    return { token, record: { ...lic.rows[0], status: effectiveStatus(acct.rows[0], lic.rows[0]) } };
  });

  /* --------------------------------------------------------- business */

  app.get('/v1/businesses', async (req, reply) => {
    const me = await whoami(req, reply);
    if (!me) return;
    const { rows } = await q(
      `select b.id, b.name, b.tin, b.local_id, b.created_at, b.status, b.archive_of, to_char(b.closed_to, 'YYYY-MM-DD') as closed_to, b.year_epoch,
              case when b.account_id = $1 then 'owner'
                   else coalesce(bm.role, 'staff') end as role,
              s.updated_at as snapshot_at, s.bytes as snapshot_bytes,
              s.sync_on,
              s.business_type
         from businesses b
         left join business_members bm on bm.business_id = b.id and bm.account_id = $1
         left join business_snapshots s on s.business_id = b.id
        where (b.account_id = $1 or bm.account_id is not null)
          and ($2::boolean = true or b.status = 'active')
        order by b.created_at`,
      [me.id, String(req.query?.all || '') === 'true'],
    );
    return {
      businesses: rows.map((b) => ({ ...b, active: b.status === 'active', role: b.role || 'staff' })),
      // the edition this account is licensed for, and how many businesses it may run
      licence: await accountLicence(me.id),
    };
  });

  /* ------------------------------------------------------- snapshots */
  /*
   * A whole copy of a business's books, so a phone that has never held them
   * can open them: the owner signs in, picks a shop from the list, and gets
   * that shop — not an empty book, and not whichever shop was on the phone.
   */
  app.put('/v1/businesses/:id/snapshot', { bodyLimit: 48 * 1024 * 1024 }, async (req, reply) => {
    const me = await whoami(req, reply);
    if (!me) return;
    const biz = await businessFor(me.id, req.params.id);
    if (!biz) return fail(reply, 404, 'unknownBusiness', 'That business is not on this account.');
    const data = req.body?.data;
    if (!data || typeof data !== 'object') return fail(reply, 400, 'malformed', 'No books were sent.');
    if (await refuseOldApp(req, reply, biz.id)) return;
    const version = Number(req.body?.version || 0);
    const current = await q(
      'select version from business_snapshots where business_id = $1',
      [biz.id],
    );
    if (current.rows[0] && version < current.rows[0].version) {
      // Every phone sends copies, so a phone's version is behind as soon as
      // another phone sends one. What matters is whether this phone has every
      // change the server holds: if it has pulled them all, its copy is current.
      const head = await q('select coalesce(max(seq),0)::bigint as seq from ops where business_id = $1', [biz.id]);
      const cursor = Number(req.body?.cursor);
      if (!Number.isFinite(cursor) || cursor < Number(head.rows[0].seq)) {
        return reply.code(409).send({
          error: 'staleSnapshot',
          message: 'This device has an older snapshot than the server. Refresh first.',
          version: current.rows[0].version,
        });
      }
    }
    const text = JSON.stringify(data);
    const nextVersion = (current.rows[0]?.version || 0) + 1;
    await writeSnapshot(biz.id, text, data, req.body?.device, nextVersion);
    // the name on the list follows the name on the books
    if (data.firm?.name && data.firm.name !== biz.name) {
      await q('update businesses set name = $2 where id = $1', [biz.id, String(data.firm.name).slice(0, 200)]);
    }
    return { ok: true, bytes: Buffer.byteLength(text), version: nextVersion };
  });

  app.get('/v1/businesses/:id/snapshot', async (req, reply) => {
    const me = await whoami(req, reply);
    if (!me) return;
    const biz = await businessFor(me.id, req.params.id);
    if (!biz) return fail(reply, 404, 'unknownBusiness', 'That business is not on this account.');
    if (await refuseOldApp(req, reply, biz.id)) return;
    // sent gzipped as it is kept (snapshotstore.js): a tenth of the bytes and no JSON work here
    if (await sendSnapshot(req, reply, biz.id)) return reply;
    return fail(reply, 404, 'noSnapshot',
      'This business has no copy on the server yet. Open it on the phone that holds it and sync once.');
  });

  app.post('/v1/businesses', async (req, reply) => {
    const me = await whoami(req, reply);
    if (!me) return;
    // The same books asking twice get the same business back: a business is
    // identified by the id the books carry, never by its name.
    if (req.body?.localId) {
      const had = await q(
        'select id, name, local_id, status from businesses where account_id = $1 and local_id = $2 order by created_at limit 1',
        [me.id, String(req.body.localId)],
      );
      const b = had.rows[0];
      if (b) {
        /* Books of a business that was deactivated, asking to sync again (a
           backup restored on a phone, say): the owner wants it back, so it is
           made active again, as long as the plan has room for it. Before, it
           was handed back still inactive, every sync was refused as "not on
           this account", and switching sync on again changed nothing. */
        if (b.status !== 'active') {
          const lim = await accountLicence(me.id);
          if (lim.owned >= lim.maxBusinesses) {
            return fail(reply, 409, 'businessLimit',
              '"' + b.name + '" was deactivated on your account, and your plan allows ' + lim.maxBusinesses + ' active business'
              + (lim.maxBusinesses === 1 ? '' : 'es') + '. Deactivate one you no longer use, or ask Genius Pro for a quote.');
          }
          await q("update businesses set status = 'active' where id = $1", [b.id]);
        }
        return { id: b.id, name: b.name, local_id: b.local_id };
      }
    }
    // a new business: only as many as the licence allows
    const lim = await accountLicence(me.id);
    if (lim.owned >= lim.maxBusinesses) {
      return fail(reply, 409, 'businessLimit',
        'Your plan allows ' + lim.maxBusinesses + ' business' + (lim.maxBusinesses === 1 ? '' : 'es')
        + ' and you have ' + lim.owned + '. For more, ask Genius Pro for a quote, or deactivate one you no longer use.');
    }
    const { rows } = await q(
      `insert into businesses (account_id, name, tin, local_id)
       values ($1, $2, $3, $4) returning id, name, local_id`,
      [me.id, req.body?.name || 'My shop', req.body?.tin || null, req.body?.localId || null],
    );
    return rows[0];
  });

  app.patch('/v1/businesses/:id', async (req, reply) => {
    const me = await whoami(req, reply);
    if (!me) return;
    /* Looked up whatever its status: businessFor sees only active businesses,
       so an inactive one could never be made active again from here. */
    const found = await q(
      `select b.id, b.status, b.account_id = $1 as owner from businesses b
         left join business_members bm on bm.business_id = b.id and bm.account_id = $1
        where b.id = $2::uuid and (b.account_id = $1 or bm.account_id is not null)`,
      [me.id, req.params.id],
    ).catch(() => ({ rows: [] }));
    const biz = found.rows[0];
    if (!biz) return fail(reply, 404, 'unknownBusiness', 'That business is not on this account.');
    if (typeof req.body?.active !== 'boolean') return fail(reply, 400, 'malformed', 'Choose whether the business is active.');
    if (req.body.active && biz.status !== 'active') {
      if (!biz.owner) return fail(reply, 403, 'forbidden', 'Only the business owner can make it active again.');
      const lim = await accountLicence(me.id);
      if (lim.owned >= lim.maxBusinesses) {
        return fail(reply, 409, 'businessLimit', 'Your plan allows ' + lim.maxBusinesses + ' active business' + (lim.maxBusinesses === 1 ? '' : 'es') + '. Deactivate one first.');
      }
    }
    await q('update businesses set status = $2 where id = $1', [biz.id, req.body.active ? 'active' : 'inactive']);
    return { active: req.body.active };
  });

  /*
   * Close a financial year (the owner only): the business is closed to the day
   * given, and the closed year gets a business of its own on the account, to
   * keep its books for reference. The device closing it then sends the closed
   * year's whole book to that business and the new year's book to this one;
   * every other device sees year_epoch move and closes its copy at the same day.
   */
  app.post('/v1/businesses/:id/close-year', async (req, reply) => {
    const me = await whoami(req, reply);
    if (!me) return;
    const found = await q('select id, name, account_id, closed_to, year_epoch, archive_of from businesses where id = $1::uuid and status = $2', [req.params.id, 'active']).catch(() => ({ rows: [] }));
    const biz = found.rows[0];
    if (!biz) return fail(reply, 404, 'unknownBusiness', 'That business is not on this account.');
    if (biz.account_id !== me.id) return fail(reply, 403, 'forbidden', 'Only the business owner can close a year.');
    if (biz.archive_of) return fail(reply, 409, 'archive', 'This is a closed year kept for reference: it cannot be closed again.');
    const to = String(req.body?.closedTo || '');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(to) || Number.isNaN(Date.parse(to))) return fail(reply, 400, 'malformed', 'Choose the last day of the year.');
    if (to >= new Date().toISOString().slice(0, 10)) return fail(reply, 400, 'malformed', 'A year can only be closed once it has ended.');
    const had = biz.closed_to ? new Date(biz.closed_to).toISOString().slice(0, 10) : null;
    if (had && had >= to) return fail(reply, 409, 'alreadyClosed', 'The books are already closed to ' + had + '.');
    const name = String(req.body?.archiveName || (biz.name + ' · to ' + to)).slice(0, 200);
    const arch = await q(`insert into businesses (account_id, name, tin, local_id, archive_of, closed_to) values ($1, $2, null, null, $3, $4) returning id`, [me.id, name, biz.id, to]);
    const up = await q(`update businesses set closed_to = $2, year_epoch = year_epoch + 1 where id = $1 returning year_epoch`, [biz.id, to]);
    return { archiveId: arch.rows[0].id, archiveName: name, closedTo: to, epoch: up.rows[0].year_epoch };
  });

  app.get('/v1/businesses/:id/members', async (req, reply) => {
    const me = await whoami(req, reply);
    if (!me) return;
    const owner = await q('select id from businesses where id = $1 and account_id = $2', [req.params.id, me.id]);
    if (!owner.rows[0]) return fail(reply, 403, 'forbidden', 'Only the business owner can manage access.');
    const { rows } = await q(
      `select bm.account_id as id, a.email, a.name, bm.role, bm.created_at
         from business_members bm join accounts a on a.id = bm.account_id
        where bm.business_id = $1 order by bm.created_at`, [req.params.id],
    );
    return { members: rows };
  });

  app.post('/v1/businesses/:id/members', async (req, reply) => {
    const me = await whoami(req, reply);
    if (!me) return;
    const owner = await q('select id from businesses where id = $1 and account_id = $2', [req.params.id, me.id]);
    if (!owner.rows[0]) return fail(reply, 403, 'forbidden', 'Only the business owner can manage access.');
    const email = String(req.body?.email || '').trim().toLowerCase();
    if (!email.includes('@')) return fail(reply, 400, 'malformed', 'Enter a valid account email.');
    const account = await q('select id, email, name from accounts where email = $1', [email]);
    if (!account.rows[0]) return fail(reply, 404, 'unknownAccount', 'That person must create an account before they can be assigned.');
    await q(
      `insert into business_members (business_id, account_id, role) values ($1,$2,$3)
       on conflict (business_id, account_id) do update set role = excluded.role`,
      [req.params.id, account.rows[0].id, String(req.body?.role || 'staff').slice(0, 40)],
    );
    return { member: { ...account.rows[0], role: String(req.body?.role || 'staff') } };
  });

  app.delete('/v1/businesses/:id/members/:accountId', async (req, reply) => {
    const me = await whoami(req, reply);
    if (!me) return;
    const owner = await q('select id from businesses where id = $1 and account_id = $2', [req.params.id, me.id]);
    if (!owner.rows[0]) return fail(reply, 403, 'forbidden', 'Only the business owner can manage access.');
    await q('delete from business_members where business_id = $1 and account_id = $2', [req.params.id, req.params.accountId]);
    return { removed: true };
  });

  /* ------------------------------------------------------------- sync */

  app.post('/v1/sync/push', async (req, reply) => {
    const me = await whoami(req, reply);
    if (!me) return;
    const ops = Array.isArray(req.body?.ops) ? req.body.ops : [];
    if (!ops.length) return { accepted: [], rejected: [], seq: 0 };

    const biz = await businessFor(me.id, ops[0].business);
    if (!biz) return fail(reply, 404, 'unknownBusiness', 'That business is not on this account.');

    // a blocked account keeps its books on the phone but adds nothing here
    const st = await q('select status from accounts where id = $1', [me.id]);
    if (st.rows[0]?.status === 'blocked') {
      return fail(reply, 403, 'server', 'This account has been blocked. Contact support.');
    }
    if (await refuseUnpaid(reply, biz.id)) return;
    if (await refuseOldApp(req, reply, biz.id)) return;

    const accepted = [];
    const rejected = [];

    await tx(async (c) => {
      // One push per business at a time. `seq` is handed out when a row is
      // inserted, not when it commits, so two tills pushing together could
      // commit 12 before 11. A phone pulling in between saw 12, moved its
      // cursor past 11, and never fetched that sale. Under this lock seqs
      // become visible in order, so "everything after my cursor" is complete.
      await c.query('select pg_advisory_xact_lock(hashtext($1))', ['ops:' + biz.id]);
      for (const op of ops) {
        if (!op?.opId || !op?.kind || !op?.device) {
          rejected.push({ opId: op?.opId || null, reason: 'malformed', note: 'Missing opId, kind, or device.' });
          continue;
        }
        // A savepoint per op: in Postgres one failed statement aborts the whole
        // transaction, so without it a single bad op rolled back every op
        // before it — which the phone had just been told were accepted, and
        // dropped from its queue for good.
        await c.query('savepoint op');
        try {
          // `on conflict do nothing` is what makes a retry free: the second
          // arrival of an operation is silently the same as the first.
          await c.query(
            `insert into ops (business_id, op_id, branch_local, device_id, user_local,
                              kind, client_ts, lamport, schema_v, payload)
             values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)
             on conflict (business_id, op_id) do nothing`,
            [
              biz.id, op.opId, op.branch || null, op.device, op.user || null,
              op.kind, op.ts || new Date().toISOString(),
              op.lamport || 0, op.schema || 0, JSON.stringify(op.payload ?? {}),
            ],
          );
          await c.query('release savepoint op');
          accepted.push(op.opId);
        } catch (e) {
          await c.query('rollback to savepoint op');
          req.log.warn({ err: e.message, kind: op.kind }, 'op rejected');
          const reason = e.code === '23503' ? 'unknownBranch' : 'malformed';
          rejected.push({ opId: op.opId, reason, note: e.message || 'The server rejected this operation.' });
        }
      }
    });

    const head = await q('select coalesce(max(seq),0)::bigint as seq from ops where business_id = $1', [biz.id]);
    if (accepted.length) wakeWaiters(biz.id, Number(head.rows[0].seq), ops[0].device);
    return { accepted, rejected, seq: Number(head.rows[0].seq) };
  });

  app.get('/v1/sync/wait', async (req, reply) => {
    const me = await whoami(req, reply);
    if (!me) return;
    const biz = await businessFor(me.id, req.query?.business);
    if (!biz) return fail(reply, 404, 'unknownBusiness', 'That business is not on this account.');
    const after = Number(req.query?.after || 0);
    const device = String(req.query?.device || '');
    const timeout = Math.min(Math.max(Number(req.query?.timeout || 25), 1), 25) * 1000;
    const head = await q('select coalesce(max(seq),0)::bigint as seq from ops where business_id = $1', [biz.id]);
    const now = Number(head.rows[0].seq);
    if (now > after) return { seq: now, changed: true };
    const seq = await new Promise((resolve) => {
      const set = waiters.get(biz.id) || new Set();
      waiters.set(biz.id, set);
      const w = { device };
      const done = (v) => { clearTimeout(t); set.delete(w); if (!set.size) waiters.delete(biz.id); resolve(v); };
      const t = setTimeout(() => done(null), timeout);
      w.wake = (v) => done(v);
      set.add(w);
      reply.raw.on('close', () => done(null));   // the device gave up or went away (a GET's own request 'close' fires once it is read)
    });
    return seq == null ? { seq: now, changed: false } : { seq, changed: true };
  });

  app.get('/v1/sync/pull', async (req, reply) => {
    const me = await whoami(req, reply);
    if (!me) return;
    const biz = await businessFor(me.id, req.query?.business);
    if (!biz) return fail(reply, 404, 'unknownBusiness', 'That business is not on this account.');
    if (await refuseUnpaid(reply, biz.id)) return;
    if (await refuseOldApp(req, reply, biz.id)) return;

    const since = Number(req.query?.since || 0);
    const limit = Math.min(Number(req.query?.limit || 500), 1000);

    const { rows } = await q(
      `select seq, op_id, branch_local, device_id, user_local, kind,
              client_ts, lamport, schema_v, payload, received_at
         from ops
        where business_id = $1 and seq > $2
        order by seq limit $3`,
      [biz.id, since, limit + 1],
    );

    const more = rows.length > limit;
    const page = more ? rows.slice(0, limit) : rows;

    return {
      ops: page.map((r) => ({
        seq: Number(r.seq),
        opId: r.op_id,
        business: biz.id,
        branch: r.branch_local,
        device: r.device_id,
        user: r.user_local,
        kind: r.kind,
        ts: r.client_ts,
        lamport: Number(r.lamport),
        schema: r.schema_v,
        payload: r.payload,
        receivedAt: r.received_at,
      })),
      seq: page.length ? Number(page[page.length - 1].seq) : since,
      more,
    };
  });

  app.get('/v1/sync/state', async (req, reply) => {
    const me = await whoami(req, reply);
    if (!me) return;
    const biz = await businessFor(me.id, req.query?.business);
    if (!biz) return fail(reply, 404, 'unknownBusiness', 'That business is not on this account.');
    const { rows } = await q(
      `select coalesce(max(seq),0)::bigint as seq, count(*)::int as ops,
              max(received_at) as last
         from ops where business_id = $1`,
      [biz.id],
    );
    return { seq: Number(rows[0].seq), ops: rows[0].ops, lastPush: rows[0].last, lastPull: null };
  });

  /**
   * A block of document numbers this device owns outright.
   *
   * Handed out under a transaction so two tills asking at the same moment
   * cannot be given the same range. Gaps are expected and are not an error — a
   * device that leases a hundred and sells eleven leaves a hole.
   */
  app.post('/v1/sync/numbers/lease', async (req, reply) => {
    const me = await whoami(req, reply);
    if (!me) return;
    const biz = await businessFor(me.id, req.body?.business);
    if (!biz) return fail(reply, 404, 'unknownBusiness', 'That business is not on this account.');

    const branch = String(req.body?.branch || '');
    const kind = String(req.body?.kind || 'sale');
    const size = Math.min(Math.max(Number(req.body?.size || 100), 1), 1000);

    // The device the phone names, if the server knows it; otherwise the one this
    // sign-in linked. A phone can hold an id the server never saw (it linked
    // after the last backup was taken), and that used to fail as a 500.
    const named = /^[0-9a-f-]{36}$/i.test(String(req.body?.device || '')) ? String(req.body.device) : null;
    const dev = await q(
      `select id from devices
        where account_id = $1 and revoked_at is null and (id = $2::uuid or session_id = $3)
        order by (id = $2::uuid) desc nulls last limit 1`,
      [me.id, named, me.sid],
    );
    const deviceId = dev.rows[0]?.id;
    if (!deviceId) return fail(reply, 409, 'deviceUnknown', 'This phone is not linked to the account. Sign out and sign in again.');

    const block = await tx(async (c) => {
      await c.query('select pg_advisory_xact_lock(hashtext($1))', [biz.id + branch + kind]);
      const { rows } = await c.query(
        `select coalesce(max(hi), 0)::bigint as top from number_blocks
          where business_id = $1 and branch_local = $2 and kind = $3`,
        [biz.id, branch, kind],
      );
      const lo = Number(rows[0].top) + 1;
      const hi = lo + size - 1;
      await c.query(
        `insert into number_blocks (business_id, branch_local, kind, lo, hi, device_id)
         values ($1,$2,$3,$4,$5,$6)`,
        [biz.id, branch, kind, lo, hi, deviceId],
      );
      return { lo, hi };
    });

    return { branch, kind, ...block };
  });
}
