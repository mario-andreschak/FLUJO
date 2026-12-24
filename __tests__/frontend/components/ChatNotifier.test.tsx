/** Every workspace has chats of its own, so one of its windows tells about them, whatever another workspace does. */
import { act, render } from '@testing-library/react';
import ChatNotifier from '@/frontend/notifications/ChatNotifier';
import { WORKSPACE_STORAGE_KEY } from '@/frontend/utils/workspaceSelection';

const mockStart = jest.fn();
jest.mock('next/navigation', () => ({ useRouter: () => ({ push: jest.fn() }) }));
jest.mock('@/frontend/notifications/preferences', () => ({
  useNotificationPreferences: () => ({ permission: 'granted', wanted: true, sound: true }),
}));
jest.mock('@/frontend/chat/store', () => ({
  createChatStore: () => ({
    getState: () => ({ list: { loaded: false }, rows: new Map() }),
    subscribe: () => () => undefined,
    start: () => { mockStart(); return () => undefined; },
  }),
}));

let taken: Set<string>;
beforeEach(() => {
  mockStart.mockClear();
  taken = new Set();
  Object.defineProperty(navigator, 'locks', {
    configurable: true,
    value: {
      request: async (name: string, { mode }: LockOptions, whileHeld: () => unknown) => {
        if (mode === 'exclusive' && taken.has(name)) return new Promise(() => undefined);
        taken.add(name);
        return whileHeld();
      },
      query: async () => ({ held: [] }),
    },
  });
});
afterEach(() => window.localStorage.clear());

const openWindow = async (workspace: string) => {
  window.localStorage.setItem(WORKSPACE_STORAGE_KEY, workspace);
  await act(async () => { render(<ChatNotifier />); });
};

it('follows the chats of each workspace from one window', async () => {
  await openWindow('first');
  await openWindow('first');
  expect(mockStart).toHaveBeenCalledTimes(1);
  await openWindow('second');
  expect(mockStart).toHaveBeenCalledTimes(2);
});
