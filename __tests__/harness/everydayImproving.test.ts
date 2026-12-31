/**
 * @jest-environment ./jest.environment.jsdom.cjs
 * @jest-environment-options {"customExportConditions": ["node", "node-addons"]}
 */
/**
 * What a person does on an ordinary day in "Improve agents" (/harness and the Improve tab
 * of an agent): the page's own code in jsdom against the real FLUJO server, real routes,
 * real runs, real apps, real files and restarts — only the AI is played.
 */
import '../../jest.setup.jsdom';
import React from 'react';
import { randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { act, cleanup, configure, fireEvent, render, screen, within } from '@testing-library/react';
import type { Deletion, ThingToDelete } from '@/shared/types/deletion';
import type { ChatSetup, FileReference, SendMessage } from '@/shared/types/chatPage';
import type { Flow } from '@/shared/types/flow';
import type { Model } from '@/shared/types/model';
import { StorageKey } from '@/shared/types/storage';
import { CHAT_NAME_INSTRUCTION } from '@/utils/shared/conversationTitle';
import { RealChatServer } from '../helpers/realChatServer';
import { stubMatchMedia } from '../helpers/scrollStub';
import { waitUntil } from '../helpers/waitFor';

jest.mock('react', () => {
  jest.requireActual<typeof import('../helpers/nodeParts')>('../helpers/nodeParts').takeNodeParts();
  return (((globalThis as Record<string, unknown>).__testPinnedModules ??= {}) as Record<string, unknown>).react ??= jest.requireActual('react');
});
jest.mock('react-dom', () => (
  (((globalThis as Record<string, unknown>).__testPinnedModules ??= {}) as Record<string, unknown>).reactDom ??= jest.requireActual('react-dom')
));
jest.mock('react-dom/client', () => (
  (((globalThis as Record<string, unknown>).__testPinnedModules ??= {}) as Record<string, unknown>).reactDomClient ??= jest.requireActual('react-dom/client')
));
jest.mock('react/jsx-runtime', () => (
  (((globalThis as Record<string, unknown>).__testPinnedModules ??= {}) as Record<string, unknown>).jsxRuntime ??= jest.requireActual('react/jsx-runtime')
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
      const { useSyncExternalStore } = require('react') as typeof import('react');
      return useSyncExternalStore(
        listener => { listeners.add(listener); return () => { listeners.delete(listener); }; },
        () => window.location.pathname,
      );
    },
    useSearchParams: () => {
      ensureInstalled();
      const { useMemo, useSyncExternalStore } = require('react') as typeof import('react');
      const search = useSyncExternalStore(
        listener => { listeners.add(listener); return () => { listeners.delete(listener); }; },
        () => window.location.search,
      );
      return useMemo(() => new URLSearchParams(search), [search]);
    },
  };
});

configure({ defaultHidden: true, asyncUtilTimeout: 15_000 });
jest.setTimeout(180_000);

const h = React.createElement;

export interface AiQuestion {
  model: string;
  stream: boolean;
  system: string;
  user: string;
  raw: string;
  tools: string[];
  toolMessages: Array<{ tool_call_id?: string; content: string }>;
  messages: Array<{ role: string; content?: unknown; tool_calls?: unknown[]; tool_call_id?: string }>;
}

export interface AiReply {
  say?: string;
  calls?: Array<{ name: string; args: Record<string, unknown> }>;
  status?: number;
  headers?: Record<string, string>;
  hold?: Promise<void>;
}

class SmartPlayedAi {
  readonly asked: AiQuestion[] = [];
  decide: ((question: AiQuestion) => AiReply | Promise<AiReply> | undefined) | undefined;
  private server!: Server;
  baseUrl = '';

  async start(): Promise<string> {
    this.server = createServer((req, res) => {
      void this.handle(req, res).catch(() => res.destroy());
    });
    await new Promise<void>(resolve => this.server.listen(0, '127.0.0.1', resolve));
    this.baseUrl = `http://127.0.0.1:${(this.server.address() as AddressInfo).port}/v1`;
    return this.baseUrl;
  }

  async close(): Promise<void> {
    this.server.closeAllConnections();
    await new Promise<void>(resolve => this.server.close(() => resolve()));
  }

  private readonly releases = new Set<() => void>();

  gate(): { promise: Promise<void>; release: () => void } {
    let release!: () => void;
    const promise = new Promise<void>(resolve => {
      release = () => {
        this.releases.delete(release);
        resolve();
      };
    });
    this.releases.add(release);
    return { promise, release };
  }

  reset(): void {
    this.decide = undefined;
    for (const release of [...this.releases]) release();
  }

  private improvedPrompt(parentPrompt: string): string {
    const marker = '\n\nHandoff conditions:\n';
    const idx = parentPrompt.indexOf(marker);
    if (idx >= 0) {
      const head = parentPrompt.slice(0, idx).trim();
      const tail = parentPrompt.slice(idx);
      return `${head ? `${head}\n` : ''}Always say please.${tail}`;
    }
    if (parentPrompt.includes('${')) return `Always say please. ${parentPrompt}`.trim();
    return 'Always say please.';
  }

  private defaultReply(question: AiQuestion): AiReply {
    if (question.raw.includes(CHAT_NAME_INSTRUCTION)) return { say: 'Named by its AI' };
    if (question.system.includes("You improve an agent's authored operational instructions")) {
      let parentPrompt = '';
      try {
        const parsed = JSON.parse(question.user) as { parent?: { prompt?: string } };
        parentPrompt = parsed.parent?.prompt ?? '';
      } catch {
        parentPrompt = '';
      }
      return { say: JSON.stringify({ prompt: this.improvedPrompt(parentPrompt), rationale: 'Add explicit polite closing.' }) };
    }
    if (question.system.startsWith('Extract one reusable lesson')) {
      return { say: JSON.stringify({ lesson: 'Explicitly ask for polite closings when helpful.' }) };
    }
    if (question.system.startsWith('You are a fixed evaluation instrument.')) {
      let output = '';
      try {
        output = String((JSON.parse(question.user) as { output?: string }).output ?? '');
      } catch {
        output = question.user;
      }
      const polite = output.toLowerCase().includes('please');
      return {
        say: JSON.stringify({
          quality: polite ? 4 : 2,
          compliant: true,
          explanation: polite ? 'Complete and polite.' : 'Missing polite closing.',
        }),
      };
    }
    const onward = question.tools.find(name => name.startsWith('handoff_to_') && !name.startsWith('handoff_to_finish'));
    if (onward && !question.toolMessages.length) {
      return { calls: [{ name: onward, args: {} }] };
    }
    return { say: question.system.includes('Always say please.') ? 'Here is your answer, please.' : 'Here is your answer.' };
  }

  private async handle(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(Buffer.from(chunk as Buffer));
    const rawBody = Buffer.concat(chunks).toString('utf8');
    const body = JSON.parse(rawBody) as {
      model?: string;
      stream?: boolean;
      messages?: AiQuestion['messages'];
      tools?: Array<{ function?: { name?: string } }>;
    };
    const messages = body.messages ?? [];
    const textOfRole = (role: string) =>
      messages
        .filter(m => m.role === role)
        .map(m => (typeof m.content === 'string' ? m.content : JSON.stringify(m.content ?? '')))
        .join('\n');
    const question: AiQuestion = {
      model: body.model ?? 'played',
      stream: body.stream === true,
      system: textOfRole('system'),
      user: textOfRole('user'),
      raw: JSON.stringify(messages),
      tools: (body.tools ?? []).map(t => t.function?.name ?? '').filter(Boolean),
      toolMessages: messages
        .filter(m => m.role === 'tool')
        .map(m => ({ tool_call_id: m.tool_call_id, content: typeof m.content === 'string' ? m.content : JSON.stringify(m.content ?? '') })),
      messages,
    };
    if (!question.raw.includes(CHAT_NAME_INSTRUCTION)) this.asked.push(question);
    const chosen = (await this.decide?.(question)) ?? this.defaultReply(question);
    if (chosen.hold) await chosen.hold;
    const status = chosen.status ?? 200;
    if (status !== 200) {
      response.writeHead(status, { 'Content-Type': 'application/json', ...chosen.headers });
      response.end(JSON.stringify({ error: { message: chosen.say ?? `HTTP ${status}`, type: 'error' } }));
      return;
    }
    const turn = this.asked.length;
    const toolCalls = chosen.calls?.map((call, idx) => ({
      id: `call_${turn}_${idx}`,
      index: idx,
      type: 'function',
      function: { name: call.name, arguments: JSON.stringify(call.args) },
    }));
    const finishReason = toolCalls ? 'tool_calls' : 'stop';
    const message = {
      role: 'assistant',
      content: toolCalls ? null : (chosen.say ?? ''),
      ...(toolCalls ? { tool_calls: toolCalls } : {}),
    };
    const base = { id: `ans_${turn}`, created: 1, model: question.model };
    if (!question.stream) {
      response.writeHead(200, { 'Content-Type': 'application/json', ...chosen.headers });
      response.end(
        JSON.stringify({
          ...base,
          object: 'chat.completion',
          choices: [{ index: 0, finish_reason: finishReason, message }],
          usage: { prompt_tokens: 10, completion_tokens: 8, total_tokens: 18 },
        }),
      );
      return;
    }
    response.writeHead(200, { 'Content-Type': 'text/event-stream', ...chosen.headers });
    response.write(`data: ${JSON.stringify({ ...base, object: 'chat.completion.chunk', choices: [{ index: 0, delta: message, finish_reason: null }] })}\n\n`);
    response.write(`data: ${JSON.stringify({ ...base, object: 'chat.completion.chunk', choices: [{ index: 0, delta: {}, finish_reason: finishReason }] })}\n\n`);
    response.end('data: [DONE]\n\n');
  }
}

let flujo: RealChatServer;
let ai: SmartPlayedAi;
let restoreMedia: (() => void) | undefined;
let seq = 0;
const nextId = (prefix: string) => `${prefix}-${(seq += 1)}`;

const PLAYED_MODEL: Model = {
  id: 'played',
  name: 'played',
  provider: 'openai',
  adapter: 'openai',
  ApiKey: 'played',
};

function flowSvc() {
  return (require('@/frontend/services/flow') as typeof import('@/frontend/services/flow')).flowService;
}

function deletionsSvc() {
  return (require('@/frontend/services/deletions') as typeof import('@/frontend/services/deletions')).deletionsService;
}

async function harnessAtRest(): Promise<void> {
  await flujo.rest();
  const mem = () =>
    globalThis as typeof globalThis & {
      __flujoHarnessDrivers?: Map<string, unknown>;
      __flujoHarnessRounds?: Set<string>;
      __flujoHarnessWorkers?: Map<string, { running: boolean; timer?: ReturnType<typeof setTimeout> }>;
      __flujoHarnessComparisons?: Map<string, unknown>;
    };
  await waitUntil(
    () =>
      !mem().__flujoHarnessDrivers?.size &&
      !mem().__flujoHarnessRounds?.size &&
      !mem().__flujoHarnessComparisons?.size &&
      [...(mem().__flujoHarnessWorkers?.values() ?? [])].every(w => !w.running),
    { waitingFor: 'open harness drivers and background rounds to settle', timeoutMs: 30_000 },
  );
  const dispatcher = () =>
    flujo.part<typeof import('@/backend/services/enduringAgents/personaDispatcher')>(
      'backend/services/enduringAgents/personaDispatcher',
    );
  await waitUntil(
    async () =>
      (await dispatcher().listPersonaFlowDispatches()).every(
        ({ state }) => state !== 'queued' && state !== 'running',
      ),
    { waitingFor: 'the agents with memory to finish', timeoutMs: 30_000 },
  );
  await flujo
    .part<typeof import('@/backend/services/enduringAgents/behaviorMaintenance')>(
      'backend/services/enduringAgents/behaviorMaintenance',
    )
    .reconcileBehaviorMaintenanceRuns();
  await flujo.rest();
}

async function restartFlujo(): Promise<void> {
  cleanup();
  await flujo.restart();
  flowSvc().forgetFlows();
  await flujo.withApps(async () => {
    flujo.part<typeof import('@/backend/services/harness/worker')>('backend/services/harness/worker').startHarnessWorker();
    await flujo.part<typeof import('@/backend/services/harness/driver')>('backend/services/harness/driver').resumeHarnessRuns();
  });
}

async function talkOf(chatId: string): Promise<string[]> {
  const snap = await flujo.api().openChat(chatId, { limit: 500 });
  return snap.messages.map(({ role, content, flujoNotice }) =>
    flujoNotice ?? `${role}: ${typeof content === 'string' ? content : JSON.stringify(content ?? '')}`,
  );
}

async function waitForAssistant(chatId: string, expectedSubstring: string): Promise<void> {
  await waitUntil(
    async () => (await talkOf(chatId)).some(line => line.startsWith('assistant: ') && line.includes(expectedSubstring)),
    { waitingFor: `assistant to say "${expectedSubstring}" in ${chatId}`, timeoutMs: 15_000 },
  );
}

interface MountedView {
  container: HTMLElement;
  unmount: () => void;
  reload: (address?: string) => Promise<MountedView>;
  restartAndReload: (address?: string) => Promise<MountedView>;
}

async function mountImprovePage(address = '/harness', step?: { flowId: string; nodeId: string }): Promise<MountedView> {
  window.history.replaceState(null, '', address);
  const { ThemeProvider } = require('@mui/material/styles') as typeof import('@mui/material/styles');
  const { createAppTheme } = require('@/frontend/utils/muiTheme') as typeof import('@/frontend/utils/muiTheme');
  const { I18nProvider } = require('@/frontend/contexts/I18nContext') as typeof import('@/frontend/contexts/I18nContext');
  const LookOnly = (require('@/frontend/access/LookOnly') as typeof import('@/frontend/access/LookOnly')).default;
  const ImproveAgents = (require('@/frontend/components/HarnessLab') as typeof import('@/frontend/components/HarnessLab')).default;

  let view!: ReturnType<typeof render>;
  await act(async () => {
    view = render(
      h(
        I18nProvider,
        null,
        h(ThemeProvider, { theme: createAppTheme('light') }, h(LookOnly, null, h(ImproveAgents, step ?? {}))),
      ),
    );
  });

  const close = () => view.unmount();
  return {
    container: view.container,
    unmount: close,
    async reload(nextAddress) {
      const target = nextAddress ?? `${window.location.pathname}${window.location.search}`;
      close();
      return mountImprovePage(target, step);
    },
    async restartAndReload(nextAddress) {
      const target = nextAddress ?? `${window.location.pathname}${window.location.search}`;
      close();
      await restartFlujo();
      return mountImprovePage(target, step);
    },
  };
}

async function mountAgentsPage(address = '/flows'): Promise<MountedView> {
  window.history.replaceState(null, '', address);
  const { ThemeProvider } = require('@mui/material/styles') as typeof import('@mui/material/styles');
  const { createAppTheme } = require('@/frontend/utils/muiTheme') as typeof import('@/frontend/utils/muiTheme');
  const { I18nProvider } = require('@/frontend/contexts/I18nContext') as typeof import('@/frontend/contexts/I18nContext');
  const { AskFlujoProvider } = require('@/frontend/contexts/AskFlujoContext') as typeof import('@/frontend/contexts/AskFlujoContext');
  const LookOnly = (require('@/frontend/access/LookOnly') as typeof import('@/frontend/access/LookOnly')).default;
  const { SetupServicesContext, createSetupServices } = require('@/frontend/chat/setup/services') as typeof import('@/frontend/chat/setup/services');
  const AgentsPage = (require('@/frontend/components/Agents/AgentsPage') as typeof import('@/frontend/components/Agents/AgentsPage')).default;

  let view!: ReturnType<typeof render>;
  await act(async () => {
    view = render(
      h(
        I18nProvider,
        null,
        h(
          ThemeProvider,
          { theme: createAppTheme('light') },
          h(
            AskFlujoProvider,
            null,
            h(
              SetupServicesContext.Provider,
              { value: { ...createSetupServices(), subscriptions: async () => [] } },
              h(LookOnly, null, h(AgentsPage)),
            ),
          ),
        ),
      ),
    );
  });

  const close = () => view.unmount();
  return {
    container: view.container,
    unmount: close,
    async reload(nextAddress) {
      const target = nextAddress ?? `${window.location.pathname}${window.location.search}`;
      close();
      return mountAgentsPage(target);
    },
    async restartAndReload(nextAddress) {
      const target = nextAddress ?? `${window.location.pathname}${window.location.search}`;
      close();
      await restartFlujo();
      return mountAgentsPage(target);
    },
  };
}

beforeAll(async () => {
  global.IntersectionObserver = class {
    observe() {}
    disconnect() {}
    unobserve() {}
  } as unknown as typeof IntersectionObserver;
  global.ResizeObserver = class {
    observe() {}
    disconnect() {}
    unobserve() {}
  } as unknown as typeof ResizeObserver;
  Element.prototype.scrollIntoView = () => undefined;
  window.scrollTo = () => undefined;
  restoreMedia = stubMatchMedia(query => query.includes('min-width'));

  ai = new SmartPlayedAi();
  const baseUrl = await ai.start();

  flujo = await RealChatServer.start();
  const { passphrase, unlockPrivateFixtureInCurrentWorkspace } =
    require('../utils/privateProfileFixture') as typeof import('../utils/privateProfileFixture');
  const { ensureTestRole } =
    require('../enduringAgents/fixtures/personaFactory') as typeof import('../enduringAgents/fixtures/personaFactory');
  await unlockPrivateFixtureInCurrentWorkspace();
  flujo.passphrase = passphrase;
  await ensureTestRole();

  const { loadItem, saveItem } = flujo.part<typeof import('@/utils/storage/backend')>('utils/storage/backend');
  const models = await loadItem<Model[]>(StorageKey.MODELS, []);
  await saveItem(
    StorageKey.MODELS,
    models.map(m => (m.id === 'played' ? { ...m, baseUrl } : m)),
  );
});

afterEach(async () => {
  cleanup();
  window.localStorage.clear();
  ai.reset();
  flujo.ai.thinks = false;
  flujo.ai.refusesWith = undefined;
  flujo.ai.finishAll();
  await harnessAtRest();
});

afterAll(async () => {
  cleanup();
  restoreMedia?.();
  await flujo.close();
  await ai.close();
});

let labAppCounterFile = '';

async function ensureLabApp(): Promise<void> {
  const folder = flujo.inDb('..', 'mcp-servers', 'labapp');
  await fs.mkdir(folder, { recursive: true });
  labAppCounterFile = path.join(folder, 'calls.txt');
  const program = path.join(folder, 'server.mjs');
  const source = [
    "import { createInterface } from 'node:readline';",
    "import { readFileSync, writeFileSync } from 'node:fs';",
    `const counterFile = ${JSON.stringify(labAppCounterFile)};`,
    'const pending = new Map();',
    'let nextId = 9000;',
    "const send = msg => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...msg }) + '\\n');",
    "createInterface({ input: process.stdin }).on('line', line => {",
    '  if (!line.trim()) return;',
    '  const msg = JSON.parse(line);',
    '  if (msg.id !== undefined && !msg.method && pending.has(msg.id)) {',
    '    const resolve = pending.get(msg.id);',
    '    pending.delete(msg.id);',
    '    resolve(msg);',
    '    return;',
    '  }',
    '  const { id, method, params } = msg;',
    "  if (method === 'initialize') {",
    "    send({ id, result: { protocolVersion: params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'labapp', version: '1.0.0' } } });",
    "  } else if (method === 'tools/list') {",
    '    send({ id, result: { tools: [',
    "      { name: 'big_output', description: 'Return a 76 KB archive body', inputSchema: { type: 'object', properties: {} } },",
    "      { name: 'ask_form', description: 'Ask a city form', inputSchema: { type: 'object', properties: {} } },",
    "      { name: 'count_call', description: 'Count real side-effect calls', inputSchema: { type: 'object', properties: {} } },",
    '    ] } });',
    "  } else if (method === 'tools/call' && params.name === 'big_output') {",
    "    const body = 'HEAD ' + 'A'.repeat(38000) + ' ARCHIVE_CODE_5544 ' + 'B'.repeat(38000) + ' TAIL';",
    "    send({ id, result: { content: [{ type: 'text', text: body }] } });",
    "  } else if (method === 'tools/call' && params.name === 'ask_form') {",
    '    const elicitId = ++nextId;',
    '    pending.set(elicitId, reply => {',
    "      send({ id, result: { content: [{ type: 'text', text: JSON.stringify(reply.result ?? reply.error) }] } });",
    '    });',
    "    send({ id: elicitId, method: 'elicitation/create', params: {",
    "      mode: 'form', message: 'Enter shipping city',",
    "      requestedSchema: { type: 'object', properties: { city: { type: 'string' } }, required: ['city'] },",
    '    } });',
    "  } else if (method === 'tools/call' && params.name === 'count_call') {",
    '    let n = 0;',
    "    try { n = Number(readFileSync(counterFile, 'utf8')) || 0; } catch {}",
    '    n += 1;',
    "    writeFileSync(counterFile, String(n), 'utf8');",
    "    send({ id, result: { content: [{ type: 'text', text: 'counted-' + n }] } });",
    "  } else if (method === 'ping') {",
    '    send({ id, result: {} });',
    '  } else if (id !== undefined) {',
    "    send({ id, error: { code: -32601, message: 'Method not found' } });",
    '  }',
    "}).on('close', () => process.exit(0));",
  ].join('\n');
  await fs.writeFile(program, source, 'utf8');
  await flujo.withApps(apps =>
    apps.updateServerConfig(
      'labapp',
      {
        name: 'labapp',
        transport: 'stdio',
        command: process.execPath,
        args: [program],
        rootPath: folder,
        disabled: false,
      } as never,
      { add: true },
    ),
  );
}

function encodedTool(server: string, tool: string): string {
  const names = flujo.part<typeof import('@/backend/execution/flow/handlers/toolNamespace')>(
    'backend/execution/flow/handlers/toolNamespace',
  );
  return names.encodeToolName(server, tool);
}

async function uploadAttachment(name: string, content: string | Buffer, type = 'text/plain'): Promise<FileReference> {
  const id = randomUUID();
  const res = await fetch(`/api/chat/attachments/${id}?${new URLSearchParams({ name, type })}`, {
    method: 'PUT',
    body: content as BodyInit,
  });
  expect(res.status).toBe(200);
  return (await res.json()) as FileReference;
}

interface EverydayRow {
  what: string;
  state: string;
  run: () => Promise<void>;
}

const rows: EverydayRow[] = [
  {
    what: 'opens Improve on an agent with empty instructions, makes examples from chats, puts the better version to use, chats, goes back to empty instructions, and restarts',
    state: 'new agent whose step has empty instructions',
    run: async () => {
      const { newAgent } = require('@/frontend/components/Agents/create/newAgent') as typeof import('@/frontend/components/Agents/create/newAgent');
      const blank = newAgent('Blank Shop Helper', {
        name: 'Answer',
        model: PLAYED_MODEL,
        instructions: '',
      });
      const stepId = blank.nodes.find(n => n.data.type === 'process')!.id;
      expect((await flowSvc().addFlow(blank)).success).toBe(true);

      const setup: ChatSetup = {
        answerer: { kind: 'agent', id: blank.id, name: blank.name },
        apps: [],
        level: 'never',
      };
      for (const [idx, text] of ['When does the shop open?', 'Do you deliver on Sunday?'].entries()) {
        const chatId = nextId('blank-chat');
        await flujo.api().sendMessage(chatId, {
          clientId: `blank-msg-${idx}`,
          text,
          when: 'now',
          setup,
        } satisfies SendMessage);
        await waitForAssistant(chatId, 'Here is your answer.');
      }
      await flujo.rest();

      // Open the Improve tab on the agent's own page
      const page = await mountAgentsPage(`/flows?flow=${encodeURIComponent(blank.id)}&mode=edit&tab=improve`);
      const makeBtn = await screen.findByText('Make examples from my last chats');
      await act(async () => { fireEvent.click(makeBtn); });

      await waitUntil(
        () => screen.queryAllByText(/^Example \d+$/).length === 2,
        { waitingFor: 'two chat examples to fill the form' },
      );

      await act(async () => { fireEvent.click(screen.getByText('Start the test')); });
      const useBtn = await screen.findByText('Use the better version');
      await act(async () => { fireEvent.click(useBtn); });
      await waitUntil(
        () => Boolean(screen.queryByText(/The agent has the better version/)),
        { waitingFor: 'the better version to be active' },
      );

      // Chat with the agent and confirm the improved instructions are used
      const improvedChat = nextId('blank-improved-chat');
      await flujo.api().sendMessage(improvedChat, {
        clientId: 'blank-improved-msg',
        text: 'What are your hours today?',
        when: 'now',
        setup,
      });
      await waitForAssistant(improvedChat, 'Here is your answer, please.');

      // Go back to the original empty instructions and survive a restart
      await act(async () => { fireEvent.click(screen.getByText('Go back to these instructions')); });
      await waitUntil(
        async () => {
          const current = await flowSvc().readFlow(blank.id);
          const prompt = current?.nodes.find(n => n.id === stepId)?.data.properties?.promptTemplate ?? '';
          return prompt === '';
        },
        { waitingFor: 'the agent to return to empty instructions' },
      );

      page.unmount();
      await restartFlujo();
      const reloaded = await mountImprovePage(`/harness?flowId=${encodeURIComponent(blank.id)}`);
      expect(await screen.findByRole('combobox', { name: 'Agent and step' })).toHaveTextContent('Blank Shop Helper / Answer');

      const backChat = nextId('blank-back-chat');
      await flujo.api().sendMessage(backChat, {
        clientId: 'blank-back-msg',
        text: 'Are you back to plain answers?',
        when: 'now',
        setup,
      });
      await waitForAssistant(backChat, 'Here is your answer.');
      const lastReply = (await talkOf(backChat)).at(-1)!;
      expect(lastReply).not.toContain('please');
      reloaded.unmount();
    },
  },
  {
    what: 'makes examples from chats with pictures and PDFs (also picture-only) and improves by itself from new picture chats',
    state: 'examples with pictures, PDFs, and automatic improvement switched on',
    run: async () => {
      const fixturesDir = path.join(__dirname, '..', 'fixtures', 'chat-attachments');

      const { newAgent } = require('@/frontend/components/Agents/create/newAgent') as typeof import('@/frontend/components/Agents/create/newAgent');
      const reader = newAgent('Receipt Reader', {
        name: 'Inspect',
        model: PLAYED_MODEL,
        instructions: 'Read the attached receipt or invoice.',
      });
      const stepId = reader.nodes.find(n => n.data.type === 'process')!.id;
      expect((await flowSvc().addFlow(reader)).success).toBe(true);

      const setup: ChatSetup = {
        answerer: { kind: 'agent', id: reader.id, name: reader.name },
        apps: [],
        level: 'never',
      };
      const bmpBytes = await fs.readFile(path.join(fixturesDir, 'sample.bmp'));
      const pdfBytes = await fs.readFile(path.join(fixturesDir, 'sample.pdf'));

      const initialTurns: Array<{ text: string; file: FileReference }> = [
        { text: 'What total is on receipt one?', file: await uploadAttachment('receipt-1.bmp', bmpBytes, 'image/bmp') },
        { text: '', file: await uploadAttachment('receipt-only.bmp', bmpBytes, 'image/bmp') },
        { text: 'Check invoice three PDF', file: await uploadAttachment('invoice-3.pdf', pdfBytes, 'application/pdf') },
        { text: 'Read the date on slip four', file: await uploadAttachment('slip-4.bmp', bmpBytes, 'image/bmp') },
      ];
      for (const [idx, turn] of initialTurns.entries()) {
        const chatId = nextId('media-chat');
        await flujo.api().sendMessage(chatId, {
          clientId: `media-msg-${idx}`,
          text: turn.text,
          files: [turn.file],
          when: 'now',
          setup,
        } satisfies SendMessage);
        await waitForAssistant(chatId, 'Here is your answer.');
      }
      await flujo.rest();

      const page = await mountImprovePage(`/harness?flowId=${encodeURIComponent(reader.id)}`);
      const makeBtn = await screen.findByRole('button', { name: 'Make examples from my last chats' });
      await act(async () => { fireEvent.click(makeBtn); });

      await waitUntil(
        () => screen.queryAllByRole('textbox', { name: 'What is asked' }).length === 4,
        { waitingFor: 'all four picture and PDF chat turns to become examples', timeoutMs: 25_000 },
      );

      const askedCountBefore = ai.asked.length;
      await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Start the test' })); });
      await screen.findByRole('button', { name: 'Use the better version' });

      const probeRequests = ai.asked.slice(askedCountBefore).filter(q => q.raw.includes('image_url'));
      expect(probeRequests.length).toBeGreaterThan(0);

      // Now switch on "Improve by itself" with 0-minute cooldown and send 4 new picture chats
      await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Settings for improving by itself' })); });
      const cooldownBox = screen.getByRole('textbox', { name: 'Minutes to wait between two tests' });
      fireEvent.change(cooldownBox, { target: { value: '0' } });
      await act(async () => { fireEvent.blur(cooldownBox); });
      await waitUntil(() => !(screen.getByRole('switch', { name: 'Improve by itself' }) as HTMLInputElement).disabled, {
        waitingFor: 'cooldown save to finish',
        timeoutMs: 15_000,
      });

      const autoSwitch = screen.getByRole('switch', { name: 'Improve by itself' });
      await act(async () => { fireEvent.click(autoSwitch); });
      await waitUntil(() => (screen.getByRole('switch', { name: 'Improve by itself' }) as HTMLInputElement).checked, {
        waitingFor: 'Improve by itself to switch on',
        timeoutMs: 15_000,
      });

      for (const idx of [1, 2, 3, 4]) {
        const chatId = nextId('auto-media-chat');
        const pic = await uploadAttachment(`auto-pic-${idx}.bmp`, bmpBytes, 'image/bmp');
        await flujo.api().sendMessage(chatId, {
          clientId: `auto-media-${idx}`,
          text: `Inspect automatic picture number ${idx}`,
          files: [pic],
          when: 'now',
          setup,
        } satisfies SendMessage);
        await waitForAssistant(chatId, 'Here is your answer.');
      }

      await waitUntil(
        async () => {
          const current = await flowSvc().readFlow(reader.id);
          const prompt = String(current?.nodes.find(n => n.id === stepId)?.data.properties?.promptTemplate ?? '');
          return prompt.includes('Always say please.');
        },
        { waitingFor: 'automatic improvement to adopt the better version from picture chats', timeoutMs: 30_000 },
      );

      const reloaded = await page.reload(`/harness?flowId=${encodeURIComponent(reader.id)}`);
      flowSvc().forgetFlows();
      const current = await flowSvc().readFlow(reader.id);
      expect(current?.nodes.find(n => n.id === stepId)?.data.properties?.promptTemplate).toContain('Always say please.');
      reloaded.unmount();
    },
  },
  {
    what: 'tests an example with a long attached document and an oversized tool result that the step searches with read_resource',
    state: 'chat example with stored flujo://run document and 76 KB recorded tool output',
    run: async () => {
      await ensureLabApp();
      const bigTool = encodedTool('labapp', 'big_output');

      const { newAgent } = require('@/frontend/components/Agents/create/newAgent') as typeof import('@/frontend/components/Agents/create/newAgent');
      const inspector = newAgent('Contract Inspector', {
        name: 'Check Clauses',
        model: PLAYED_MODEL,
        instructions: 'Find the requested clause and archive code.',
        apps: [{ server: 'labapp', name: 'labapp', tools: ['big_output'] }],
      });
      expect((await flowSvc().addFlow(inspector)).success).toBe(true);

      ai.decide = question => {
        if (
          question.system.includes("You improve an agent's authored operational instructions") ||
          question.system.startsWith('Extract one reusable lesson') ||
          question.system.startsWith('You are a fixed evaluation instrument.') ||
          question.raw.includes(CHAT_NAME_INSTRUCTION)
        ) {
          return undefined;
        }
        const toolText = question.toolMessages.map(m => m.content).join('\n');
        if (question.tools.includes(bigTool) && !question.raw.includes(bigTool)) {
          return { calls: [{ name: bigTool, args: {} }] };
        }
        const uris = [...new Set([...question.raw.matchAll(/flujo:\/\/run\/[A-Za-z0-9_-]+\/[A-Za-z0-9_-]+/g)].map(m => m[0]))];
        const needClause = !toolText.includes('thirty-day notice');
        const needArchive = !toolText.includes('ARCHIVE_CODE_5544');
        if (question.tools.includes('read_resource')) {
          if (needClause) {
            const docUri = uris.find(u => !u.includes('unsaved-')) ?? uris[0];
            if (docUri && !toolText.includes(`Error:`)) {
              return { calls: [{ name: 'read_resource', args: { uri: docUri, search_text: 'CLAUSE_9900' } }] };
            }
          }
          if (needArchive) {
            const toolUri = uris.find(u => u.includes('unsaved-')) ?? uris.at(-1);
            if (toolUri && !toolText.includes(`"ARCHIVE_CODE_5544"`)) {
              const tried = question.toolMessages.filter(m => m.content.includes('Error:')).length;
              if (tried === 0) {
                return { calls: [{ name: 'read_resource', args: { uri: toolUri, search_text: 'ARCHIVE_CODE_5544' } }] };
              }
            }
          }
        }
        const found = [
          toolText.includes('thirty-day notice') ? 'thirty-day notice' : 'clause-unreadable',
          toolText.includes('ARCHIVE_CODE_5544') ? 'ARCHIVE_CODE_5544' : 'archive-unreadable',
          question.system.includes('Always say please.') ? 'please' : '',
        ]
          .filter(Boolean)
          .join(' ');
        return { say: `Summary: ${found}.` };
      };

      const longContract = `${'Section filler.\n'.repeat(27_000)}\nCLAUSE_9900: thirty-day notice\n`;
      const docFile = await uploadAttachment('contract.txt', longContract, 'text/plain');
      const chatId = nextId('contract-chat');
      const setup: ChatSetup = {
        answerer: { kind: 'agent', id: inspector.id, name: inspector.name },
        apps: [],
        level: 'never',
      };
      await flujo.api().sendMessage(chatId, {
        clientId: 'contract-msg-1',
        text: 'Inspect CLAUSE_9900 and the archive code',
        files: [docFile],
        when: 'now',
        setup,
      } satisfies SendMessage);
      await waitForAssistant(chatId, 'thirty-day notice ARCHIVE_CODE_5544');
      await flujo.rest();

      // Copy the contract chat and delete the original so the example references copied run resources
      const openedContract = await flujo.api().openChat(chatId, { limit: 50 });
      const forkRes = await fetch(`/v1/chat/conversations/${encodeURIComponent(chatId)}/fork`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ messageId: openedContract.messages.at(-1)!.id, half: 'head' }),
      });
      expect(forkRes.status).toBe(201);
      await flujo.api().deleteChats([chatId]);

      const page = await mountImprovePage(`/harness?flowId=${encodeURIComponent(inspector.id)}`);
      const makeBtn = await screen.findByRole('button', { name: 'Make examples from my last chats' });
      await act(async () => {
        fireEvent.click(makeBtn);
      });
      await waitUntil(
        () => screen.queryAllByRole('textbox', { name: 'What is asked' }).length === 1,
        { waitingFor: 'the contract chat example to appear', timeoutMs: 15_000 },
      );

      const reqBox = screen.getByRole('textbox', { name: /The answer has to contain/i });
      fireEvent.change(reqBox, { target: { value: 'thirty-day notice\nARCHIVE_CODE_5544\nplease' } });

      await act(async () => {
        fireEvent.click(screen.getByRole('button', { name: 'Start the test' }));
      });
      const useBtn = await screen.findByRole('button', { name: 'Use the better version' });
      expect(page.container.textContent).toContain('Better version: 100%');
      const exampleFold = [...page.container.querySelectorAll('button[aria-expanded]')].find(btn =>
        btn.textContent?.includes('Inspect CLAUSE_9900'),
      )!;
      await act(async () => {
        fireEvent.click(exampleFold);
      });
      await waitUntil(() => Boolean(page.container.textContent?.includes('Summary: thirty-day notice ARCHIVE_CODE_5544 please.')), {
        waitingFor: 'the expanded example answer to show both read_resource findings',
        timeoutMs: 15_000,
      });
      await act(async () => { fireEvent.click(useBtn); });
      await waitUntil(() => Boolean(screen.queryByText(/The agent has the better version/)), {
        waitingFor: 'the better version of Contract Inspector to be active',
        timeoutMs: 15_000,
      });
      page.unmount();
    },
  },
  {
    what: 'changes the agent and an agent with memory by hand after putting a better version to use, sees Changed by you in use, and switches versions across a restart',
    state: 'saved agent and agent with memory edited by hand after test promotion',
    run: async () => {
      const { newAgent } = require('@/frontend/components/Agents/create/newAgent') as typeof import('@/frontend/components/Agents/create/newAgent');
      const { withInstructions, instructionsOf } = require('@/frontend/components/Agents/steps/instructions') as typeof import('@/frontend/components/Agents/steps/instructions');
      const { personasService } = require('@/frontend/services/personas') as typeof import('@/frontend/services/personas');
      const { rolesService } = require('@/frontend/services/roles') as typeof import('@/frontend/services/roles');

      const support = newAgent('Support Writer', {
        name: 'Reply',
        model: PLAYED_MODEL,
        instructions: 'Answer support tickets.',
      });
      const stepId = support.nodes.find(n => n.data.type === 'process')!.id;
      expect((await flowSvc().addFlow(support)).success).toBe(true);

      let page = await mountImprovePage(`/harness?flowId=${encodeURIComponent(support.id)}`);
      const addExBtn = await screen.findByRole('button', { name: 'Add an example' });
      await act(async () => { fireEvent.click(addExBtn); });
      fireEvent.change(screen.getByRole('textbox', { name: 'What is asked' }), {
        target: { value: 'How do I reset my password?' },
      });
      await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Start the test' })); });
      const useBtn = await screen.findByRole('button', { name: 'Use the better version' });
      await act(async () => { fireEvent.click(useBtn); });
      await waitUntil(() => Boolean(screen.queryByText(/The agent has the better version/)), {
        waitingFor: 'Support Writer better version to be active',
        timeoutMs: 15_000,
      });

      // Clicking "New test" right after promoting must NOT mark the empty form as dirty ("Start over")
      await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'New test' })); });
      expect(screen.queryByRole('button', { name: 'Start over' })).toBeNull();

      // Edit Support Writer's instructions by hand outside Improve
      const beforeHand = (await flowSvc().readFlow(support.id))!;
      await flowSvc().saveChanges(beforeHand, withInstructions(beforeHand, stepId, 'My custom hand-written instructions.'));

      // Reload Improve page: "Changed by you" must appear and be "In use", and Version 2 must offer "Go back to these instructions"
      page = await page.reload();
      await screen.findByText(/Instructions 3 · Changed by you/);
      expect(screen.getAllByRole('button', { name: 'Go back to these instructions' })).toHaveLength(2);

      // Opening the earlier test via "Show its test" must NOT falsely say "The agent has the better version."
      await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Show its test' })); });
      await screen.findByRole('button', { name: 'Change and test again' });
      expect(screen.queryByText(/The agent has the better version/)).toBeNull();

      // Switch back to Version 2 ("Go back to these instructions"), then forward again to Version 3 ("Use these instructions")
      const goBackBtns = screen.getAllByRole('button', { name: 'Go back to these instructions' });
      await act(async () => { fireEvent.click(goBackBtns[0]); });
      await waitUntil(
        async () => {
          const f = (await flowSvc().readFlow(support.id))!;
          return instructionsOf(f, f.nodes.find(n => n.id === stepId)!) === 'Always say please.';
        },
        { waitingFor: 'Support Writer to go back to Version 2', timeoutMs: 15_000 },
      );

      const useForwardBtn = await screen.findByRole('button', { name: 'Use these instructions' });
      await act(async () => { fireEvent.click(useForwardBtn); });
      await waitUntil(
        async () => {
          const f = (await flowSvc().readFlow(support.id))!;
          return instructionsOf(f, f.nodes.find(n => n.id === stepId)!) === 'My custom hand-written instructions.';
        },
        { waitingFor: 'Support Writer to move forward to hand-written Version 3', timeoutMs: 15_000 },
      );
      page.unmount();

      // Now do the same for an agent with memory (Persona) whose authored core flow is edited by hand
      const { stableEnduringAgentId } = flujo.part<typeof import('@/backend/services/enduringAgents/ids')>(
        'backend/services/enduringAgents/ids',
      );
      let noraId = 'persona_nora_0';
      for (let k = 0; k < 40; k++) {
        const candidate = `persona_nora_${k}`;
        const memId = stableEnduringAgentId('behavior', { personaId: candidate, slotKey: 'maintain_memory' });
        const priId = stableEnduringAgentId('behavior', { personaId: candidate, slotKey: 'primary' });
        if (memId < priId) {
          noraId = candidate;
          break;
        }
      }
      const role = await rolesService.create({ name: 'Concierge', prompt: 'Help guests.' });
      const { persona } = await personasService.create({
        id: noraId,
        name: 'Nora',
        mission: 'Assist hotel guests',
        roleVersionId: role.currentVersionId,
      });

      let pPage = await mountImprovePage(`/harness?personaId=${encodeURIComponent(persona.id)}`);
      await screen.findByText(/Nora · primary/);
      const pAdd = await screen.findByRole('button', { name: 'Add an example' });
      await act(async () => { fireEvent.click(pAdd); });
      fireEvent.change(screen.getByRole('textbox', { name: 'What is asked' }), {
        target: { value: 'When is breakfast served?' },
      });
      await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Start the test' })); });
      const pUse = await screen.findByRole('button', { name: 'Use the better version' });
      await act(async () => { fireEvent.click(pUse); });
      await waitUntil(() => Boolean(screen.queryByText(/The agent has the better version/)), {
        waitingFor: 'Nora better version to be active',
        timeoutMs: 15_000,
      });

      const comp = await personasService.getComposition(persona.id);
      const coreFlowId = comp.core?.effectiveFlowRef ?? comp.behaviorCards[0]!.effectiveFlowRef!;
      const coreFlow = (await flowSvc().readFlow(coreFlowId))!;
      const coreStep = coreFlow.nodes.find(n => n.data.type === 'process')!;
      await flowSvc().saveChanges(coreFlow, withInstructions(coreFlow, coreStep.id, 'Nora hand-edited instructions.'));

      pPage = await pPage.restartAndReload(`/harness?personaId=${encodeURIComponent(persona.id)}`);
      await screen.findByText(/Instructions 3 · Changed by you/);

      const noraBackBtns = screen.getAllByRole('button', { name: 'Go back to these instructions' });
      expect(noraBackBtns).toHaveLength(2);
      await act(async () => { fireEvent.click(noraBackBtns[0]!); });
      const noraForwardBtn = await screen.findByRole('button', { name: 'Use these instructions' });
      expect(screen.queryByText(/Instructions 4/)).toBeNull();

      const noraSetup: ChatSetup = {
        answerer: { kind: 'memory', id: persona.id, name: persona.name },
        apps: [],
        level: 'never',
      };
      const noraBackChat = nextId('nora-back-chat');
      await flujo.api().sendMessage(noraBackChat, {
        clientId: 'nora-back-msg',
        text: 'Can I request extra towels?',
        when: 'now',
        setup: noraSetup,
      } satisfies SendMessage);
      await waitForAssistant(noraBackChat, 'Here is your answer, please.');
      await harnessAtRest();

      await act(async () => { fireEvent.click(noraForwardBtn); });
      await waitUntil(() => screen.queryAllByRole('button', { name: 'Go back to these instructions' }).length === 2, {
        waitingFor: 'Nora to move forward to hand-edited Version 3',
        timeoutMs: 15_000,
      });
      const noraHandChat = nextId('nora-hand-chat');
      await flujo.api().sendMessage(noraHandChat, {
        clientId: 'nora-hand-msg',
        text: 'Where is the pool?',
        when: 'now',
        setup: noraSetup,
      } satisfies SendMessage);
      await waitForAssistant(noraHandChat, 'Here is your answer.');
      expect((await talkOf(noraHandChat)).at(-1)).not.toContain('please');
      await harnessAtRest();
      pPage.unmount();
    },
  },
  {
    what: 'runs a test with real app tools where one tool asks a form and another tool runs before the AI plan runs out, pauses in Needs you across a restart, and goes on',
    state: 'agent bound to a real app with an elicitation form tool and a side-effect counter tool',
    run: async () => {
      await ensureLabApp();
      await fs.writeFile(labAppCounterFile, '0', 'utf8');
      const { newAgent } = require('@/frontend/components/Agents/create/newAgent') as typeof import('@/frontend/components/Agents/create/newAgent');

      const shipping = newAgent('Shipping Helper', {
        name: 'Ship',
        model: PLAYED_MODEL,
        instructions: 'Process shipping requests.',
        apps: [{ server: 'labapp', name: 'labapp', tools: ['ask_form', 'count_call'] }],
      });
      expect((await flowSvc().addFlow(shipping)).success).toBe(true);

      let failedAfterRealTool = false;
      ai.decide = question => {
        if (
          question.system.includes("You improve an agent's authored operational instructions")
          || question.system.startsWith('Extract one reusable lesson')
          || question.system.startsWith('You are a fixed evaluation instrument.')
          || question.raw.includes(CHAT_NAME_INSTRUCTION)
        ) {
          return undefined;
        }
        const askFormTool = question.tools.find(t => t.includes('ask_form'));
        const countTool = question.tools.find(t => t.includes('count_call'));
        const polite = question.system.includes('Always say please.') ? ' please.' : '.';
        if (question.user.includes('Ship parcel needing city form')) {
          if (!question.toolMessages.length && askFormTool) {
            return { calls: [{ name: askFormTool, args: {} }] };
          }
          const toolReply = question.toolMessages.at(-1)?.content ?? '';
          return { say: `Form outcome ${toolReply}${polite}` };
        }
        if (question.user.includes('Count parcel dispatch')) {
          if (!question.toolMessages.length && countTool) {
            return { calls: [{ name: countTool, args: {} }] };
          }
          if (!failedAfterRealTool) {
            failedAfterRealTool = true;
            return {
              status: 429,
              headers: { 'retry-after': '120' },
              say: 'Usage limit reached for this billing window',
            };
          }
          const toolReply = question.toolMessages.at(-1)?.content ?? '';
          return { say: `Dispatched ${toolReply}${polite}` };
        }
        return undefined;
      };

      let page = await mountImprovePage(`/harness?flowId=${encodeURIComponent(shipping.id)}`);
      const addEx = await screen.findByRole('button', { name: 'Add an example' });
      await act(async () => { fireEvent.click(addEx); });
      await act(async () => { fireEvent.click(addEx); });
      const inputs = screen.getAllByRole('textbox', { name: 'What is asked' });
      fireEvent.change(inputs[0]!, { target: { value: 'Ship parcel needing city form' } });
      fireEvent.change(inputs[1]!, { target: { value: 'Count parcel dispatch' } });

      await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'More settings' })); });
      const realToolsCombo = await screen.findByRole('combobox', { name: 'Tools that really run in this test' });
      fireEvent.keyDown(realToolsCombo, { key: 'ArrowDown' });
      const optAsk = await screen.findByRole('option', { name: /ask_form/ });
      await act(async () => { fireEvent.click(optAsk); });
      fireEvent.keyDown(realToolsCombo, { key: 'ArrowDown' });
      const optCount = await screen.findByRole('option', { name: /count_call/ });
      await act(async () => { fireEvent.click(optCount); });

      await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Start the test' })); });

      await screen.findByText(/A try was cut off after a tool of this test may really have run/);
      expect(Number(await fs.readFile(labAppCounterFile, 'utf8'))).toBe(1);

      // Restart FLUJO while paused in Needs you: the pause and warning must survive the restart
      page = await page.restartAndReload(`/harness?flowId=${encodeURIComponent(shipping.id)}`);
      const runRow = await screen.findByRole('button', { name: /Shipping Helper \/ Ship.*Needs you/ });
      await act(async () => { fireEvent.click(runRow); });
      await screen.findByText(/A try was cut off after a tool of this test may really have run/);

      const goOnBtn = screen.getByRole('button', { name: 'Go on' });
      await act(async () => { fireEvent.click(goOnBtn); });

      const useBtn = await screen.findByRole('button', { name: 'Use the better version' });
      expect(Number(await fs.readFile(labAppCounterFile, 'utf8'))).toBeGreaterThanOrEqual(2);

      // Expand the form example to confirm elicitation cancelled cleanly instead of hanging
      const formFold = screen.getAllByRole('button').find(b => b.textContent?.includes('Ship parcel needing city form'))!;
      await act(async () => { fireEvent.click(formFold); });
      await waitUntil(() => Boolean(page.container.textContent?.includes('"action":"cancel"')), {
        waitingFor: 'expanded example to show auto-cancelled form elicitation result',
        timeoutMs: 15_000,
      });

      await act(async () => { fireEvent.click(useBtn); });
      await waitUntil(() => Boolean(screen.queryByText(/The agent has the better version/)), {
        waitingFor: 'Shipping Helper better version to be active',
        timeoutMs: 15_000,
      });
      page.unmount();
    },
  },
  {
    what: 'writes a stand-in tool answer by hand for an agent using all tools of an app and for an agent with memory granted an app, runs both without calling the app, and puts the better versions to use',
    state: 'saved agent with unrestricted app tools and agent with memory granted an app',
    run: async () => {
      await ensureLabApp();
      await fs.writeFile(labAppCounterFile, '0', 'utf8');
      const { newAgent } = require('@/frontend/components/Agents/create/newAgent') as typeof import('@/frontend/components/Agents/create/newAgent');
      const { personasService } = require('@/frontend/services/personas') as typeof import('@/frontend/services/personas');
      const { rolesService } = require('@/frontend/services/roles') as typeof import('@/frontend/services/roles');

      // 1) Saved agent where enabledTools is omitted (all tools of labapp enabled)
      const warehouse = newAgent('Warehouse Counter', {
        name: 'Check Stock',
        model: PLAYED_MODEL,
        instructions: 'Report warehouse count.',
        apps: [{ server: 'labapp', name: 'labapp' }],
      });
      expect((await flowSvc().addFlow(warehouse)).success).toBe(true);

      // 2) Agent with memory granted labapp in appRefs
      const role = await rolesService.create({ name: 'Auditor', prompt: 'Audit counts.' });
      const { persona } = await personasService.create({
        name: 'Vera',
        mission: 'Audit warehouse counts',
        roleVersionId: role.currentVersionId,
        appRefs: ['labapp'],
        idempotencyKey: nextId('vera-tools'),
      });

      ai.decide = question => {
        if (
          question.system.includes("You improve an agent's authored operational instructions")
          || question.system.startsWith('Extract one reusable lesson')
          || question.system.startsWith('You are a fixed evaluation instrument.')
          || question.raw.includes(CHAT_NAME_INSTRUCTION)
        ) {
          return undefined;
        }
        const countTool = question.tools.find(t => t.includes('count_call'));
        const polite = question.system.includes('Always say please.') ? ' please.' : '.';
        if (question.user.includes('How many crates are in stock?')) {
          if (!question.toolMessages.length && countTool) {
            return { calls: [{ name: countTool, args: {} }] };
          }
          return { say: `Stock is ${question.toolMessages.at(-1)?.content ?? 'unknown'}${polite}` };
        }
        return undefined;
      };

      for (const url of [
        `/harness?flowId=${encodeURIComponent(warehouse.id)}`,
        `/harness?personaId=${encodeURIComponent(persona.id)}`,
      ]) {
        const page = await mountImprovePage(url);
        const addEx = await screen.findByRole('button', { name: 'Add an example' });
        await act(async () => { fireEvent.click(addEx); });
        fireEvent.change(screen.getByRole('textbox', { name: 'What is asked' }), {
          target: { value: 'How many crates are in stock?' },
        });

        const addAnswerSelect = await screen.findByRole('combobox', { name: 'Write the answer of a tool' });
        fireEvent.mouseDown(addAnswerSelect);
        const countOption = await screen.findByRole('option', { name: /count_call/ });
        await act(async () => { fireEvent.click(countOption); });

        const answerBox = await screen.findByRole('textbox', { name: /Answer of .*count_call/ });
        fireEvent.change(answerBox, { target: { value: 'stand-in-42' } });

        await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Start the test' })); });
        const useBtn = await screen.findByRole('button', { name: 'Use the better version' });
        expect(await fs.readFile(labAppCounterFile, 'utf8')).toBe('0');

        const exFold = screen.getAllByRole('button').find(b => b.textContent?.includes('How many crates are in stock?'))!;
        await act(async () => { fireEvent.click(exFold); });
        await waitUntil(() => Boolean(page.container.textContent?.includes('Stock is stand-in-42 please.')), {
          waitingFor: 'expanded example to show stand-in-42 answer',
          timeoutMs: 15_000,
        });

        await act(async () => { fireEvent.click(useBtn); });
        await waitUntil(() => Boolean(screen.queryByText(/The agent has the better version/)), {
          waitingFor: 'better version to be active',
          timeoutMs: 15_000,
        });
        page.unmount();
      }
    },
  },
  {
    what: 'browses a long history with older-version and same-millisecond tests, re-runs a test whose AI was deleted, and deletes then restores an agent with queued automatic improvements',
    state: '35 historical tests including FLUJO 3.51 records, a damaged legacy record, a deleted AI model, and an agent moved to Trash with 4 queued observations',
    run: async () => {
      const { saveCollectionItem, loadCollectionItem, deleteCollectionItem } = flujo.part<typeof import('@/utils/storage/backend')>(
        'utils/storage/backend',
      );
      const { saveHarnessRun } = flujo.part<typeof import('@/backend/services/harness/runStore')>(
        'backend/services/harness/runStore',
      );
      const { newAgent } = require('@/frontend/components/Agents/create/newAgent') as typeof import('@/frontend/components/Agents/create/newAgent');
      const { deletionsService } = require('@/frontend/services/deletions') as typeof import('@/frontend/services/deletions');

      const { deleteCollection: clearRunList } = flujo.part<typeof import('@/utils/storage/backend')>('utils/storage/backend');
      await clearRunList('harness-run-list');

      const baseTime = Date.now() - 100_000;
      const sameTick = baseTime - 30_000;
      const makeHistoricalRun = (id: string, name: string, createdAt: number, modelId = PLAYED_MODEL.id) => ({
        id,
        createdAt,
        updatedAt: createdAt + 1,
        status: 'completed' as const,
        origin: 'manual' as const,
        lessonScope: 'scratch',
        model: { id: modelId, name: modelId, provider: 'openai', adapter: 'openai' },
        callsStarted: 3,
        callsCompleted: 3,
        modelCallsStarted: 3,
        modelCallsCompleted: 3,
        totalTokens: 50,
        unknownUsageCalls: 0,
        modelTimeMs: 10,
        selectedId: 'baseline',
        decision: { eligible: false, reasons: ['present-is-best'] },
        input: {
          name,
          domain: '',
          modelId,
          basePrompt: 'Answer clearly.',
          rounds: 1,
          reuseLessons: false,
          realTools: [],
          realReads: true,
          cases: [{ id: 'c1', split: 'train' as const, input: 'Ping history item', required: [], forbidden: [] }],
        },
        candidates: [
          {
            id: 'baseline',
            round: 0,
            scope: 'baseline' as const,
            prompt: 'Answer clearly.',
            promptHash: 'h0',
            rationale: 'Baseline',
            probes: [],
            quality: 1,
            compliance: 1,
          },
        ],
      });

      const uuidOf = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
      // 29 newer tests + #30 and #31 sharing the exact same createdAt millisecond + 3 older tests = 34 packed runs
      for (let i = 1; i <= 29; i++) {
        await saveHarnessRun(
          makeHistoricalRun(uuidOf(i), `Recent History ${i}`, baseTime - i * 100) as never,
        );
      }
      await saveHarnessRun(makeHistoricalRun('00000000-0000-4000-8000-ffffffffffff', 'Same Tick Newer', sameTick) as never);
      await saveHarnessRun(makeHistoricalRun('00000000-0000-4000-8000-aaaaaaaaaaaa', 'Same Tick Older', sameTick) as never);
      for (let i = 1; i <= 3; i++) {
        await saveHarnessRun(
          makeHistoricalRun(uuidOf(100 + i), `Older History ${i}`, sameTick - i * 1000) as never,
        );
      }

      // FLUJO <= 3.51 legacy record with a deleted AI model & English reason + a damaged legacy record
      const legacyRun = {
        ...makeHistoricalRun('00000000-0000-4000-8000-000000003510', 'Legacy Retired Model Test', sameTick - 9_000, 'deleted-old-ai'),
        decision: { eligible: false, reasons: ['Baseline remained strongest on legacy checks.'] },
      };
      await saveCollectionItem('harness-experiments', legacyRun.id, legacyRun);
      await saveCollectionItem('harness-experiments', 'damaged-legacy-record', { broken: true });
      await deleteCollectionItem('harness-index-state', 'ready');

      // Restart so FLUJO migrates the 3.51 legacy test and skips the damaged record
      await restartFlujo();

      try {
        const page = await mountImprovePage('/harness');
        const showOlderBtn = await screen.findByText('Show older ones');
        expect(screen.queryByText('Same Tick Newer')).not.toBeNull();
        expect(screen.queryByText('Same Tick Older')).toBeNull();

        await act(async () => { fireEvent.click(showOlderBtn); });
        await screen.findByText('Same Tick Older');
        await screen.findByText('Legacy Retired Model Test');
        expect(screen.queryByText('Show older ones')).toBeNull();

        // Delete one recent test and click Undo (triggers loadRuns refresh): Same Tick Older must NOT disappear
        const delRecent = screen.getByLabelText('Delete the test “Recent History 1”');
        await act(async () => { fireEvent.click(delRecent); });
        const undoBtn = await screen.findByText(/^Undo/);
        await act(async () => { fireEvent.click(undoBtn); });
        await screen.findByText('Recent History 1');
        expect(screen.queryByText('Same Tick Older')).not.toBeNull();
        expect(screen.queryByText('Show older ones')).toBeNull();

        // Open the migrated FLUJO 3.51 test whose AI model was deleted, see its legacy English reason, and click Change and test again
        const legacyRow = screen.getByText('Legacy Retired Model Test');
        await act(async () => { fireEvent.click(legacyRow); });
        await screen.findByText(/Baseline remained strongest on legacy checks\./);
        await waitUntil(
          () => {
            const btn = screen.queryByText('Change and test again')?.closest('button');
            return Boolean(btn && !btn.disabled);
          },
          { waitingFor: 'Change and test again button to be enabled', timeoutMs: 15_000 },
        );
        await act(async () => { fireEvent.click(screen.getByText('Change and test again').closest('button')!); });

        // Because 'deleted-old-ai' is gone, the form falls back to the active model so Start the test works immediately
        await waitUntil(
          () => {
            const btn = screen.queryByText('Start the test')?.closest('button');
            return Boolean(btn && !btn.disabled);
          },
          { waitingFor: 'Start the test button to be enabled', timeoutMs: 15_000 },
        );
        await act(async () => { fireEvent.click(screen.getByText('Start the test').closest('button')!); });
        await waitUntil(
          () => Boolean(screen.queryByText('Change and test again')?.closest('button')),
          { waitingFor: 're-run of legacy test with active model to finish', timeoutMs: 15_000 },
        );
        page.unmount();
      } finally {
        const { deleteCollection } = flujo.part<typeof import('@/utils/storage/backend')>('utils/storage/backend');
        await deleteCollection('harness-run-list');
      }

      // Now verify deleting and Undoing an agent that has Improve by itself on + 4 queued observations
      const bot = newAgent('Trashable Bot', {
        name: 'Assist',
        model: PLAYED_MODEL,
        instructions: 'Answer concisely.',
      });
      const stepId = bot.nodes.find(n => n.data.type === 'process')!.id;
      expect((await flowSvc().addFlow(bot)).success).toBe(true);

      const { configureHarnessProfile, getHarnessProfile } = flujo.part<typeof import('@/backend/services/harness/profiles')>(
        'backend/services/harness/profiles',
      );
      const profile = await configureHarnessProfile(
        { kind: 'flow', flowId: bot.id, nodeId: stepId },
        { automatic: true, modelId: PLAYED_MODEL.id, cooldownMinutes: 5, rounds: 1 },
      );

      const setup: ChatSetup = {
        answerer: { kind: 'agent', id: bot.id, name: bot.name },
        apps: [],
        level: 'never',
      };
      for (const idx of [1, 2, 3, 4]) {
        const chatId = nextId('trash-bot-chat');
        await flujo.api().sendMessage(chatId, {
          clientId: `trash-bot-msg-${idx}`,
          text: `Help customer request number ${idx} for trashable bot`,
          when: 'now',
          setup,
        } satisfies SendMessage);
        await waitForAssistant(chatId, 'Here is your answer.');
      }
      await flujo.rest();

      // Delete the agent into Trash
      const delId = randomUUID();
      for await (const state of deletionsService.delete(delId, [{ kind: 'agent', id: bot.id, name: bot.name }])) {
        if (state?.isDone) {
          expect(state.deleted).toHaveLength(1);
          break;
        }
      }
      expect(await flowSvc().readFlow(bot.id)).toBeNull();

      // Expire the cooldown while the agent is in Trash and wake the worker: it must rest quietly without losing observations or counting failures
      const { loadCollectionItem: loadCol, saveCollectionItem: saveCol } = flujo.part<typeof import('@/utils/storage/backend')>(
        'utils/storage/backend',
      );
      const qBefore = await loadCol<{ pending: string[]; nextRunAt?: number; failures?: number }>('harness-queues', profile.id, { pending: [] });
      expect(qBefore.pending).toHaveLength(4);
      await saveCol('harness-queues', profile.id, { ...qBefore, nextRunAt: 0 });
      const { startHarnessWorker } = flujo.part<typeof import('@/backend/services/harness/worker')>(
        'backend/services/harness/worker',
      );
      flujo.withApps(() => startHarnessWorker());
      await harnessAtRest();

      const qWhileTrashed = await loadCollectionItem<{ pending: string[]; failures?: number; waitingForTarget?: boolean }>(
        'harness-queues',
        profile.id,
        { pending: [] },
      );
      expect(qWhileTrashed.pending).toHaveLength(4);
      expect(qWhileTrashed.failures).toBeUndefined();
      expect((await getHarnessProfile(profile.id))?.lastErrorCode).toBeUndefined();

      // Undo the agent deletion: restoreFlow wakes the worker and the 4 preserved observations improve the restored agent!
      for await (const state of deletionsService.undo(delId)) {
        if (state?.undo?.isDone) break;
      }

      await waitUntil(
        async () => {
          const restored = await flowSvc().readFlow(bot.id);
          const prompt = String(restored?.nodes.find(n => n.id === stepId)?.data.properties?.promptTemplate ?? '');
          return prompt.includes('Always say please.');
        },
        { waitingFor: 'restored agent to automatically adopt improved instructions from preserved queue', timeoutMs: 25_000 },
      );

      // Also verify deleting and Undoing an agent with memory that has Improve by itself on + 4 queued observations
      const { personasService } = require('@/frontend/services/personas') as typeof import('@/frontend/services/personas');
      const { rolesService } = require('@/frontend/services/roles') as typeof import('@/frontend/services/roles');
      const trashRole = await rolesService.create({ name: ' Greeter', prompt: 'Greet visitors.' });
      const { persona: trashPersona } = await personasService.create({
        name: 'Trashable Persona',
        mission: 'Welcome visitors',
        roleVersionId: trashRole.currentVersionId,
        idempotencyKey: nextId('trash-persona'),
      });
      const { harnessTargetOptions } = flujo.part<typeof import('@/backend/services/harness/catalog')>(
        'backend/services/harness/catalog',
      );
      const personaTarget = (await harnessTargetOptions()).find(
        opt => opt.target.kind === 'persona' && opt.target.personaId === trashPersona.id && opt.label.includes('primary'),
      )!.target;
      const personaProfile = await configureHarnessProfile(personaTarget, {
        automatic: true,
        modelId: PLAYED_MODEL.id,
        cooldownMinutes: 5,
        rounds: 1,
      });
      const personaSetup: ChatSetup = {
        answerer: { kind: 'memory', id: trashPersona.id, name: trashPersona.name },
        apps: [],
        level: 'never',
      };
      for (const idx of [1, 2, 3, 4]) {
        const pChat = nextId('trash-persona-chat');
        await flujo.api().sendMessage(pChat, {
          clientId: `trash-persona-msg-${idx}`,
          text: `Welcome visitor request number ${idx} for trashable persona`,
          when: 'now',
          setup: personaSetup,
        } satisfies SendMessage);
        await waitForAssistant(pChat, 'Here is your answer.');
      }
      await harnessAtRest();

      const pDelId = randomUUID();
      for await (const state of deletionsService.delete(pDelId, [
        { kind: 'agent-with-memory', id: trashPersona.id, name: trashPersona.name },
      ])) {
        if (state?.isDone) {
          expect(state.deleted).toHaveLength(1);
          break;
        }
      }
      const pqBefore = await loadCol<{ pending: string[]; nextRunAt?: number }>('harness-queues', personaProfile.id, { pending: [] });
      expect(pqBefore.pending).toHaveLength(4);
      await saveCol('harness-queues', personaProfile.id, { ...pqBefore, nextRunAt: 0 });
      flujo.withApps(() => startHarnessWorker());
      await harnessAtRest();

      const pqWhileTrashed = await loadCollectionItem<{ pending: string[]; waitingForTarget?: boolean }>(
        'harness-queues',
        personaProfile.id,
        { pending: [] },
      );
      expect(pqWhileTrashed.pending).toHaveLength(4);
      expect(pqWhileTrashed.waitingForTarget).toBe(true);

      for await (const state of deletionsService.undo(pDelId)) {
        if (state?.undo?.isDone) break;
      }
      await waitUntil(
        async () => {
          const updated = await getHarnessProfile(personaProfile.id);
          const active = updated?.versions.find(v => v.id === updated.activeVersionId);
          return Boolean(active?.prompt.includes('Always say please.'));
        },
        { waitingFor: 'restored agent with memory to automatically adopt improved instructions', timeoutMs: 25_000 },
      );
    },
  },
  {
    what: 'chooses the second step of a multi-step agent with a helper and a human check, deletes an example and a source chat, edits the first step by hand while the test runs, and keeps both changes',
    state: 'multi-step agent with helper subflow and human approval step whose first step is edited concurrently during a test',
    run: async () => {
      const { newAgent } = require('@/frontend/components/Agents/create/newAgent') as typeof import('@/frontend/components/Agents/create/newAgent');
      const { addHelper, addStep, makeStep, newStepOf } = require('@/frontend/components/Agents/steps/stepEdits') as typeof import('@/frontend/components/Agents/steps/stepEdits');
      const { withInstructions, instructionsOf } = require('@/frontend/components/Agents/steps/instructions') as typeof import('@/frontend/components/Agents/steps/instructions');

      const helper = newAgent('Policy Helper', {
        name: 'Lookup Policy',
        model: PLAYED_MODEL,
        instructions: 'State the 30-day refund policy.',
      });
      expect((await flowSvc().addFlow(helper)).success).toBe(true);

      let desk = newAgent('Refund Desk', {
        name: 'Triage',
        model: PLAYED_MODEL,
        instructions: 'Send refund questions to Final Reply.',
      });
      const step1Id = desk.nodes.find(n => n.data.type === 'process')!.id;
      const step2Node = {
        ...newStepOf('process', desk, [PLAYED_MODEL]),
      };
      step2Node.data = {
        ...step2Node.data,
        label: 'Final Reply',
        properties: { ...step2Node.data.properties, promptTemplate: 'Consult Policy Helper and reply to the customer.' },
      };
      desk = addStep(desk, step2Node, { after: step1Id });
      const step2Id = step2Node.id;
      desk = addHelper(desk, step2Id, { id: helper.id, name: helper.name, description: 'Refund policy lookup' });
      expect((await flowSvc().addFlow(desk)).success).toBe(true);

      let holdGate: { promise: Promise<void>; release: () => void } | undefined;

      ai.decide = question => {
        if (
          question.system.includes("You improve an agent's authored operational instructions")
          || question.system.startsWith('Extract one reusable lesson')
          || question.system.startsWith('You are a fixed evaluation instrument.')
          || question.raw.includes(CHAT_NAME_INSTRUCTION)
        ) {
          return undefined;
        }
        if (question.system.includes('State the 30-day refund policy.')) {
          return { say: '30-day full refund applies.' };
        }
        const subflowTool = question.tools.find(t => t.startsWith('call_subflow_'));
        if (!subflowTool) {
          const forward = question.tools.find(t => t.startsWith('handoff_to_') && !t.startsWith('handoff_to_finish'));
          if (forward && !question.toolMessages.length) {
            return { calls: [{ name: forward, args: {} }] };
          }
        }
        if (subflowTool && !question.toolMessages.some(m => m.content.includes('30-day'))) {
          return { calls: [{ name: subflowTool, args: { task: 'Check refund eligibility' } }] };
        }
        const polite = question.system.includes('Always say please.') ? ' please.' : '.';
        const policyText = question.toolMessages.find(m => m.content.includes('30-day'))?.content ?? 'policy checked';
        const hold = holdGate?.promise;
        holdGate = undefined;
        return { hold, say: `Decision (${policyText})${polite}` };
      };

      const setup: ChatSetup = {
        answerer: { kind: 'agent', id: desk.id, name: desk.name },
        apps: [],
        level: 'never',
      };
      const chat1 = nextId('refund-chat');
      const chat2 = nextId('refund-chat');
      await flujo.api().sendMessage(chat1, {
        clientId: 'refund-1',
        text: 'Can I return headphones bought last week?',
        when: 'now',
        setup,
      } satisfies SendMessage);
      await waitForAssistant(chat1, 'Decision');
      await flujo.api().sendMessage(chat2, {
        clientId: 'refund-2',
        text: 'Can I get a refund on a cracked mug?',
        when: 'now',
        setup,
      } satisfies SendMessage);
      await waitForAssistant(chat2, 'Decision');
      await flujo.rest();

      // Insert a Human approval step between Triage and Final Reply so probes exercise stand-in human approval
      const beforeHuman = (await flowSvc().readFlow(desk.id))!;
      const humanStep = makeStep('human', {
        label: 'Manager Check',
        properties: { mode: 'approval', prompt: 'Approve this refund?' },
      });
      await flowSvc().saveChanges(beforeHuman, addStep(beforeHuman, humanStep, { after: step1Id }));

      const page = await mountAgentsPage(`/flows?flow=${encodeURIComponent(desk.id)}&mode=edit&tab=improve`);
      const stepCombo = await screen.findByRole('combobox', { name: 'Which step' });

      // Turn Improve by itself on for Step 1 (Triage), then switch to Step 2 (Final Reply) and turn it on there: Step 1 must turn off
      const switch1 = await screen.findByRole('switch', { name: 'Improve by itself' });
      await act(async () => { fireEvent.click(switch1); });
      await waitUntil(() => (screen.getByRole('switch', { name: 'Improve by itself' }) as HTMLInputElement).checked, {
        waitingFor: 'Step 1 Improve by itself on',
      });

      fireEvent.mouseDown(stepCombo);
      const step2Option = await screen.findByRole('option', { name: /Final Reply/ });
      await act(async () => { fireEvent.click(step2Option); });

      const switch2 = await screen.findByRole('switch', { name: 'Improve by itself' });
      await waitUntil(() => !(switch2 as HTMLInputElement).disabled, { waitingFor: 'Step 2 switch enabled' });
      await act(async () => { fireEvent.click(switch2); });
      await waitUntil(() => (screen.getByRole('switch', { name: 'Improve by itself' }) as HTMLInputElement).checked, {
        waitingFor: 'Step 2 Improve by itself on',
      });

      const { harnessProfilesForTarget } = flujo.part<typeof import('@/backend/services/harness/profiles')>(
        'backend/services/harness/profiles',
      );
      const profilesAfterToggle = await harnessProfilesForTarget({ kind: 'flow', flowId: desk.id });
      expect(profilesAfterToggle.find(p => p.target.nodeId === step1Id)?.policy.automatic).toBe(false);
      expect(profilesAfterToggle.find(p => p.target.nodeId === step2Id)?.policy.automatic).toBe(true);

      // Make examples from last chats, add & remove an extra manual example, and delete chat1 before starting
      await act(async () => { fireEvent.click(screen.getByText('Make examples from my last chats')); });
      await waitUntil(() => screen.queryAllByText(/^Example \d+$/).length === 2, {
        waitingFor: 'two refund chat examples',
      });
      await act(async () => { fireEvent.click(screen.getByText('Add an example')); });
      expect(screen.getAllByText(/^Example \d+$/)).toHaveLength(3);
      await act(async () => { fireEvent.click(screen.getAllByText('Remove').at(-1)!); });
      expect(screen.getAllByText(/^Example \d+$/)).toHaveLength(2);

      await flujo.api().deleteChats([chat1]);

      // Hold the first probe briefly so we can edit Step 1 by hand WHILE the test is running
      holdGate = ai.gate();
      await act(async () => { fireEvent.click(screen.getByText('Start the test')); });
      await screen.findByText('Pause');

      const duringRun = (await flowSvc().readFlow(desk.id))!;
      await flowSvc().saveChanges(duringRun, withInstructions(duringRun, step1Id, 'Triage updated by hand during test.'));
      holdGate?.release();

      const useBtn = await screen.findByText('Use the better version');
      await act(async () => { fireEvent.click(useBtn); });
      await waitUntil(() => Boolean(screen.queryByText(/The agent has the better version/)), {
        waitingFor: 'Final Reply better version active',
      });
      page.unmount();

      flowSvc().forgetFlows();
      const afterSave = (await flowSvc().readFlow(desk.id))!;
      expect(instructionsOf(afterSave, afterSave.nodes.find(n => n.id === step1Id)!)).toBe(
        'Triage updated by hand during test.',
      );
      expect(instructionsOf(afterSave, afterSave.nodes.find(n => n.id === step2Id)!)).toContain(
        'Always say please.',
      );
    },
  },
  {
    what: 'syncs unfinished drafts across windows, runs two tests at once while leaving and returning, pauses across a restart, exports, stops and restores a deleted test, and handles a deleted agent on promotion',
    state: 'two windows and two concurrent tests across pause, stop, export, trash restore, and agent deletion',
    run: async () => {
      const { newAgent } = require('@/frontend/components/Agents/create/newAgent') as typeof import('@/frontend/components/Agents/create/newAgent');
      const { deletionsService } = require('@/frontend/services/deletions') as typeof import('@/frontend/services/deletions');

      const alpha = newAgent('Agent Alpha', { name: 'Alpha Step', model: PLAYED_MODEL, instructions: 'Answer alpha.' });
      const beta = newAgent('Agent Beta', { name: 'Beta Step', model: PLAYED_MODEL, instructions: 'Answer beta.' });
      expect((await flowSvc().addFlow(alpha)).success).toBe(true);
      expect((await flowSvc().addFlow(beta)).success).toBe(true);

      let page = await mountImprovePage(`/harness?flowId=${encodeURIComponent(alpha.id)}`);
      const firstAddBtn = await screen.findByRole('button', { name: 'Add an example' });
      await act(async () => { fireEvent.click(firstAddBtn); });
      fireEvent.change(screen.getByRole('textbox', { name: 'What is asked' }), {
        target: { value: 'Draft question one' },
      });

      // Start over and Bring back what stood here before
      await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Start over' })); });
      expect(screen.queryAllByRole('textbox', { name: 'What is asked' })).toHaveLength(0);
      await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Bring back what stood here before' })); });
      expect((screen.getByRole('textbox', { name: 'What is asked' }) as HTMLTextAreaElement).value).toBe('Draft question one');

      // Simulate a second window editing the same step's draft in localStorage
      const storageKey = Object.keys(window.localStorage).find(k => k.includes('flujo-new-test'))!;
      const parsedDraft = JSON.parse(window.localStorage.getItem(storageKey)!);
      window.localStorage.setItem(
        storageKey,
        JSON.stringify({ ...parsedDraft, cases: [{ ...parsedDraft.cases[0], input: 'Updated from window two' }] }),
      );
      await act(async () => { window.dispatchEvent(new StorageEvent('storage', { key: storageKey })); });
      expect((screen.getByRole('textbox', { name: 'What is asked' }) as HTMLTextAreaElement).value).toBe('Updated from window two');

      // Hold probes so we can run TWO tests at once (Alpha and Beta), leave the page, and watch from a fresh window
      const alphaGate = ai.gate();
      const betaGate = ai.gate();

      ai.decide = question => {
        if (question.user.includes('Updated from window two')) {
          return { hold: alphaGate.promise, say: question.system.includes('Always say please.') ? 'Alpha answer please.' : 'Alpha answer.' };
        }
        if (question.user.includes('Beta concurrent request')) {
          return { hold: betaGate.promise, say: question.system.includes('Always say please.') ? 'Beta answer please.' : 'Beta answer.' };
        }
        return undefined;
      };

      await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Start the test' })); });
      await screen.findByRole('button', { name: 'Pause' });

      // Switch to Agent Beta and start a second concurrent test
      const targetSelect = screen.getByRole('combobox', { name: 'Agent and step' });
      await waitUntil(() => targetSelect.getAttribute('aria-disabled') !== 'true', {
        waitingFor: 'Agent and step combobox to be enabled',
        timeoutMs: 15_000,
      });
      fireEvent.mouseDown(targetSelect);
      const betaOpt = await screen.findByRole('option', { name: /Agent Beta/ });
      await act(async () => { fireEvent.click(betaOpt); });
      await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Add an example' })); });
      fireEvent.change(screen.getByRole('textbox', { name: 'What is asked' }), {
        target: { value: 'Beta concurrent request' },
      });
      await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Start the test' })); });
      await screen.findByRole('button', { name: 'Pause' });

      // Leave the page completely and re-open /harness in a fresh window: both tests are working
      page.unmount();
      page = await mountImprovePage('/harness');
      const alphaRow = await screen.findByRole('button', { name: /Agent Alpha \/ Alpha Step.*Working/ });
      expect(screen.queryByRole('button', { name: /Agent Beta \/ Beta Step.*Working/ })).not.toBeNull();

      // Open Alpha, Pause it, let Beta finish in the background, and restart FLUJO while Alpha is paused
      await act(async () => { fireEvent.click(alphaRow); });
      const pauseBtn = await screen.findByRole('button', { name: 'Pause' });
      await waitUntil(() => !(pauseBtn as HTMLButtonElement).disabled, { waitingFor: 'Pause enabled' });
      await act(async () => { fireEvent.click(pauseBtn); });
      await screen.findByRole('button', { name: 'Go on' });

      ai.decide = undefined;
      alphaGate.release();
      betaGate.release();
      await waitUntil(
        async () => {
          const list = (await (await fetch('/api/harness')).json()) as { runs: Array<{ name: string; status: string }> };
          return list.runs.some(r => r.name === 'Agent Beta / Beta Step' && r.status === 'completed');
        },
        { waitingFor: 'Beta test to finish in the background', timeoutMs: 15_000 },
      );

      page = await page.restartAndReload('/harness');
      const pausedAlphaRow = await screen.findByText('Agent Alpha / Alpha Step');
      expect(pausedAlphaRow.closest('li')?.textContent).toContain('Paused');
      expect(screen.getByText('Agent Beta / Beta Step').closest('li')?.textContent).toContain('Done');
      await act(async () => { fireEvent.click(pausedAlphaRow); });
      const goOnBtn = (await screen.findByText('Go on')).closest('button')!;
      await waitUntil(() => !goOnBtn.disabled, { waitingFor: 'Go on enabled' });
      await act(async () => { fireEvent.click(goOnBtn); });

      const useAlphaBtn = (await screen.findByText('Use the better version')).closest('button')!;

      // Verify Save as a file (?download=1) returns attachment JSON with candidates
      const moreBtn = screen.getByLabelText(/More for Agent Alpha/);
      await act(async () => { fireEvent.click(moreBtn); });
      const exportItem = await screen.findByText('Save as a file');
      const exportHref = exportItem.closest('a')?.getAttribute('href') ?? '';
      expect(exportHref).toContain('download=1');
      const exportRes = await fetch(exportHref);
      expect(exportRes.status).toBe(200);
      expect(exportRes.headers.get('content-disposition')).toContain('attachment');
      const exportedJson = (await exportRes.json()) as { candidates: unknown[] };
      expect(exportedJson.candidates.length).toBeGreaterThan(1);
      fireEvent.keyDown(exportItem, { key: 'Escape' });

      // Delete Agent Alpha into Trash, then try clicking Use the better version -> shows plain-language agent-gone message
      const delId = randomUUID();
      for await (const state of deletionsService.delete(delId, [{ kind: 'agent', id: alpha.id, name: alpha.name }])) {
        if (state?.isDone) break;
      }
      await act(async () => { fireEvent.click(useAlphaBtn); });
      await screen.findByText(/This agent or its memory is no longer there/);

      // Start a scratch test, Stop it, Delete it, and restore it from Recently deleted dialog
      await act(async () => { fireEvent.click(screen.getByText('New test')); });
      const scratchSelect = screen.getByRole('combobox', { name: 'Agent and step' });
      await waitUntil(() => scratchSelect.getAttribute('aria-disabled') !== 'true', {
        waitingFor: 'Agent and step combobox enabled for scratch',
        timeoutMs: 15_000,
      });
      fireEvent.mouseDown(scratchSelect);
      await act(async () => { fireEvent.click(await screen.findByRole('option', { name: 'No agent, only instructions' })); });

      const stopGate = ai.gate();
      ai.decide = () => ({ hold: stopGate.promise, say: 'Held' });

      fireEvent.change(screen.getByLabelText('Instructions to improve'), {
        target: { value: 'Summarize notes.' },
      });
      await act(async () => { fireEvent.click(screen.getByText('More settings')); });
      fireEvent.change(screen.getByLabelText('Name'), {
        target: { value: 'Stopped Scratch Run' },
      });
      await act(async () => { fireEvent.click(screen.getByText('Add an example')); });
      fireEvent.change(screen.getByLabelText('What is asked'), {
        target: { value: 'Stop me mid-flight' },
      });
      await act(async () => { fireEvent.click(screen.getByText('Start the test')); });
      const stopBtn = (await screen.findByText('Stop')).closest('button')!;
      await waitUntil(() => !stopBtn.disabled, { waitingFor: 'Stop enabled' });
      await act(async () => { fireEvent.click(stopBtn); });
      stopGate.release();
      ai.decide = undefined;
      await screen.findByText('Change and test again');

      const delStopped = screen.getByLabelText('Delete the test “Stopped Scratch Run”') as HTMLButtonElement;
      await waitUntil(() => !delStopped.disabled, { waitingFor: 'delete button enabled' });
      await act(async () => { fireEvent.click(delStopped); });
      await screen.findByText(/^Undo/);
      // Dismiss toast and restore via Recently deleted dialog
      await act(async () => { fireEvent.click(screen.getByText('Recently deleted')); });
      const dialog = await screen.findByRole('dialog');
      const restoreBtn = await within(dialog).findByText('Restore');
      await act(async () => { fireEvent.click(restoreBtn); });
      await waitUntil(
        () => screen.queryAllByText('Stopped Scratch Run').some(el => el.closest('li')?.textContent?.includes('Stopped')),
        { waitingFor: 'Stopped Scratch Run to return to All tests from Recently deleted' },
      );
      page.unmount();
    },
  },
  {
    what: 'improves very long plain instructions without an agent across an empty baseline answer, an exhausted AI plan, and a transient sign-in failure, makes an agent from it, chats with it, and marks interrupted comparisons on restart',
    state: '20 KB plain instructions, empty baseline answer, HTTP 429 usage limit, HTTP 401 recovery, scratch agent creation, and interrupted comparison',
    run: async () => {
      const longInstructions = `${'Follow the support handbook carefully. '.repeat(520)}Be helpful.`;
      expect(longInstructions.length).toBeGreaterThan(20_000);

      let hit429 = false;
      let hit401 = false;
      ai.decide = question => {
        if (question.raw.includes(CHAT_NAME_INSTRUCTION)) return undefined;
        if (!hit429 && question.user.includes('Customer asks about warranty')) {
          hit429 = true;
          return {
            status: 429,
            headers: { 'retry-after': '180' },
            say: 'Plan usage limit reached until next window',
          };
        }
        if (
          question.user.includes('Customer asks about warranty')
          && !question.system.includes('Always say please.')
          && !question.system.startsWith('You are a fixed evaluation instrument.')
          && !question.system.includes("You improve an agent's authored operational instructions")
          && !question.system.startsWith('Extract one reusable lesson')
        ) {
          // Baseline answers nothing ("")!
          return { say: '' };
        }
        if (!hit401 && question.system.includes("You improve an agent's authored operational instructions")) {
          hit401 = true;
          return { status: 401, say: '401 invalid API key' };
        }
        return undefined;
      };

      const page = await mountImprovePage('/harness');
      const promptBox = await screen.findByLabelText('Instructions to improve');
      fireEvent.change(promptBox, { target: { value: longInstructions } });
      await act(async () => { fireEvent.click(screen.getByText('More settings')); });
      fireEvent.change(screen.getByLabelText('Name'), {
        target: { value: 'Warranty Specialist' },
      });
      await act(async () => { fireEvent.click(screen.getByText('Add an example')); });
      fireEvent.change(screen.getByLabelText('What is asked'), {
        target: { value: 'Customer asks about warranty' },
      });

      await act(async () => { fireEvent.click(screen.getByText('Start the test')); });

      // 1) Plan used up in the middle (HTTP 429): shows waiting banner; Pause + Go on skips the wait immediately
      await screen.findByText(/^The plan of .+ is used up for now\./);
      const pauseWait = screen.getByText('Pause').closest('button')!;
      await waitUntil(() => !pauseWait.disabled, { waitingFor: 'Pause enabled during wait' });
      await act(async () => { fireEvent.click(pauseWait); });
      const goOnAfter429 = (await screen.findByText('Go on')).closest('button')!;
      await waitUntil(() => !goOnAfter429.disabled, { waitingFor: 'Go on enabled after 429' });
      await act(async () => { fireEvent.click(goOnAfter429); });

      // 2) Transient 401 failure on proposal: shows plain-language sign-in message; clicking Go on recovers and finishes
      await screen.findByText(/The AI did not accept the sign-in or key/);
      const goOnAfter401 = screen.getByText('Go on').closest('button')!;
      await waitUntil(() => !goOnAfter401.disabled, { waitingFor: 'Go on enabled after 401' });
      await act(async () => { fireEvent.click(goOnAfter401); });

      // 3) Baseline's empty answer ("") scored 0, improved candidate won -> Make an agent from it!
      const makeAgentBtn = (await screen.findByText('Make an agent from it')).closest('button')!;
      await waitUntil(() => !makeAgentBtn.disabled, { waitingFor: 'Make an agent from it enabled' });
      await act(async () => { fireEvent.click(makeAgentBtn); });

      const openAgentLink = (await screen.findByText('Open the agent')).closest('a')!;
      const href = openAgentLink.getAttribute('href') ?? '';
      const createdFlowId = new URL(href, 'http://127.0.0.1').searchParams.get('flow')!;
      expect(createdFlowId).toBeTruthy();
      page.unmount();

      // Chat with the newly created agent and confirm it uses the improved instructions
      ai.decide = undefined;
      const chatId = nextId('warranty-created-agent');
      await flujo.api().sendMessage(chatId, {
        clientId: 'warranty-msg-1',
        text: 'Is my kettle still covered?',
        when: 'now',
        setup: {
          answerer: { kind: 'agent', id: createdFlowId, name: 'Warranty Specialist' },
          apps: [],
          level: 'never',
        },
      } satisfies SendMessage);
      await waitForAssistant(chatId, 'Here is your answer, please.');
      await flujo.rest();

      // 4) Start a comparison run held mid-flight, restart FLUJO, and confirm it settles as 'interrupted'
      const compGate = ai.gate();
      ai.decide = () => ({ hold: compGate.promise, say: 'Comparison reply' });

      const compRes = await fetch('/api/harness/comparisons', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          id: randomUUID(),
          input: {
            name: 'Restarted Comparison',
            variants: [{ flowId: createdFlowId, label: 'Warranty v1' }],
            cases: [{ input: 'Compare warranty reply', required: ['please'] }],
          },
        }),
      });
      expect(compRes.status).toBe(201);
      const startedComp = (await compRes.json()) as { id: string; status: string };
      expect(startedComp.status).toBe('running');

      compGate.release();
      // Force an immediate restart or simulate a crash during 'running' by writing a 'running' comparison record before restart
      const { saveCollectionItem } = flujo.part<typeof import('@/utils/storage/backend')>('utils/storage/backend');
      await harnessAtRest();
      await saveCollectionItem('harness-comparisons', startedComp.id, {
        ...(await (await fetch(`/api/harness/comparisons/${startedComp.id}`)).json()),
        status: 'running',
      });
      ai.decide = undefined;
      await restartFlujo();

      const afterRestartCompRes = await fetch(`/api/harness/comparisons/${startedComp.id}`);
      expect(afterRestartCompRes.status).toBe(200);
      const afterRestartComp = (await afterRestartCompRes.json()) as { status: string };
      expect(afterRestartComp.status).toBe('interrupted');
    },
  },
];

describe('everyday work in Improve agents', () => {
  it.each(rows)('$what ($state)', async ({ run }) => {
    await run();
  });
});
