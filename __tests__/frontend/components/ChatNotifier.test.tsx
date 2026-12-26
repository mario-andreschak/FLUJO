import { act, render } from '@testing-library/react';
import { chatAddress } from '@/frontend/utils/chatAddresses';
import { createChatStore } from '@/frontend/chat/store';
import { ChatStoreProvider } from '@/frontend/chat/store/react';
import ChatNotifier from '@/frontend/notifications/ChatNotifier';
import { WORKSPACE_STORAGE_KEY } from '@/frontend/utils/workspaceSelection';
import { matterOfMissing, type MissingThing } from '@/shared/types/chatPage';
import { settle } from '../chat/chatWindow';
import { StandInDevice, StandInNetwork, StandInServer } from '../chat/standInServer';
import { standInLocks } from '../../helpers/windowLocks';

const mockPush = jest.fn();
const goTo = (address: string) => window.history.replaceState(null, '', address);
jest.mock('next/navigation', () => ({
  useRouter: () => ({ push: mockPush }),
  usePathname: () => window.location.pathname,
  useSearchParams: () => new URLSearchParams(window.location.search),
}));
let mockAlways = false;
jest.mock('@/frontend/notifications/preferences', () => ({
  useNotificationPreferences: () => ({ permission: 'granted', wanted: true, always: mockAlways, sound: true }),
}));

const said: string[] = [];
const notes: Array<{ onclick?: () => void }> = [];
const looks: NotificationOptions[] = [];
beforeEach(() => {
  jest.useFakeTimers();
  standInLocks();
  said.length = 0;
  looks.length = 0;
  goTo('/models');
  mockAlways = false;
  Object.defineProperty(window, 'Notification', {
    configurable: true,
    value: class {
      onclick?: () => void;
      constructor(title: string, options: NotificationOptions) {
        said.push(title);
        looks.push(options);
        notes.push(this);
      }
      close = jest.fn();
    },
  });
  jest.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
});
afterEach(() => {
  window.localStorage.clear();
  jest.restoreAllMocks();
  jest.useRealTimers();
});

async function openWindow(server: StandInServer) {
  const store = createChatStore(new StandInNetwork(server).api(), new StandInDevice().storage());
  const view = render(<ChatStoreProvider create={() => store}><ChatNotifier /></ChatStoreProvider>);
  await act(() => settle());
  return view;
}

async function ask(server: StandInServer, chat: string) {
  await act(async () => {
    await settle(1_000);
    server.ask(chat, `question-in-${chat}`);
    await settle();
  });
}

it('tells once about a chat that needs the person, however many windows are open, also after one was closed', async () => {
  const server = new StandInServer();
  server.addChat({ id: 'a', title: 'Trip' });
  server.addChat({ id: 'b', title: 'Taxes' });
  const first = await openWindow(server);
  await openWindow(server);
  await openWindow(server);
  await ask(server, 'a');
  expect(said).toEqual(['Trip']);
  first.unmount();
  await act(() => settle());
  await ask(server, 'b');
  expect(said).toEqual(['Trip', 'Taxes']);
});

it('tells about the chats of each workspace, whatever another workspace does', async () => {
  const homes = new StandInServer();
  homes.addChat({ id: 'a', title: 'Garden' });
  const work = new StandInServer();
  work.addChat({ id: 'a', title: 'Report' });
  window.localStorage.setItem(WORKSPACE_STORAGE_KEY, 'home');
  await openWindow(homes);
  window.localStorage.setItem(WORKSPACE_STORAGE_KEY, 'work');
  await openWindow(work);
  await ask(homes, 'a');
  await ask(work, 'a');
  expect(said).toEqual(['Garden', 'Report']);
});

it('tells nothing while a window is in front, or on wish about every chat but the one on the screen', async () => {
  const server = new StandInServer();
  for (const id of ['a', 'b', 'c']) server.addChat({ id, title: `Chat ${id}` });
  jest.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
  jest.spyOn(document, 'hasFocus').mockReturnValue(true);
  goTo('/chat?conversation=a');
  const { unmount } = await openWindow(server);
  await ask(server, 'b');
  expect(said).toEqual([]);
  unmount();
  mockAlways = true;
  await openWindow(server);
  await ask(server, 'a');
  await ask(server, 'c');
  expect(said).toEqual(['Chat c']);
});

it('opens the chat it tells about on a page that can show it, also one of another machine', async () => {
  jest.spyOn(window, 'focus').mockReturnValue();
  const elsewhere = `m_${'a'.repeat(26)}~trip`;
  const server = new StandInServer();
  server.addChat({ id: 'a', title: 'Garden' });
  server.addChat({ id: elsewhere, title: 'Trip' });
  await openWindow(server);
  await ask(server, 'a');
  notes.at(-1)?.onclick?.();
  expect(mockPush).toHaveBeenLastCalledWith(chatAddress('a'));
  await ask(server, elsewhere);
  notes.at(-1)?.onclick?.();
  expect(mockPush).toHaveBeenLastCalledWith(chatAddress(elsewhere));
});

it('opens the run that waits and not a newer answer of its automation, and for an answer the newest one', async () => {
  jest.spyOn(window, 'focus').mockReturnValue();
  const server = new StandInServer();
  const run = (newest: string) => ({ source: 'schedule' as const, plannedExecutionId: 'mail', automation: { tell: 'always' as const, newest } });
  server.addChat({ id: 'answer', title: 'Mail', ...run('answer') });
  server.addChat({ id: 'waits', title: 'Mail', ...run('answer') });
  await openWindow(server);
  await ask(server, 'waits');
  notes.at(-1)?.onclick?.();
  expect(mockPush).toHaveBeenLastCalledWith(chatAddress('waits'));

  await act(async () => {
    await settle(1_000);
    server.changeRow('answer', { finishedAt: server.now() });
    await settle();
  });
  await act(async () => {
    server.addChat({ id: 'later', title: 'Mail', ...run('later') });
    server.changeRow('answer', run('later'));
    await settle();
  });
  notes.at(-1)?.onclick?.();
  expect(mockPush).toHaveBeenLastCalledWith(chatAddress('later'));
});

it('says why a chat could not finish, and has one note for an automation however often it fails', async () => {
  const server = new StandInServer();
  await openWindow(server);
  const fails = (id: string, more: object) => act(async () => {
    await settle(1_000);
    server.addChat({ id, title: id, status: 'error', finishedAt: server.now(), lastError: { message: 'x', app: { kind: 'app-silent', app: 'mail' } }, ...more });
    await settle();
  });
  await fails('Run 1', { source: 'schedule', plannedExecutionId: 'hourly' });
  await fails('Run 2', { source: 'schedule', plannedExecutionId: 'hourly' });
  await fails('Trip', { source: 'chat' });
  expect(said).toEqual(['Run 1', 'Run 2', 'Trip']);
  expect(looks.map(({ body }) => body)).toEqual(Array(3).fill('App mail does not answer'));
  const [first, second, trip] = looks.map(({ tag }) => tag);
  expect(second).toBe(first);
  expect(trip).not.toBe(first);
  expect(looks.map(look => (look as { renotify?: boolean }).renotify)).toEqual([false, false, true]);
});

it('says what needs something that was deleted, also when its name is not known any more', async () => {
  const server = new StandInServer();
  await openWindow(server);
  for (const title of ['Report writer', '']) {
    const thing: MissingThing = { kind: 'agent', id: title, automations: ['Morning', 'Noon', 'Evening'], agents: [], others: [] };
    const id = matterOfMissing(thing);
    await act(async () => {
      await settle(1_000);
      server.waits({
        id, kind: 'missing', source: 'automation', chat: id, title, text: 'Needed by: Morning', options: thing, actions: ['let-rest'], askedAt: Date.now(),
      });
      await settle();
    });
  }
  expect(said).toEqual(['Report writer', 'A deleted agent']);
  expect(looks.map(({ body }) => body)).toEqual(Array(2).fill('3 automations need another agent'));
});
