import type { ReactNode } from 'react';
import { act, configure, render } from '@testing-library/react';
import { SetupServicesContext, type SetupServices } from '@/frontend/chat/setup/services';
import { createChatStore, type ChatStore } from '@/frontend/chat/store';
import { ChatStoreProvider } from '@/frontend/chat/store/react';
import { I18nProvider } from '@/frontend/contexts/I18nContext';
import type { NewChat } from '@/shared/types/chatPage';
import { installChangeStream } from '../../../helpers/changeStream';
import { StandInDevice, StandInNetwork, StandInServer } from '../standInServer';
import { newChatOf, standInServices } from './standInServices';

/** A dialog is in the way until it has closed, and with many tests at once that takes longer than the second these waits have. */
configure({ asyncUtilTimeout: 30_000 });
jest.setTimeout(60_000);

/** A part of the page that sets up chats, with a server that keeps the agreement and an installation that is made up. */
export async function showPart(part: ReactNode, { server = new StandInServer(), device = new StandInDevice(), isNew = false, needsAgent = false, last, services = {}, prepare }: {
  server?: StandInServer;
  device?: StandInDevice;
  isNew?: boolean;
  needsAgent?: boolean;
  /** What this person chose last. */
  last?: Partial<NewChat>;
  services?: Partial<SetupServices>;
  prepare?: (network: StandInNetwork) => void;
} = {}) {
  installChangeStream();
  const parts = { ...standInServices({ isNew }), ...services };
  const installation: SetupServices = { newChat: newChatOf(parts, { last, needsAgent }), ...parts };
  const network = new StandInNetwork(server);
  prepare?.(network);
  let store!: ChatStore;
  const createStore = () => (store = createChatStore(network.api(), device.storage()));
  const view = render(
    <I18nProvider>
      <SetupServicesContext value={installation}>
        <ChatStoreProvider create={createStore}>{part}</ChatStoreProvider>
      </SetupServicesContext>
    </I18nProvider>,
  );
  await act(async () => { await new Promise(resolve => { setTimeout(resolve, 0); }); });
  return { ...view, server, network, store, installation };
}

/** The network is back, so whoever waits to try again does it now. */
export const tryAgainNow = () => act(async () => {
  window.dispatchEvent(new Event('online'));
  await new Promise(resolve => { setTimeout(resolve, 0); });
});

/** An answer of the installation that comes when the test lets it come. */
export function heldAnswer<Value>() {
  let give!: (value: Value) => void;
  const answer = new Promise<Value>(resolve => { give = resolve; });
  return { answer, give: (value: Value) => act(async () => give(value)) };
}
