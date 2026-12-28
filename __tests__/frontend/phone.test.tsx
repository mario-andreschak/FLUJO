/** @jest-environment ./jest.environment.jsdom.cjs */
import '@testing-library/jest-dom';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import NotificationSettings from '@/frontend/components/Settings/NotificationSettings';
import { PhoneLine } from '@/frontend/phone/PhoneLine';
import PhonePage from '@/frontend/phone/PhonePage';
import { knownWorkspaces } from '@/frontend/utils/knownWorkspaces';
import { offlinePage } from '@/frontend/phone/offlinePage';
import { installChangeStream } from '../helpers/changeStream';
import { showDetails } from '../helpers/showDetails';
import { isOnHomeScreen, nameOfPhone, phoneKind } from '@/frontend/phone/thisPhone';
import { phoneState, renew, savedPhone, turnOff, turnOn } from '@/frontend/phone/messages';

const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 Version/26.0 Mobile/15E148 Safari/604.1';
const PIXEL = 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 Chrome/150.0.0.0 Mobile Safari/537.36';
const MAC = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Version/26.0 Safari/605.1.15';
const KEY = Buffer.alloc(65, 4).toString('base64url');
const OTHER_KEY = Buffer.alloc(65, 5).toString('base64url');

const browser = (what: Record<string, unknown>) => {
  for (const [name, value] of Object.entries(what)) Object.defineProperty(navigator, name, { value, configurable: true });
};

const ADMINS_ONLY = Symbol('admins only');
let subscription: { key: string; endpoint: string } | null;
let listed: string[];
let serverKey: string;
let asked: string[];
let isAway: boolean;
let choices: Record<string, unknown>;
let others: Record<string, unknown>;

beforeEach(() => {
  localStorage.clear();
  installChangeStream();
  subscription = null;
  listed = [];
  serverKey = KEY;
  asked = [];
  isAway = false;
  others = {};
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
  globalThis.fetch = (async (address: string, { method = 'GET', body }: RequestInit = {}) => {
    asked.push(method);
    if (isAway) return { ok: false, status: 503, json: async () => ({ error: 'In English' }) };
    const other = Object.keys(others).find((start) => address.startsWith(start));
    if (other && others[other] === ADMINS_ONLY) return { ok: false, status: 403, json: async () => ({ error: 'ADMIN_REQUIRED' }) };
    if (other) return { ok: true, json: async () => others[other] };
    if (method === 'PUT') {
      listed = ['phone'];
      choices = JSON.parse(String(body)).choices;
    }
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

describe('in Settings', () => {
  const show = async () => {
    render(<NotificationSettings />);
    await act(async () => undefined);
  };
  const press = (name: string) => act(async () => { fireEvent.click(screen.getByRole('switch', { name })); });
  const goOn = () => act(async () => { await jest.advanceTimersByTimeAsync(5_000); });
  beforeEach(() => { jest.useFakeTimers(); });
  afterEach(() => {
    cleanup();
    jest.useRealTimers();
  });

  it('says why the switch is not there yet while FLUJO does not answer', async () => {
    isAway = true;
    await show();
    expect(screen.queryByRole('switch')).not.toBeInTheDocument();
    expect(screen.getAllByText('FLUJO ran into a problem (error 503). It keeps trying.')).toHaveLength(1);
    isAway = false;
    await goOn();
    expect(screen.getByRole('switch', { name: 'Tell me on this phone' })).toBeEnabled();
  });

  it('keeps trying until FLUJO has a choice, says so meanwhile, and never blames the browser', async () => {
    await show();
    await press('Tell me on this phone');
    expect(screen.getByRole('switch', { name: 'Tell me on this phone' })).toBeChecked();
    isAway = true;
    await press('Without the name of the chat');
    expect(screen.getByText('Not saved yet. FLUJO keeps trying.')).toBeInTheDocument();
    expect([savedPhone().withoutName, choices.withoutName]).toEqual([false, false]);
    isAway = false;
    await goOn();
    expect([savedPhone().withoutName, choices.withoutName]).toEqual([true, true]);
    expect(screen.queryByText('Not saved yet. FLUJO keeps trying.')).not.toBeInTheDocument();

    isAway = true;
    await press('Tell me on this phone');
    expect(screen.getByText('Not saved yet. FLUJO keeps trying.')).toBeInTheDocument();
    expect(document.body).not.toHaveTextContent('could not be turned on');
    isAway = false;
    await goOn();
    expect([phoneState(), listed, subscription]).toEqual(['off', [], null]);
  });

  it('says what the browser said when it refuses', async () => {
    await show();
    const { ready } = navigator.serviceWorker;
    Object.assign((await ready).pushManager, { subscribe: async () => { throw new Error('push service error'); } });
    await press('Tell me on this phone');
    expect(screen.getByRole('alert')).toHaveTextContent('The browser could not turn on the messages.');
    await showDetails();
    expect(screen.getByRole('alert')).toHaveTextContent('push service error');
    expect(screen.getByRole('switch', { name: 'Tell me on this phone' })).not.toBeChecked();
  });
});

describe('the way to the phone', () => {
  const show = async () => {
    browser({ userAgent: 'Mozilla/5.0 (Windows NT 10.0)', maxTouchPoints: 0 });
    render(<PhonePage />);
    await act(async () => undefined);
  };
  const home = { address: 'http://192.168.1.20:4200', isSecure: false };
  const secure = { address: 'https://flujo.example.com', isSecure: true };

  it.each([
    [home, 'Messages come only when this address begins with https.', 1],
    [secure, 'For messages turn on “Tell me on this phone” under Settings > Notifications and sound.', 0],
  ])('names the switch for messages only where it works (%j)', async (address, words, guides) => {
    others = { '/api/phones/way-in': { isOpen: true, addresses: [address] } };
    await show();
    expect(screen.getAllByText(words, { exact: false })).toHaveLength(2);
    expect(screen.queryAllByRole('heading', { name: 'For messages: a secure address' })).toHaveLength(guides);
  });

  it.each([
    [{ isOpen: true, addresses: [home] }, 'http://192.168.1.20:4200'],
    [{ isOpen: false, addresses: [] }, 'Ask the person who looks after this FLUJO to open it for the home network.'],
  ])('shows people without the right to change it the way in all the same (%j)', async (wayIn, words) => {
    knownWorkspaces.set([{ name: 'default-workspace', color: '#6656E8', isDefault: true, roots: [], may: ['edit'] }]);
    others = { '/api/phones/way-in': wayIn, '/api/network-exposure': ADMINS_ONLY };
    await show();
    expect(screen.getByText(words)).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    act(() => knownWorkspaces.set([]));
  });

  const waitsForStart = (canStartAgain: boolean) => ({
    '/api/phones/way-in': { isOpen: false, addresses: [] },
    '/api/network-exposure': { chosen: 'network', active: 'localhost', isSignInSetUp: true, installMode: 'npm' },
    '/api/update': { currentVersion: '3.52.0', canStartAgain, working: 0, stopping: 0 },
  });

  it('starts FLUJO again by itself', async () => {
    others = waitsForStart(true);
    await show();
    asked = [];
    others['/api/update'] = { currentVersion: '3.52.0', canStartAgain: true, renewal: { version: '3.52.0', isBack: false, step: 'restarting' } };
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Start FLUJO again now' })); });
    expect(asked).toContain('POST');
    expect(screen.getByText('FLUJO starts again, as 3.52.0. This page comes back by itself.')).toBeInTheDocument();
  });

  it.each([
    ['open', { chosen: 'network', active: 'network' }, true, 'Nobody has to sign in any more.', '/api/accounts/mode', { enabled: false }],
    ['open for several people', { chosen: 'network', active: 'network' }, false, 'Whoever opens it still signs in.', '/api/network-exposure', { chosen: 'localhost', startAgain: true }],
    ['only opened with the next start', { chosen: 'network', active: 'localhost' }, true, 'Nobody has to sign in any more.', '/api/accounts/mode', { enabled: false }],
  ])('closes FLUJO again in one step while it is %s', async (_state, reach, isOnlyPerson, words, address, body) => {
    others = {
      ...waitsForStart(true),
      '/api/phones/way-in': { isOpen: reach.active === 'network', addresses: [home] },
      '/api/network-exposure': { ...reach, isSignInSetUp: true, isOnlyPerson, installMode: 'npm' },
      '/api/accounts/mode': { mode: 'on', off: 'starting' },
    };
    await show();
    fireEvent.click(screen.getByRole('button', { name: 'Close FLUJO for my home network again' }));
    expect(screen.getByText(new RegExp(words))).toBeInTheDocument();
    const send = jest.spyOn(globalThis, 'fetch');
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Close it' })); });
    const [sentTo, { body: sent } = {} as RequestInit] = send.mock.calls.find(([, init]) => init?.method === 'POST' || init?.method === 'PATCH')!;
    expect([String(sentTo), JSON.parse(String(sent))]).toEqual([expect.stringContaining(address), body]);
  });

  it('opens with one step where people sign in already', async () => {
    others = { ...waitsForStart(true), '/api/network-exposure': { chosen: 'localhost', active: 'localhost', isSignInSetUp: true, installMode: 'npm' } };
    await show();
    const send = jest.spyOn(globalThis, 'fetch');
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Open FLUJO for the home network' })); });
    expect(send.mock.calls.map(([, init]) => init?.body).filter(Boolean)).toEqual([JSON.stringify({ chosen: 'network', startAgain: true })]);
  });

  it('says how to do it where nothing starts FLUJO again', async () => {
    others = waitsForStart(false);
    await show();
    expect(screen.queryByRole('button', { name: 'Start FLUJO again now' })).not.toBeInTheDocument();
    expect(screen.getByText(/Closing this page is not enough/)).toBeInTheDocument();
  });
});

it('keeps a page for the time FLUJO cannot be reached that needs nothing else and shows every text as text', () => {
  const page = offlinePage({ language: 'de', title: 'A <b> & "c"', text: 'Wieder' }, 'dark');
  expect(page).toContain('A &#60;b&#62; &#38; &#34;c&#34;');
  expect(page).toContain('color-scheme: dark');
  expect(page).not.toMatch(/src=|href=/);
});

describe('the line on the start page of a computer', () => {
  const line = () => screen.queryByRole('link', { name: 'Use FLUJO on your phone' });

  it.each([
    ['used', () => fireEvent.click(line()!)],
    ['closed', () => fireEvent.click(screen.getByRole('button', { name: 'Close' }))],
  ])('leads to the page once, and stays away after it was %s', (_what, settle) => {
    browser({ userAgent: MAC, maxTouchPoints: 0 });
    const { unmount } = render(<PhoneLine />);
    expect(line()).toHaveAttribute('href', '/phone');
    settle();
    expect(line()).not.toBeInTheDocument();
    unmount();
    render(<PhoneLine />);
    expect(line()).not.toBeInTheDocument();
  });

  it('is not there on a phone', () => {
    render(<PhoneLine />);
    expect(line()).not.toBeInTheDocument();
  });
});
