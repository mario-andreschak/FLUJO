import type { ReactNode } from 'react';
import { act, render } from '@testing-library/react';
import { createDemoServices } from '@/frontend/chat/setup/demo/demoServices';
import { SetupServicesContext, type SetupServices } from '@/frontend/chat/setup/services';
import { createChatStore, type ChatStore } from '@/frontend/chat/store';
import { ChatStoreProvider } from '@/frontend/chat/store/react';
import { I18nProvider } from '@/frontend/contexts/I18nContext';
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
  const installation = { ...createDemoServices({ isNew }), ...services };
  let store!: ChatStore;
  const createStore = () => (store = createChatStore(new StandInNetwork(server).api(), new StandInDevice().storage()));
  const view = render(
    <I18nProvider>
      <SetupServicesContext value={installation}>
        <ChatStoreProvider create={createStore}>{part}</ChatStoreProvider>
      </SetupServicesContext>
    </I18nProvider>,
  );
  await act(async () => { await new Promise(resolve => { setTimeout(resolve, 0); }); });
  return { ...view, server, store, installation };
}
