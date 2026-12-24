import { useEffect } from 'react';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { createChatStore } from '@/frontend/chat/store';
import { ChatStoreProvider } from '@/frontend/chat/store/react';
import { ChatTalk } from '@/frontend/chat/talk/ChatTalk';
import { Undos } from '@/frontend/chat/Undos';
import { I18nProvider } from '@/frontend/contexts/I18nContext';
import type { FlujoChatMessage } from '@/shared/types/chat';
import type { Matter } from '@/shared/types/chatPage';
import { settle } from '../chatWindow';
import { StandInDevice, StandInNetwork, StandInServer } from '../standInServer';
import { answers, asks } from './talkFixtures';

// These ship ESM, which Jest cannot load. The browser checks show real Markdown.
jest.mock('react-markdown', () => ({ __esModule: true, default: ({ children }: { children: string }) => children }));
jest.mock('remark-gfm', () => ({ __esModule: true, default: () => undefined }));

beforeAll(() => {
  global.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  Element.prototype.scrollIntoView = () => {};
  global.CSS = { escape: (text: string) => text } as typeof CSS;
  window.matchMedia ??= (() => ({ matches: false, addEventListener() {}, removeEventListener() {} })) as never;
});
beforeEach(() => jest.useFakeTimers());
afterEach(() => jest.useRealTimers());

export const wait = (milliseconds?: number) => act(() => settle(milliseconds));

async function openPage(server: StandInServer, device: StandInDevice) {
  const network = new StandInNetwork(server);
  const store = createChatStore(network.api(), device.storage());
  const onOpenChat = jest.fn();
  const onShow = jest.fn();
  function Page({ chat }: { chat: string }) {
    useEffect(() => store.openChat(chat), [chat]);
    return <><ChatTalk chatId={chat} onOpenChat={onOpenChat} onMoved={onOpenChat} onShow={onShow} /><Undos /></>;
  }
  const talkOf = (chat: string) => (
    <I18nProvider><ChatStoreProvider create={() => store}><Page chat={chat} /></ChatStoreProvider></I18nProvider>
  );
  const { rerender, unmount } = render(talkOf('chat'));
  await wait();
  return {
    server, network, device, store, onOpenChat, onShow,
    async showChat(chat: string) {
      rerender(talkOf(chat));
      await wait();
    },
    /** The browser throws the page away, and the person opens it again. */
    async reload() {
      await wait(2000);
      unmount();
      return openPage(server, device);
    },
  };
}

/** Two windows on one server: the one that is painted, and what another one would do. */
export async function openTalk(
  messages: FlujoChatMessage[] = [asks('1'), answers('2')], prepare?: (server: StandInServer) => void,
) {
  const server = new StandInServer();
  server.addChat({ id: 'chat', title: 'Shop', messages });
  prepare?.(server);
  return openPage(server, new StandInDevice());
}

export async function withMatter(facts: Partial<Matter>) {
  const page = await openTalk();
  const given = jest.spyOn(page.server, 'answer');
  page.server.ask('chat', 'matter', facts);
  await wait();
  return { ...page, given: () => given.mock.calls.at(-1)?.[1] };
}

type Around = { getByRole: typeof screen.getByRole };

export const click = async (name: string | RegExp, around: Around = screen) => {
  fireEvent.click(around.getByRole('button', { name }));
  await wait();
};
export const fieldOf = (label: string | RegExp) =>
  screen.getByLabelText<HTMLInputElement | HTMLTextAreaElement>(label, { selector: 'input, textarea' });
export const write = (label: string | RegExp, value: string) =>
  fireEvent.change(fieldOf(label), { target: { value } });
export const choose = (field: RegExp, option: string) => {
  fireEvent.mouseDown(screen.getByRole('combobox', { name: field }));
  fireEvent.click(screen.getByRole('option', { name: option }));
};

export const messageWith = (id: string) => document.querySelector<HTMLElement>(`[data-message="${id}"]`)!;
/** What a person can do with a message. */
export const actionsOf = async (id: string) => {
  act(() => messageWith(id).focus());
  await wait();
  return within(messageWith(id));
};
export const chooseAction = async (id: string, action: string) => {
  await click('More', await actionsOf(id));
  fireEvent.click(screen.getByRole('menuitem', { name: action }));
  await wait();
};
