/**
 * For a test in which a page runs beside a real FLUJO: import it before everything else. The page keeps one React when a
 * restart of FLUJO loads everything anew, and FLUJO reaches its AI although there is a window.
 */
import { createElement, type ComponentType, type PropsWithChildren } from 'react';
import { configure, fireEvent, render, waitFor, within } from '@testing-library/react';
import { letTheBrowserMeasure } from './browserParts';
import { FetchXmlHttpRequest } from './uploadRequest';
import { waitUntil, wordsOfPage } from './waitFor';

function once(name: string): unknown {
  const kept = ((globalThis as Record<string, unknown>).__testPinnedModules ??= {}) as Record<string, unknown>;
  return kept[name] ??= jest.requireActual(name);
}

jest.mock('react', () => {
  jest.requireActual<typeof import('./nodeParts')>('./nodeParts').takeNodeParts();
  return once('react');
});
jest.mock('react-dom', () => once('react-dom'));
jest.mock('react-dom/client', () => once('react-dom/client'));
jest.mock('react/jsx-runtime', () => once('react/jsx-runtime'));
jest.mock('undici', () => {
  const node = (Buffer.constructor as FunctionConstructor)('return globalThis')() as { fetch: typeof fetch };
  return {
    ...jest.requireActual('undici'),
    fetch: (input: RequestInfo | URL, { dispatcher: _ours, ...options }: RequestInit & { dispatcher?: unknown } = {}) => node.fetch(input, options),
  };
});
jest.mock('openai', () => {
  const actual = jest.requireActual<typeof import('openai')>('openai');
  class OpenAI extends actual.default {
    constructor(options: ConstructorParameters<typeof actual.default>[0]) {
      super({ dangerouslyAllowBrowser: true, ...options });
    }
  }
  return { __esModule: true, ...actual, default: OpenAI, OpenAI };
});
jest.mock('next/navigation', () => jest.requireActual('../frontend/components/chatList/navigation'));
jest.mock('react-markdown', () => ({ __esModule: true, default: ({ children }: PropsWithChildren) => children }));
jest.mock('remark-gfm', () => ({ __esModule: true, default: () => undefined }));

/** Opens the page at this address, by its file below `src/app/`, in the whole frame of the app. */
export function openPage(file: string, address: string): void {
  window.history.replaceState(null, '', address);
  const { default: AppWrapper } = jest.requireActual<typeof import('@/frontend/components/AppWrapper')>('@/frontend/components/AppWrapper');
  const { default: Page } = jest.requireActual<{ default: ComponentType }>(`@/app/${file}`);
  render(createElement(AppWrapper, null, createElement(Page)));
}

export const pageSays = (words: string) =>
  waitUntil(() => wordsOfPage().includes(words), { waitingFor: `the page to say ${words}` });

/** Presses a button as soon as it can be pressed. */
export async function press(name: string | RegExp, part: HTMLElement = document.body): Promise<void> {
  await waitFor(() => expect(within(part).getByRole('button', { name })).toBeEnabled());
  fireEvent.click(within(part).getByRole('button', { name }));
}

/**
 * A browser nobody has used yet. The page lives in it as it does for a person: with `act` around every press, React can
 * leave a part that loads at that moment waiting for good.
 */
export function newBrowser(): void {
  configure({ eventWrapper: press => press() });
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: false });
  letTheBrowserMeasure();
  globalThis.IntersectionObserver = class { observe() {} disconnect() {} unobserve() {} } as unknown as typeof IntersectionObserver;
  Element.prototype.scrollTo = () => undefined;
  Object.assign(window, { XMLHttpRequest: FetchXmlHttpRequest });
  window.localStorage.clear();
  window.sessionStorage.clear();
}
