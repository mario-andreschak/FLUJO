/** @jest-environment jsdom */
import { screen, waitFor, within } from '@testing-library/react';
import { chatWithDetails, click, doing, press } from './detailsPage';

jest.mock('react-markdown', () => ({ __esModule: true, default: ({ children }: { children: string }) => children }));
jest.mock('remark-gfm', () => ({ __esModule: true, default: () => undefined }));
const appsAlive = new Map<string, number>();
jest.mock('@/frontend/components/Chat/McpAppFrame', () => ({
  __esModule: true,
  default: function AppFrame({ serverName, visible }: { serverName: string; visible: boolean }) {
    const React = jest.requireActual<typeof import('react')>('react');
    React.useEffect(() => { appsAlive.set(serverName, (appsAlive.get(serverName) ?? 0) + 1); }, [serverName]);
    return <p>{`${serverName} ${visible ? 'shown' : 'hidden'}`}</p>;
  },
}));

let phone = false;
beforeEach(() => {
  phone = false;
  appsAlive.clear();
  localStorage.clear();
  sessionStorage.clear();
  window.matchMedia = (query: string) => ({
    matches: phone && query.includes('599'), media: query, addEventListener() {}, removeEventListener() {},
  }) as unknown as MediaQueryList;
  global.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} };
  Element.prototype.scrollIntoView = jest.fn();
});

const button = () => screen.getByRole('button', { name: 'Details' });
const panel = () => screen.queryByRole('complementary', { name: 'Details' });
const tab = (name: string) => screen.getByRole('tab', { name });
const shownTab = () => screen.getByRole('tab', { selected: true }).textContent;

function openedChat() {
  const chat = chatWithDetails();
  chat.reads.give('goal', { goal: null });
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
    expect(shownTab()).toBe('Test');
    await press('ArrowRight');
    expect(shownTab()).toBe('Progress');
    await press('ArrowLeft');
    expect(shownTab()).toBe('Test');
    await press('Home');
    expect(shownTab()).toBe('Progress');
    expect(screen.getAllByRole('tab').filter(({ tabIndex }) => tabIndex === 0)).toHaveLength(1);
  });

  it('goes one step back with Escape, then closes, and ends where the person came from', async () => {
    const { show } = openedChat();
    const page = await show();
    await doing(() => button().focus());
    await click(button());
    const opener = await screen.findByRole('button', { name: 'Open the whole map' });
    await doing(() => opener.focus());
    await doing(() => page.details().openItem({ kind: 'chat', id: 'one', title: 'First' }));
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Back' }));
    await press('Escape');
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Open the whole map' }));
    await press('Escape');
    expect(panel()).toBeNull();
    expect(document.activeElement).toBe(button());
  });

  it('leaves Escape to something that already used it', async () => {
    const { show } = openedChat();
    const page = await show({ renderTalk: () => <input aria-label="Search" onKeyDown={event => event.preventDefault()} /> });
    await doing(() => page.details().open({ part: 'progress', item: { kind: 'chat', id: 'one', title: 'First' } }));
    await press('Escape', screen.getByRole('textbox', { name: 'Search' }));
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

  it('makes the panel wider and narrower', async () => {
    const { show } = openedChat();
    const page = await show();
    await click(button());
    const edge = screen.getByRole('separator', { name: 'Width of the details' });
    jest.spyOn(edge.parentElement!, 'getBoundingClientRect').mockReturnValue({ width: 380 } as DOMRect);
    Object.defineProperty(edge.closest('[style*="--details-width"]')!, 'clientWidth', { value: 1280 });
    await doing(() => edge.focus());
    await press('ArrowLeft', edge);
    expect(page.details().width).toBe(396);
    await press('End', edge);
    expect(page.details().width).toBe(860);
    await press('Home', edge);
    expect(page.details().width).toBe(320);
    expect(edge.getAttribute('aria-valuenow')).toBe('320');
  });
});

describe('on a phone', () => {
  it('takes the keyboard with it and leaves nothing to reach behind it', async () => {
    phone = true;
    const { show } = openedChat();
    await show();
    await click(button());
    expect(panel()!.contains(document.activeElement)).toBe(true);
    expect(screen.getByText('Details', { selector: 'button' }).closest('[inert]')).not.toBeNull();
  });
});

describe('app views opened large', () => {
  const chatWithApps = () => {
    const chat = openedChat();
    for (const [id, serverName] of [['one', 'Chart'], ['two', 'Map']]) {
      chat.server.addMessage('a', { id, role: 'tool', content: '{}', ui: { uri: `ui://${id}`, serverName } } as never);
    }
    return chat;
  };

  it('have a part of their own only while there are any, and none of them starts again', async () => {
    const { show } = chatWithApps();
    const page = await show();
    await doing(() => page.details().open());
    expect(screen.queryByRole('tab', { name: 'Apps' })).toBeNull();
    await doing(() => page.details().openApp('one'));
    expect(await screen.findByText('Chart shown')).toBeVisible();
    await doing(() => page.details().openApp('two'));
    expect(await screen.findByText('Map shown')).toBeVisible();
    expect(screen.getByText('Chart hidden')).not.toBeVisible();
    await click(tab('Progress'));
    await click(screen.getByRole('button', { name: 'Close details' }));
    await click(button());
    await click(tab('Apps'));
    expect(screen.getByText('Map shown')).toBeVisible();
    expect([...appsAlive]).toEqual([['Chart', 1], ['Map', 1]]);

    const close = () => click(within(panel()!).getByRole('button', { name: 'Close this app' }));
    await close();
    expect(screen.getByText('Chart shown')).toBeVisible();
    await close();
    expect(shownTab()).toBe('Progress');
    expect(screen.queryByRole('tab', { name: 'Apps' })).toBeNull();
  });

  it('come back after a reload, and load only when somebody looks', async () => {
    const { show } = chatWithApps();
    const first = await show();
    await doing(() => first.details().openApp('one'));
    await screen.findByText('Chart shown');
    await click(tab('Progress'));
    first.unmount();
    appsAlive.clear();
    await show();
    expect(appsAlive.size).toBe(0);
    await click(tab('Apps'));
    expect(await screen.findByText('Chart shown')).toBeVisible();
  });
});
