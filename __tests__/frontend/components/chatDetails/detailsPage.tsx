import { act, configure, fireEvent, render } from '@testing-library/react';
import { useEffect, type ReactNode } from 'react';
import { ChatWithDetails } from '@/frontend/chat/ChatWithDetails';
import { DetailsButton } from '@/frontend/chat/details/Details';
import { useDetails, type DetailsControls } from '@/frontend/chat/details/place';
import { createChatStore } from '@/frontend/chat/store';
import { ChatStoreProvider, useChatActions } from '@/frontend/chat/store/react';
import { I18nProvider } from '@/frontend/contexts/I18nContext';
import { settle } from '../../chat/chatWindow';
import { StandInApiError, StandInDevice, StandInNetwork, StandInServer } from '../../chat/standInServer';

export const CHAT = 'a';

/** The parts are loaded when somebody opens them, and the first time that takes as long as compiling them. */
configure({ asyncUtilTimeout: 30_000 });
jest.setTimeout(60_000);
beforeEach(() => jest.useFakeTimers());
afterEach(() => jest.useRealTimers());

function responseOf(status: number, answer: unknown): Response {
  const text = typeof answer === 'string' ? answer : JSON.stringify(answer);
  return {
    ok: status < 400, status, headers: new Map([['content-type', 'application/json']]),
    text: async () => text, json: async () => JSON.parse(text),
  } as unknown as Response;
}

type Answer = unknown | ((sent: unknown, asked: URLSearchParams) => unknown);

/**
 * What the server says to the reads the panel does by itself. A path without an answer does not exist there. An answer
 * that throws a `StandInApiError` is a no of the server, and any other error a lost connection.
 */
export class StandInReads {
  readonly asked: string[] = [];
  answers: Record<string, Answer> = {};

  /** `path` is what comes after the chat, or a whole path. */
  give(path: string, answer: Answer, chat = CHAT): void {
    const [method, rest] = path.includes(' ') ? path.split(' ') : ['GET', path];
    this.answers[`${method} ${rest.startsWith('/') ? rest : `/v1/chat/conversations/${chat}${rest && `/${rest}`}`}`] = answer;
  }

  count(path: string): number {
    return this.asked.filter(asked => asked.endsWith(path)).length;
  }

  readonly fetch = async (address: RequestInfo | URL, init?: RequestInit) => {
    const { pathname, searchParams } = new URL(String(address), 'http://localhost');
    const key = `${init?.method ?? 'GET'} ${pathname}`;
    this.asked.push(key);
    const sent = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
    try {
      if (!(key in this.answers)) throw new StandInApiError('Not found', 404);
      const given = this.answers[key];
      return responseOf(200, await (typeof given === 'function' ? given(sent, searchParams) : given));
    } catch (error) {
      if (error instanceof StandInApiError) return responseOf(error.status, { error: error.message });
      throw error;
    }
  };
}

export function chatWithDetails() {
  const server = new StandInServer();
  server.addChat({ id: CHAT, title: 'My chat' });
  const reads = new StandInReads();
  global.fetch = reads.fetch;
  const device = new StandInDevice();
  const network = new StandInNetwork(server);

  async function show(props: Partial<Omit<Parameters<typeof ChatWithDetails>[0], 'children'>> = {}, talk?: ReactNode) {
    const store = createChatStore(network.api(), device.storage());
    const controls: { now?: DetailsControls } = {};
    function Opened({ chatId }: { chatId: string }) {
      const { openChat } = useChatActions();
      useEffect(() => openChat(chatId), [openChat, chatId]);
      return null;
    }
    function Head() {
      const details = useDetails();
      useEffect(() => { controls.now = details; });
      return <DetailsButton />;
    }
    const page = ({
      chatId = CHAT, renderTalk = (id: string) => <p>{`Talk of ${id}`}</p>, openSetup = () => undefined, followUp = async () => undefined, ...rest
    } = props) => (
      <I18nProvider>
        <ChatStoreProvider create={() => store}>
          <Opened chatId={chatId} />
          <ChatWithDetails chatId={chatId} renderTalk={renderTalk} openSetup={openSetup} followUp={followUp} {...rest}>
            <Head />
            {talk}
          </ChatWithDetails>
        </ChatStoreProvider>
      </I18nProvider>
    );
    let view!: ReturnType<typeof render>;
    await doing(() => { view = render(page()); });
    return {
      ...view,
      store,
      details: () => controls.now!,
      change: (next: typeof props) => doing(() => view.rerender(page(next))),
    };
  }
  return { server, network, device, reads, show };
}

/** Does something, and lets answers and words that are on their way arrive. */
export const doing = (work: () => unknown = () => undefined) => act(async () => {
  await work();
  await settle();
});

export const click = (element: Element) => doing(() => fireEvent.click(element));
export const press = (key: string, element: Element = document.activeElement!) => doing(() => fireEvent.keyDown(element, { key }));
