import { createECDH } from 'node:crypto';
import { test, expect, type Page, type Worker } from '@playwright/test';
import { flujoFor } from '../support/flujo';

const flujo = flujoFor(test);
const PIXEL = 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/150.0.0.0 Mobile Safari/537.36';

// The small browser Playwright starts by itself shows no messages.
test.use({ channel: 'chromium', viewport: { width: 390, height: 844 }, userAgent: PIXEL, isMobile: true, hasTouch: true, permissions: ['notifications'] });

/** Stands in for the maker of the phone: a browser in a test gets no address from Google. */
async function withMaker(page: Page) {
  const keys = createECDH('prime256v1');
  keys.generateKeys();
  await page.addInitScript((p256dh) => {
    let known: object | null = null;
    Object.assign(PushManager.prototype, {
      getSubscription: async () => known,
      subscribe: async (options: PushSubscriptionOptionsInit) => {
        known = {
          options: { applicationServerKey: (options.applicationServerKey as Uint8Array).buffer },
          toJSON: () => ({ endpoint: 'https://push.invalid.example/one', keys: { p256dh, auth: 'AAAAAAAAAAAAAAAAAAAAAA' } }),
          unsubscribe: async () => { known = null; return true; },
        };
        return known;
      },
    });
  }, keys.getPublicKey('base64url'));
}

const workerOf = async (page: Page): Promise<Worker> => {
  await page.evaluate(() => navigator.serviceWorker.ready.then(() => undefined));
  return page.context().serviceWorkers().find((worker) => worker.url().endsWith('/phone-worker.js'))!;
};

/**
 * Hands messages to the script of the page, as the maker of a phone does, and waits until the number on the icon is set,
 * which is the last the script does. Chromium drops a message when its list is read while the message appears.
 */
async function deliver(page: Page, worker: Worker) {
  await worker.evaluate(`self.numbers = []; Object.defineProperty(navigator, 'setAppBadge', { value: async (number) => { self.numbers.push(number); } });`);
  const devtools = await page.context().newCDPSession(page);
  const registration = new Promise<string>((resolve) => {
    devtools.on('ServiceWorker.workerRegistrationUpdated', ({ registrations }) => { if (registrations[0]) resolve(registrations[0].registrationId); });
  });
  await devtools.send('ServiceWorker.enable');
  const registrationId = await registration;
  const numbers: number[] = [];
  return async (...messages: { waiting: number; [name: string]: unknown }[]) => {
    for (const message of messages) {
      numbers.push(message.waiting);
      await devtools.send('ServiceWorker.deliverPushMessage', { origin: flujo.baseURL, registrationId, data: JSON.stringify({ web_push: 8030, ...message }) });
    }
    await expect.poll(() => worker.evaluate('self.numbers')).toEqual(numbers);
  };
}

const shown = (page: Page) => page.evaluate(async () => (await (await navigator.serviceWorker.ready).getNotifications())
  .map(({ title, body, tag, silent }) => ({ title, body, tag, silent })));

test('messages are switched on in Settings, and the phone stands in the list until it is turned off', async ({ page }) => {
  await withMaker(page);
  await page.goto(`${flujo.baseURL}/settings?section=chatNotes`);
  const tell = page.getByRole('switch', { name: 'Tell me on this phone' });
  await expect(tell).toBeEnabled();
  await expect(tell).not.toBeChecked();
  await tell.click();
  await expect(tell).toBeChecked();
  await expect(page.getByText(/^This phone, since/)).toBeVisible();
  await page.getByRole('switch', { name: 'Without the name of the chat' }).click();
  await expect.poll(async () => (await (await page.request.get(`${flujo.baseURL}/api/phones`)).json()).phones[0]?.choices.withoutName).toBe(true);
  await page.getByRole('button', { name: /^Send a message to/ }).click();
  await expect(page.getByText(/cannot be reached right now/)).toBeVisible();
  await page.getByRole('button', { name: /^Turn off the messages to/ }).click();
  await expect(tell).not.toBeChecked();
  await expect(page.getByRole('heading', { name: 'Phones that get messages' })).toHaveCount(0);
});

test('a message is shown, replaced, taken back, and a touch opens its chat', async ({ page }) => {
  // Nobody looks at the window: FLUJO takes the messages away as soon as somebody does.
  await page.addInitScript(() => { document.hasFocus = () => false; });
  await page.goto(`${flujo.baseURL}/docs`);
  const worker = await workerOf(page);
  const send = await deliver(page, worker);
  const note = { title: 'Trip to Rome', body: 'Needs you', navigate: `${flujo.baseURL}/settings?section=chatNotes`, tag: 'default/a', silent: true, app_badge: '1' };
  await send({ notification: note, waiting: 1 });
  expect(await shown(page)).toEqual([{ title: 'Trip to Rome', body: 'Needs you', tag: 'default/a', silent: true }]);
  await send({ notification: { ...note, body: 'Finished' }, waiting: 0 });
  expect(await shown(page)).toMatchObject([{ body: 'Finished' }]);

  /** Resolves to whether the script does something with the touch. */
  const touch = (address: string) => worker.evaluate<number>(`(async () => {
    const [shown] = await registration.getNotifications();
    const event = new NotificationEvent('notificationclick', { notification: shown });
    const work = [];
    Object.defineProperty(event, 'notification', { value: { close: () => shown.close(), data: ${JSON.stringify(address)} } });
    Object.defineProperty(event, 'waitUntil', { value: (task) => work.push(task) });
    dispatchEvent(event);
    await Promise.all(work);
    return work.length;
  })()`);
  expect(await touch('https://somewhere-else.example/')).toBe(0);
  await send({ notification: { ...note, tag: 'default/b' }, waiting: 1 });
  expect(await shown(page)).toMatchObject([{ tag: 'default/b' }]);
  expect(await touch(note.navigate)).toBe(1);
  await expect(page).toHaveURL(/\/settings\?section=chatNotes$/);

  await send(
    { notification: { ...note, tag: 'default/c' }, waiting: 2 },
    { close: ['default/c'], waiting: 1 },
    { notification: { ...note, tag: 'default/d' }, waiting: 1 },
    { notification: { ...note, tag: 'default/e' }, close: ['default/d'], waiting: 1 },
  );
  expect((await shown(page)).map(({ tag }) => tag)).toEqual(['default/e']);
});

test('while FLUJO cannot be reached the phone says so, and goes on by itself', async ({ page, context }) => {
  await page.goto(`${flujo.baseURL}/docs`);
  await workerOf(page);
  await expect.poll(() => page.evaluate(async () => Boolean(await caches.match('/phone-offline')))).toBe(true);
  expect(await page.evaluate(async () => (await Promise.all((await caches.keys()).map(async (name) => (await (await caches.open(name)).keys()).length))).reduce((sum, count) => sum + count, 0))).toBe(1);
  await context.setOffline(true);
  await page.goto(`${flujo.baseURL}/settings`);
  await expect(page.getByRole('heading', { name: 'FLUJO cannot be reached' })).toBeVisible();
  await context.setOffline(false);
  await expect(page.getByRole('heading', { name: 'Settings' })).toBeVisible();
});

test('what everybody can read says nothing about this FLUJO', async ({ request }) => {
  const manifest = await (await request.get(`${flujo.baseURL}/manifest.webmanifest`)).json();
  expect(manifest).toMatchObject({ name: 'FLUJO', start_url: '/', display: 'standalone' });
  for (const { src } of manifest.icons) expect((await request.get(flujo.baseURL + src)).ok()).toBe(true);
  expect(await (await request.get(`${flujo.baseURL}/phone-worker.js`)).text()).not.toMatch(/addEventListener\('message'/);
});

test('the way to the phone is found in Help, and opens nothing before people have to sign in', async ({ page }) => {
  await page.goto(`${flujo.baseURL}/settings`);
  await page.getByRole('button', { name: /^Open the menu/ }).click();
  await page.getByRole('link', { name: 'Help', exact: true }).click();
  await page.getByRole('link', { name: 'Show me how', exact: true }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Use FLUJO on your phone' })).toBeVisible();
  await expect(page.getByText('Open FLUJO from there.', { exact: false })).toHaveCount(1);
});
