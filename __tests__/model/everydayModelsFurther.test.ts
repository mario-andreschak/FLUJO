/**
 * @jest-environment ./jest.environment.jsdom.cjs
 * @jest-environment-options {"customExportConditions": ["node", "node-addons"]}
 */
/**
 * Second-round everyday combinations for AI models, usage, settings, shared values,
 * passwords, backups, restores, and workspaces: the real pages in jsdom against the
 * real FLUJO server, real routes, real runs, real files, two windows, reloads,
 * slow or failing AI, year-old records, thousands of items, and restarts.
 */
import '../../jest.setup.jsdom';
import React from 'react';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { act, cleanup, configure, fireEvent, render, screen, within } from '@testing-library/react';
import type { ChatSetup } from '@/shared/types/chatPage';
import type { Model } from '@/shared/types/model';
import { CHAT_NAME_INSTRUCTION } from '@/utils/shared/conversationTitle';
import { accountsFixture, ids, NOW } from '../accounts/fixtures';
import { chooseOption } from '../helpers/chooseOption';
import { RealChatServer } from '../helpers/realChatServer';
import { stubMatchMedia } from '../helpers/scrollStub';
import { SignInAiStandIns } from '../helpers/signInAiStandIns';
import { waitUntil } from '../helpers/waitFor';

jest.setTimeout(240_000);

jest.mock('react', () => {
  jest.requireActual<typeof import('../helpers/nodeParts')>('../helpers/nodeParts').takeNodeParts('Blob', 'File');
  return (((globalThis as Record<string, unknown>).__testPinnedModules ??= {}) as Record<string, unknown>).react ??= jest.requireActual('react');
});
jest.mock('react-dom', () => (
  (((globalThis as Record<string, unknown>).__testPinnedModules ??= {}) as Record<string, unknown>).reactDom ??=
    jest.requireActual('react-dom')
));
jest.mock('react-dom/client', () => (
  (((globalThis as Record<string, unknown>).__testPinnedModules ??= {}) as Record<string, unknown>).reactDomClient ??=
    jest.requireActual('react-dom/client')
));
jest.mock('react/jsx-runtime', () => (
  (((globalThis as Record<string, unknown>).__testPinnedModules ??= {}) as Record<string, unknown>).jsxRuntime ??=
    jest.requireActual('react/jsx-runtime')
));
jest.mock('undici', () => {
  const actual = jest.requireActual('undici');
  const ng = (Buffer.constructor as FunctionConstructor)('return globalThis')() as { fetch: typeof fetch };
  return {
    ...actual,
    fetch: (input: RequestInfo | URL, init?: RequestInit & { dispatcher?: unknown }) => {
      if (!init || !('dispatcher' in init)) return ng.fetch(input, init);
      const { dispatcher: _dispatcher, ...rest } = init;
      return ng.fetch(input, rest);
    },
  };
});
jest.mock('openai', () => {
  const actual = jest.requireActual('openai');
  class ServerOpenAIInJsdom extends actual.default {
    constructor(opts: Record<string, unknown> = {}) {
      super({ dangerouslyAllowBrowser: true, ...opts });
    }
  }
  return { __esModule: true, ...actual, default: ServerOpenAIInJsdom, OpenAI: ServerOpenAIInJsdom };
});
jest.mock('next/navigation', () => {
  const pinnedReact =
    ((((globalThis as Record<string, unknown>).__testPinnedModules ??= {}) as Record<string, unknown>)
      .react as typeof React) ?? jest.requireActual('react');
  const listeners = new Set<() => void>();
  let installed = false;
  const ensureInstalled = () => {
    if (installed || typeof window === 'undefined') return;
    installed = true;
    const tell = () => listeners.forEach(listener => listener());
    window.addEventListener('popstate', tell);
    for (const name of ['pushState', 'replaceState'] as const) {
      const real = window.history[name].bind(window.history);
      window.history[name] = (...args: Parameters<History['pushState']>) => {
        real(...args);
        tell();
      };
    }
  };
  return {
    useRouter: () => {
      ensureInstalled();
      return {
        push: (address: string) => window.history.pushState(null, '', address),
        replace: (address: string) => window.history.replaceState(null, '', address),
        back: () => window.history.back(),
        refresh: () => undefined,
        prefetch: async () => undefined,
      };
    },
    usePathname: () => {
      ensureInstalled();
      return pinnedReact.useSyncExternalStore(
        listener => {
          listeners.add(listener);
          return () => {
            listeners.delete(listener);
          };
        },
        () => window.location.pathname,
      );
    },
    useSearchParams: () => {
      ensureInstalled();
      const search = pinnedReact.useSyncExternalStore(
        listener => {
          listeners.add(listener);
          return () => {
            listeners.delete(listener);
          };
        },
        () => window.location.search,
      );
      return pinnedReact.useMemo(() => new URLSearchParams(search), [search]);
    },
  };
});

configure({ defaultHidden: true, asyncUtilTimeout: 60_000 });
const h = React.createElement;
const wait = (reached: () => boolean | Promise<boolean>, waitingFor: string) =>
  waitUntil(reached, { waitingFor });

interface ProviderCall {
  path: string;
  auth: string | undefined;
  model?: string;
  messages?: unknown[];
  stream?: boolean;
}

interface CustomTurn {
  status?: number;
  headers?: Record<string, string>;
  errorBody?: unknown;
  content?: string | null;
}

class KeyCheckedProvider {
  readonly calls: ProviderCall[] = [];
  validKeys = new Set<string>(['sk-live-good']);
  requireAuth = true;
  supportsTools = true;
  costUsd: number | undefined;
  readonly scriptedByModel = new Map<string, CustomTurn[]>();
  baseUrl = '';
  private server!: Server;

  async start(): Promise<void> {
    this.server = createServer((req, res) => void this.handle(req, res));
    await new Promise<void>(resolve => this.server.listen(0, '127.0.0.1', resolve));
    this.baseUrl = `http://127.0.0.1:${(this.server.address() as AddressInfo).port}/v1`;
  }

  async close(): Promise<void> {
    this.server.closeAllConnections();
    await new Promise<void>(resolve => this.server.close(() => resolve()));
  }

  reset(): void {
    this.calls.length = 0;
    this.validKeys = new Set(['sk-live-good']);
    this.requireAuth = true;
    this.supportsTools = true;
    this.costUsd = undefined;
    this.scriptedByModel.clear();
  }

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(Buffer.from(chunk as Buffer));
    const raw = Buffer.concat(chunks).toString('utf8');
    const authHeader = req.headers.authorization;
    const bearer = authHeader?.startsWith('Bearer ') ? authHeader.slice('Bearer '.length) : authHeader;
    const url = req.url ?? '';

    if (req.method === 'GET' && url.endsWith('/models')) {
      this.calls.push({ path: '/models', auth: bearer });
      if (this.requireAuth && (!bearer || !this.validKeys.has(bearer))) {
        res.writeHead(401, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: { message: 'Invalid API key', code: 'invalid_api_key' } }));
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ object: 'list', data: [{ id: 'custom-gpt', object: 'model' }] }));
      return;
    }

    const body = raw
      ? (JSON.parse(raw) as {
          model?: string;
          messages?: Array<{ role?: string; content?: unknown }>;
          stream?: boolean;
          tools?: Array<{ function?: { name?: string } }>;
        })
      : {};
    const msgText = JSON.stringify(body.messages ?? []);
    const isNaming = msgText.includes(CHAT_NAME_INSTRUCTION);
    if (!isNaming) {
      this.calls.push({ path: url, auth: bearer, model: body.model, messages: body.messages, stream: body.stream });
    }

    if (this.requireAuth && (!bearer || !this.validKeys.has(bearer))) {
      res.writeHead(401, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: { message: 'Incorrect API key provided', code: 'invalid_api_key' } }));
      return;
    }

    const scriptedKey = body.model && this.scriptedByModel.get(body.model)?.length
      ? body.model
      : this.scriptedByModel.get('*')?.length
        ? '*'
        : undefined;
    if (!isNaming && scriptedKey) {
      const turn = this.scriptedByModel.get(scriptedKey)!.shift()!;
      if (turn.status && turn.status >= 400) {
        res.writeHead(turn.status, { 'Content-Type': 'application/json', ...(turn.headers ?? {}) });
        res.end(JSON.stringify(turn.errorBody ?? { error: { message: `HTTP ${turn.status}` } }));
        return;
      }
    }

    const usage = {
      prompt_tokens: 40,
      completion_tokens: 10,
      total_tokens: 50,
      ...(this.costUsd !== undefined ? { cost: this.costUsd } : {}),
    };

    const diagReq = /requestId\s*\\*"([0-9a-f-]{36})\\*"/.exec(msgText);
    const receiptMatch = /(flujo-tool-[0-9a-f-]{36})/.exec(msgText);
    const toolName = body.tools?.[0]?.function?.name;
    if (this.supportsTools && diagReq && toolName && !receiptMatch) {
      const call = {
        id: `call_${this.calls.length}`,
        index: 0,
        type: 'function',
        function: { name: toolName, arguments: JSON.stringify({ requestId: diagReq[1], payload: { values: [2, 3] } }) },
      };
      if (body.stream) {
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        res.write(
          `data: ${JSON.stringify({
            id: 'cmpl-tool',
            object: 'chat.completion.chunk',
            created: 1,
            model: body.model ?? 'custom-gpt',
            choices: [{ index: 0, delta: { role: 'assistant', content: null, tool_calls: [call] }, finish_reason: null }],
          })}\n\n`,
        );
        res.write(
          `data: ${JSON.stringify({
            id: 'cmpl-tool',
            object: 'chat.completion.chunk',
            created: 1,
            model: body.model ?? 'custom-gpt',
            choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }],
            usage,
          })}\n\n`,
        );
        res.end('data: [DONE]\n\n');
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          id: 'cmpl-tool',
          object: 'chat.completion',
          created: 1,
          model: body.model ?? 'custom-gpt',
          choices: [{ index: 0, finish_reason: 'tool_calls', message: { role: 'assistant', content: null, tool_calls: [call] } }],
          usage,
        }),
      );
      return;
    }

    const replyText = receiptMatch
      ? receiptMatch[1]
      : isNaming
        ? 'Everyday Chat'
        : `Answered by ${body.model ?? 'custom'}.`;

    if (body.stream) {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.write(
        `data: ${JSON.stringify({
          id: 'cmpl-1',
          object: 'chat.completion.chunk',
          created: 1,
          model: body.model ?? 'custom-gpt',
          choices: [{ index: 0, delta: { role: 'assistant', content: replyText }, finish_reason: null }],
        })}\n\n`,
      );
      res.write(
        `data: ${JSON.stringify({
          id: 'cmpl-1',
          object: 'chat.completion.chunk',
          created: 1,
          model: body.model ?? 'custom-gpt',
          choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
          usage,
        })}\n\n`,
      );
      res.end('data: [DONE]\n\n');
      return;
    }

    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(
      JSON.stringify({
        id: 'cmpl-1',
        object: 'chat.completion',
        created: 1,
        model: body.model ?? 'custom-gpt',
        choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: replyText } }],
        usage,
      }),
    );
  }
}

let flujo: RealChatServer;
let baseFetch: typeof fetch;
let keyProvider: KeyCheckedProvider;
let signInStandIns: SignInAiStandIns;
let restoreMedia: (() => void) | undefined;
let seq = 0;
const nextId = (prefix: string) => `${prefix}-${(seq += 1)}`;

const aiSetup = (model: Pick<Model, 'id' | 'displayName' | 'name' | 'fallbackPolicy'>): ChatSetup => ({
  answerer: {
    kind: model.fallbackPolicy ? 'choice' : 'ai',
    id: model.id,
    name: model.displayName || model.name,
  },
  apps: [],
  level: 'never',
});

function installFlujoOriginFetch(): void {
  const origin = window.location.origin;
  const wrapped: typeof fetch = (input: RequestInfo | URL, init?: RequestInit) => {
    if (typeof input === 'string') {
      if (input.startsWith(origin) && (input.length === origin.length || input[origin.length] === '/')) {
        return baseFetch(input.slice(origin.length) || '/', init);
      }
      return baseFetch(input, init);
    }
    if (input instanceof URL) {
      if (input.origin === origin) return baseFetch(`${input.pathname}${input.search}`, init);
      return baseFetch(input, init);
    }
    if (input.url.startsWith(origin) && (input.url.length === origin.length || input.url[origin.length] === '/')) {
      return baseFetch(new Request(`${flujo.address}${input.url.slice(origin.length)}`, input), init);
    }
    return baseFetch(input, init);
  };
  globalThis.fetch = wrapped;
  window.fetch = wrapped;
}

function chatApi() {
  return (require('@/frontend/chat/api') as typeof import('@/frontend/chat/api')).createChatPageApi();
}

function resetBrowserWorkspace(workspace = 'default-workspace', address = '/models'): void {
  const wsMod = require('@/frontend/utils/workspaceSelection') as typeof import('@/frontend/utils/workspaceSelection');
  wsMod.__resetWorkspaceSelectionForTests();
  installFlujoOriginFetch();
  window.localStorage.clear();
  window.sessionStorage.clear();
  window.localStorage.setItem(wsMod.WORKSPACE_STORAGE_KEY, workspace);
  window.history.replaceState(null, '', address);
  wsMod.initializeWorkspaceSelection();
  globalThis.fetch = window.fetch;
}

async function restartFlujo(workspace = 'default-workspace', address = '/models'): Promise<void> {
  cleanup();
  const wsMod = require('@/frontend/utils/workspaceSelection') as typeof import('@/frontend/utils/workspaceSelection');
  wsMod.__resetWorkspaceSelectionForTests();
  globalThis.fetch = baseFetch;
  await flujo.withApps(async () => {
    await flujo.part<typeof import('@/backend/services/mcp/appInstallations')>('backend/services/mcp/appInstallations')
      .pauseInstallations();
    await flujo.part<typeof import('@/backend/init')>('backend/init').shutdownBackendServices('test-restart');
  });
  await flujo.restart();
  (globalThis as Record<string, unknown>).__flujo_shutdown_hooks_registered = true;
  baseFetch = globalThis.fetch;
  await signInStandIns.seedSignInHomes(flujo);
  resetBrowserWorkspace(workspace, address);
}

async function makeWorkspace(title: string): Promise<string> {
  const res = await baseFetch('/api/workspaces', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: title }),
  });
  expect(res.status).toBe(201);
  return ((await res.json()) as { workspace: { name: string } }).workspace.name;
}

async function cleanupWorkspace(name: string): Promise<void> {
  await baseFetch('/api/workspaces', {
    method: 'DELETE',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name }),
  }).catch(() => undefined);
  await baseFetch(`/api/workspaces/deleted/${encodeURIComponent(name)}`, { method: 'DELETE' }).catch(() => undefined);
}

async function mountShell(children: React.ReactNode, options?: { container?: HTMLElement }) {
  const { I18nProvider } = require('@/frontend/contexts/I18nContext') as typeof import('@/frontend/contexts/I18nContext');
  const { ThemeProvider } = require('@/frontend/contexts/ThemeContext') as typeof import('@/frontend/contexts/ThemeContext');
  const { StorageProvider } = require('@/frontend/contexts/StorageContext') as typeof import('@/frontend/contexts/StorageContext');
  const { AllowanceProvider } = require('@/frontend/contexts/AllowanceContext') as typeof import('@/frontend/contexts/AllowanceContext');
  const { AskFlujoProvider } = require('@/frontend/contexts/AskFlujoContext') as typeof import('@/frontend/contexts/AskFlujoContext');
  const LookOnly = (require('@/frontend/access/LookOnly') as typeof import('@/frontend/access/LookOnly')).default;
  const { SetupServicesContext, createSetupServices } =
    require('@/frontend/chat/setup/services') as typeof import('@/frontend/chat/setup/services');

  let view!: ReturnType<typeof render>;
  await act(async () => {
    view = render(
      h(
        I18nProvider,
        null,
        h(
          ThemeProvider,
          null,
          h(
            StorageProvider,
            null,
            h(
              AllowanceProvider,
              null,
              h(
                AskFlujoProvider,
                null,
                h(
                  SetupServicesContext.Provider,
                  { value: createSetupServices() },
                  h(LookOnly, null, children),
                ),
              ),
            ),
          ),
        ),
      ),
      options,
    );
  });
  return view;
}

/** What a person clicks on the page that is open. */
async function press(name: string | RegExp, role = 'button'): Promise<void> {
  const target = () => [...document.querySelectorAll(role === 'button' ? 'button' : `[role="${role}"]`)].find(element => {
    const shown = element.getAttribute('aria-label') ?? element.textContent ?? '';
    return typeof name === 'string' ? shown === name : name.test(shown);
  });
  await wait(() => target() !== undefined, `the ${role} ${name}`);
  await act(async () => { fireEvent.click(target()!); });
}

const sheet = () => document.querySelector('[role="dialog"]');

/** What a person types into the field with this name, in the sheet when one is open. */
async function typeInto(field: string, value: string): Promise<void> {
  const input = () => (sheet() ?? document).querySelector(`input[name="${field}"]`);
  await wait(() => input() !== null, `the field ${field}`);
  await act(async () => { fireEvent.change(input()!, { target: { value } }); });
}

async function choose(name: string, option: string): Promise<void> {
  await screen.findByRole('combobox', { name });
  await chooseOption(name, option);
}

const opens = (name: string) => wait(() =>
  [...document.querySelectorAll('section h2')].some(heading => heading.textContent === name), `the page of ${name}`);

const noSheet = () => wait(() => sheet() === null, 'the sheet to close');

beforeAll(async () => {
  restoreMedia = stubMatchMedia(query => query.includes('min-width'));
  window.scrollTo = () => undefined;
  Element.prototype.scrollIntoView = () => undefined;
  if (typeof globalThis.ResizeObserver === 'undefined') {
    globalThis.ResizeObserver = class ResizeObserver {
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
    };
  }
  if (typeof globalThis.IntersectionObserver === 'undefined') {
    globalThis.IntersectionObserver = class IntersectionObserver {
      observe(): void {}
      unobserve(): void {}
      disconnect(): void {}
    } as unknown as typeof IntersectionObserver;
  }
  if (typeof Blob.prototype.text !== 'function') {
    Blob.prototype.text = function readBlobAsText() {
      return new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : '');
        reader.onerror = () => reject(reader.error ?? new Error('FileReader failed'));
        reader.readAsText(this);
      });
    };
  }
  const origAnchorClick = HTMLAnchorElement.prototype.click;
  HTMLAnchorElement.prototype.click = function anchorClick() {
    if (this.hasAttribute('download')) return;
    origAnchorClick.call(this);
  };
  keyProvider = new KeyCheckedProvider();
  await keyProvider.start();
  flujo = await RealChatServer.start();
  (globalThis as Record<string, unknown>).__flujo_shutdown_hooks_registered = true;
  baseFetch = globalThis.fetch;
  signInStandIns = await SignInAiStandIns.start(flujo);
});

beforeEach(() => {
  keyProvider.reset();
  signInStandIns.resetFlags();
  signInStandIns.turns.length = 0;
  resetBrowserWorkspace('default-workspace', '/models');
});

afterEach(async () => {
  cleanup();
  flujo.ai.finishAll();
  await flujo.rest();
  const wsMod = require('@/frontend/utils/workspaceSelection') as typeof import('@/frontend/utils/workspaceSelection');
  wsMod.__resetWorkspaceSelectionForTests();
  globalThis.fetch = baseFetch;
});

afterAll(async () => {
  cleanup();
  restoreMedia?.();
  await flujo.withApps(async () => {
    await flujo.part<typeof import('@/backend/services/mcp/appInstallations')>('backend/services/mcp/appInstallations')
      .pauseInstallations();
    await flujo.part<typeof import('@/backend/init')>('backend/init').shutdownBackendServices('test-end');
  });
  await signInStandIns.close();
  await flujo.close();
  await keyProvider.close();
});

interface FurtherRow {
  what: string;
  state: string;
  run: () => Promise<void>;
}

const rows: FurtherRow[] = [
  {
    what: 'restarts into a password-locked workspace, unlocks through EncryptionAuthDialog, sees shared-value AI keys healthy on AiModelsPage and GlobalEnvSettings, and runs a chat',
    state: 'password-protected workspace with a secret shared-value AI key (${global:TEAM_AI_KEY}) unlocked in the browser after a cold restart',
    run: async () => {
      const ws = await makeWorkspace(nextId('Locked Shared Key'));
      try {
        resetBrowserWorkspace(ws, `/settings?workspace=${encodeURIComponent(ws)}&section=encryption`);
        const { changeSharedValues } =
          require('@/frontend/services/sharedValues') as typeof import('@/frontend/services/sharedValues');
        const { modelService } = require('@/frontend/services/model') as typeof import('@/frontend/services/model');

        await changeSharedValues({
          action: 'setAll',
          variables: {
            TEAM_AI_KEY: { value: 'sk-live-good', metadata: { isSecret: true } },
            TEAM_MOTTO: { value: 'Calm and accurate', metadata: { isSecret: false } },
          },
        });

        const added = await modelService.addModel({
          id: nextId('locked-shared-ai'),
          name: 'custom-gpt',
          displayName: 'Vault Team AI',
          provider: 'litellm',
          adapter: 'openai',
          baseUrl: keyProvider.baseUrl,
          ApiKey: '${global:TEAM_AI_KEY}',
        });
        expect(added.success).toBe(true);
        const vaultAi = added.model!;

        const passphrase = 'everyday-vault-passphrase-2026!';
        const initRes = await fetch('/api/encryption/secure', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'initialize', password: passphrase }),
        });
        expect(initRes.status).toBe(200);

        await changeSharedValues({
          action: 'setAll',
          variables: {
            TEAM_REGION: { value: 'eu-west', metadata: { isSecret: false } },
          },
        });

        await restartFlujo(ws, `/models?workspace=${encodeURIComponent(ws)}&model=${encodeURIComponent(vaultAi.id)}`);
        expect((await fetch('/api/model')).status).toBe(423);

        const EncryptionAuthDialog =
          (require('@/frontend/components/EncryptionAuthDialog') as typeof import('@/frontend/components/EncryptionAuthDialog')).default;
        const AiModelsPage =
          (require('@/frontend/components/models/page/AiModelsPage') as typeof import('@/frontend/components/models/page/AiModelsPage')).default;
        const GlobalEnvSettings =
          (require('@/frontend/components/Settings/GlobalEnvSettings') as typeof import('@/frontend/components/Settings/GlobalEnvSettings')).default;

        const view = await mountShell(
          h(React.Fragment, null, h(EncryptionAuthDialog), h(AiModelsPage), h(GlobalEnvSettings)),
        );

        let pwInput!: HTMLElement;
        await wait(() => {
          const found = screen.queryByLabelText(/Password of/i);
          if (found) pwInput = found;
          return Boolean(found);
        }, 'EncryptionAuthDialog password input to appear');

        await act(async () => {
          fireEvent.change(pwInput, { target: { value: 'wrong-passphrase-attempt!' } });
          fireEvent.submit(pwInput.closest('form')!);
        });
        await wait(
          () => screen.queryByText(/not the password of/i) !== null,
          'EncryptionAuthDialog to reject wrong password',
        );

        await act(async () => {
          fireEvent.change(pwInput, { target: { value: passphrase } });
          fireEvent.submit(pwInput.closest('form')!);
        });

        await wait(
          () => screen.queryByLabelText(/Password of/i) === null,
          'EncryptionAuthDialog to close after unlock',
        );
        await wait(
          () => screen.queryAllByText('Vault Team AI').length > 0,
          'AiModelsPage to render Vault Team AI after unlock',
        );

        // After unlocking in-place, StorageContext must have loaded globalEnvVars so:
        // 1) GlobalEnvSettings shows TEAM_AI_KEY and TEAM_MOTTO, and
        // 2) AiModelsPage does NOT falsely mark Vault Team AI as missing its key ("Needs a key").
        await wait(
          () =>
            screen.queryAllByText('TEAM_AI_KEY').length > 0 &&
            screen.queryAllByText('TEAM_MOTTO').length > 0 &&
            screen.queryAllByText('TEAM_REGION').length > 0 &&
            screen.queryAllByDisplayValue('eu-west').length > 0,
          'GlobalEnvSettings to display saved shared values after unlock',
        );
        const { translate } = require('@/frontend/i18n/messages') as typeof import('@/frontend/i18n/messages');
        expect(screen.queryByText(translate('en', 'aiModels.state.noKey'))).toBeNull();

        const chatId = nextId('vault-unlocked-chat');
        await chatApi().sendMessage(chatId, {
          clientId: 'm-vault-1',
          text: 'Check shared key after browser unlock',
          when: 'after',
          setup: aiSetup(vaultAi),
        });
        await flujo.rest();
        const opened = await chatApi().openChat(chatId, {});
        expect(
          opened.messages.some(m => m.role === 'assistant' && String(m.content).includes('Answered by custom-gpt.')),
        ).toBe(true);
        expect(keyProvider.calls.some(c => c.auth === 'sk-live-good')).toBe(true);

        view.unmount();
      } finally {
        await cleanupWorkspace(ws);
      }
    },
  },
  {
    what: 'protects a masked shared secret across Show openly and Keep secret, and resolves two-window rename and edit conflicts on GlobalEnvSettings',
    state: 'two windows changing and renaming shared values while an AI uses the secret shared key across reload and restart',
    run: async () => {
      const ws = await makeWorkspace(nextId('Shared Values Conflict'));
      try {
        resetBrowserWorkspace(ws, `/settings?workspace=${encodeURIComponent(ws)}&section=globalEnv`);
        const { changeSharedValues } =
          require('@/frontend/services/sharedValues') as typeof import('@/frontend/services/sharedValues');
        const { modelService } = require('@/frontend/services/model') as typeof import('@/frontend/services/model');
        const { translate } = require('@/frontend/i18n/messages') as typeof import('@/frontend/i18n/messages');

        await changeSharedValues({
          action: 'setAll',
          variables: {
            TEAM_SECRET: { value: 'sk-live-good', metadata: { isSecret: true } },
            API_REGION: { value: 'eu-west', metadata: { isSecret: false } },
          },
        });

        const added = await modelService.addModel({
          id: nextId('shared-conflict-ai'),
          name: 'custom-gpt',
          displayName: 'Conflict Team AI',
          provider: 'litellm',
          adapter: 'openai',
          baseUrl: keyProvider.baseUrl,
          ApiKey: '${global:TEAM_SECRET}',
        });
        expect(added.success).toBe(true);
        const teamAi = added.model!;

        const loadGlobalEnvPage = () =>
          (require('@/frontend/components/Settings/GlobalEnvSettings') as typeof import('@/frontend/components/Settings/GlobalEnvSettings')).default;
        let view = await mountShell(h(loadGlobalEnvPage()));

        await wait(
          () => screen.queryAllByText('TEAM_SECRET').length > 0 && screen.queryByDisplayValue('eu-west') !== null,
          'GlobalEnvSettings initial values',
        );

        // 1. Toggle TEAM_SECRET to "Show it openly" without typing: Save must be disabled so the hidden secret cannot be wiped,
        //    and toggling back to "Keep it secret" must preserve the stored secret when saving another edit.
        await act(async () => {
          fireEvent.click(screen.getByRole('button', { name: translate('en', 'values.more', { name: 'TEAM_SECRET' }) }));
        });
        await act(async () => {
          fireEvent.click(screen.getByRole('menuitem', { name: translate('en', 'values.showOpenly') }));
        });
        expect(screen.getByText(translate('en', 'values.typeAgain'))).toBeInTheDocument();
        expect(screen.getByRole('button', { name: translate('en', 'values.save') })).toBeDisabled();

        await act(async () => {
          fireEvent.click(screen.getByRole('button', { name: translate('en', 'values.more', { name: 'TEAM_SECRET' }) }));
        });
        await act(async () => {
          fireEvent.click(screen.getByRole('menuitem', { name: translate('en', 'values.keepSecret') }));
        });
        await act(async () => {
          fireEvent.change(screen.getByDisplayValue('eu-west'), { target: { value: 'eu-central' } });
        });
        const saveBtn1 = screen.getByRole('button', { name: translate('en', 'values.save') });
        expect(saveBtn1).not.toBeDisabled();
        await act(async () => {
          fireEvent.click(saveBtn1);
        });
        await wait(
          () => screen.queryByText(translate('en', 'settings.globalEnv.success')) !== null,
          'saving API_REGION while preserving TEAM_SECRET',
        );

        // Prove TEAM_SECRET was not wiped: testing Conflict Team AI still authenticates with sk-live-good.
        expect((await modelService.testModel({ modelId: teamAi.id })).ok).toBe(true);

        // 2. Rename TEAM_SECRET -> PROD_SECRET and edit API_REGION -> us-east in Window 1 while Window 2 creates PROD_SECRET.
        await act(async () => {
          fireEvent.click(screen.getByRole('button', { name: translate('en', 'values.more', { name: 'TEAM_SECRET' }) }));
        });
        await act(async () => {
          fireEvent.click(screen.getByRole('menuitem', { name: translate('en', 'values.rename') }));
        });
        await act(async () => {
          fireEvent.change(screen.getByDisplayValue('TEAM_SECRET'), { target: { value: 'PROD_SECRET' } });
          fireEvent.change(screen.getByDisplayValue('eu-central'), { target: { value: 'us-east' } });
        });

        await changeSharedValues({
          action: 'setAll',
          variables: {
            PROD_SECRET: { value: 'from-second-window', metadata: { isSecret: false } },
          },
        });

        await act(async () => {
          fireEvent.click(screen.getByRole('button', { name: translate('en', 'values.save') }));
        });
        await wait(
          () => screen.queryByRole('dialog', { name: translate('en', 'settings.globalEnv.meanwhile.title') }) !== null,
          'ValuesChangedQuestion conflict dialog to appear',
        );

        await act(async () => {
          fireEvent.click(screen.getByRole('button', { name: translate('en', 'settings.globalEnv.meanwhile.theirs') }));
        });
        await wait(
          () =>
            screen.queryByRole('dialog', { name: translate('en', 'settings.globalEnv.meanwhile.title') }) === null &&
            screen.queryByDisplayValue('from-second-window') !== null &&
            screen.queryByDisplayValue('us-east') !== null,
          'GlobalEnvSettings to adopt theirs for PROD_SECRET and save us-east',
        );
        // Because the rename to PROD_SECRET was dropped in favor of Window 2, the banner must show plain "Saved" without claiming TEAM_SECRET was kept from a rename.
        expect(screen.getByText(translate('en', 'settings.globalEnv.success'))).toBeInTheDocument();
        expect(screen.queryByText(/The old name TEAM_SECRET is still stored/i)).toBeNull();

        // 3. Another concurrent conflict resolved with "Save mine", then restart FLUJO and reload the page.
        await act(async () => {
          fireEvent.change(screen.getByDisplayValue('us-east'), { target: { value: 'ap-south' } });
        });
        await changeSharedValues({
          action: 'setAll',
          variables: {
            API_REGION: { value: 'sa-east', metadata: { isSecret: false } },
          },
        });
        await act(async () => {
          fireEvent.click(screen.getByRole('button', { name: translate('en', 'values.save') }));
        });
        await wait(
          () => screen.queryByRole('dialog', { name: translate('en', 'settings.globalEnv.meanwhile.title') }) !== null,
          'second ValuesChangedQuestion conflict dialog',
        );
        await act(async () => {
          fireEvent.click(screen.getByRole('button', { name: translate('en', 'settings.globalEnv.meanwhile.mine') }));
        });
        await wait(
          () =>
            screen.queryByRole('dialog') === null &&
            screen.queryByText(translate('en', 'settings.globalEnv.success')) !== null &&
            screen.queryByDisplayValue('ap-south') !== null,
          'Save mine to persist ap-south',
        );
        view.unmount();

        await restartFlujo(ws, `/settings?workspace=${encodeURIComponent(ws)}&section=globalEnv`);
        view = await mountShell(h(loadGlobalEnvPage()));
        await wait(
          () =>
            screen.queryByDisplayValue('ap-south') !== null &&
            screen.queryByDisplayValue('from-second-window') !== null &&
            screen.queryAllByText('TEAM_SECRET').length > 0,
          'shared values persisted after restart and reload',
        );
        const reloadedModelSvc = (require('@/frontend/services/model') as typeof import('@/frontend/services/model')).modelService;
        expect((await reloadedModelSvc.testModel({ modelId: teamAi.id })).ok).toBe(true);
        view.unmount();
      } finally {
        await cleanupWorkspace(ws);
      }
    },
  },
  {
    what: 'syncs fallback policy program names and custom thinking levels across two windows without overwriting on blur, repairs a deleted policy member, and adopts a restored AI for the built-in agent',
    state: 'AiModelsPage open in Window 1 while Window 2 edits OrderSettings and MoreSettings, deletes a member, and deletes all AIs before Bring back restores one',
    run: async () => {
      const ws = await makeWorkspace(nextId('Models Two Windows'));
      try {
        resetBrowserWorkspace(ws, `/models?workspace=${encodeURIComponent(ws)}`);

        const { modelService } = require('@/frontend/services/model') as typeof import('@/frontend/services/model');
        const { flowService } = require('@/frontend/services/flow') as typeof import('@/frontend/services/flow');
        const { translate } = require('@/frontend/i18n/messages') as typeof import('@/frontend/i18n/messages');
        const { newChatAiOf } = require('@/shared/types/model/newChats') as typeof import('@/shared/types/model/newChats');
        const { DEFAULT_FALLBACK_TRIGGERS } =
          require('@/shared/types/model/fallbackPolicy') as typeof import('@/shared/types/model/fallbackPolicy');

        const primaryRes = await modelService.addModel({
          id: nextId('primary-studio'),
          name: 'studio-primary',
          displayName: 'Primary Studio AI',
          provider: 'litellm',
          adapter: 'openai',
          baseUrl: keyProvider.baseUrl,
          ApiKey: 'sk-live-good',
          reasoningEffortOptions: ['low', 'high'],
        });
        expect(primaryRes.success).toBe(true);
        const primaryAi = primaryRes.model!;

        const backupRes = await modelService.addModel({
          id: nextId('backup-studio'),
          name: 'studio-backup',
          displayName: 'Backup Studio AI',
          provider: 'openai',
          adapter: 'openai',
          baseUrl: keyProvider.baseUrl,
          ApiKey: 'sk-live-good',
        });
        expect(backupRes.success).toBe(true);
        const backupAi = backupRes.model!;

        const thirdRes = await modelService.addModel({
          id: nextId('third-studio'),
          name: 'studio-third',
          displayName: 'Third Studio AI',
          provider: 'openai',
          adapter: 'openai',
          baseUrl: keyProvider.baseUrl,
          ApiKey: 'sk-live-good',
        });
        expect(thirdRes.success).toBe(true);
        const thirdAi = thirdRes.model!;

        const policyRes = await modelService.addModel({
          id: nextId('order-studio'),
          name: 'policy/initial-order',
          displayName: 'Studio Order',
          ApiKey: '',
          fallbackPolicy: {
            modelIds: [primaryAi.id, backupAi.id],
            triggers: DEFAULT_FALLBACK_TRIGGERS,
          },
        });
        expect(policyRes.success).toBe(true);
        const policyAi = policyRes.model!;

        const loadModelsPage = () =>
          (require('@/frontend/components/models/page/AiModelsPage') as typeof import('@/frontend/components/models/page/AiModelsPage')).default;

        // 1. Open Studio Order in Window 1 with Technical fold open; Window 2 renames policy/initial-order -> policy/team-routing.
        window.history.replaceState(
          null,
          '',
          `/models?workspace=${encodeURIComponent(ws)}&edit=${encodeURIComponent(policyAi.id)}`,
        );
        const view = await mountShell(h(loadModelsPage()));

        let techFoldBtn!: HTMLElement;
        await wait(() => {
          const btn = screen.queryByRole('button', { name: translate('en', 'aiModels.details.technical') });
          if (btn) techFoldBtn = btn;
          return Boolean(btn);
        }, 'OrderSettings Technical fold button to appear');
        await act(async () => {
          fireEvent.click(techFoldBtn);
        });

        let programInput!: HTMLInputElement;
        await wait(() => {
          const el = document.querySelector('input[name="name"]') as HTMLInputElement | null;
          if (el && el.value === 'initial-order') programInput = el;
          return Boolean(el && el.value === 'initial-order');
        }, 'OrderSettings NameForPrograms input to show initial-order');

        const patchRes1 = await modelService.changeModel(policyAi.id, { name: 'policy/team-routing' });
        expect(patchRes1.success).toBe(true);

        await wait(
          () => (document.querySelector('input[name="name"]') as HTMLInputElement | null)?.value === 'team-routing',
          'OrderSettings NameForPrograms input to follow Window 2 rename to team-routing',
        );

        // Focusing and blurring in Window 1 must NOT overwrite Window 2's rename back to initial-order.
        await act(async () => {
          fireEvent.focus(programInput);
          fireEvent.blur(programInput);
        });
        const afterBlurModel = (await modelService.readModels()).find(m => m.id === policyAi.id)!;
        expect(afterBlurModel.name).toBe('policy/team-routing');

        // 2. Switch Window 1 to Primary Studio AI; Window 2 updates reasoningEffortOptions -> ['off', 'medium', 'high'].
        await act(async () => {
          window.history.pushState(
            null,
            '',
            `/models?workspace=${encodeURIComponent(ws)}&edit=${encodeURIComponent(primaryAi.id)}`,
          );
        });
        await wait(
          () =>
            (document.querySelector('input[name="reasoningEffortOptions"]') as HTMLInputElement | null)?.value ===
            'low, high',
          'MoreSettings ThinkingLevels input to show low, high',
        );
        const patchRes2 = await modelService.changeModel(primaryAi.id, {
          reasoningEffortOptions: ['off', 'medium', 'high'],
        });
        expect(patchRes2.success).toBe(true);
        await wait(
          () =>
            (document.querySelector('input[name="reasoningEffortOptions"]') as HTMLInputElement | null)?.value ===
            'off, medium, high',
          'MoreSettings ThinkingLevels input to follow Window 2 update to off, medium, high',
        );

        // 3. Window 2 deletes Primary Studio AI; open Studio Order in Window 1, see (Removed AI), add Third Studio AI, remove (Removed AI), and run fallback chat!
        await modelService.deleteModel(primaryAi.id);
        await act(async () => {
          window.history.pushState(
            null,
            '',
            `/models?workspace=${encodeURIComponent(ws)}&edit=${encodeURIComponent(policyAi.id)}`,
          );
        });
        const goneMemberLabel = translate('en', 'aiModels.order.gone');
        await wait(
          () => screen.queryByText(goneMemberLabel) !== null,
          'OrderSettings to display (Removed AI) for deleted member',
        );

        const addToOrderCombo = screen.getByLabelText(translate('en', 'aiModels.order.add'));
        await act(async () => {
          fireEvent.mouseDown(addToOrderCombo);
        });
        const thirdOption = await screen.findByRole('option', { name: 'Third Studio AI' });
        await act(async () => {
          fireEvent.click(thirdOption);
        });
        await wait(
          () => screen.queryByRole('button', { name: translate('en', 'aiModels.order.remove', { name: goneMemberLabel }) }) !== null,
          'remove button to appear after adding Third Studio AI',
        );
        await act(async () => {
          fireEvent.click(
            screen.getByRole('button', { name: translate('en', 'aiModels.order.remove', { name: goneMemberLabel }) }),
          );
        });
        await wait(
          async () => {
            const saved = (await modelService.readModels()).find(m => m.id === policyAi.id);
            return JSON.stringify(saved?.fallbackPolicy?.modelIds) === JSON.stringify([backupAi.id, thirdAi.id]);
          },
          'repaired fallback policy [backupAi, thirdAi] saved',
        );

        const rateLimitTurn: CustomTurn = {
          status: 429,
          headers: { 'retry-after-ms': '1' },
          errorBody: { error: { message: 'Rate limit reached', code: 'rate_limit_exceeded' } },
        };
        keyProvider.scriptedByModel.set('studio-backup', [rateLimitTurn, rateLimitTurn, rateLimitTurn, rateLimitTurn]);
        const fallbackChat = nextId('repaired-order-chat');
        await chatApi().sendMessage(fallbackChat, {
          clientId: 'm-ord-1',
          text: 'Route over repaired fallback order',
          when: 'after',
          setup: aiSetup(policyAi),
        });
        await flujo.rest();
        const openedFallback = await chatApi().openChat(fallbackChat, {});
        expect(
          openedFallback.messages.some(
            m => m.role === 'assistant' && String(m.content).includes('Answered by studio-third.'),
          ),
        ).toBe(true);

        // 4. Delete all remaining AIs, add a temporary AI (adopted by default-flujo-agent), delete the temporary AI too,
        //    then navigate to deleted primaryAi on AiModelsPage and click "Bring back" in GoneHere!
        for (const m of await modelService.readModels()) {
          await modelService.deleteModel(m.id);
        }
        const tempAi = (
          await modelService.addModel({
            id: nextId('temp-studio'),
            name: 'studio-temp',
            displayName: 'Temporary AI',
            provider: 'openai',
            adapter: 'openai',
            baseUrl: keyProvider.baseUrl,
            ApiKey: 'sk-live-good',
          })
        ).model!;
        expect(newChatAiOf(await flowService.loadFlows({ refresh: true }))).toBe(tempAi.id);
        await modelService.deleteModel(tempAi.id);

        await act(async () => {
          window.history.pushState(
            null,
            '',
            `/models?workspace=${encodeURIComponent(ws)}&edit=${encodeURIComponent(primaryAi.id)}`,
          );
        });
        let bringBackBtn!: HTMLElement;
        await wait(() => {
          const btn = screen.queryByRole('button', { name: translate('en', 'gone.bringBack') });
          if (btn) bringBackBtn = btn;
          return Boolean(btn);
        }, 'GoneHere Bring back button for deleted Primary Studio AI');

        await act(async () => {
          fireEvent.click(bringBackBtn);
        });
        await wait(
          async () => (await modelService.readModels()).some(m => m.id === primaryAi.id),
          'Primary Studio AI restored from trash',
        );
        await wait(
          async () => newChatAiOf(await flowService.loadFlows({ refresh: true })) === primaryAi.id,
          'new chats to answer with Primary Studio AI again',
        );

        view.unmount();
        await restartFlujo(ws, `/models?workspace=${encodeURIComponent(ws)}`);
        const postRestartFlowSvc = (require('@/frontend/services/flow') as typeof import('@/frontend/services/flow')).flowService;
        expect(newChatAiOf(await postRestartFlowSvc.loadFlows({ refresh: true }))).toBe(primaryAi.id);
      } finally {
        await cleanupWorkspace(ws);
      }
    },
  },
  {
    what: 'reads year-old and 1,050-run usage on UsagePage and AllNumbersPage, paginates SingleCalls, compares two versions, and keeps an AI live in every-workspace usage when deleted in a later workspace',
    state: '450-day-old and recent records with 1,060 runs across two workspaces where zzz-workspace deleted an AI that alpha-workspace still uses',
    run: async () => {
      const wsAlpha = await makeWorkspace(nextId('alpha-usage'));
      const wsZzz = await makeWorkspace(nextId('zzz-usage'));
      try {
        const sharedModelId = nextId('shared-studio-ai');
        const scaleModelId = nextId('scale-studio-ai');

        // 1. Add Shared Studio AI in zzz-workspace and then delete it so it sits in zzz-workspace's trash.
        resetBrowserWorkspace(wsZzz, `/models?workspace=${encodeURIComponent(wsZzz)}`);
        {
          const { modelService } = require('@/frontend/services/model') as typeof import('@/frontend/services/model');
          const added = await modelService.addModel({
            id: sharedModelId,
            name: 'studio-shared',
            displayName: 'Shared Studio AI',
            provider: 'openai',
            adapter: 'openai',
            baseUrl: keyProvider.baseUrl,
            ApiKey: 'sk-live-good',
          });
          expect(added.success).toBe(true);
          await modelService.deleteModel(sharedModelId);
        }

        // 2. Add Shared Studio AI (still live!) and Scale Runner AI in alpha-workspace.
        resetBrowserWorkspace(wsAlpha, `/models?workspace=${encodeURIComponent(wsAlpha)}`);
        {
          const { modelService } = require('@/frontend/services/model') as typeof import('@/frontend/services/model');
          expect(
            (
              await modelService.addModel({
                id: sharedModelId,
                name: 'studio-shared',
                displayName: 'Shared Studio AI',
                provider: 'openai',
                adapter: 'openai',
                baseUrl: keyProvider.baseUrl,
                ApiKey: 'sk-live-good',
              })
            ).success,
          ).toBe(true);
          expect(
            (
              await modelService.addModel({
                id: scaleModelId,
                name: 'studio-scale',
                displayName: 'Scale Runner AI',
                provider: 'openai',
                adapter: 'openai',
                baseUrl: keyProvider.baseUrl,
                ApiKey: 'sk-live-good',
              })
            ).success,
          ).toBe(true);
        }

        // 3. Seed 1,050 runs in alpha-workspace spanning 450 days ago (year-old) and 2 days ago, plus 10 runs in zzz-workspace.
        const { createStatisticsEvent } =
          require('@/backend/services/statistics') as typeof import('@/backend/services/statistics');
        const { dayName, dayNumber, recordsFile, statisticsDir, utcToday } =
          require('@/backend/services/statistics/files') as typeof import('@/backend/services/statistics/files');
        const { _clearStatisticsAggregateCacheForTests } =
          require('@/backend/services/statistics/aggregation') as typeof import('@/backend/services/statistics/aggregation');
        const { runWithWorkspace } = require('@/utils/workspace') as typeof import('@/utils/workspace');
        const { translate } = require('@/frontend/i18n/messages') as typeof import('@/frontend/i18n/messages');

        const today = utcToday();
        const yearOldDay = dayName(dayNumber(today) - 450);
        const recentDay = dayName(dayNumber(today) - 2);
        const flowSnap = { id: 'flow-studio-agent', name: 'Studio Agent' };

        const buildBatchLines = (opts: {
          day: string;
          prefix: string;
          count: number;
          modelId: string;
          modelName: string;
          revisionId: string;
          tokensPerRun: number;
          failFirst: number;
          extraFlows?: number;
        }): string => {
          const lines: string[] = [];
          for (let i = 0; i < opts.count; i++) {
            const extraIdx = opts.extraFlows ? i - (opts.count - opts.extraFlows) : -1;
            const runFlow =
              extraIdx >= 0
                ? { id: `flow-helper-${extraIdx}`, name: `Helper Agent ${extraIdx}` }
                : flowSnap;
            const runId = `${opts.prefix}-run-${String(i).padStart(4, '0')}`;
            const sec = String(i % 60).padStart(2, '0');
            const min = String(Math.floor(i / 60) % 60).padStart(2, '0');
            const hr = String(Math.floor(i / 3600) % 24).padStart(2, '0');
            const tsStart = `${opts.day}T${hr}:${min}:${sec}.000Z`;
            const tsEnd = `${opts.day}T${hr}:${min}:${sec}.500Z`;
            const failed = i < opts.failFirst;
            const outcome = failed ? 'error' : 'completed';
            const revisions = { flowRevisionId: opts.revisionId };
            const runCtx = {
              source: 'chat' as const,
              flow: runFlow,
              flowRevisionId: opts.revisionId,
              startedAt: tsStart,
            };
            lines.push(
              JSON.stringify(
                createStatisticsEvent({
                  type: 'run.started',
                  timestamp: tsStart,
                  runId,
                  source: 'chat',
                  flow: runFlow,
                  revisions,
                }),
              ),
              JSON.stringify(
                createStatisticsEvent({
                  type: 'model.attempt',
                  timestamp: tsStart,
                  runId,
                  run: runCtx,
                  model: { id: opts.modelId, name: opts.modelName },
                  provider: { id: 'openai', name: 'OpenAI' },
                  attempt: 1,
                  outcome,
                  durationMs: 300,
                  ...(failed ? { errorClass: 'rate_limit' as const } : {}),
                  usage: {
                    inputTokens: Math.floor(opts.tokensPerRun * 0.6),
                    outputTokens: opts.tokensPerRun - Math.floor(opts.tokensPerRun * 0.6),
                    totalTokens: opts.tokensPerRun,
                    reportedCostUsd: 0.01,
                  },
                }),
              ),
              JSON.stringify(
                createStatisticsEvent({
                  type: 'tool.invocation',
                  timestamp: tsStart,
                  runId,
                  run: runCtx,
                  tool: { id: 'search_docs', name: 'search_docs', kind: 'mcp' },
                  provider: { id: 'docs-app', name: 'Docs App' },
                  invocationId: `${runId}-tool-1`,
                  outcome: 'completed',
                  durationMs: 80,
                }),
              ),
              JSON.stringify(
                createStatisticsEvent({
                  type: 'run.finished',
                  timestamp: tsEnd,
                  runId,
                  source: 'chat',
                  flow: runFlow,
                  outcome,
                  durationMs: 500,
                  ...(failed ? { errorClass: 'rate_limit' as const } : {}),
                  revisions,
                }),
              ),
            );
          }
          return `${lines.join('\n')}\n`;
        };

        await runWithWorkspace(wsAlpha, async () => {
          const dir = statisticsDir();
          await fs.mkdir(dir, { recursive: true });
          await fs.writeFile(
            recordsFile(dir, yearOldDay),
            buildBatchLines({
              day: yearOldDay,
              prefix: 'old',
              count: 525,
              modelId: sharedModelId,
              modelName: 'Shared Studio AI',
              revisionId: 'rev_v111111',
              tokensPerRun: 100,
              failFirst: 0,
            }),
            'utf8',
          );
          await fs.writeFile(
            recordsFile(dir, recentDay),
            buildBatchLines({
              day: recentDay,
              prefix: 'recent',
              count: 525,
              modelId: scaleModelId,
              modelName: 'Scale Runner AI',
              revisionId: 'rev_v222222',
              tokensPerRun: 200,
              failFirst: 25,
              extraFlows: 11,
            }),
            'utf8',
          );
        });
        await runWithWorkspace(wsZzz, async () => {
          const dir = statisticsDir();
          await fs.mkdir(dir, { recursive: true });
          await fs.writeFile(
            recordsFile(dir, recentDay),
            buildBatchLines({
              day: recentDay,
              prefix: 'zzz',
              count: 10,
              modelId: sharedModelId,
              modelName: 'Shared Studio AI',
              revisionId: 'rev_v111111',
              tokensPerRun: 1000,
              failFirst: 0,
            }),
            'utf8',
          );
        });
        _clearStatisticsAggregateCacheForTests();

        // 4. Mount UsagePage at /statistics?period=all and verify year-old + recent totals, then toggle Every workspace.
        resetBrowserWorkspace(
          wsAlpha,
          `/statistics?workspace=${encodeURIComponent(wsAlpha)}&period=all`,
        );
        const UsagePage =
          (require('@/frontend/components/usage/UsagePage') as typeof import('@/frontend/components/usage/UsagePage')).default;
        const usageView = await mountShell(h(UsagePage));

        await wait(
          () =>
            screen.queryByText('Scale Runner AI') !== null &&
            screen.queryByText('Shared Studio AI') !== null &&
            screen.queryByText(/157\.5 thousand/i) !== null,
          'UsagePage to render 1,050-run year-old and recent totals in alpha-workspace',
        );

        const everyWsSwitch = screen.getByRole('switch', { name: translate('en', 'usage.everyWorkspace') });
        await act(async () => {
          fireEvent.click(everyWsSwitch);
        });
        await wait(
          () => window.location.search.includes('workspaces=all'),
          'UsagePage URL to include workspaces=all',
        );

        const deletedLabel = translate('en', 'usage.gone', { name: 'Shared Studio AI' });
        await wait(
          () => screen.queryByText(/167\.5 thousand/i) !== null,
          'UsagePage every-workspace numbers to load',
        );
        // Shared Studio AI is still live in alpha-workspace, so it must NOT be labeled "(deleted)"!
        expect(screen.queryByText(deletedLabel)).toBeNull();
        expect(screen.queryByText('Shared Studio AI')).not.toBeNull();

        // Switch UsagePage tab to Agents and search in NumbersSearch.
        await act(async () => {
          fireEvent.click(screen.getByRole('tab', { name: translate('en', 'usage.by.flows') }));
        });
        await wait(
          () => screen.queryByText('Studio Agent') !== null && screen.queryByText('Helper Agent 0') !== null,
          'UsagePage Agents tab to show Studio Agent and Helper Agents',
        );
        const searchBox = screen.getByRole('searchbox');
        await act(async () => {
          fireEvent.change(searchBox, { target: { value: 'Studio Agent' } });
        });
        await wait(
          () => screen.queryByText('Helper Agent 0') === null && screen.queryByText('Studio Agent') !== null,
          'UsagePage NumbersSearch to filter to Studio Agent',
        );
        usageView.unmount();

        // 5. Mount AllNumbersPage at /statistics/all?period=all: check 1,050 runs, paginate SingleCalls, and compare versions.
        resetBrowserWorkspace(
          wsAlpha,
          `/statistics/all?workspace=${encodeURIComponent(wsAlpha)}&period=all`,
        );
        const AllNumbersPage =
          (require('@/frontend/components/usage/all/AllNumbersPage') as typeof import('@/frontend/components/usage/all/AllNumbersPage')).default;
        const allView = await mountShell(h(AllNumbersPage));

        await wait(
          () => screen.queryByText('1,050') !== null,
          'AllNumbersPage overview to show 1,050 runs across year-old and recent records',
        );

        // Open SingleCalls ("Single runs") and paginate with "Show more".
        await act(async () => {
          fireEvent.click(screen.getByRole('button', { name: translate('en', 'usage.list.runs') }));
        });
        let showMoreBtn!: HTMLElement;
        await wait(() => {
          const btn = screen.queryByRole('button', { name: translate('en', 'usage.table.more') });
          if (btn) showMoreBtn = btn;
          return Boolean(btn);
        }, 'SingleCalls sheet to show first page of 1,050 runs and Show more button');
        await act(async () => {
          fireEvent.click(showMoreBtn);
        });
        await wait(
          () => screen.queryByText(/100.*1,050/) !== null,
          'SingleCalls sheet to load second page (100 of 1,050)',
        );
        await act(async () => {
          fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
        });

        // Switch to Compare tab and compare rev_v111111 vs rev_v222222.
        await act(async () => {
          fireEvent.click(screen.getByRole('tab', { name: translate('en', 'usage.view.compare') }));
        });
        let firstVerCombo!: HTMLElement;
        await wait(() => {
          const el = screen.queryByRole('combobox', { name: translate('en', 'usage.compare.before') });
          if (el) firstVerCombo = el;
          return Boolean(el);
        }, 'CompareVersions First version combobox');

        await act(async () => {
          fireEvent.mouseDown(firstVerCombo);
        });
        const firstOptions = await screen.findAllByRole('option');
        expect(firstOptions.length).toBe(2);
        expect(firstOptions[0].textContent).toMatch(/525 runs/);
        await act(async () => {
          fireEvent.click(firstOptions[0]);
        });

        const secondVerCombo = screen.getByRole('combobox', { name: translate('en', 'usage.compare.after') });
        await act(async () => {
          fireEvent.mouseDown(secondVerCombo);
        });
        const secondOptions = await screen.findAllByRole('option');
        expect(secondOptions[1].textContent).toMatch(/525 runs/);
        await act(async () => {
          fireEvent.click(secondOptions[1]);
        });

        await wait(
          () => screen.queryByText(translate('en', 'usage.compare.result')) !== null,
          'CompareVersions breakdown table to appear for rev_v111111 vs rev_v222222',
        );
        allView.unmount();

        // 6. Restart FLUJO and reload UsagePage with workspaces=all to confirm persistence.
        await restartFlujo(
          wsAlpha,
          `/statistics?workspace=${encodeURIComponent(wsAlpha)}&period=all&workspaces=all`,
        );
        const PostRestartUsagePage =
          (require('@/frontend/components/usage/UsagePage') as typeof import('@/frontend/components/usage/UsagePage')).default;
        const postView = await mountShell(h(PostRestartUsagePage));
        const postTranslate = (require('@/frontend/i18n/messages') as typeof import('@/frontend/i18n/messages')).translate;
        await wait(
          () => screen.queryByText('Shared Studio AI') !== null && screen.queryByText('Scale Runner AI') !== null,
          'UsagePage after restart to render every-workspace models',
        );
        expect(screen.queryByText(postTranslate('en', 'usage.gone', { name: 'Shared Studio AI' }))).toBeNull();
        postView.unmount();
      } finally {
        await cleanupWorkspace(wsAlpha);
        await cleanupWorkspace(wsZzz);
      }
    },
  },
  {
    what: 'creates a workspace backup, restores over a renamed AI, undoes the restore, and inspects and restores an agent archive into a new workspace from PersonaRecoverySettings',
    state: 'workspace with an agent with memory and a renamed AI going through CreateBackupSettings, RestoreQuestion, BackupJobs Undo, PersonaRecoverySettings Inspect, and restart',
    run: async () => {
      const wsSource = await makeWorkspace(nextId('backup-source'));
      const wsRecovered = nextId('recovered-home');
      try {
        resetBrowserWorkspace(wsSource, `/settings?workspace=${encodeURIComponent(wsSource)}&section=backup`);

        const { runWithWorkspace } = require('@/utils/workspace') as typeof import('@/utils/workspace');
        const { createPersonaFromRole } =
          require('../enduringAgents/fixtures/personaFactory') as typeof import('../enduringAgents/fixtures/personaFactory');
        await runWithWorkspace(wsSource, async () => {
          await createPersonaFromRole({ name: 'Ada Memory Agent' });
        });

        const { modelService } = require('@/frontend/services/model') as typeof import('@/frontend/services/model');
        const { translate } = require('@/frontend/i18n/messages') as typeof import('@/frontend/i18n/messages');

        const addedAi = await modelService.addModel({
          id: nextId('recovery-studio-ai'),
          name: 'studio-recovery',
          displayName: 'Recovery Studio AI',
          provider: 'openai',
          adapter: 'openai',
          baseUrl: keyProvider.baseUrl,
          ApiKey: 'sk-live-good',
        });
        expect(addedAi.success).toBe(true);
        const recoveryAi = addedAi.model!;

        const CreateBackupSettings =
          (require('@/frontend/components/Settings/CreateBackupSettings') as typeof import('@/frontend/components/Settings/CreateBackupSettings')).default;
        const RestoreBackupSettings =
          (require('@/frontend/components/Settings/RestoreBackupSettings') as typeof import('@/frontend/components/Settings/RestoreBackupSettings')).default;
        const PersonaRecoverySettings =
          (require('@/frontend/components/Settings/PersonaRecoverySettings') as typeof import('@/frontend/components/Settings/PersonaRecoverySettings')).default;

        const backupView = await mountShell(
          h(
            React.Fragment,
            null,
            h(CreateBackupSettings, { open: false }),
            h(RestoreBackupSettings, { open: false }),
          ),
        );

        // 1. Create a workspace backup on CreateBackupSettings.
        await act(async () => {
          fireEvent.click(screen.getByRole('button', { name: translate('en', 'settings.backup.create') }));
        });

        await wait(async () => {
          const listFold = screen.queryByRole('button', { name: translate('en', 'settings.backup.list') });
          if (listFold && listFold.getAttribute('aria-expanded') === 'false') {
            fireEvent.click(listFold);
          }
          return screen.queryByText(translate('en', 'settings.backup.created')) !== null;
        }, 'CreateBackupSettings kept backup row to finish');

        // 2. Rename the AI after the backup, then restore the kept backup through RestoreQuestion.
        expect(
          (await modelService.updateModel({ ...recoveryAi, displayName: 'Renamed After Backup' })).success,
        ).toBe(true);

        await act(async () => {
          fireEvent.click(screen.getByRole('button', { name: translate('en', 'settings.backup.restoreAction') }));
        });

        let confirmDialog!: HTMLElement;
        await wait(() => {
          const dlg = screen.queryByRole('dialog', { name: translate('en', 'settings.backup.confirmTitle') });
          if (dlg) confirmDialog = dlg;
          return Boolean(dlg);
        }, 'RestoreQuestion confirmation dialog to open');

        await act(async () => {
          fireEvent.click(
            within(confirmDialog).getByRole('button', { name: translate('en', 'settings.backup.restoreAction') }),
          );
        });

        await wait(async () => {
          const restoresFold = screen.queryByRole('button', { name: translate('en', 'settings.backup.restores') });
          if (restoresFold && restoresFold.getAttribute('aria-expanded') === 'false') {
            fireEvent.click(restoresFold);
          }
          const models = await modelService.readModels();
          return (
            models.find(m => m.id === recoveryAi.id)?.displayName === 'Recovery Studio AI' &&
            screen.queryByRole('button', { name: translate('en', 'ui.undo') }) !== null
          );
        }, 'Restore to revert AI name to Recovery Studio AI and expose Undo button');

        // 3. Undo the restore from BackupJobs and verify the post-backup rename returns.
        await act(async () => {
          fireEvent.click(screen.getByRole('button', { name: translate('en', 'ui.undo') }));
        });
        let undoDialog!: HTMLElement;
        await wait(() => {
          const dlg = screen.queryByRole('dialog', { name: translate('en', 'settings.backup.undoTitle') });
          if (dlg) undoDialog = dlg;
          return Boolean(dlg);
        }, 'BackupJobs Undo confirmation dialog');

        await act(async () => {
          fireEvent.click(within(undoDialog).getByRole('button', { name: translate('en', 'ui.undo') }));
        });

        await wait(async () => {
          const models = await modelService.readModels();
          return models.find(m => m.id === recoveryAi.id)?.displayName === 'Renamed After Backup';
        }, 'Undo restore to put AI name back to Renamed After Backup');
        backupView.unmount();

        // 4. Mount PersonaRecoverySettings, prepare an agent archive, click Bring back -> type destination -> click Look inside!
        const personaView = await mountShell(h(PersonaRecoverySettings));
        await act(async () => {
          fireEvent.click(screen.getByRole('button', { name: translate('en', 'settings.personaRecovery.prepare') }));
        });

        let rowBringBackBtn!: HTMLElement;
        await wait(() => {
          const btn = screen.queryByRole('button', { name: translate('en', 'settings.backup.restoreAction') });
          if (btn) rowBringBackBtn = btn;
          return Boolean(btn);
        }, 'PersonaRecoverySettings kept archive row to finish with Bring back button');

        await act(async () => {
          fireEvent.click(rowBringBackBtn);
        });

        const destField = screen.getByRole('textbox', {
          name: translate('en', 'settings.personaRecovery.destination'),
        });
        await act(async () => {
          fireEvent.change(destField, { target: { value: wsRecovered } });
        });

        const inspectBtn = screen.getByRole('button', {
          name: translate('en', 'settings.personaRecovery.inspect'),
        });
        expect(inspectBtn).not.toBeDisabled();
        await act(async () => {
          fireEvent.click(inspectBtn);
        });

        // Clicking the primary Look inside button for a kept archive must open the inspection dialog directly!
        let inspectDialog!: HTMLElement;
        await wait(() => {
          const dlg = screen.queryByRole('dialog', {
            name: translate('en', 'settings.personaRecovery.inspect'),
          });
          if (dlg) inspectDialog = dlg;
          return Boolean(dlg);
        }, 'PersonaRecoverySettings inspection dialog to open after clicking Look inside');

        await act(async () => {
          fireEvent.click(
            within(inspectDialog).getByRole('button', {
              name: translate('en', 'settings.personaRecovery.restore'),
            }),
          );
        });

        await wait(
          () =>
            screen.queryByText(
              translate('en', 'settings.personaRecovery.success', { workspace: wsRecovered }),
            ) !== null,
          'PersonaRecoverySettings to finish restoring Ada Memory Agent into wsRecovered',
        );
        personaView.unmount();

        // 5. Restart FLUJO and verify both wsSource (undone restore) and wsRecovered (restored persona) persisted.
        await restartFlujo(wsSource, `/models?workspace=${encodeURIComponent(wsSource)}`);
        const postModelSvc = (require('@/frontend/services/model') as typeof import('@/frontend/services/model')).modelService;
        expect((await postModelSvc.readModels()).find(m => m.id === recoveryAi.id)?.displayName).toBe(
          'Renamed After Backup',
        );
        const postRunWithWs = (require('@/utils/workspace') as typeof import('@/utils/workspace')).runWithWorkspace;
        const { listPersonas } =
          require('@/backend/services/enduringAgents/store') as typeof import('@/backend/services/enduringAgents/store');
        const recoveredPersonas = await postRunWithWs(wsRecovered, () => listPersonas());
        expect(recoveredPersonas.map(p => p.name)).toContain('Ada Memory Agent');
      } finally {
        await cleanupWorkspace(wsSource);
        await cleanupWorkspace(wsRecovered);
      }
    },
  },
  {
    what: 'connects sign-in AIs from AddModelSheet, retries a transient failure in ModelTestDialog, creates and runs an agent from MakeAgentDialog, and keeps everything after restart',
    state: 'detected Google Antigravity and ChatGPT subscriptions alongside a key AI that fails once during ModelTestDialog before succeeding on retry',
    run: async () => {
      const ws = await makeWorkspace(nextId('signin-and-dialogs'));
      try {
        await signInStandIns.seedSignInHomes(flujo);
        resetBrowserWorkspace(ws, `/models?workspace=${encodeURIComponent(ws)}`);

        const { modelService } = require('@/frontend/services/model') as typeof import('@/frontend/services/model');
        const { flowService } = require('@/frontend/services/flow') as typeof import('@/frontend/services/flow');
        const { translate } = require('@/frontend/i18n/messages') as typeof import('@/frontend/i18n/messages');

        const AiModelsPage =
          (require('@/frontend/components/models/page/AiModelsPage') as typeof import('@/frontend/components/models/page/AiModelsPage')).default;
        const view = await mountShell(h(AiModelsPage));

        // 1. Empty state -> click Add AI -> connect Google Antigravity and ChatGPT from FoundHere!
        let addBtn!: HTMLElement;
        await wait(() => {
          const btn = screen.queryByRole('button', { name: translate('en', 'aiModels.add') });
          if (btn) addBtn = btn;
          return Boolean(btn);
        }, 'AiModelsPage empty-state Add AI button');

        await act(async () => {
          fireEvent.click(addBtn);
        });

        const agyUseLabel = `Google Antigravity: ${translate('en', 'chat.connect.use')}`;
        let agyUseBtn!: HTMLElement;
        await wait(() => {
          const btn = screen.queryByRole('button', { name: agyUseLabel });
          if (btn) agyUseBtn = btn;
          return Boolean(btn);
        }, 'AddModelSheet FoundHere button for Google Antigravity');

        await act(async () => {
          fireEvent.click(agyUseBtn);
        });

        await wait(
          async () =>
            screen.queryByRole('dialog') === null &&
            window.location.search.includes('edit=') &&
            (await modelService.readModels()).some(m => m.provider === 'antigravity-cli'),
          'Google Antigravity subscription AI connected and AddModelSheet closed',
        );

        // 2. Open AddModelSheet -> Other ways -> ConnectionForm (LiteLLM) to add KeyProvider AI right through the UI!
        await act(async () => {
          fireEvent.click(screen.getByRole('button', { name: translate('en', 'aiModels.add') }));
        });
        const otherWaysBtn = await screen.findByRole('button', {
          name: new RegExp(translate('en', 'chat.connect.otherWays'), 'i'),
        });
        await act(async () => {
          fireEvent.click(otherWaysBtn);
        });

        const serviceSelect = await screen.findByRole('combobox', {
          name: translate('en', 'aiModels.connection.service'),
        });
        await act(async () => {
          fireEvent.mouseDown(serviceSelect);
        });
        const litellmOption = await screen.findByRole('option', { name: 'LiteLLM Chat Completions' });
        await act(async () => {
          fireEvent.click(litellmOption);
        });

        const sheetDialog = screen.getByRole('dialog');
        const displayNameInput = sheetDialog.querySelector<HTMLInputElement>('input[name="displayName"]')!;
        const baseUrlInput = sheetDialog.querySelector<HTMLInputElement>('input[name="baseUrl"]')!;
        const apiKeyInput = sheetDialog.querySelector<HTMLInputElement>('input[name="ApiKey"]')!;
        const modelNameInput = sheetDialog.querySelector<HTMLInputElement>('input[name="name"]')!;
        await act(async () => {
          fireEvent.change(displayNameInput, { target: { value: 'KeyProvider AI' } });
          fireEvent.change(baseUrlInput, { target: { value: keyProvider.baseUrl } });
          fireEvent.change(apiKeyInput, { target: { value: 'sk-live-good' } });
          fireEvent.change(modelNameInput, { target: { value: 'studio-key-test' } });
          fireEvent.click(within(sheetDialog).getByRole('button', { name: translate('en', 'common.add') }));
        });

        let keyAi!: Model;
        await wait(async () => {
          if (screen.queryByRole('dialog') !== null) return false;
          const found = (await modelService.readModels()).find(m => m.displayName === 'KeyProvider AI');
          if (found) keyAi = found;
          return Boolean(found);
        }, 'AddModelSheet OtherWay ConnectionForm to add KeyProvider AI and close');

        // Also open AddModelSheet once more and connect the two AIs in fallback order ("Use one after the other")!
        await act(async () => {
          fireEvent.click(screen.getByRole('button', { name: translate('en', 'aiModels.add') }));
        });
        const connectInOrderBtn = await screen.findByRole('button', {
          name: new RegExp(translate('en', 'aiModels.add.order'), 'i'),
        });
        await act(async () => {
          fireEvent.click(connectInOrderBtn);
        });
        await wait(
          async () =>
            screen.queryByRole('dialog') === null &&
            (await modelService.readModels()).some(m => Boolean(m.fallbackPolicy)),
          'AddModelSheet connectInOrder to create fallback order policy',
        );

        await act(async () => {
          window.history.pushState(
            null,
            '',
            `/models?workspace=${encodeURIComponent(ws)}&edit=${encodeURIComponent(keyAi.id)}`,
          );
        });

        let moreForKeyBtn!: HTMLElement;
        await wait(() => {
          const btn = screen.queryByRole('button', {
            name: translate('en', 'aiModels.do.more', { name: 'KeyProvider AI' }),
          });
          if (btn) moreForKeyBtn = btn;
          return Boolean(btn);
        }, 'ModelMenu button for KeyProvider AI');

        keyProvider.scriptedByModel.set(
          'studio-key-test',
          Array.from({ length: 12 }, () => ({
            status: 500,
            headers: { 'retry-after-ms': '1' },
            errorBody: { error: { message: 'Upstream gateway overloaded' } },
          })),
        );

        await act(async () => {
          fireEvent.click(moreForKeyBtn);
        });
        const testMenuItem = await screen.findByRole('menuitem', { name: translate('en', 'aiModels.do.test') });
        await act(async () => {
          fireEvent.click(testMenuItem);
        });

        let runAgainBtn!: HTMLElement;
        await wait(() => {
          const btn = screen.queryByRole('button', { name: translate('en', 'models.test.runAgain') });
          if (btn && !btn.hasAttribute('disabled')) {
            runAgainBtn = btn;
            return true;
          }
          return false;
        }, 'ModelTestDialog initial failed run to complete');

        // Clear remaining 500s so retry succeeds cleanly with text + tool round-trip!
        keyProvider.reset();
        await act(async () => {
          fireEvent.click(runAgainBtn);
        });

        await wait(
          () =>
            screen.queryByRole('button', { name: translate('en', 'models.test.showDetails') }) !== null &&
            !screen.getByRole('button', { name: translate('en', 'models.test.runAgain') }).hasAttribute('disabled'),
          'ModelTestDialog retry to finish',
        );
        await act(async () => {
          fireEvent.click(screen.getByRole('button', { name: translate('en', 'models.test.showDetails') }));
        });
        await wait(
          () => screen.queryAllByText(/Answered by studio-key-test/).length > 0,
          'ModelTestDialog details to show healthy response after retry',
        );
        await act(async () => {
          fireEvent.click(screen.getAllByRole('button', { name: translate('en', 'common.close') })[0]);
        });
        await wait(() => screen.queryByRole('dialog') === null, 'ModelTestDialog to close');

        // 3. Open the Google Antigravity sign-in AI -> MakeAgentDialog -> Save and open -> run a real chat turn!
        const agyModel = (await modelService.readModels()).find(m => m.provider === 'antigravity-cli')!;
        await act(async () => {
          window.history.pushState(
            null,
            '',
            `/models?workspace=${encodeURIComponent(ws)}&edit=${encodeURIComponent(agyModel.id)}`,
          );
        });

        const agyDisplay = agyModel.displayName || agyModel.name;
        let moreForAgyBtn!: HTMLElement;
        await wait(() => {
          const btn = screen.queryByRole('button', {
            name: translate('en', 'aiModels.do.more', { name: agyDisplay }),
          });
          if (btn) moreForAgyBtn = btn;
          return Boolean(btn);
        }, 'ModelMenu button for Google Antigravity AI');

        await act(async () => {
          fireEvent.click(moreForAgyBtn);
        });
        const makeAgentItem = await screen.findByRole('menuitem', { name: translate('en', 'aiModels.do.agent') });
        await act(async () => {
          fireEvent.click(makeAgentItem);
        });

        const agentNameField = await screen.findByLabelText(translate('en', 'chat.setup.agentName'));
        const instructionsField = screen.getByLabelText(translate('en', 'chat.setup.instructions'));
        await act(async () => {
          fireEvent.change(agentNameField, { target: { value: 'Antigravity Helper' } });
          fireEvent.change(instructionsField, { target: { value: 'Always answer concisely.' } });
          fireEvent.click(screen.getByRole('button', { name: translate('en', 'models.agent.saveAndOpen') }));
        });

        let savedAgentId = '';
        await wait(async () => {
          const flows = await flowService.loadFlows({ refresh: true });
          const found = flows.find(f => f.name === 'Antigravity Helper');
          if (found) savedAgentId = found.id;
          return Boolean(found);
        }, 'MakeAgentDialog to save Antigravity Helper flow');

        signInStandIns.nextAction = { text: 'Answered by Antigravity sign-in.' };
        const chatId = nextId('chat-agy-agent');
        await chatApi().sendMessage(chatId, {
          clientId: nextId('msg-agy-agent'),
          text: 'Hello through Antigravity Helper',
          when: 'after',
          setup: {
            answerer: { kind: 'agent', id: savedAgentId, name: 'Antigravity Helper' },
            apps: [],
            level: 'never',
          },
        });
        await flujo.rest();
        const openedChat = await chatApi().openChat(chatId, {});
        expect(
          openedChat.messages.some(
            m => m.role === 'assistant' && String(m.content).includes('Answered by Antigravity sign-in.'),
          ),
        ).toBe(true);

        // Also register a Codex (ChatGPT) sign-in AI and verify a real chat turn through the Codex stand-in!
        const codexAdded = await modelService.addModel({
          id: nextId('codex-signin'),
          name: 'gpt-5.4-codex',
          displayName: 'Codex Subscription AI',
          provider: 'codex',
          adapter: 'codex-cli',
          ApiKey: '',
          baseUrl: '',
        });
        expect(codexAdded.success).toBe(true);
        signInStandIns.nextAction = { text: 'Answered by Codex sign-in.' };
        const codexChatId = nextId('chat-codex-signin');
        await chatApi().sendMessage(codexChatId, {
          clientId: nextId('msg-codex-signin'),
          text: 'Hello through Codex subscription',
          when: 'after',
          setup: aiSetup(codexAdded.model!),
        });
        await flujo.rest();
        const openedCodexChat = await chatApi().openChat(codexChatId, {});
        expect(
          openedCodexChat.messages.some(
            m => m.role === 'assistant' && String(m.content).includes('Answered by Codex sign-in.'),
          ),
        ).toBe(true);
        view.unmount();

        // 4. Restart FLUJO and verify both sign-in AIs, KeyProvider AI, fallback policy, and Antigravity Helper survive.
        await restartFlujo(ws, `/models?workspace=${encodeURIComponent(ws)}`);
        const postModels = await (
          require('@/frontend/services/model') as typeof import('@/frontend/services/model')
        ).modelService.readModels();
        expect(postModels.some(m => m.provider === 'antigravity-cli')).toBe(true);
        expect(postModels.some(m => m.provider === 'codex')).toBe(true);
        expect(postModels.some(m => Boolean(m.fallbackPolicy))).toBe(true);
        expect(postModels.some(m => m.id === keyAi.id)).toBe(true);
      } finally {
        await cleanupWorkspace(ws);
      }
    },
  },
  {
    what: 'searches and batch-stars in a 1,050-AI catalog, saves MonthAmountSettings and ModelAccessSettings, handles WorkspaceMenu and WorkspaceElsewhereNotice across tabs, and restores a deleted workspace in WorkspaceBootstrap',
    state: '1,050 models in LongList, spend cap pausing automations, quick chat turned off, another tab switching workspaces, and a deep link to a deleted workspace',
    run: async () => {
      const wsScale = await makeWorkspace(nextId('scale-catalog'));
      const wsDoomed = await makeWorkspace(nextId('doomed-link'));
      try {
        resetBrowserWorkspace(wsScale, `/models?workspace=${encodeURIComponent(wsScale)}`);

        const { runWithWorkspace } = require('@/utils/workspace') as typeof import('@/utils/workspace');
        const { saveItem } = require('@/utils/storage/backend') as typeof import('@/utils/storage/backend');
        const { StorageKey } = require('@/shared/types/storage') as typeof import('@/shared/types/storage');
        const { translate } = require('@/frontend/i18n/messages') as typeof import('@/frontend/i18n/messages');
        const { modelService } = require('@/frontend/services/model') as typeof import('@/frontend/services/model');

        // 1. Seed 1,050 AI models in wsScale and mount AiModelsPage (LongList virtualization + search + Choose several batch star).
        const thousandModels: Model[] = Array.from({ length: 1_050 }, (_, idx) => {
          const num = String(idx + 1).padStart(4, '0');
          return {
            id: `catalog-ai-${num}`,
            name: `studio-cat-${num}`,
            displayName: `Catalog AI #${num}`,
            provider: 'openai',
            adapter: 'openai',
            baseUrl: keyProvider.baseUrl,
            ApiKey: 'sk-live-good',
          };
        });
        await runWithWorkspace(wsScale, () => saveItem(StorageKey.MODELS, thousandModels));

        const AiModelsPage =
          (require('@/frontend/components/models/page/AiModelsPage') as typeof import('@/frontend/components/models/page/AiModelsPage')).default;
        const modelsView = await mountShell(h(AiModelsPage));

        await wait(
          () => screen.queryAllByText('Catalog AI #0001').length > 0,
          'AiModelsPage LongList to render initial slice of 1,050 models',
        );

        const searchInput = screen.getByRole('searchbox');
        await act(async () => {
          fireEvent.change(searchInput, { target: { value: '#1042' } });
        });
        await wait(
          () =>
            document.querySelector('[data-model-id="catalog-ai-1042"]') !== null &&
            document.querySelector('[data-model-id="catalog-ai-0001"]') === null,
          'AiModelsPage search to narrow 1,050 models in ModelList to Catalog AI #1042',
        );

        await act(async () => {
          fireEvent.click(screen.getByRole('button', { name: translate('en', 'ui.list.more') }));
        });
        const chooseSeveralItem = await screen.findByRole('menuitem', {
          name: translate('en', 'ui.list.chooseSeveral'),
        });
        await act(async () => {
          fireEvent.click(chooseSeveralItem);
        });

        // Select Catalog AI #1042 in batch mode and star it via ChosenModels bar.
        const row1042 = document.querySelector<HTMLElement>('[data-model-id="catalog-ai-1042"] a, [data-model-id="catalog-ai-1042"] [role="checkbox"]');
        expect(row1042).not.toBeNull();
        await act(async () => {
          fireEvent.click(row1042!);
        });
        await act(async () => {
          fireEvent.click(screen.getByRole('button', { name: translate('en', 'ui.list.star') }));
        });
        await wait(
          async () => (await modelService.readModels()).find(m => m.id === 'catalog-ai-1042')?.favorite === true,
          'Batch star on Catalog AI #1042 saved to server',
        );
        modelsView.unmount();

        // 2. Mount MonthAmountSettings + ModelAccessSettings + WorkspaceMenu + WorkspaceElsewhereNotice.
        const MonthAmountSettings =
          (require('@/frontend/components/Settings/MonthAmountSettings') as typeof import('@/frontend/components/Settings/MonthAmountSettings')).default;
        const ModelAccessSettings =
          (require('@/frontend/components/Settings/ModelAccessSettings') as typeof import('@/frontend/components/Settings/ModelAccessSettings')).default;
        const WorkspaceMenu =
          (require('@/frontend/components/WorkspaceMenu') as typeof import('@/frontend/components/WorkspaceMenu')).default;
        const WorkspaceElsewhereNotice =
          (require('@/frontend/components/WorkspaceElsewhereNotice') as typeof import('@/frontend/components/WorkspaceElsewhereNotice')).default;
        const { WORKSPACE_STORAGE_KEY } =
          require('@/frontend/utils/workspaceSelection') as typeof import('@/frontend/utils/workspaceSelection');

        const settingsView = await mountShell(
          h(
            React.Fragment,
            null,
            h(WorkspaceElsewhereNotice),
            h(WorkspaceMenu),
            h(MonthAmountSettings),
            h(ModelAccessSettings),
          ),
        );

        let monthInput!: HTMLElement;
        await wait(() => {
          const el = screen.queryByLabelText(translate('en', 'settings.month.amount'));
          if (el) monthInput = el;
          return Boolean(el);
        }, 'MonthAmountSettings input to load');

        await act(async () => {
          fireEvent.change(monthInput, { target: { value: '25' } });
          fireEvent.blur(monthInput);
        });

        let pauseSwitch!: HTMLElement;
        await wait(() => {
          const sw = screen.queryByRole('switch', { name: translate('en', 'settings.month.pauses') });
          if (sw) pauseSwitch = sw;
          return Boolean(sw);
        }, 'MonthAmountSettings pause-automations switch to appear after setting $25');

        await act(async () => {
          fireEvent.click(pauseSwitch);
        });

        const quickChatSwitch = screen.getByRole('switch', {
          name: translate('en', 'settings.modelAccess.quickLabel'),
        });
        expect((quickChatSwitch as HTMLInputElement).checked).toBe(true);
        await act(async () => {
          fireEvent.click(quickChatSwitch);
        });

        await wait(async () => {
          const monthRes = await (await fetch('/api/statistics/month')).json();
          const stRes = await (
            await fetch(`/api/storage?key=${encodeURIComponent(StorageKey.SPEECH_SETTINGS)}`)
          ).json();
          return (
            monthRes.amount?.usd === 25 &&
            monthRes.amount?.pausesAutomations === true &&
            stRes.value?.modelAccess?.quickChat === false
          );
        }, 'MonthAmountSettings ($25 + pause automations) and ModelAccessSettings (quickChat=false) saved');

        // Open WorkspaceMenu, rename wsScale title to "Studio Scale Home", and simulate another tab switching workspace!
        const wsMenuBtn = screen.getByRole('button', {
          name: translate('en', 'workspace.selected', { workspace: wsScale }),
        });
        await act(async () => {
          fireEvent.click(wsMenuBtn);
        });

        let editWsBtn!: HTMLElement;
        await wait(() => {
          const btn = screen.queryByRole('button', {
            name: `${translate('en', 'workspace.edit')}: ${wsScale}`,
          });
          if (btn) editWsBtn = btn;
          return Boolean(btn);
        }, 'WorkspaceMenu Edit button for wsScale');

        await act(async () => {
          fireEvent.click(editWsBtn);
        });

        const wsNameInput = await screen.findByLabelText(translate('en', 'workspace.name'));
        await act(async () => {
          fireEvent.change(wsNameInput, { target: { value: 'Studio Scale Home' } });
          fireEvent.blur(wsNameInput);
        });

        await wait(
          () =>
            screen.queryByRole('button', {
              name: translate('en', 'workspace.selected', { workspace: 'Studio Scale Home' }),
            }) !== null,
          'WorkspaceMenu button to reflect renamed title Studio Scale Home',
        );

        await act(async () => {
          window.dispatchEvent(
            new StorageEvent('storage', {
              key: WORKSPACE_STORAGE_KEY,
              oldValue: wsScale,
              newValue: 'default-workspace',
              storageArea: window.localStorage,
            }),
          );
        });

        let stayBtn!: HTMLElement;
        await wait(() => {
          const btn = screen.queryByRole('button', {
            name: translate('en', 'shell.workspaceElsewhere.stay'),
          });
          if (btn) stayBtn = btn;
          return Boolean(btn);
        }, 'WorkspaceElsewhereNotice Stay button to appear when another tab switches workspace');

        await act(async () => {
          fireEvent.click(stayBtn);
        });
        expect(
          screen.queryByRole('button', { name: translate('en', 'shell.workspaceElsewhere.stay') }),
        ).toBeNull();
        settingsView.unmount();

        // 3. Delete wsDoomed, navigate to ?workspace=wsDoomed, mount WorkspaceBootstrap, and recover wsDoomed via Bring back!
        const delRes = await fetch('/api/workspaces', {
          method: 'DELETE',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ name: wsDoomed }),
        });
        expect(delRes.status).toBe(200);

        resetBrowserWorkspace(wsDoomed, `/models?workspace=${encodeURIComponent(wsDoomed)}`);
        const WorkspaceBootstrap =
          (require('@/frontend/components/WorkspaceBootstrap') as typeof import('@/frontend/components/WorkspaceBootstrap')).default;
        const { I18nProvider } =
          require('@/frontend/contexts/I18nContext') as typeof import('@/frontend/contexts/I18nContext');

        let bootView!: ReturnType<typeof render>;
        await act(async () => {
          bootView = render(
            h(
              I18nProvider,
              null,
              h(WorkspaceBootstrap, null, h('div', { 'data-testid': 'bootstrapped-child' }, 'Workspace ready')),
            ),
          );
        });

        let bringBackWsBtn!: HTMLElement;
        await wait(() => {
          const btn = screen.queryByRole('button', { name: translate('en', 'gone.bringBack') });
          if (btn) bringBackWsBtn = btn;
          return Boolean(btn);
        }, 'WorkspaceBootstrap WaitingRoom to show Bring back button for deleted workspace');

        await act(async () => {
          fireEvent.click(bringBackWsBtn);
        });

        await wait(
          () => screen.queryByTestId('bootstrapped-child') !== null,
          'WorkspaceBootstrap to mount children after restoring deleted workspace',
        );
        bootView.unmount();

        // 4. Restart FLUJO into wsScale and verify 1,050 models (#1042 starred), month cap, quickChat=false, and workspace title persist.
        await restartFlujo(wsScale, `/models?workspace=${encodeURIComponent(wsScale)}`);
        const postModels = await (
          require('@/frontend/services/model') as typeof import('@/frontend/services/model')
        ).modelService.readModels();
        expect(postModels.length).toBe(1_050);
        expect(postModels.find(m => m.id === 'catalog-ai-1042')?.favorite).toBe(true);
        const postMonth = await (await fetch('/api/statistics/month')).json();
        expect(postMonth.amount).toMatchObject({ usd: 25, pausesAutomations: true });
        const postWsList = (await (await fetch('/api/workspaces')).json()) as {
          workspaces: Array<{ name: string; title?: string }>;
        };
        expect(postWsList.workspaces.find(w => w.name === wsScale)?.title).toBe('Studio Scale Home');
      } finally {
        await cleanupWorkspace(wsScale);
        await cleanupWorkspace(wsDoomed);
      }
    },
  },
  {
    what: 'adds two AIs by address and key, repairs one that does not answer, makes it the one for new chats, copies, deletes, and brings back',
    state: 'an empty workspace, and a service that knows one model and not the other',
    run: async () => {
      const ws = await makeWorkspace(nextId('every-click'));
      try {
        resetBrowserWorkspace(ws, `/models?workspace=${encodeURIComponent(ws)}`);
        const { modelService } = require('@/frontend/services/model') as typeof import('@/frontend/services/model');
        const AiModelsPage =
          (require('@/frontend/components/models/page/AiModelsPage') as typeof import('@/frontend/components/models/page/AiModelsPage')).default;
        const view = await mountShell(h(AiModelsPage));
        const saved = async (name: string) => (await modelService.readModels()).find(model => model.displayName === name);
        const rowOf = (name: string) => within(
          [...document.querySelectorAll<HTMLElement>('[data-model-id]')].find(row => row.textContent?.includes(name))!,
        );
        const says = (name: string, words: string) => wait(() => rowOf(name).queryByText(words) !== null, `the row of ${name} to say "${words}"`);
        const names = () => [...document.querySelectorAll<HTMLElement>('[data-model-id]')].map(row => row.textContent);
        const add = async (name: string) => {
          await press('Add an AI');
          await press(/^Another provider or address/);
          await choose('Service', 'LiteLLM Chat Completions');
          await typeInto('displayName', name);
          await typeInto('baseUrl', keyProvider.baseUrl);
          await typeInto('ApiKey', 'sk-live-good');
          const model = sheet()!.querySelector<HTMLInputElement>('input[name="name"]')!;
          await act(async () => { fireEvent.mouseDown(model); });
          await press(/^custom-gpt/, 'option');
          await press('Add');
          await opens(name);
          await noSheet();
        };
        const test = async (answer: string) => {
          await press('Test it');
          await screen.findByText(answer);
          await press('Close');
          await noSheet();
        };
        await add('Writer');
        await add('Reader');
        await press('Sign-in and technical details');
        await test('The AI answered.');
        await says('Reader', 'Works');

        keyProvider.scriptedByModel.set('broken-gpt', Array.from({ length: 10 }, () => ({
          status: 404, errorBody: { error: { message: 'There is no such model' } },
        })));
        await typeInto('name', 'broken-gpt');
        await says('Reader', 'Not saved yet');
        await press('Save');
        await wait(async () => (await saved('Reader'))?.name === 'broken-gpt', 'the wrong model to be saved');
        await test('The AI did not answer.');
        await says('Reader', 'Does not answer');
        await typeInto('name', 'custom-gpt');
        await press('Save');
        await wait(async () => (await saved('Reader'))?.name === 'custom-gpt', 'the right model to be saved');
        await wait(() => rowOf('Reader').queryByText('Does not answer') === null, 'the row to forget what the old connection did');

        await choose('When it cannot answer', 'Use Writer instead');
        const writer = (await saved('Writer'))!;
        await wait(async () => (await saved('Reader'))?.standInId === writer.id, 'the stand-in to be saved');
        await press('More for Reader');
        expect(screen.getByRole('menuitem', { name: 'Start a chat with it' })).toHaveAttribute('href', `/?ai=${(await saved('Reader'))!.id}`);
        await press('Use for new chats', 'menuitem');
        await says('Reader', 'Answers new chats');
        await wait(async () => (await modelService.readModels())[0].displayName === 'Reader', 'Reader to stand first');
        await press('More for Reader');
        await press('Duplicate', 'menuitem');
        await opens('Reader (copy)');
        expect(window.location.search).toContain(`edit=${(await saved('Reader (copy)'))!.id}`);
        await press(/^More for .*copy/i);
        await press('Delete', 'menuitem');
        await wait(() => names().length === 2, 'the copy to go');
        await press('Undo');
        await wait(() => names().length === 3, 'the copy to be back');
        expect(names()[2]).toContain('Reader (copy)');
        view.unmount();
      } finally {
        await cleanupWorkspace(ws);
      }
    },
  },
  {
    what: 'loads an AI of this computer from an Ollama at another address, closes the window before it is there, and finds it connected',
    state: 'an empty workspace, and an Ollama that takes its time to load',
    run: async () => {
      const ws = await makeWorkspace(nextId('local-ai'));
      const tags: string[] = [];
      let finishLoading = () => {};
      const loaded = new Promise<void>(resolve => { finishLoading = resolve; });
      const ollama = createServer((req, res) => void (async () => {
        let text = '';
        for await (const chunk of req) text += chunk;
        const { model } = JSON.parse(text || '{}') as { model?: string };
        if (req.url === '/api/pull') {
          const saying = setInterval(() => res.write(`${JSON.stringify({ digest: 'a', total: 100e9, completed: 40e9 })}\n`), 100);
          await loaded;
          clearInterval(saying);
        }
        const answerTo = (path: string | undefined): object | undefined => {
          switch (path) {
            case '/api/tags': return { models: tags.map(name => ({ name })) };
            case '/api/show': return { model_info: { 'made-up.context_length': 262_144 } };
            case '/api/create':
            case '/api/pull':
              tags.push(model!);
              return { status: 'success' };
            default: return undefined;
          }
        };
        const answer = answerTo(req.url);
        res.statusCode = answer ? 200 : 404;
        res.end(`${JSON.stringify(answer ?? {})}\n`);
      })());
      await new Promise<void>(resolve => ollama.listen(0, '127.0.0.1', resolve));
      const address = `http://127.0.0.1:${(ollama.address() as AddressInfo).port}`;
      const memory = jest.spyOn(os, 'totalmem').mockReturnValue(16e9);
      try {
        resetBrowserWorkspace(ws, `/models?workspace=${encodeURIComponent(ws)}`);
        const { modelService } = require('@/frontend/services/model') as typeof import('@/frontend/services/model');
        const AiModelsPage =
          (require('@/frontend/components/models/page/AiModelsPage') as typeof import('@/frontend/components/models/page/AiModelsPage')).default;
        const view = await mountShell(h(AiModelsPage));
        await press('Add an AI');
        await press(/^An AI that runs here/);
        await press('Ollama runs on another computer');
        await typeInto('FLUJO_OLLAMA_URL', address);
        await act(async () => { fireEvent.blur(sheet()!.querySelector('input[name="FLUJO_OLLAMA_URL"]')!); });
        await press(/: Load$/);
        await screen.findByText(/^40 of 100 GB loaded/);
        view.unmount();
        expect(await modelService.readModels()).toEqual([]);

        finishLoading();
        await wait(async () => (await modelService.readModels()).length > 0, 'the loaded AI to be connected by itself');
        const again = await mountShell(h(AiModelsPage));
        await wait(() => document.querySelector('[data-model-id]') !== null, 'the AI in the list');
        expect(await modelService.readModels()).toEqual([expect.objectContaining({
          name: `${tags[0]}-flujo`, displayName: tags[0], baseUrl: `${address}/v1`, contextWindow: 200_000, supportsTools: true,
        })]);
        await press('Add an AI');
        await press(/^An AI that runs here/);
        await press(`${tags[0]}: Use`);
        await noSheet();
        expect(await modelService.readModels()).toHaveLength(1);
        again.unmount();
      } finally {
        finishLoading();
        memory.mockRestore();
        delete process.env.FLUJO_OLLAMA_URL;
        ollama.closeAllConnections();
        await new Promise(resolve => ollama.close(resolve));
        await cleanupWorkspace(ws);
      }
    },
  },
  {
    what: 'changes an AI of a team together with somebody else, sees who it is and who changed what, and goes back to the first version with its key',
    state: 'sign-in for several people, and two of them with the same AI open',
    run: async () => {
      const ws = await makeWorkspace(nextId('team-ai'));
      const accountsStore = flujo.part<typeof import('@/backend/services/accounts/store')>('backend/services/accounts/store');
      const { createAccountSession } = flujo.part<typeof import('@/backend/services/accounts/sessions')>('backend/services/accounts/sessions');
      const { ACCOUNT_SESSION_COOKIE_HTTP } = flujo.part<typeof import('@/shared/types/accounts')>('shared/types/accounts');
      const { getDataDir } = flujo.part<typeof import('@/utils/paths')>('utils/paths');
      const { resetMultiUserModeCache } = require('@/frontend/services/sharedItems') as typeof import('@/frontend/services/sharedItems');
      const fetchOfNobody = baseFetch;
      const { users } = await accountsStore.mutateAccounts(() =>
        accountsFixture({ workspaces: { [ws]: { ownerType: 'team', ownerId: ids.sales, assignedAt: NOW - 100 } } }));
      const fetchOf = async (id: string): Promise<typeof fetch> => {
        const { token } = await createAccountSession(users.find(user => user.id === id)!);
        return (input, init) => {
          const headers = new Headers(init?.headers);
          headers.set('cookie', `${ACCOUNT_SESSION_COOKIE_HTTP}=${token}`);
          headers.set('x-flujo-owner-action', '1');
          headers.set('x-flujo-workspace', ws);
          return fetchOfNobody(input, { ...init, headers });
        };
      };
      try {
        const annaFetch = await fetchOf(ids.anna);
        const anna = async (path: string, method: string, body: unknown) => {
          const answer = await annaFetch(path, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
          expect([path, answer.ok, answer.ok || await answer.text()]).toEqual([path, true, true]);
        };
        await anna('/api/model', 'POST', {
          id: 'team-ai', name: 'custom-gpt', displayName: 'Team AI', provider: 'litellm', adapter: 'openai', baseUrl: keyProvider.baseUrl, ApiKey: 'sk-live-good',
        });
        await anna('/api/edit-locks', 'POST', { kind: 'model', id: 'team-ai' });

        baseFetch = await fetchOf(ids.ben);
        resetBrowserWorkspace(ws, `/models?workspace=${encodeURIComponent(ws)}&edit=team-ai`);
        resetMultiUserModeCache();
        const { modelService } = require('@/frontend/services/model') as typeof import('@/frontend/services/model');
        const AiModelsPage =
          (require('@/frontend/components/models/page/AiModelsPage') as typeof import('@/frontend/components/models/page/AiModelsPage')).default;
        const view = await mountShell(h(AiModelsPage));
        const saved = async () => (await modelService.readModels())[0];
        await screen.findByText(/^anna is looking at this too/);
        await typeInto('displayName', 'Letters');
        await anna('/api/model/team-ai', 'PATCH', { description: 'For letters' });
        await wait(async () => (await saved()).displayName === 'Letters', 'the new name to be saved');
        expect((await saved()).description).toBe('For letters');
        await anna('/api/model/team-ai', 'PATCH', { maxTokens: 500 });

        const goBack = async () => {
          await press('Who changed what');
          const older = await screen.findAllByRole('button', { name: 'Restore this version' });
          const list = screen.getByRole('list', { name: 'Changes, newest first' }).textContent;
          await act(async () => { fireEvent.click(older.at(-1)!); });
          await screen.findByText(/is the newest version again/);
          return list;
        };
        expect(await goBack()).toMatch(/^Saved a change \(newest\)anna.*Saved a changeben.*Saved a changeanna.*Created itanna/);
        await press('Close');
        await noSheet();
        await opens('Team AI');
        const first = await saved();
        expect(first).toMatchObject({ displayName: 'Team AI', baseUrl: keyProvider.baseUrl });
        expect(first).not.toHaveProperty('description');
        expect(first).not.toHaveProperty('maxTokens');
        await press('More for Team AI');
        await press('Test it', 'menuitem');
        await screen.findByText('The AI answered.');
        await press('Close');
        await noSheet();

        await anna('/api/model/team-ai', 'PATCH', { baseUrl: 'https://elsewhere.example/v1', ApiKey: 'sk-elsewhere' });
        await goBack();
        expect(screen.getByText(/The saved key belongs to elsewhere\.example\. Enter the key to use here\./)).toBeVisible();
        expect(await saved()).toMatchObject({ baseUrl: keyProvider.baseUrl, ApiKey: '' });
        view.unmount();
      } finally {
        baseFetch = fetchOfNobody;
        await fs.rm(path.join(getDataDir(), 'accounts'), { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
        await fs.rm(path.join(getDataDir(), 'workspaces', '.sign-in.json'), { force: true });
        accountsStore.resetAccountsStoreCache();
        resetMultiUserModeCache();
        await cleanupWorkspace(ws);
      }
    },
  },
];

describe('second-round everyday work with AI models, usage, settings, backups, and workspaces', () => {
  it.each(rows)('$what ($state)', async ({ run }) => {
    await run();
  });
});
