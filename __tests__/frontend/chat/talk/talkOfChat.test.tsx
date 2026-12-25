/** @jest-environment ./jest.environment.jsdom.cjs */
import { act, fireEvent, render, screen } from '@testing-library/react';
import { TalkOfChat } from '@/frontend/chat/talk/TalkOfChat';
import { ChatStoreProvider } from '@/frontend/chat/store/react';
import { I18nProvider } from '@/frontend/contexts/I18nContext';
import type { FlujoChatMessage } from '@/shared/types/chat';
import { openWindow, settle } from '../chatWindow';
import { StandInServer } from '../standInServer';
import { answers, asks, calls, results } from './talkFixtures';
import { letTheBrowserMeasure } from '../../../helpers/browserParts';

// These ship ESM, which Jest cannot load. The browser checks show real Markdown.
jest.mock('react-markdown', () => ({ __esModule: true, default: ({ children }: { children: string }) => children }));
jest.mock('remark-gfm', () => ({ __esModule: true, default: () => undefined }));

beforeAll(letTheBrowserMeasure);

const lineHeight = 20;
const view = 6 * lineHeight;

/** Every message and every gap is one line, and the view shows six of them. */
beforeEach(() => {
  jest.useFakeTimers();
  const lines = () => [...document.querySelectorAll('[data-message], [data-gap]')];
  const scroller = () => screen.getByTestId('talk-scroller');
  jest.spyOn(Element.prototype, 'clientHeight', 'get').mockReturnValue(view);
  jest.spyOn(Element.prototype, 'scrollHeight', 'get').mockImplementation(() => lines().length * lineHeight);
  jest.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function rect(this: Element) {
    if (this === scroller()) return { top: 0, bottom: view, height: view } as DOMRect;
    const own = lines().flatMap((element, index) => this.contains(element) ? [index] : []);
    const top = (own[0] ?? 0) * lineHeight - scroller().scrollTop;
    return { top, bottom: top + own.length * lineHeight, height: own.length * lineHeight } as DOMRect;
  });
});
afterEach(() => {
  jest.restoreAllMocks();
  jest.useRealTimers();
});

async function openTalk(messages: FlujoChatMessage[], change: (server: StandInServer) => void = () => {}) {
  const server = new StandInServer();
  server.addChat({ id: 'a', messages });
  server.addChat({ id: 'b', messages: [asks('1')] });
  change(server);
  const page = await openWindow(server, { chat: 'a' });
  const talk = (chatId: string) => (
    <I18nProvider>
      <ChatStoreProvider create={() => page.store}><TalkOfChat chatId={chatId} onAction={() => {}} /></ChatStoreProvider>
    </I18nProvider>
  );
  const view = render(talk('a'));
  await act(() => settle(1000));
  return {
    server,
    page,
    goTo: async (chatId: string) => {
      act(() => page.store.openChat(chatId));
      view.rerender(talk(chatId));
      await act(() => settle(1000));
    },
    held: () => page.messages('a').length,
  };
}

const work = (steps: number) => [
  asks('1', 'Go through all of it'),
  ...Array.from({ length: steps }, (_, at) => [calls(`${at * 2 + 2}`, `c${at}`), results(`${at * 2 + 3}`, `c${at}`)]).flat(),
];
const newSince = () => screen.queryByText('New since your last visit');

describe('the talk of a chat', () => {
  it('shows the question and the answer of 10,000 steps at once and reads no page of the folded work', async () => {
    const { page, held } = await openTalk([...work(10_000), answers('20002', 'All done')]);
    expect(screen.getByText('Go through all of it')).toBeTruthy();
    expect(screen.getByText('All done')).toBeTruthy();
    expect(screen.getByRole('button', { name: /10,000 steps/ }).getAttribute('aria-expanded')).toBe('false');
    expect(page.network.count('messages')).toBe(1);
    expect(held()).toBeLessThanOrEqual(120);
  });

  it('holds only a few messages of live work, however long it goes on', async () => {
    const { page, held, server } = await openTalk(work(200), server => server.startRun('a'));
    for (let step = 200; step < 400; step += 1) {
      server.addMessage('a', calls(`${step * 2 + 2}`, `c${step}`));
      server.addMessage('a', results(`${step * 2 + 3}`, `c${step}`));
      if (step % 10 === 0) await act(() => settle());
    }
    await act(() => settle(1000));
    const [earlier, together] = [/^(\d+) earlier steps/, /^Read a\.ts · (\d+) times/]
      .map(name => Number(name.exec(screen.getByRole('button', { name }).textContent!)![1]));
    expect(earlier + together).toBe(400);
    expect(screen.getByText('Go through all of it')).toBeTruthy();
    expect(page.network.count('messages')).toBe(1);
    expect(held()).toBeLessThan(300);
  });

  it('says what is new since the person was here, and nothing when they read it to the end', async () => {
    const { server, goTo } = await openTalk([asks('1'), answers('2', 'First')]);
    expect(newSince()).toBeNull();
    server.addMessage('a', answers('3', 'Second'));
    await act(() => settle(1000));
    await goTo('b');
    await goTo('a');
    expect(newSince()).toBeNull();

    await goTo('b');
    server.addMessage('a', answers('4', 'Third'));
    await act(() => settle(1000));
    await goTo('a');
    const third = screen.getByText('Third');
    expect(newSince()!.compareDocumentPosition(third) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(newSince()!.compareDocumentPosition(screen.getByText('Second')) & Node.DOCUMENT_POSITION_PRECEDING).toBeTruthy();

    await goTo('b');
    await goTo('a');
    expect(newSince()).toBeNull();
  });

  it('opens where the news begins, also when there is more of it than one page', async () => {
    const talk = Array.from({ length: 300 }, (_, at) => at % 2 ? answers(`${at}`, `Answer ${at}`) : asks(`${at}`, `Question ${at}`));
    const { page } = await openTalk(talk, server => server.setSeen('a', '101'));
    expect(newSince()!.compareDocumentPosition(screen.getByText('Question 102')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(page.network.count('openChat')).toBe(2);
    expect(screen.queryByText('Answer 299')).toBeNull();
  });

  it('goes to the message the person sends, also when they have marked some text', async () => {
    const talk = Array.from({ length: 30 }, (_, at) => at % 2 ? answers(`${at}`, `Answer ${at}`) : asks(`${at}`));
    const { page } = await openTalk(talk);
    const scroller = screen.getByTestId('talk-scroller');
    act(() => {
      getSelection()!.selectAllChildren(screen.getByText('Answer 27'));
      scroller.scrollTop = 100;
      fireEvent.scroll(scroller);
    });
    expect(screen.getByRole('button', { name: 'Go to the end' })).toBeTruthy();
    act(() => { page.store.send('a', { text: 'And now?', when: 'now' }); });
    await act(() => settle());
    expect(getSelection()!.isCollapsed).toBe(false);
    expect(scroller.scrollTop + scroller.clientHeight).toBe(scroller.scrollHeight);
  });
});
