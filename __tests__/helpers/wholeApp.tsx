/** The whole app, with its column and its pages, in the window of a test. Import it after `pageBesideRealServer`. */
import React from 'react';
import { usePathname } from 'next/navigation';
import { act, cleanup, configure, fireEvent, render, screen } from '@testing-library/react';
import { letTheBrowserMeasure } from './browserParts';
import { FetchXmlHttpRequest } from './fetchXmlHttpRequest';
import { stubMatchMedia } from './scrollStub';
import { waitUntil } from './waitFor';

jest.mock('next/link', () => jest.requireActual('../frontend/components/AgentWithMemory/addressBar').linkModule);
jest.mock('react-markdown', () => ({ __esModule: true, default: ({ children }: { children: string }) => children }));
jest.mock('remark-gfm', () => ({ __esModule: true, default: () => undefined }));
/** `realChatServer` has started FLUJO already, without its handlers for the end of the process. */
jest.mock('@/app/api/init/route', () => ({ GET: async () => Response.json({ success: true }) }));

const PAGES: Record<string, () => { default: React.ComponentType }> = {
  '/docs': () => require('@/app/docs/page'),
  '/docs/api': () => require('@/app/docs/api/page'),
  '/phone': () => require('@/app/phone/page'),
  '/statistics': () => require('@/app/statistics/page'),
  '/statistics/all': () => require('@/app/statistics/all/page'),
};

function PageOfAddress() {
  const Page = (PAGES[usePathname()] ?? (() => require('@/app/(chats)/layout') as { default: React.ComponentType }))().default;
  return <Page />;
}

/** A window of a computer whose person has not been here yet. */
export function openBrowser(): void {
  // FLUJO answers whenever it is ready, not within an `act`.
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: false });
  configure({ getElementError: message => new Error(message?.split('\n')[0]) });
  letTheBrowserMeasure();
  stubMatchMedia(query => query.includes('min-width'));
  Object.assign(window, { XMLHttpRequest: FetchXmlHttpRequest });
  window.localStorage.clear();
}

/** Opens FLUJO anew at this address, as after a reload. */
export async function openApp(address: string): Promise<void> {
  cleanup();
  window.history.replaceState(null, '', address);
  const { default: AppWrapper } = require('@/frontend/components/AppWrapper') as typeof import('@/frontend/components/AppWrapper');
  await act(async () => { render(<AppWrapper><PageOfAddress /></AppWrapper>); });
}

/** What the query finds, once it is there. */
export async function found<Part>(find: () => Part | null | undefined, what: string): Promise<Part> {
  let part: Part | null | undefined;
  await waitUntil(() => Boolean(part = find()), { waitingFor: what });
  return part!;
}

export const buttonOf = (name: string | RegExp) => found(() => screen.queryAllByRole('button', { name })[0], `the button "${name}"`);
export const linkOf = (name: string | RegExp) => found(() => screen.queryAllByRole('link', { name })[0], `the link "${name}"`);
export const wordsOf = (text: string | RegExp) => found(() => screen.queryAllByText(text)[0], `"${text}"`);
export const press = async (name: string | RegExp) => { fireEvent.click(await buttonOf(name)); };
export const follow = async (name: string | RegExp) => { fireEvent.click(await linkOf(name)); };
/** Writes into the field with this name and presses Enter. */
export async function typeAndEnter(name: string, text: string): Promise<void> {
  const field = await found(() => screen.queryByRole('textbox', { name }), `the field "${name}"`);
  fireEvent.change(field, { target: { value: text } });
  fireEvent.keyDown(field, { key: 'Enter' });
}

/** Node's `fetch` forgets who signed in; a browser sends it along. Ends with the function it returns. */
export function keepSignIns(): () => void {
  const known = new Map<string, string>();
  const ask = globalThis.fetch;
  const browser = jest.spyOn(globalThis, 'fetch').mockImplementation(async (input, options = {}) => {
    const headers = new Headers(options.headers);
    if (known.size) headers.set('Cookie', [...known].map(one => one.join('=')).join('; '));
    const answer = await ask(input, { ...options, headers });
    for (const cookie of answer.headers.getSetCookie()) {
      const [name, value] = cookie.split(';')[0].split('=');
      known.set(name, value);
    }
    return answer;
  });
  return () => browser.mockRestore();
}
