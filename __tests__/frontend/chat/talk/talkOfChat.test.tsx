/** @jest-environment ./jest.environment.jsdom.cjs */
import memoize from 'lodash/memoize';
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
let view: number;

/** Every message and every gap is one line, and the view shows six of them. */
beforeEach(() => {
  view = 6 * lineHeight;
  jest.useFakeTimers();
  let found: { lines: Element[]; scroller: Element } | undefined;
  const changes = new MutationObserver(() => { found = undefined; });
  changes.observe(document, { subtree: true, childList: true, attributes: true });
  const page = () => {
    if (changes.takeRecords().length) found = undefined;
    return found ??= {
      lines: [...document.querySelectorAll('[data-message], [data-gap]')], scroller: screen.getByTestId('talk-scroller'),
    };
  };
  jest.spyOn(Element.prototype, 'clientHeight', 'get').mockImplementation(() => view);
  jest.spyOn(Element.prototype, 'scrollHeight', 'get').mockImplementation(() => page().lines.length * lineHeight);
  jest.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function rect(this: Element) {
    const { lines, scroller } = page();
    if (this === scroller) return { top: 0, bottom: view, height: view } as DOMRect;
    const at = lines.indexOf(this);
    const own = at < 0 ? lines.flatMap((element, index) => this.contains(element) ? [index] : []) : [at];
    const top = (own[0] ?? 0) * lineHeight - scroller.scrollTop;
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
  const openedAt = memoize((chatId: string) => server.talk(chatId).messages.at(-1)!.timestamp);
  const talk = (chatId: string) => (
    <I18nProvider>
      <ChatStoreProvider create={() => page.store}><TalkOfChat chatId={chatId} openedAt={openedAt(chatId)} onAction={() => {}} /></ChatStoreProvider>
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
  it('stands at its end when a message is sent before the chat is there, wherever the person stopped reading', async () => {
    const talk = Array.from({ length: 300 }, (_, at) => at % 2 ? answers(`${at}`, `Answer ${at}`) : asks(`${at}`));
    const { page, goTo } = await openTalk([asks('1')], on => { on.addChat({ id: 'old', messages: talk }); });
    page.store.setReadingPlace('old', { messageId: '20', offset: 0 });
    page.network.held = [];
    await goTo('old');
    act(() => { page.store.send('old', { text: 'Sent before', when: 'now' }); });
    await act(() => settle());
    expect(screen.getByText('Sent before')).toBeTruthy();

    page.network.release();
    await act(() => settle(1000));

    const scroller = screen.getByTestId('talk-scroller');
    expect(screen.getByText('Answer 299')).toBeTruthy();
    expect(screen.getByText('Sent before')).toBeTruthy();
    expect(scroller.scrollTop).toBe(scroller.scrollHeight - view);
  });

  it('shows the question and the answer of 10,000 steps at once and reads no page of the folded work', async () => {
    const { page, held } = await openTalk([...work(10_000), answers('20002', 'All done')]);
    expect(screen.getByText('Go through all of it')).toBeTruthy();
    expect(screen.getByText('All done')).toBeTruthy();
    expect(screen.getByRole('button', { name: /10,000 actions/ }).getAttribute('aria-expanded')).toBe('false');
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
    const [earlier, together] = [/^(\d+) earlier actions/, /^Read a\.ts · (\d+) times/]
      .map(name => Number(name.exec(screen.getByRole('button', { name }).textContent!)![1]));
    expect(earlier + together).toBe(400);
    expect(screen.getByText('Go through all of it')).toBeTruthy();
    expect(page.network.count('messages')).toBe(1);
    expect(held()).toBeLessThan(300);
  });

  it('goes to the beginning and to the end of 1,000 messages with one key, and reads one page for it', async () => {
    const talk = Array.from({ length: 1_000 }, (_, at) => at % 2 ? answers(`${at}`, `Answer ${at}`) : asks(`${at}`, `Question ${at}`));
    const { page, held } = await openTalk(talk);
    const scroller = screen.getByTestId('talk-scroller');
    const press = async (key: string) => {
      fireEvent.keyDown(document.activeElement!, { key });
      await act(() => settle(1000));
    };
    act(() => screen.getByText('Answer 999').closest<HTMLElement>('[data-message]')!.focus());
    await press('Home');
    expect(scroller.scrollTop).toBe(0);
    expect(screen.getByText('Question 0')).toBeTruthy();
    expect(page.network.count('messages')).toBe(1);
    await press('End');
    expect(screen.getByText('Answer 999')).toBeTruthy();
    expect(scroller.scrollTop).toBe(scroller.scrollHeight - view);
    expect(held()).toBeLessThan(300);
  });

  describe('steps of one kind', () => {
    const buttons = (name: RegExp) =>
      [...document.querySelectorAll('button')].filter(({ textContent }) => name.test(textContent));
    const press = async (name: RegExp) => {
      fireEvent.click(buttons(name)[0]);
      await act(() => settle(1000));
    };
    const scrollTo = async (top: number) => {
      const scroller = screen.getByTestId('talk-scroller');
      act(() => {
        scroller.scrollTop = Math.min(Math.max(top, 0), scroller.scrollHeight - view);
        fireEvent.scroll(scroller);
      });
      await act(() => settle(200));
      return scroller.scrollTop;
    };
    const group = /^Read a\.ts · \d+ times/;
    const closed = () => buttons(group).filter(line => line.getAttribute('aria-expanded') === 'false').map(line => line.textContent);

    it.each([300, 10_000])('are one line for %i of them without reading them all', async steps => {
      const { page, held } = await openTalk([...work(steps), answers('30000', 'All done')]);
      await press(/ actions/);
      const reads = page.network.count('messages');
      await act(() => settle(30_000));
      expect(page.network.count('messages')).toBe(reads);
      expect(reads).toBeLessThan(6);
      expect(held()).toBeLessThan(400);
      const [line, ...others] = buttons(group);
      expect(others).toEqual([]);
      const [, together, between] = /· ([\d,]+) times([\d,]+) more actions in between/.exec(line.textContent!)!
        .map(count => Number(count.replaceAll(',', '')));
      expect(together + between).toBe(steps);
    });

    it('stay open while the person reads through them, and closed once they were closed', async () => {
      const { held } = await openTalk([...work(100), answers('30000', 'All done')]);
      view = 2 * lineHeight;
      await press(/100 actions/);
      await press(group);
      let isAt = await scrollTo(Infinity);
      const seen = new Set<string>();
      while (isAt > 0) {
        isAt = await scrollTo(isAt - 2 * view);
        expect(closed()).toEqual([]);
        document.querySelectorAll<HTMLElement>('[data-message]').forEach(({ dataset }) => seen.add(dataset.message!.split(' ')[0]));
      }
      expect(seen.size).toBe(102);
      expect(held()).toBeLessThan(202);
      for (let step = 0; step < 12; step += 1) {
        isAt = await scrollTo(isAt + 2 * view);
        expect(closed()).toEqual([]);
      }
      expect(buttons(group)).toHaveLength(1);
      await press(group);
      await scrollTo(0);
      await scrollTo(Infinity);
      expect(closed()).toHaveLength(1);
      expect(buttons(group)).toHaveLength(1);
    });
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
    const talk = Array.from({ length: 300 }, (_, at) => at % 2
      ? answers(`${at}`, `Answer ${at}`)
      : asks(`${at}`, `Question ${at}`, { writtenBy: { id: 'anna', name: 'Anna' } }));
    const { page } = await openTalk(talk, server => server.setSeen('a', '101'));
    expect(newSince()!.compareDocumentPosition(screen.getByText('Question 102')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(page.network.count('openChat')).toBe(2);
    expect(screen.queryByText('Answer 299')).toBeNull();
  });

  it('opens at the begin of an answer that came after the person sent their message and left at once, also after a reload', async () => {
    const { server, page, goTo } = await openTalk([asks('1'), answers('2', 'First')]);
    page.store.send('a', { text: 'And now?', when: 'now' });
    await goTo('b');
    server.addMessage('a', answers('4', 'Long answer'));
    server.finishRun('a');
    await goTo('a');
    const isAboveTheAnswer = () => {
      expect(newSince()!.compareDocumentPosition(screen.getByText('Long answer')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      expect(newSince()!.compareDocumentPosition(screen.getByText('And now?')) & Node.DOCUMENT_POSITION_PRECEDING).toBeTruthy();
    };
    isAboveTheAnswer();
    const again = await openWindow(server, { chat: 'a' });
    expect(again.content()!.seen!.messageId).toBe(server.talk('a').messages.at(-2)!.id);
  });

  it('says nothing of an earlier visit when the person comes along with their changed message', async () => {
    const { server, page, goTo } = await openTalk([asks('1', 'First'), answers('2', 'One'), asks('3', 'Second'), answers('4', 'Two')]);
    let version = '';
    page.network.refuseNext('openChat', 503);
    void page.store.sendCorrected('a', '3', { text: 'Better' }).then(id => { version = id; page.store.openChat(id); });
    await act(() => settle(20));
    server.addMessage(version, answers('5', 'Quick'));
    server.finishRun(version);
    await act(() => settle(5000));
    expect(server.openChat(version, {}).seen).toBeDefined();
    await goTo(version);
    expect(screen.getByText('Quick')).toBeTruthy();
    expect(newSince()).toBeNull();
  });

  it('counts as new below only what came since the person is here, when they open an old chat in its middle', async () => {
    const talk = Array.from({ length: 30 }, (_, at) => at % 2 ? answers(`${at}`, `Answer ${at}`) : asks(`${at}`));
    const { server, page, goTo } = await openTalk([asks('1')], on => { on.addChat({ id: 'old', messages: talk }); });
    page.store.setReadingPlace('old', { messageId: '4', offset: 0 });
    await goTo('old');
    expect(screen.getByRole('button', { name: 'Go to the end' })).toBeTruthy();
    server.addMessage('old', answers('30', 'Fresh'));
    await act(() => settle());
    expect(screen.getByRole('button', { name: '1 new' })).toBeTruthy();
  });

  it.each([
    ['the right button', (button: HTMLElement) => { fireEvent.contextMenu(button); }],
    ['a long press', async (button: HTMLElement) => {
      fireEvent.pointerDown(button);
      await act(() => settle(600));
      fireEvent.pointerUp(button);
    }],
  ])('offers the last own message and the beginning at the button to the end with %s', async (_, press) => {
    await openTalk(Array.from({ length: 30 }, (_, at) => at % 2 ? answers(`${at}`, `Answer ${at}`) : asks(`${at}`)));
    const scroller = screen.getByTestId('talk-scroller');
    act(() => {
      getSelection()!.selectAllChildren(screen.getByText('Answer 27'));
      scroller.scrollTop = 100;
      fireEvent.scroll(scroller);
    });
    await act(async () => press(screen.getByRole('button', { name: 'Go to the end' })));
    expect(screen.getAllByRole('menuitem').map(({ textContent }) => textContent)).toEqual(['Go to my last message', 'Go to the beginning']);
    expect(scroller.scrollTop).toBe(100);
    fireEvent.click(screen.getByRole('menuitem', { name: 'Go to the beginning' }));
    await act(() => settle());
    expect(scroller.scrollTop).toBe(0);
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
