/** @jest-environment ./jest.environment.jsdom.cjs */
import { act, render, screen, waitFor } from '@testing-library/react';
import { ChatPage } from '@/frontend/chat/ChatPage';
import { TalkHere } from '@/frontend/chat/TalkHere';
import { DetailsProvider, useDetails, type DetailsControls } from '@/frontend/chat/details/place';
import { createChatStore } from '@/frontend/chat/store';
import { ChatStoreProvider } from '@/frontend/chat/store/react';
import { I18nProvider } from '@/frontend/contexts/I18nContext';
import type { TalkTarget } from '@/frontend/chat/talk/types';
import { settle } from './chatWindow';
import { StandInDevice, StandInNetwork, StandInServer } from './standInServer';
import { letTheBrowserMeasure } from '../../helpers/browserParts';
import { stubMatchMedia } from '../../helpers/scrollStub';

jest.mock('next/navigation', () => jest.requireActual('../components/chatList/navigation'));
jest.mock('@/frontend/components/UsageSignalNotice', () => ({ __esModule: true, default: () => null }));
jest.mock('@/frontend/lazy', () => ({
  ...jest.requireActual('@/frontend/lazy'),
  lazyOptional: () => Object.assign(() => null, { bring: async () => true }),
}));

let mockShow: ((target: TalkTarget) => Promise<void>) | undefined;
jest.mock('@/frontend/chat/talk/lazily', () => ({
  ChatTalk: ({ onShow }: { onShow: (target: TalkTarget) => Promise<void> }) => {
    mockShow = onShow;
    return null;
  },
}));

beforeAll(letTheBrowserMeasure);
beforeEach(() => jest.useFakeTimers());
afterEach(() => jest.useRealTimers());

it.each([
  [{ kind: 'files' } as const, 'files'],
  [{ kind: 'people' } as const, 'progress'],
  [{ kind: 'test' } as const, 'steps'],
])('opens the helper itself before showing %j from its talk in Details', async (target, part) => {
  const server = new StandInServer();
  server.addChat({ id: 'parent' });
  server.addChat({ id: 'helper' });
  const store = createChatStore(new StandInNetwork(server).api(), new StandInDevice().storage());
  const onOpen = jest.fn();
  let details: DetailsControls | undefined;
  function Place() {
    details = useDetails();
    return null;
  }
  render(
    <I18nProvider>
      <ChatStoreProvider create={() => store}>
        <DetailsProvider chatId="parent">
          <TalkHere
            chatId="helper"
            isInPanel
            onOpen={onOpen}
            onFollowUp={async () => undefined}
          />
          <Place />
        </DetailsProvider>
      </ChatStoreProvider>
    </I18nProvider>,
  );

  await act(async () => {
    await mockShow!(target);
    await settle();
  });

  expect(onOpen).toHaveBeenCalledWith('helper', undefined, part);
  expect(details?.part).toBe('progress');
});

it('opens the helper and its requested Details part together on a phone', async () => {
  const restoreMedia = stubMatchMedia(query => query.includes('max-width'));
  const OriginalEventSource = globalThis.EventSource;
  globalThis.EventSource = class {
    onerror = null;
    addEventListener() {}
    close() {}
  } as unknown as typeof EventSource;
  let unmount: () => void = () => undefined;
  window.history.replaceState(null, '', '/chat?conversation=parent');
  window.localStorage.clear();
  const placeOf = { path: [{ kind: 'file', id: 'old.md', title: 'old.md' }], apps: [] };
  window.sessionStorage.setItem('flujo-chat-details-place', JSON.stringify({ helper: placeOf }));
  try {
    const server = new StandInServer();
    server.addChat({ id: 'parent' });
    server.addChat({ id: 'helper', parentConversationId: 'parent' });
    const store = createChatStore(new StandInNetwork(server).api(), new StandInDevice().storage());
    ({ unmount } = render(
      <I18nProvider>
        <ChatStoreProvider create={() => store}>
          <ChatPage />
        </ChatStoreProvider>
      </I18nProvider>,
    ));
    await act(async () => { await settle(); });
    const parentShow = mockShow!;

    await act(async () => {
      await parentShow({ kind: 'chat', id: 'helper', title: 'Helper' });
      await settle();
    });
    await waitFor(() => expect(mockShow).not.toBe(parentShow));

    await act(async () => {
      await mockShow!({ kind: 'files' });
      await settle();
    });

    await waitFor(() => expect(new URLSearchParams(window.location.search)).toEqual(
      new URLSearchParams({ conversation: 'helper', details: 'files' }),
    ));
    expect(screen.getByRole<HTMLElement>('complementary', { name: 'Details' }).hidden).toBe(false);
    expect(JSON.parse(window.sessionStorage.getItem('flujo-chat-details-place')!).helper.path).toEqual([]);
  } finally {
    unmount();
    restoreMedia();
    if (OriginalEventSource) globalThis.EventSource = OriginalEventSource;
    else Reflect.deleteProperty(globalThis, 'EventSource');
  }
});
