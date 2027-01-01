/**
 * For a test in which a page in jsdom works with a real FLUJO (`realChatServer.ts`) in the same process. Import it first:
 * the page keeps its React when FLUJO starts again, and FLUJO gets Node's own parts.
 * The test file itself needs the docblock with `jest.environment.jsdom.cjs` and the `node` export conditions.
 */
import '../../jest.setup.jsdom';
import { createElement as h, type ReactElement } from 'react';
import { act, configure, fireEvent, render } from '@testing-library/react';
import { letTheBrowserMeasure } from './browserParts';
import { waitUntil } from './waitFor';

type Kept = Record<'react' | 'react-dom' | 'react-dom/client' | 'react/jsx-runtime', unknown>;

/** A function, so that it is there before the imports above run. */
function mockKept(name: keyof Kept) {
  const host = globalThis as { __testPinnedModules?: Partial<Kept> };
  return (host.__testPinnedModules ??= {})[name] ??= jest.requireActual(name);
}

jest.mock('react', () => {
  jest.requireActual<typeof import('./nodeParts')>('./nodeParts').takeNodeParts();
  return mockKept('react');
});
jest.mock('react-dom', () => mockKept('react-dom'));
jest.mock('react-dom/client', () => mockKept('react-dom/client'));
jest.mock('react/jsx-runtime', () => mockKept('react/jsx-runtime'));
jest.mock('undici', () => {
  const node = (Buffer.constructor as FunctionConstructor)('return globalThis')() as { fetch: typeof fetch };
  return {
    ...jest.requireActual('undici'),
    fetch: (input: RequestInfo | URL, { dispatcher: _dispatcher, ...init }: RequestInit & { dispatcher?: unknown } = {}) => node.fetch(input, init),
  };
});
jest.mock('openai', () => {
  const actual = jest.requireActual('openai');
  class OpenAIBesidePage extends actual.default {
    constructor(options: Record<string, unknown> = {}) {
      super({ dangerouslyAllowBrowser: true, ...options });
    }
  }
  return { __esModule: true, ...actual, default: OpenAIBesidePage, OpenAI: OpenAIBesidePage };
});
jest.mock('next/navigation', () => jest.requireActual('../frontend/components/chatList/navigation'));
jest.mock('react-markdown', () => ({ __esModule: true, default: ({ children }: { children: string }) => children }));
jest.mock('remark-gfm', () => ({ __esModule: true, default: () => undefined }));

/** Once, before the first page is shown. */
export function letPagesRun(): void {
  configure({
    defaultHidden: true,
    getElementError: message => new Error((message ?? 'Element query failed').split('\n')[0]),
  });
  letTheBrowserMeasure();
  Object.assign(SVGElement.prototype, { getBBox: () => ({ x: 0, y: 0, width: 80, height: 20 }) });
  global.IntersectionObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof IntersectionObserver;
}

/** Shows this in English and in the colors of FLUJO. */
export async function showPage(page: ReactElement, address: string): Promise<ReturnType<typeof render>> {
  window.history.replaceState(null, '', address);
  window.localStorage.setItem('flujo.locale', 'en');
  const { I18nProvider } = require('@/frontend/contexts/I18nContext') as typeof import('@/frontend/contexts/I18nContext');
  const { ThemeProvider } = require('@mui/material/styles') as typeof import('@mui/material/styles');
  const { createAppTheme } = require('@/frontend/utils/muiTheme') as typeof import('@/frontend/utils/muiTheme');
  let shown!: ReturnType<typeof render>;
  await act(async () => {
    shown = render(h(I18nProvider, null, h(ThemeProvider, { theme: createAppTheme('light') }, page)));
  });
  return shown;
}

export const until = (reached: () => boolean | Promise<boolean>, waitingFor: string) => waitUntil(reached, { waitingFor });

export async function untilFound<T>(find: () => T | null | undefined | false, waitingFor: string): Promise<T> {
  let found: T | null | undefined | false;
  await until(() => Boolean(found = find()), waitingFor);
  return found as T;
}

export async function clickEl(element: HTMLElement): Promise<void> {
  await act(async () => {
    fireEvent.pointerDown(element);
    fireEvent.mouseDown(element);
    element.focus();
    fireEvent.click(element);
  });
}

export async function typeValue(field: HTMLElement, value: string): Promise<void> {
  await act(async () => {
    field.focus();
    fireEvent.change(field, { target: { value } });
  });
}
