/**
 * For a test in which a page and a real FLUJO (`realChatServer.ts`) live in one file. Import it before React and before
 * everything of FLUJO: the page keeps one React when FLUJO starts again, and FLUJO gets Node's own parts.
 */
const loaded = ((globalThis as { __testPinnedModules?: Record<string, unknown> }).__testPinnedModules ??= {});

jest.mock('react', () => {
  jest.requireActual<typeof import('./nodeParts')>('./nodeParts').takeNodeParts();
  return loaded.react ??= jest.requireActual('react');
});
jest.mock('react-dom', () => loaded.reactDom ??= jest.requireActual('react-dom'));
jest.mock('react-dom/client', () => loaded.reactDomClient ??= jest.requireActual('react-dom/client'));
jest.mock('react/jsx-runtime', () => loaded.jsxRuntime ??= jest.requireActual('react/jsx-runtime'));
jest.mock('undici', () => {
  const { nodeItself } = jest.requireActual<typeof import('./nodeParts')>('./nodeParts');
  return {
    ...jest.requireActual<typeof import('undici')>('undici'),
    fetch: (input: RequestInfo | URL, { dispatcher: _own, ...options }: RequestInit & { dispatcher?: unknown } = {}) => nodeItself().fetch(input, options),
  };
});
jest.mock('openai', () => {
  const actual = jest.requireActual<typeof import('openai')>('openai');
  class OpenAI extends actual.default {
    constructor(options: ConstructorParameters<typeof actual.default>[0] = {}) {
      super({ dangerouslyAllowBrowser: true, ...options });
    }
  }
  return { __esModule: true, ...actual, default: OpenAI, OpenAI };
});
jest.mock('next/navigation', () => jest.requireActual('../frontend/components/chatList/navigation'));

export {};
