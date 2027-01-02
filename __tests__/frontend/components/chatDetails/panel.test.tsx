import { fireEvent, screen, waitFor } from '@testing-library/react';
import { UndoToast } from '@/frontend/components/ui';
import { chatWithDetails, click, doing, press } from './detailsPage';
import { letTheBrowserMeasure } from '../../../helpers/browserParts';
import { standInSetup } from '../../chat/standInServer';

jest.mock('react-markdown', () => ({ __esModule: true, default: ({ children }: { children: string }) => children }));
jest.mock('remark-gfm', () => ({ __esModule: true, default: () => undefined }));

let width = 1400;
beforeEach(() => {
  width = 1400;
  localStorage.clear();
  sessionStorage.clear();
  window.matchMedia = (query: string) => ({
    matches: width <= Number(/max-width: ([\d.]+)px/.exec(query)?.[1] ?? 0), media: query, addEventListener() {}, removeEventListener() {},
  }) as unknown as MediaQueryList;
  letTheBrowserMeasure();
});

const button = () => screen.getByRole('button', { name: 'Details' });
const panel = () => screen.queryByRole('complementary', { name: 'Details' });
const tab = (name: string) => screen.getByRole('tab', { name });
const shownTab = () => screen.getByRole('tab', { selected: true }).textContent;

function openedChat() {
  const chat = chatWithDetails();
  chat.reads.give('goal', { goal: null });
  for (const id of ['helper', 'one', 'two']) chat.server.addChat({ id, parentConversationId: 'a', rootConversationId: 'a' });
  return chat;
}

describe('the panel', () => {
  it('is closed at first and asks the server nothing until somebody opens it', async () => {
    const { reads, show } = openedChat();
    await show();
    expect(panel()).toBeNull();
    expect(button().getAttribute('aria-expanded')).toBe('false');
    expect(reads.asked).toEqual([]);
    await click(button());
    expect(panel()).toBeVisible();
    expect(button().getAttribute('aria-expanded')).toBe('true');
    expect(document.getElementById(button().getAttribute('aria-controls')!)).toBe(panel());
    await screen.findByText('Set a goal');
    expect(reads.count('/resources') + reads.count('/model-turns') + reads.count('/debug/state')).toBe(0);
  });

  it('opens at steps instead of an empty Progress when the chat has executed work', async () => {
    const { server, show } = openedChat();
    server.addMessage('a', { id: 'done', role: 'assistant', content: 'Done', processNodeId: 'work' });
    const page = await show();
    await waitFor(() => expect(page.store.getState().chats.get('a')?.pages.some(({ messages }) => messages.some(({ processNodeId }) => processNodeId))).toBe(true));
    await click(button());
    expect(shownTab()).toBe('Steps');
  });

  it('asks nothing about a chat before the server has it', async () => {
    const { network, reads, show } = openedChat();
    const page = await show();
    await click(button());
    await screen.findByText('Set a goal');
    network.offline = true;
    let chatId = '';
    await doing(() => { chatId = page.store.startChat({ text: 'Hello', setup: standInSetup }); });
    await page.change({ chatId });
    const askedAbout = () => reads.asked.filter(path => path.includes(chatId));
    expect(panel()!.textContent).toContain('Loading');
    expect(askedAbout()).toEqual([]);
    network.offline = false;
    await waitFor(() => expect(askedAbout()).not.toEqual([]));
  });

  it('comes back as it was: open, with its part, its width and what was opened in it', async () => {
    const { reads, show } = openedChat();
    reads.give('resources', { resources: [] });
    const first = await show();
    await click(button());
    await click(tab('Files'));
    await doing(() => {
      first.details().setWidth(500);
      first.details().openItem({ kind: 'chat', id: 'helper', title: 'My helper' });
    });
    first.unmount();

    const { container } = await show();
    expect(await screen.findByText('Talk of helper')).toBeVisible();
    expect(screen.getByRole('heading', { name: 'My helper' })).toBeVisible();
    expect(container.querySelector<HTMLElement>('[style*="--details-width"]')!.style.getPropertyValue('--details-width')).toBe('500px');
    await click(screen.getByRole('button', { name: 'Back' }));
    expect(shownTab()).toBe('Files');
  });

  it('forgets what was opened when another chat is shown, but not the part', async () => {
    const { server, reads, show } = openedChat();
    server.addChat({ id: 'b' });
    reads.give('goal', { goal: null }, 'b');
    const page = await show();
    await doing(() => page.details().open({ part: 'progress', item: { kind: 'chat', id: 'helper', title: 'My helper' } }));
    await page.change({ chatId: 'b' });
    expect(panel()).toBeVisible();
    expect(screen.queryByText('Talk of helper')).toBeNull();
    expect(shownTab()).toBe('Progress');
  });

  it('starts at the steps for a chat from the agent editor without changing what this device remembers', async () => {
    const { show } = openedChat();
    const first = await show({ startsAt: 'steps' });
    expect(shownTab()).toBe('Steps');
    await doing(() => first.details().setWidth(480));
    first.unmount();
    await show();
    expect(panel()).toBeNull();
  });

  it('keeps one header: the parts, or the way back from what was opened', async () => {
    const { show } = openedChat();
    const page = await show();
    await doing(() => page.details().open({ part: 'progress' }));
    await doing(() => page.details().openItem({ kind: 'chat', id: 'one', title: 'First' }));
    await doing(() => page.details().openItem({ kind: 'chat', id: 'two', title: 'Second' }));
    expect(screen.queryByRole('tab')).toBeNull();
    expect(screen.getByText('Talk of two')).toBeVisible();
    await click(screen.getByRole('button', { name: 'Back' }));
    expect(screen.getByText('Talk of one')).toBeVisible();
    await click(screen.getByRole('button', { name: 'Back' }));
    expect(shownTab()).toBe('Progress');
  });

  it('never shows the opened chat a second time beside its talk', async () => {
    const { show } = openedChat();
    const page = await show();
    await doing(() => page.details().open({ part: 'progress', item: { kind: 'chat', id: 'one', title: 'First' } }));
    await doing(() => page.details().openItem({ kind: 'chat', id: 'a', title: 'My chat' }));
    expect(panel()).toBeNull();
    await doing(() => page.details().open({ part: 'progress', item: { kind: 'chat', id: 'a', title: 'My chat' } }));
    expect(panel()).toBeNull();
    await click(button());
    expect(screen.getByText('Talk of one')).toBeVisible();
    expect(screen.queryByText('Talk of a')).toBeNull();
  });
});

describe('the keyboard', () => {
  it('goes through the parts with the arrows, Home and End', async () => {
    const { show } = openedChat();
    await show();
    await click(button());
    await doing(() => tab('Progress').focus());
    await press('ArrowRight');
    expect(shownTab()).toBe('Files');
    expect(document.activeElement).toBe(tab('Files'));
    await press('End');
    expect(shownTab()).toBe('AI');
    await press('ArrowRight');
    expect(shownTab()).toBe('Progress');
    await press('ArrowLeft');
    expect(shownTab()).toBe('AI');
    await press('Home');
    expect(shownTab()).toBe('Progress');
    expect(screen.getAllByRole('tab').filter(({ tabIndex }) => tabIndex === 0)).toHaveLength(1);
  });

  it('goes one step back with Escape, then closes, and ends where the person came from', async () => {
    const { show } = openedChat();
    const page = await show();
    await doing(() => button().focus());
    await click(button());
    const opener = await screen.findByRole('button', { name: 'Show all of them' });
    await doing(() => opener.focus());
    await doing(() => page.details().openItem({ kind: 'chat', id: 'one', title: 'First' }));
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Back' }));
    await press('Escape');
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Show all of them' }));
    await press('Escape');
    expect(panel()).toBeNull();
    expect(document.activeElement).toBe(button());
  });

  it('leaves Escape to something that already used it', async () => {
    const { show } = openedChat();
    const page = await show({ renderTalk: () => <input aria-label="Search" onKeyDown={event => event.preventDefault()} /> });
    await doing(() => page.details().open({ part: 'progress', item: { kind: 'chat', id: 'one', title: 'First' } }));
    await press('Escape', await screen.findByRole('textbox', { name: 'Search' }));
    expect(screen.getByRole('textbox', { name: 'Search' })).toBeVisible();
  });

  it('goes to the place a line above the box leads to', async () => {
    const { server, show } = openedChat();
    const page = await show();
    server.event('a', { type: 'todo:update', todos: [{ id: '1', content: 'Measure', status: 'pending', createdAt: 1, updatedAt: 1 }] });
    await doing();
    await doing(() => page.details().open({ part: 'progress', section: 'todos' }));
    await waitFor(() => expect(document.activeElement).toBe(screen.getByRole('heading', { name: 'To do · 0 of 1' })));
    expect(Element.prototype.scrollIntoView).toHaveBeenCalled();
  });

});

describe('the edge of the panel', () => {
  /** A window as wide as this, whose styles leave this much of the talk to be seen. */
  async function withEdge(windowWidth: number, talkLeast: number) {
    const { show } = openedChat();
    const page = await show();
    await click(button());
    const edge = screen.getByRole('separator', { name: 'Width of the details' });
    const whole = edge.closest<HTMLElement>('[style*="--details-width"]')!;
    whole.style.setProperty('--panel-least', '320px');
    whole.style.setProperty('--talk-least', `${talkLeast}px`);
    Object.defineProperty(whole, 'clientWidth', { value: windowWidth });
    edge.setPointerCapture = jest.fn();
    const shownWidth = () => Math.min(windowWidth - talkLeast, Number.parseFloat(whole.style.getPropertyValue('--details-width')));
    jest.spyOn(edge.parentElement!, 'getBoundingClientRect').mockImplementation(() => ({ width: shownWidth() }) as DOMRect);
    await doing(() => edge.focus());
    return { page, edge, shownWidth };
  }

  it.each([
    ['beside the talk', 1280, 420, 860],
    ['over the talk', 768, 48, 720],
  ])('makes a panel %s wider and narrower', async (_, windowWidth, talkLeast, most) => {
    const { page, edge } = await withEdge(windowWidth, talkLeast);
    await press('ArrowLeft', edge);
    expect(page.details().width).toBe(396);
    await press('End', edge);
    expect(page.details().width).toBe(most);
    await press('Home', edge);
    expect(page.details().width).toBe(320);
    expect(edge.getAttribute('aria-valuenow')).toBe('320');
  });

  const pointer = (edge: Element, does: 'down' | 'move' | 'up', clientX: number) =>
    doing(() => fireEvent(edge, new MouseEvent(`pointer${does}`, { bubbles: true, clientX })));

  it('follows the pointer and keeps the width where it is let go', async () => {
    const { page, edge, shownWidth } = await withEdge(768, 48);
    await pointer(edge, 'down', 388);
    await pointer(edge, 'move', 300);
    expect(shownWidth()).toBe(468);
    expect(page.details().width).toBe(380);
    await pointer(edge, 'up', 300);
    expect(page.details().width).toBe(468);
  });

  it('keeps the width of this device when somebody only presses it in a window with less room', async () => {
    const { page, edge } = await withEdge(1280, 420);
    await doing(() => page.details().setWidth(1000));
    await pointer(edge, 'down', 420);
    await pointer(edge, 'up', 420);
    expect(page.details().width).toBe(1000);
  });
});

describe('on a phone', () => {
  it('waits until somebody asks for it, whatever was open last or stands in the address', async () => {
    width = 390;
    const { show } = openedChat();
    const first = await show({ startsAt: 'steps' });
    expect(panel()).toBeNull();
    await click(button());
    expect(shownTab()).toBe('Steps');
    await first.change({ chatId: 'one' });
    expect(panel()).toBeNull();
  });

  it('takes the keyboard with it and leaves nothing to reach behind it', async () => {
    width = 390;
    const { show } = openedChat();
    await show();
    await click(button());
    expect(panel()!.contains(document.activeElement)).toBe(true);
    expect(document.querySelector<HTMLElement>('button[aria-controls]')!.closest('[inert]')).not.toBeNull();
  });

  it('keeps a message with Undo reachable over the panel', async () => {
    width = 390;
    const { show } = openedChat();
    await show({}, <UndoToast items={[{ id: 'changed', message: 'The task was given to Alex.', onUndo: jest.fn() }]} onDismiss={jest.fn()} />);
    await click(button());
    expect(panel()!.contains(screen.getByRole('button', { name: 'Undo' }))).toBe(true);
  });
});

it.each([
  [390, 'closes it, because it covers the talk', '/chat'],
  [800, 'closes it, because it lies over a part of the talk', '/chat'],
  [1280, 'leaves the page, because it stands beside the talk', '/before'],
])('in a window of %i px Back %s', async (inPixels, _what, address) => {
  width = inPixels;
  window.history.pushState(null, '', '/before');
  window.history.pushState(null, '', '/chat');
  const { show } = openedChat();
  await show();
  await click(button());
  await doing(() => { window.history.back(); jest.advanceTimersByTime(100); });
  expect(window.location.pathname).toBe(address);
  expect(panel() === null).toBe(address === '/chat');
});

describe('in a window at 200 %', () => {
  it('covers the talk as on a phone, and gives the keyboard back when it closes', async () => {
    width = 640;
    const { show } = openedChat();
    await show();
    button().focus();
    await click(button());
    expect(panel()!.contains(document.activeElement)).toBe(true);
    expect(document.querySelector<HTMLElement>('button[aria-controls]')!.closest('[inert]')).not.toBeNull();
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
    expect(panel()).toBeNull();
    expect(button()).toHaveFocus();
  });

  it('takes the keyboard into the panel where that lies over the edge of the talk', async () => {
    width = 1000;
    const { show } = openedChat();
    await show();
    await click(button());
    expect(panel()!.contains(document.activeElement)).toBe(true);
    expect(document.querySelector('[inert]')).toBeNull();
  });
});

describe('the chat of a helper in the panel', () => {
  const helperChat = { kind: 'chat', id: 'helper', title: 'My helper' } as const;

  it('comes back after a reload, also when the list of the chats comes later', async () => {
    const { network, show } = openedChat();
    const first = await show();
    await doing(() => first.details().open({ part: 'progress', item: helperChat }));
    expect(await screen.findByText('Talk of helper')).toBeVisible();
    first.unmount();
    const api = network.api();
    let listComes!: () => void;
    const list = new Promise<void>(resolve => { listComes = resolve; });
    network.api = () => ({ ...api, list: query => list.then(() => api.list(query)) });
    const { store } = await show();
    expect(await screen.findByText('Talk of helper')).toBeVisible();
    await doing(listComes);
    await doing();
    expect(store.getState().chats.get('helper')?.setup).toBeDefined();
    expect(screen.getByText('Talk of helper')).toBeVisible();
  });

  it('says why it is not there', async () => {
    const { server, show } = openedChat();
    server.purge('helper');
    const page = await show();
    await doing(() => page.details().open({ part: 'progress', item: helperChat }));
    expect((await screen.findByRole('alert')).textContent).toContain('This chat is not here');
    expect(screen.queryByText('Talk of helper')).toBeNull();
  });
});
