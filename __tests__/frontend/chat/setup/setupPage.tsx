import type { ReactNode } from 'react';
import { act, render } from '@testing-library/react';
import { createDemoServices } from '@/frontend/chat/setup/demo/demoServices';
import { SetupServicesContext, type SetupServices } from '@/frontend/chat/setup/services';
import { createChatStore, type ChatStore } from '@/frontend/chat/store';
import { ChatStoreProvider } from '@/frontend/chat/store/react';
import { I18nProvider } from '@/frontend/contexts/I18nContext';
import { installChangeStream } from '../../../helpers/changeStream';
import { StandInDevice, StandInNetwork, StandInServer } from '../standInServer';

export function letTheBrowserMeasure() {
  global.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
}

/** A part of the page that sets up chats, with a server that keeps the agreement and an installation that is made up. */
export async function showPart(part: ReactNode, { server = new StandInServer(), isNew = false, services = {} }: {
  server?: StandInServer;
  isNew?: boolean;
  services?: Partial<SetupServices>;
} = {}) {
  installChangeStream();
  const installation = { ...createDemoServices({ isNew }), ...services };
  const network = new StandInNetwork(server);
  let store!: ChatStore;
  const createStore = () => (store = createChatStore(network.api(), new StandInDevice().storage()));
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
