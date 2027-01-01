/**
 * For a test in which a page runs beside a real FLUJO: import it before everything else. The page keeps one React when a
 * restart of FLUJO loads everything anew, and FLUJO reaches its AI although there is a window.
 */
import { createElement, type ComponentType, type PropsWithChildren } from 'react';
import { act, render } from '@testing-library/react';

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

/** Opens a page of FLUJO, by its file below `src/`, with what the frame of the app gives to every page. */
export async function openPage(file: string) {
  const { I18nProvider } = jest.requireActual<typeof import('@/frontend/contexts/I18nContext')>('@/frontend/contexts/I18nContext');
  const { ThemeProvider } = jest.requireActual<typeof import('@/frontend/contexts/ThemeContext')>('@/frontend/contexts/ThemeContext');
  const { StorageProvider } = jest.requireActual<typeof import('@/frontend/contexts/StorageContext')>('@/frontend/contexts/StorageContext');
  const { AskFlujoProvider } = jest.requireActual<typeof import('@/frontend/contexts/AskFlujoContext')>('@/frontend/contexts/AskFlujoContext');
  const { default: Page } = jest.requireActual<{ default: ComponentType }>(`@/${file}`);
  let view!: ReturnType<typeof render>;
  await act(async () => {
    view = render([I18nProvider, ThemeProvider, StorageProvider, AskFlujoProvider]
      .reduceRight<React.ReactElement>((inside, Frame) => createElement(Frame as ComponentType<PropsWithChildren>, null, inside), createElement(Page)));
  });
  return view;
}
