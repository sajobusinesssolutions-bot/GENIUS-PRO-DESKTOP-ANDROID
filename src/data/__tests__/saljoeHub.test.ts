/**
 * This phone's side of the SALJOE Hub.
 *
 * What is worth testing is not the happy path — it is that a shop with no
 * signal is not punished for it, that the till is never blocked by our
 * marketing server, and that nothing from the shop's books ever goes up.
 */
import * as hub from '../saljoeHub';

/* A phone's storage, in memory. */
const mockStore = new Map<string, string>();
jest.mock('@react-native-async-storage/async-storage', () => ({
  __esModule: true,
  default: {
    getItem: (k: string) => Promise.resolve(mockStore.has(k) ? mockStore.get(k)! : null),
    setItem: (k: string, v: string) => { mockStore.set(k, v); return Promise.resolve(); },
    removeItem: (k: string) => { mockStore.delete(k); return Promise.resolve(); },
  },
}));

jest.mock('../authApi', () => ({ installId: () => Promise.resolve('ins_test_phone') }));
jest.mock('../appVersion', () => ({ APP_VERSION: '2.4.1' }));

/* The hub, under our control. Default: unreachable, which is the ordinary case
   in a Ugandan market and so the one most worth getting right. */
type Reply = { status: number; body: Record<string, unknown> };
let reply: (url: string, body: unknown) => Reply = () => { throw new Error('Network request failed'); };
let seen: Array<{ url: string; body: Record<string, unknown>; key?: string; auth?: string }> = [];

beforeEach(async () => {
  mockStore.clear();
  seen = [];
  reply = () => { throw new Error('Network request failed'); };
  await hub.forget();
  (global as unknown as { fetch: unknown }).fetch = jest.fn(async (url: string, init: RequestInit) => {
    const body = init?.body ? JSON.parse(String(init.body)) : {};
    const headers = (init?.headers || {}) as Record<string, string>;
    seen.push({ url: String(url).replace(hub.HUB_URL, ''), body, key: headers['x-api-key'], auth: headers.authorization });
    const r = reply(String(url).replace(hub.HUB_URL, ''), body);
    return { status: r.status, ok: r.status < 400, json: async () => r.body };
  });
});

const okReply = (extra: Record<string, unknown> = {}): typeof reply => (url) => {
  if (url === '/v1/register') return { status: 200, body: { ok: true, token: 'tok-from-hub', ...extra } };
  return { status: 200, body: { ok: true, ...extra } };
};

describe('with no signal', () => {
  it('registers anyway, and keeps it to send later', async () => {
    expect(await hub.needsRegistration()).toBe(true);

    const s = await hub.register({
      businessName: 'Offline Shop', businessType: 'hardware', district: 'Wakiso',
      contactName: 'Joan', phone: '0772123456', consent: true,
    });
    expect(s.registered).toBe(true);
    expect(await hub.needsRegistration()).toBe(false);
    expect(s.waiting).toBe(1);
    expect(s.linked).toBe(false);          // nothing is pretended about being linked
  });

  it('records the consent answer on the phone', async () => {
    await hub.register({ businessName: 'Shop', phone: '0772123456', consent: true });
    expect((await hub.state()).consents.sms).toBe(true);
  });

  it('shows no messages and no code, rather than an error', async () => {
    await hub.register({ businessName: 'Shop', phone: '0772123456', consent: true });
    expect(await hub.messages()).toEqual([]);
    const r = await hub.referral();
    expect(r.code).toBe('');
    expect(r.offline).toBe(true);
  });

  it('still turns marketing off here, and queues the news', async () => {
    await hub.register({ businessName: 'Shop', phone: '0772123456', consent: true });
    const c = await hub.setConsent('sms', false);
    expect(c.sms).toBe(false);
    expect((await hub.state()).waiting).toBe(2);
  });
});

describe('when the hub answers', () => {
  it('sends the registration, with this product key, and keeps the token', async () => {
    reply = okReply();
    const s = await hub.register({
      businessName: 'Online Shop', phone: '0700111222', consent: false, referralCode: 'ABC123',
    });
    const reg = seen.find((x) => x.url === '/v1/register');
    expect(reg).toBeTruthy();
    expect(s.waiting).toBe(0);
    expect(s.linked).toBe(true);
    expect(reg!.body.install_id).toBe('ins_test_phone');   // the app's own id, not a second one
  });

  it('sends an unticked box as a plain no', async () => {
    reply = okReply();
    await hub.register({ businessName: 'Shop', phone: '0700111222', consent: false });
    expect(seen.find((x) => x.url === '/v1/register')!.body.marketing_consent).toBe(false);
  });

  it('never sends anything from the shop\'s books', async () => {
    reply = okReply();
    await hub.register({ businessName: 'Shop', phone: '0700111222', consent: true });
    const body = seen.find((x) => x.url === '/v1/register')!.body;
    /* checked per field-name segment, not as a substring: a plain /sale/ would
       match nothing here but a plain /mark/ once matched "marketing_consent" */
    const forbidden = new Set(['sale', 'sales', 'item', 'items', 'party', 'customer', 'customers',
      'stock', 'price', 'prices', 'invoice', 'invoices', 'total', 'profit']);
    const offending = Object.keys(body).filter((k) =>
      k.split(/[^a-z]+/i).some((part) => forbidden.has(part.toLowerCase())));
    expect(offending).toEqual([]);
  });

  it('fetches the messages, and a closed one stays closed', async () => {
    reply = okReply();
    await hub.register({ businessName: 'Shop', phone: '0700111222', consent: true });
    reply = () => ({ status: 200, body: { messages: [{ id: '7', title: 'Hardware module' }] } });
    expect((await hub.messages()).map((m) => m.title)).toEqual(['Hardware module']);
    await hub.dismiss('7');
    expect(await hub.messages()).toEqual([]);
  });

  it('does not throw at the till when the hub falls over mid-session', async () => {
    reply = okReply();
    await hub.register({ businessName: 'Shop', phone: '0700111222', consent: true });
    reply = () => { throw new Error('hub fell over'); };
    await expect(hub.messages()).resolves.toEqual([]);
    await expect(hub.referral()).resolves.toMatchObject({ code: '' });
  });

  it('mints the code by asking for it', async () => {
    reply = okReply();
    await hub.register({ businessName: 'Shop', phone: '0700111222', consent: true });
    seen = [];
    reply = () => ({ status: 200, body: { code: 'ACDEFG', reward: '1 month free for you and them', progress: { signed_up: 0 } } });
    const r = await hub.referral();
    expect(seen.some((x) => x.url === '/v1/referral/code')).toBe(true);
    expect(r.code).toBe('ACDEFG');
    expect(r.reward).toMatch(/1 month free/);
  });

  it('checks in with the version, as the phone\'s own account of itself', async () => {
    reply = okReply();
    await hub.register({ businessName: 'Shop', phone: '0700111222', consent: true });
    seen = [];
    reply = okReply();
    await hub.checkin({ status: 'trial', plan: 'standard' });
    const ci = seen.find((x) => x.url === '/v1/checkin');
    expect(ci).toBeTruthy();
    expect(ci!.body.app_version).toBe('2.4.1');
    expect(ci!.body.licence_status).toBe('trial');
    expect(ci!.auth).toMatch(/^Bearer /);
  });

  it('does not check in again straight away', async () => {
    reply = okReply();
    await hub.register({ businessName: 'Shop', phone: '0700111222', consent: true });
    await hub.checkin(null);
    seen = [];
    await hub.checkin(null);
    expect(seen.some((x) => x.url === '/v1/checkin')).toBe(false);
  });
});

describe('the queue knows what is worth retrying', () => {
  it('drops a registration the hub refuses outright', async () => {
    reply = () => ({ status: 400, body: { message: 'That phone number does not look right.' } });
    await hub.register({ businessName: 'Bad', phone: '0772000000', consent: false });
    expect((await hub.state()).waiting).toBe(0);
  });

  it('keeps one the hub was merely busy for, and clears it when it answers', async () => {
    reply = () => ({ status: 503, body: { message: 'busy' } });
    await hub.register({ businessName: 'Try Again', phone: '0772000000', consent: false });
    expect((await hub.state()).waiting).toBe(1);

    reply = okReply();
    await hub.flush();
    expect((await hub.state()).waiting).toBe(0);
  });
});

describe('switched off', () => {
  it('sends nothing and shows nothing', async () => {
    reply = okReply();
    await hub.register({ businessName: 'Shop', phone: '0700111222', consent: true });
    await hub.setEnabled(false);

    seen = [];
    await hub.checkin(null);
    expect(await hub.messages()).toEqual([]);
    expect(await hub.referral()).toMatchObject({ code: '' });
    expect(seen).toEqual([]);           // silent on the wire, not merely hidden

    const s = await hub.state();
    expect(s.enabled).toBe(false);
    expect(s.needsRegistration).toBe(false);
  });
});

describe('phoneLooksRight', () => {
  it('takes a Ugandan number however it is typed', () => {
    for (const v of ['0772123456', '772123456', '+256772123456', '0772 123 456', '(0772)-123-456']) {
      expect(hub.phoneLooksRight(v)).toBe(true);
    }
  });

  it('and refuses what cannot be one', () => {
    for (const v of ['', '12', '0772', 'abc']) expect(hub.phoneLooksRight(v)).toBe(false);
  });
});
