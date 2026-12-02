/**
 * saljoeHub.ts — this phone's side of the SALJOE Hub.
 *
 * The hub is how SALJOE TECH reaches the businesses that asked to hear about
 * new features and offers, and how a shop that recommends us is credited.
 *
 * Three rules, and they are not negotiable:
 *
 *   1. The till works offline. A phone in a Ugandan market is offline often,
 *      and that is ordinary trading, not a fault. Registration is written to
 *      AsyncStorage FIRST and sent when the network next appears.
 *   2. The till is never blocked by the hub. Every call swallows its own
 *      failures. A hub that is down, unreachable or switched off shows nothing
 *      and says nothing — a shopkeeper can do nothing about our server and
 *      should not be made to worry about it.
 *   3. Nothing from the shop's own books ever leaves. Not a sale, not a
 *      customer, not a price. What goes is who the business is, who to speak
 *      to, which version this copy runs, and what they consented to.
 *
 * It keeps its own AsyncStorage key rather than living inside the shop's DB
 * blob, for the same reason account.ts does: a restore of an old backup must
 * not re-register the business or lose the token this phone was issued.
 *
 * The install id is the one the app already has (authApi.installId). Inventing
 * a second identity here would leave the hub holding two rows for one phone.
 */
import AsyncStorage from '@react-native-async-storage/async-storage';
import { Platform } from 'react-native';
import { installId } from './authApi';
import { APP_VERSION } from './appVersion';

const STORE_KEY = 'saljoe.hub.v1';

export const HUB_URL = 'https://hub.saljoe.tech';
/* Set at build time. Without it nothing can register, and that is the safe
   failure: a build shipped without the key never reaches the hub, rather than
   reaching it wrongly. */
export const PRODUCT_KEY: string =
  (process.env.EXPO_PUBLIC_SALJOE_HUB_KEY as string | undefined) || '';

const MESSAGES_TTL = 6 * 3600 * 1000;
const CHECKIN_EVERY = 12 * 3600 * 1000;

export const CONSENT_WORDING = 'v1-2026-12';
export const CONSENT_TEXT =
  'Send me product updates and offers by SMS or WhatsApp. You can turn this off anytime in Settings.';

export type Channel = 'sms' | 'whatsapp' | 'email';

export type HubNotice = {
  id: string;
  title: string;
  body?: string;
  button_text?: string;
  button_link?: string;
};

type Queued =
  | { kind: 'register'; body: Record<string, unknown>; at: number; tries: number }
  | { kind: 'consent'; body: { channel: Channel; granted: boolean; source: string }; at: number; tries: number };

type Held = {
  token: string;
  registered: boolean;
  registeredAt: string;
  queue: Queued[];
  messages: HubNotice[];
  messagesAt: number;
  dismissed: string[];
  code: string;
  reward: string;
  progress: { signed_up?: number; paid?: number; rewarded?: number } | null;
  consents: Partial<Record<Channel, boolean>>;
  lastCheckin: number;
  lastError: string;
  enabled: boolean;
};

const blank = (): Held => ({
  token: '', registered: false, registeredAt: '',
  queue: [], messages: [], messagesAt: 0, dismissed: [],
  code: '', reward: '', progress: null, consents: {},
  lastCheckin: 0, lastError: '', enabled: true,
});

let cache: Held | null = null;

export async function read(): Promise<Held> {
  if (cache) return cache;
  try {
    const raw = await AsyncStorage.getItem(STORE_KEY);
    cache = raw ? { ...blank(), ...(JSON.parse(raw) as Partial<Held>) } : blank();
  } catch {
    cache = blank();
  }
  return cache;
}

async function write(s: Held): Promise<Held> {
  cache = s;
  try { await AsyncStorage.setItem(STORE_KEY, JSON.stringify(s)); }
  catch { /* a phone that cannot write this still has to sell */ }
  return s;
}

/* ── the wire ─────────────────────────────────────────────────────────────── */

type Answer = { status: number; body: Record<string, unknown> };

async function send(
  method: 'GET' | 'POST',
  route: string,
  body?: Record<string, unknown> | null,
  token?: string,
  timeout = 8000,
): Promise<Answer> {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeout);
  try {
    const headers: Record<string, string> = { accept: 'application/json' };
    if (body) headers['content-type'] = 'application/json';
    if (PRODUCT_KEY) headers['x-api-key'] = PRODUCT_KEY;
    if (token) headers.authorization = 'Bearer ' + token;
    const r = await fetch(HUB_URL + route, {
      method, headers, body: body ? JSON.stringify(body) : undefined, signal: ctrl.signal,
    });
    let d: Record<string, unknown> = {};
    try { d = (await r.json()) as Record<string, unknown>; } catch { /* an empty body is still an answer */ }
    return { status: r.status, body: d };
  } finally {
    clearTimeout(t);
  }
}

/* ── registration ─────────────────────────────────────────────────────────── */

export type SignupForm = {
  businessName: string;
  businessType?: string;
  district?: string;
  contactName?: string;
  role?: string;
  phone: string;
  whatsappSame?: boolean;
  whatsapp?: string;
  email?: string;
  referralCode?: string;
  consent?: boolean;
};

export async function register(form: SignupForm): Promise<ReturnType<typeof shape>> {
  const s = await read();
  const body: Record<string, unknown> = {
    install_id: await installId(),
    business_name: String(form.businessName || '').trim(),
    business_type: form.businessType || 'shop',
    district: form.district || undefined,
    contact_name: form.contactName || undefined,
    role: form.role || undefined,
    phone: String(form.phone || '').trim(),
    whatsapp_same: form.whatsappSame !== false,
    whatsapp: form.whatsapp || undefined,
    email: form.email || undefined,
    referral_code: form.referralCode || undefined,
    /* one unticked box, separate from the terms, recorded either way */
    marketing_consent: form.consent === true,
    platform: Platform.OS,
    app_version: APP_VERSION,
    source: 'genius_pro:first-run',
  };

  const agreed = form.consent === true;
  const next: Held = {
    ...s,
    registered: true,
    registeredAt: new Date().toISOString(),
    consents: { sms: agreed, whatsapp: agreed, email: agreed },
    queue: [...s.queue.filter((x) => x.kind !== 'register'), { kind: 'register', body, at: Date.now(), tries: 0 }],
  };
  await write(next);

  await flush().catch(() => null);
  return shape(await read());
}

export async function needsRegistration(): Promise<boolean> {
  const s = await read();
  return s.enabled && !s.registered;
}

/** "Not now": do not keep interrupting. */
export async function skip(): Promise<void> {
  const s = await read();
  await write({ ...s, registered: true, registeredAt: new Date().toISOString() });
}

/* ── the queue ────────────────────────────────────────────────────────────── */

/**
 * Deliver whatever is waiting.
 *
 * An item is dropped when the hub accepts it, or when the hub says the item
 * itself is wrong (a 4xx that is not about the token): retrying a malformed
 * registration for ever would never succeed and would hammer the server while
 * it failed.
 */
export async function flush(): Promise<Held> {
  const s = await read();
  if (!s.queue.length) return s;
  const keep: Queued[] = [];
  let token = s.token;
  let lastError = s.lastError;

  for (const item of s.queue) {
    try {
      const r = item.kind === 'register'
        ? await send('POST', '/v1/register', item.body, undefined)
        : await send('POST', '/v1/consent', item.body as unknown as Record<string, unknown>, token);

      if (r.status === 200) {
        if (item.kind === 'register' && typeof r.body.token === 'string' && r.body.token) token = r.body.token;
        lastError = '';
        continue;
      }
      if (r.status === 401 && item.kind === 'consent') { keep.push(item); continue; }
      if (r.status >= 400 && r.status < 500) {
        lastError = (r.body.message as string) || `The hub refused it (${r.status})`;
        continue;
      }
      keep.push({ ...item, tries: item.tries + 1 });
    } catch (e) {
      lastError = (e as Error)?.message || 'No connection';
      keep.push({ ...item, tries: item.tries + 1 });
    }
  }
  return write({ ...(await read()), queue: keep, token, lastError });
}

/* ── check-in ─────────────────────────────────────────────────────────────── */

/**
 * Tell the hub this copy is alive, and which version it runs.
 *
 * Genius POS on Android checks its licence against the account server's own
 * routes, not the hub, so what goes here is this copy's own account of itself.
 * The hub records it as such and will not let it overwrite anything it worked
 * out from a signed key.
 */
export async function checkin(licence?: { status?: string; plan?: string; trialEndsAt?: string } | null): Promise<void> {
  const s = await read();
  if (!s.enabled || !s.token) return;
  if (Date.now() - s.lastCheckin < CHECKIN_EVERY) return;
  try {
    await send('POST', '/v1/checkin', {
      platform: Platform.OS,
      app_version: APP_VERSION,
      plan: licence?.plan || undefined,
      licence_status: licence?.status || undefined,
      trial_ends_at: licence?.trialEndsAt || undefined,
    }, s.token);
    await write({ ...(await read()), lastCheckin: Date.now() });
    await flush().catch(() => null);
  } catch { /* offline: next time */ }
}

/* ── in-app messages ──────────────────────────────────────────────────────── */

const visible = (s: Held): HubNotice[] => s.messages.filter((m) => !s.dismissed.includes(String(m.id)));

export async function messages(): Promise<HubNotice[]> {
  const s = await read();
  if (!s.enabled || !s.token) return [];
  if (Date.now() - s.messagesAt < MESSAGES_TTL) return visible(s);
  try {
    const r = await send('GET', '/v1/messages', null, s.token);
    if (r.status === 200 && Array.isArray(r.body.messages)) {
      await write({ ...(await read()), messages: r.body.messages as HubNotice[], messagesAt: Date.now() });
    }
  } catch { /* the cached ones will do */ }
  return visible(await read());
}

/** A notice the shopkeeper closed stays closed. */
export async function dismiss(id: string): Promise<void> {
  const s = await read();
  const next = Array.from(new Set([...s.dismissed, String(id)])).slice(-200);
  await write({ ...s, dismissed: next });
}

/* ── referrals ────────────────────────────────────────────────────────────── */

/**
 * The referral code and how it is doing.
 *
 * ASKING is what mints it: the hub makes one the first time a business opens
 * "Invite a business", so a code exists only for a shop that meant to invite
 * somebody.
 */
export async function referral(): Promise<{ code: string; reward: string; progress: Held['progress']; offline?: boolean }> {
  const s = await read();
  if (!s.enabled || !s.token) return { code: '', reward: '', progress: null, offline: true };
  try {
    const r = await send('GET', '/v1/referral/code', null, s.token);
    if (r.status === 200 && typeof r.body.code === 'string' && r.body.code) {
      const next = await write({
        ...(await read()),
        code: r.body.code,
        reward: (r.body.reward as string) || '',
        progress: (r.body.progress as Held['progress']) || null,
      });
      return { code: next.code, reward: next.reward, progress: next.progress };
    }
  } catch { /* whatever we already hold */ }
  const held = await read();
  return { code: held.code, reward: held.reward, progress: held.progress, offline: !held.code };
}

/* ── consent ──────────────────────────────────────────────────────────────── */

/**
 * Turn one channel on or off. Saved here first and queued, so a shopkeeper who
 * switches marketing off with no network has switched it off as far as they can
 * tell, and we owe the hub the news.
 *
 * Turning it off must be at least as easy as turning it on. It is one switch.
 */
export async function setConsent(channel: Channel, granted: boolean): Promise<Held['consents']> {
  const s = await read();
  const next = await write({
    ...s,
    consents: { ...s.consents, [channel]: granted },
    queue: [
      ...s.queue.filter((x) => !(x.kind === 'consent' && x.body.channel === channel)),
      { kind: 'consent', body: { channel, granted, source: 'genius_pro:settings' }, at: Date.now(), tries: 0 },
    ],
  });
  await flush().catch(() => null);
  return (await read()).consents ?? next.consents;
}

/* ── on or off altogether ─────────────────────────────────────────────────── */

/** Off means silent on the wire, not merely hidden from the screens. */
export async function setEnabled(on: boolean): Promise<void> {
  const s = await read();
  await write({ ...s, enabled: on });
}

/* ── what a screen sees ───────────────────────────────────────────────────── */

const shape = (s: Held) => ({
  enabled: s.enabled,
  registered: s.registered,
  needsRegistration: s.enabled && !s.registered,
  linked: !!s.token,
  consents: s.consents || {},
  waiting: s.queue.length,
  code: s.code,
  reward: s.reward,
  progress: s.progress,
  consentText: CONSENT_TEXT,
  consentWording: CONSENT_WORDING,
  lastError: s.lastError,
});

export async function state() {
  return shape(await read());
}

/** Used by the tests, and by "forget this phone" in the developer screen. */
export async function forget(): Promise<void> {
  cache = null;
  try { await AsyncStorage.removeItem(STORE_KEY); } catch { /* nothing owed */ }
}

/** Uganda assumed: 0772…, 772…, +256772… and 256772… are one number. */
export function phoneLooksRight(v: string): boolean {
  const d = String(v || '').replace(/[^\d+]/g, '');
  if (d.startsWith('+')) return d.length >= 10;
  return d.replace(/^0+/, '').length >= 9;
}
