/**
 * senders.js — the one door every SALJOE TECH message leaves by.
 *
 * SMS, WhatsApp and email sit behind a single send(), and the rules that matter
 * legally are enforced HERE rather than in the admin screens:
 *
 *   · marketing goes only to a contact with a current consent for that channel
 *   · nothing marketing leaves between 8pm and 8am East Africa Time
 *   · at most HUB_WEEKLY_CAP marketing messages per contact per week
 *   · every marketing SMS ends with "Reply STOP to opt out"
 *   · an opt-out is honoured from the moment it is recorded
 *
 * They live at the chokepoint on purpose. A rule enforced in the dashboard is a
 * rule a future script, a cron job or a hurried admin can walk around; a rule
 * enforced here cannot be, because there is no other way out. Service messages
 * — licence expiry, payment receipts, security notices — are a different kind
 * of message and are not consent-gated, but they are still logged.
 *
 * The provider for each channel is named in .env, so one can be swapped without
 * touching this file. Until HUB_DRY_RUN is explicitly turned off, nothing is
 * actually sent: every send is written to the log and reported as a dry run.
 * That default is deliberate — the cost of a dry run is a line in a table, and
 * the cost of the other mistake is a real message to a real customer.
 *
 * The Data Protection and Privacy Act, 2019 (Uganda) is what several of these
 * rules answer to; see the README for what is still ours to do by hand.
 */
import { q } from './db.js';
import { sendSummary, mailConfigured } from './mail.js';

export const CHANNELS = new Set(['sms', 'whatsapp', 'email', 'in_app']);

/* Marketing is what needs consent; service is what the customer is owed
   whether they want our offers or not (their licence is expiring, their
   payment arrived, somebody signed in to their account). */
export const KINDS = new Set(['marketing', 'service']);

const WEEKLY_CAP = Number(process.env.HUB_WEEKLY_CAP || 2);
const QUIET_FROM = Number(process.env.HUB_QUIET_FROM || 20);   // 8pm EAT
const QUIET_TO = Number(process.env.HUB_QUIET_TO || 8);        // 8am EAT
const STOP_LINE = 'Reply STOP to opt out';

/** Dry run unless it has been explicitly switched off. Read per call, so a test
 *  or the admin console can change it without a restart. */
export const dryRun = () => String(process.env.HUB_DRY_RUN ?? '1') !== '0';

/* ── East Africa Time ──────────────────────────────────────────────────────
   EAT is UTC+3 all year: Uganda keeps no daylight saving, so the hour can be
   taken from the UTC hour without a timezone library. */
export const eatHour = (at = new Date()) => (at.getUTCHours() + 3) % 24;

/** Is this inside the hours we have said we will not send marketing in? */
export function inQuietHours(at = new Date()) {
  const h = eatHour(at);
  return QUIET_FROM > QUIET_TO ? (h >= QUIET_FROM || h < QUIET_TO) : (h >= QUIET_FROM && h < QUIET_TO);
}

/** The next moment marketing may go out, for scheduling rather than refusing. */
export function afterQuietHours(at = new Date()) {
  if (!inQuietHours(at)) return new Date(at);
  const out = new Date(at);
  /* 8am EAT is 5am UTC */
  out.setUTCMinutes(0, 0, 0);
  while (inQuietHours(out)) out.setUTCHours(out.getUTCHours() + 1);
  return out;
}

/* ── Consent ──────────────────────────────────────────────────────────────
   hub_consents is an append-only history, because "when did they agree, to
   what wording, and where" is the question we would have to answer. The
   current position is the newest row for that contact and channel. */
export async function hasConsent(contactId, channel) {
  const r = await q(
    `select granted, withdrawn_at from hub_consents
      where contact_id = $1 and channel = $2 and purpose = 'marketing'
      order by at desc, id desc limit 1`, [contactId, channel]);
  const row = r.rows[0];
  return !!row && !!row.granted && !row.withdrawn_at;
}

/** How many marketing messages this contact has had in the last seven days. */
export async function sentThisWeek(contactId) {
  const r = await q(
    `select count(*)::int n from hub_message_log
      where contact_id = $1 and kind = 'marketing' and status in ('sent','dry_run')
        and at > now() - interval '7 days'`, [contactId]);
  return Number(r.rows[0] && r.rows[0].n) || 0;
}

/* ── The providers ────────────────────────────────────────────────────────
   Each returns { ok, detail } and knows nothing of consent or hours. A channel
   with no provider configured reports itself unconfigured rather than throwing,
   so a half-configured server still runs and still says why nothing went. */
const providers = {
  async sms(to, body) {
    const url = process.env.SMS_GATEWAY_URL;
    if (!url) return { ok: false, detail: 'no SMS provider configured (SMS_GATEWAY_URL)' };
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...(process.env.SMS_GATEWAY_KEY ? { authorization: `Bearer ${process.env.SMS_GATEWAY_KEY}` } : {}) },
      body: JSON.stringify({ to, message: body, from: process.env.SMS_SENDER_ID || 'SALJOE' }),
    });
    return { ok: res.ok, detail: res.ok ? 'sent' : `gateway said ${res.status}` };
  },

  async whatsapp(to, body, { template, variables } = {}) {
    const id = process.env.WHATSAPP_PHONE_ID, token = process.env.WHATSAPP_TOKEN;
    if (!id || !token) return { ok: false, detail: 'no WhatsApp provider configured (WHATSAPP_PHONE_ID, WHATSAPP_TOKEN)' };
    /* A business-started WhatsApp message must use a template Meta has
       approved; free text is only allowed inside a 24-hour window the customer
       opened. We never rely on that window, so a template is required. */
    if (!template) return { ok: false, detail: 'WhatsApp needs an approved template for a business-started message' };
    const res = await fetch(`https://graph.facebook.com/v21.0/${id}/messages`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
      body: JSON.stringify({
        messaging_product: 'whatsapp', to,
        type: 'template',
        template: {
          name: template,
          language: { code: process.env.WHATSAPP_LANG || 'en' },
          ...(variables && variables.length
            ? { components: [{ type: 'body', parameters: variables.map((v) => ({ type: 'text', text: String(v) })) }] }
            : {}),
        },
      }),
    });
    return { ok: res.ok, detail: res.ok ? 'sent' : `WhatsApp said ${res.status}` };
  },

  async email(to, body, { subject } = {}) {
    if (!mailConfigured()) return { ok: false, detail: 'no SMTP configured' };
    await sendSummary(to, subject || 'SALJOE TECH', body);
    return { ok: true, detail: 'sent' };
  },

  /* in_app is not pushed anywhere: the app asks for its messages when it next
     checks in, so "sending" one is recording that it is due. */
  async in_app() { return { ok: true, detail: 'queued for the app to collect' }; },
};

/**
 * Send one message, or say why it was not sent. Never throws for a refusal:
 * a refusal is an outcome worth logging, not an error worth losing.
 *
 * @param {object} m
 * @param {'sms'|'whatsapp'|'email'|'in_app'} m.channel
 * @param {'marketing'|'service'} m.kind
 * @param {string} m.to            the number (E.164) or address
 * @param {string} m.body
 * @param {number} [m.contactId]   required for marketing: consent hangs off it
 * @param {number} [m.campaignId]
 * @param {string} [m.subject]     email
 * @param {string} [m.template]    WhatsApp: the approved template's name
 * @param {string[]} [m.variables] WhatsApp: that template's body variables
 * @param {Date}  [m.at]           for tests; defaults to now
 * @returns {Promise<{sent: boolean, status: string, detail: string}>}
 */
export async function send(m) {
  const { channel, kind, to, body, contactId = null, campaignId = null } = m;
  const at = m.at || new Date();
  let text = String(body || '');

  /* `text` below, not `body`: the opt-out line is appended before sending, and
     a log that shows the draft rather than the message is no audit trail at
     all — it would show something the customer never received. */
  const log = async (status, detail) => {
    await q(`insert into hub_message_log (campaign_id, contact_id, channel, kind, to_addr, body, status, detail, at)
             values ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
      [campaignId, contactId, channel, kind, String(to || '').slice(0, 200), String(text ?? body ?? '').slice(0, 4000), status, detail ? String(detail).slice(0, 400) : null, at]);
    return { sent: status === 'sent' || status === 'dry_run', status, detail: detail || '' };
  };

  if (!CHANNELS.has(channel)) return log('refused', 'unknown channel');
  if (!KINDS.has(kind)) return log('refused', 'a message is either marketing or service');
  if (!to && channel !== 'in_app') return log('refused', 'nobody to send it to');



  if (kind === 'marketing') {
    if (!contactId) return log('refused', 'marketing needs a contact, so consent can be checked');
    if (!(await hasConsent(contactId, channel))) return log('refused', `no current consent for ${channel}`);
    if (inQuietHours(at)) return log('refused', 'quiet hours (8pm–8am East Africa Time)');
    const already = await sentThisWeek(contactId);
    if (already >= WEEKLY_CAP) return log('refused', `already had ${already} marketing message(s) this week (cap ${WEEKLY_CAP})`);
    /* the opt-out line is part of the message, not a line in the template
       somebody can forget */
    if (channel === 'sms' && !text.toLowerCase().includes('stop')) text = `${text}\n${STOP_LINE}`;
  }

  if (dryRun()) return log('dry_run', 'HUB_DRY_RUN is on — nothing left the server');

  try {
    const r = await providers[channel](to, text, m);
    return await log(r.ok ? 'sent' : 'failed', r.detail);
  } catch (e) {
    return await log('failed', e && e.message);
  }
}

/** What a segment would cost to reach, without sending: the dashboard's
 *  "this reaches N people" figure, counted by the same rules as the send. */
export async function reachable(contactIds, channel, at = new Date()) {
  if (inQuietHours(at)) return { n: 0, why: 'quiet hours' };
  let n = 0;
  for (const id of contactIds) {
    if (!(await hasConsent(id, channel))) continue;
    if ((await sentThisWeek(id)) >= WEEKLY_CAP) continue;
    n++;
  }
  return { n, why: null };
}

export const limits = { WEEKLY_CAP, QUIET_FROM, QUIET_TO, STOP_LINE };
