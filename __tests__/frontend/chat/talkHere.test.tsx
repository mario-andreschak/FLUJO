/** @jest-environment ./jest.environment.jsdom.cjs */
import { act, render } from '@testing-library/react';
import { TalkHere } from '@/frontend/chat/TalkHere';
import { DetailsProvider, useDetails, type DetailsControls } from '@/frontend/chat/details/place';
import { createChatStore } from '@/frontend/chat/store';
import { ChatStoreProvider } from '@/frontend/chat/store/react';
import { I18nProvider } from '@/frontend/contexts/I18nContext';
import type { TalkTarget } from '@/frontend/chat/talk/types';
import { settle } from './chatWindow';
import { StandInDevice, StandInNetwork, StandInServer } from './standInServer';
import { letTheBrowserMeasure } from '../../helpers/browserParts';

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

  expect(onOpen).toHaveBeenCalledWith('helper');
  expect(details?.part).toBe(part);
});
