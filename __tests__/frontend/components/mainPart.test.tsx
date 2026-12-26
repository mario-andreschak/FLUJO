/** @jest-environment ./jest.environment.jsdom.cjs */

import React, { createContext, startTransition, use, useContext, useState } from 'react';
import { act, render, screen, within } from '@testing-library/react';
import '@testing-library/jest-dom';
import { ThemeProvider } from '@mui/material/styles';
import MainPart from '@/frontend/components/MainPart';
import { FrameWithChats } from '@/frontend/chat/ChatFrame';
import { createChatStore } from '@/frontend/chat/store';
import { ChatStoreProvider } from '@/frontend/chat/store/react';
import { createAppTheme } from '@/frontend/utils/muiTheme';
import { onRouterTransitionStart } from '@/instrumentation-client';
import { StandInDevice, StandInNetwork } from '../chat/standInServer';
import { closeBrowser, openBrowser, pass, threeChats } from './chatList/listPage';

const mockAddress = createContext('/flows');
jest.mock('next/navigation', () => ({
  usePathname: () => new URL(useContext(mockAddress), 'http://localhost').pathname,
  useSearchParams: () => new URL(useContext(mockAddress), 'http://localhost').searchParams,
  useRouter: () => mockRouter,
}));
const mockRouter = { push: jest.fn(), prefetch: jest.fn() };

/** Goes to an address the way Next.js does: it tells the app and holds the page before until the next one has come. */
let go: (address: string) => Promise<(cameAt?: string) => Promise<void>>;

function Router() {
  const [state, setState] = useState<string | Promise<string>>('/flows');
  go = async address => {
    let arrive: (at: string) => void = () => undefined;
    const page = new Promise<string>(resolve => { arrive = resolve; });
    await act(async () => startTransition(() => {
      onRouterTransitionStart(address);
      setState(page);
    }));
    return async (cameAt = address) => {
      arrive(cameAt);
      await pass();
    };
  };
  const address = typeof state === 'string' ? state : use(state);
  return (
    <mockAddress.Provider value={address}>
      <FrameWithChats><MainPart knowsChats><p>Page {address}</p></MainPart></FrameWithChats>
    </mockAddress.Provider>
  );
}

const marked = () => screen.getAllByRole('link', { current: 'page' }).map(({ textContent }) => textContent);
const main = () => screen.getByRole('main');
/** What the person sees: the head of the next page, or the page. The rest is hidden by the style sheet. */
const seen = () => main().hasAttribute('data-next-comes') ? main().firstElementChild!.querySelector('h1')?.textContent ?? '' : main().textContent;

beforeEach(async () => {
  openBrowser();
  window.scrollTo = jest.fn() as typeof window.scrollTo;
  render(
    <ThemeProvider theme={createAppTheme('light')}>
      <ChatStoreProvider create={() => createChatStore(new StandInNetwork(threeChats()).api(), new StandInDevice().storage())}>
        <Router />
      </ChatStoreProvider>
    </ThemeProvider>,
  );
  await pass();
});
afterEach(() => closeBrowser());

describe('from the click to the page', () => {
  it('marks the entry at once and shows the head of the page within 100 ms, until the page is there', async () => {
    const arrive = await go('/mcp');
    expect(marked()).toEqual(['Apps']);
    expect(document.title).toBe('Agents · FLUJO');
    expect(seen()).toBe('Page /flows');
    await pass(99);
    expect(seen()).toBe('Apps');
    expect(main()).toHaveTextContent('What your agents can use to work: your files, the browser, your mail and more.');
    expect(within(main()).getByRole('status')).toHaveTextContent('Loading');
    await arrive();
    expect(seen()).toBe('Page /mcp');
    expect(marked()).toEqual(['Apps']);
    expect(document.title).toBe('Apps · FLUJO');
  });

  it('shows nothing in between when the page is there sooner', async () => {
    const arrive = await go('/mcp');
    await pass(50);
    await arrive();
    await pass(1_000);
    expect(seen()).toBe('Page /mcp');
  });

  it('ends on the second of two quick clicks, whichever page comes first', async () => {
    const first = await go('/mcp');
    await pass(99);
    const second = await go('/models');
    expect([marked(), seen()]).toEqual([['AI models'], 'AI models']);
    await first();
    expect([marked(), seen()]).toEqual([['AI models'], 'AI models']);
    await second();
    expect([marked(), seen()]).toEqual([['AI models'], 'Page /models']);
  });

  it('keeps the page a person comes back to before the next one was there, and its place', async () => {
    window.scrollY = 700;
    await go('/mcp');
    await pass(99);
    expect(seen()).toBe('Apps');
    const back = await go('/flows');
    expect([marked(), seen()]).toEqual([['Agents'], 'Page /flows']);
    expect(window.scrollTo).toHaveBeenCalledWith(0, 700);
    await back();
    expect(seen()).toBe('Page /flows');
  });

  it('shows the page again when an old address leads back to it', async () => {
    const arrive = await go('/roles');
    await pass(99);
    expect(seen()).toBe('Agents');
    await arrive('/flows');
    expect(seen()).toBe('Page /flows');
  });

  it.each([
    ['/statistics/all', 'All numbers', 'Usage'], ['/docs/api', 'Addresses for other programs (API)', 'Help'], ['/harness', 'Improve agents', 'Agents'],
  ])('says the title of %s and not that of the place it is in, and marks the place', async (address, title, place) => {
    await go(address);
    await pass(99);
    expect([seen(), marked()]).toEqual([title, [place]]);
  });

  it.each(['/personas/one', '/world'])('claims no title for %s, which nobody knows before', async address => {
    await go(address);
    await pass(99);
    expect(seen()).toBe('');
    expect(within(main()).getByRole('status')).toHaveTextContent('Loading');
  });

  it('says the name of the chat that comes, and marks it in the list', async () => {
    const arrive = await go('/chat?conversation=Second');
    await pass(99);
    expect(seen()).toBe('Second');
    expect(document.querySelector('[data-chat="Second"] a')).toHaveAttribute('aria-current');
    await arrive();
    const start = await go('/mcp');
    await start();
    await go('/');
    await pass(99);
    expect(seen()).toBe('What should we do?');
  });
});
