/** Shows the messages of this FLUJO on a phone, and one page of its own while FLUJO cannot be reached. */
const UNREACHABLE = [502, 504, 530];

const closeShown = async (tag) => {
  for (const note of await self.registration.getNotifications({ tag })) note.close();
};

const count = async (waiting) => {
  await self.navigator.setAppBadge?.(waiting)?.catch(() => undefined);
};

async function tell({ notification, close = [], waiting }) {
  if (notification) {
    const { title, body, tag, silent, navigate } = notification;
    await self.registration.showNotification(title, {
      body, tag, silent, renotify: true, icon: '/icons/app-192.png', badge: '/icons/message-96.png', data: navigate,
    });
  }
  for (const tag of close) await closeShown(tag);
  await count(waiting);
}

/** One after the other: a message that takes another one back must not overtake it. */
let earlier = Promise.resolve();
function tellInTurn(message) {
  const told = earlier.then(() => tell(message));
  earlier = told.catch(() => undefined);
  return told;
}

async function open(address) {
  const windows = await self.clients.matchAll({ type: 'window' });
  const shown = windows.find((window) => window.focused) ?? windows.find((window) => window.visibilityState === 'visible') ?? windows[0];
  try {
    const window = await shown?.navigate(address);
    if (window) return await window.focus().catch(() => window);
  } catch {
    // A window this script does not have yet cannot be sent anywhere.
  }
  return self.clients.openWindow(address);
}

async function openPage(request) {
  const unreachable = () => caches.match('/phone-offline');
  try {
    const answer = await fetch(request);
    return UNREACHABLE.includes(answer.status) ? await unreachable() ?? answer : answer;
  } catch (error) {
    const page = await unreachable();
    if (page) return page;
    throw error;
  }
}

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (event) => event.waitUntil(self.clients.claim()));
self.addEventListener('push', (event) => event.waitUntil(tellInTurn(event.data.json())));
self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const address = new URL(event.notification.data, self.location.origin);
  if (address.origin === self.location.origin) event.waitUntil(open(address.href));
});
self.addEventListener('fetch', (event) => {
  if (event.request.mode === 'navigate' && event.request.destination === 'document') event.respondWith(openPage(event.request));
});
