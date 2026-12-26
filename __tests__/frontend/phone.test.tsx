/** @jest-environment ./jest.environment.jsdom.cjs */
import { offlinePage } from '@/frontend/phone/offlinePage';
import { isOnHomeScreen, nameOfPhone, phoneKind } from '@/frontend/phone/thisPhone';
import { phoneState, renew, turnOff, turnOn } from '@/frontend/phone/messages';

const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 Version/26.0 Mobile/15E148 Safari/604.1';
const PIXEL = 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 Chrome/150.0.0.0 Mobile Safari/537.36';
const MAC = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Version/26.0 Safari/605.1.15';
const KEY = Buffer.alloc(65, 4).toString('base64url');
const OTHER_KEY = Buffer.alloc(65, 5).toString('base64url');

const browser = (what: Record<string, unknown>) => {
  for (const [name, value] of Object.entries(what)) Object.defineProperty(navigator, name, { value, configurable: true });
};

let subscription: { key: string; endpoint: string } | null;
let listed: string[];
let serverKey: string;
let asked: string[];

beforeEach(() => {
  localStorage.clear();
  subscription = null;
  listed = [];
  serverKey = KEY;
  asked = [];
  window.matchMedia = ((query: string) => ({ matches: false, media: query })) as never;
  Object.defineProperty(window, 'isSecureContext', { value: true, configurable: true });
  Object.assign(window, { PushManager: class {}, Notification: { permission: 'granted', requestPermission: async () => 'granted' } });
  const view = () => subscription && {
    options: { applicationServerKey: new Uint8Array(Buffer.from(subscription.key, 'base64url')).buffer },
    toJSON: () => ({ endpoint: subscription!.endpoint, keys: { p256dh: 'p', auth: 'a' } }),
    unsubscribe: async () => { subscription = null; return true; },
  };
  const registration = { pushManager: {
    getSubscription: async () => view(),
    subscribe: async ({ applicationServerKey }: { applicationServerKey: Uint8Array }) => {
      const key = Buffer.from(applicationServerKey).toString('base64url');
      subscription = { key, endpoint: `https://push.example.org/${key.slice(0, 4)}` };
      return view();
    },
  } };
  browser({ userAgent: PIXEL, maxTouchPoints: 5, standalone: undefined,
    serviceWorker: { register: async () => registration, ready: Promise.resolve(registration), getRegistration: async () => registration } });
  globalThis.fetch = (async (address: string, { method = 'GET' }: RequestInit = {}) => {
    asked.push(method);
    if (method === 'PUT') listed = ['phone'];
    if (method === 'DELETE') listed = [];
    return { ok: true, json: async () => method === 'PUT' ? { id: 'phone' } : { publicKey: serverKey, phones: listed.map((id) => ({ id })) } };
  }) as never;
});

it('knows phones and tablets, also an iPad that says it is a Mac', async () => {
  expect(phoneKind()).toBe('android');
  expect(await nameOfPhone()).toBe('Android');
  browser({ userAgent: IPHONE });
  expect([phoneKind(), await nameOfPhone()]).toEqual(['apple', 'iPhone']);
  browser({ userAgent: MAC });
  expect([phoneKind(), await nameOfPhone()]).toEqual(['apple', 'iPad']);
  browser({ maxTouchPoints: 0 });
  expect(phoneKind()).toBeUndefined();
});

it('says what stands in the way of messages', () => {
  expect(phoneState()).toBe('off');
  Object.assign(window.Notification, { permission: 'denied' });
  expect(phoneState()).toBe('refused');
  browser({ userAgent: IPHONE });
  expect(phoneState()).toBe('home-first');
  browser({ standalone: true });
  expect(isOnHomeScreen()).toBe(true);
  expect(phoneState()).toBe('refused');
  delete (window as Partial<typeof window & { PushManager: unknown }>).PushManager;
  expect(phoneState()).toBe('cannot');
  Object.defineProperty(window, 'isSecureContext', { value: false, configurable: true });
  expect(phoneState()).toBe('insecure');
});

it('turns messages on and off, and leaves them off when the person says no', async () => {
  Object.assign(window.Notification, { requestPermission: async () => 'denied' });
  await turnOn(KEY, 'en');
  expect(asked).toEqual([]);
  Object.assign(window.Notification, { requestPermission: async () => 'granted' });
  await turnOn(KEY, 'en');
  expect([phoneState(), listed, subscription?.key]).toEqual(['on', ['phone'], KEY]);
  await turnOff('phone');
  expect([phoneState(), listed, subscription]).toEqual(['off', [], null]);
});

it('stays off when it was turned off elsewhere, and comes back when FLUJO has new keys', async () => {
  await turnOn(KEY, 'en');
  listed = [];
  await renew('en');
  expect([phoneState(), listed, subscription]).toEqual(['off', [], null]);

  await turnOn(KEY, 'en');
  listed = [];
  serverKey = OTHER_KEY;
  await renew('en');
  expect([phoneState(), listed, subscription?.key]).toEqual(['on', ['phone'], OTHER_KEY]);
});

it('keeps a page for the time FLUJO cannot be reached that needs nothing else and shows every text as text', () => {
  const page = offlinePage({ language: 'de', title: 'A <b> & "c"', text: 'Wieder' }, 'dark');
  expect(page).toContain('A &#60;b&#62; &#38; &#34;c&#34;');
  expect(page).toContain('color-scheme: dark');
  expect(page).not.toMatch(/src=|href=/);
});
