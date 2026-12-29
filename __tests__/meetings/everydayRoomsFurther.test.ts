/**
 * @jest-environment ./jest.environment.jsdom.cjs
 * @jest-environment-options {"customExportConditions": ["node", "node-addons"]}
 */
/**
 * Second-round everyday combinations in meetings, second opinions, AI teams and linked machines:
 * the real Chat, Meeting details, UltrateamTeamView and MachinesPage components in jsdom against
 * the real FLUJO server (and paired peer machine / outside A2A agent), across reloads, restarts,
 * two open windows, mid-flight edits, slow or failing AI, year-old rooms and thousands of chats.
 * Only the AI is played.
 */
const nodeGlobal = (Buffer.constructor as FunctionConstructor)('return globalThis')() as Record<string, unknown>;
for (const key of Object.getOwnPropertyNames(nodeGlobal)) {
  if (!(key in globalThis)) {
    const desc = Object.getOwnPropertyDescriptor(nodeGlobal, key);
    if (desc) Object.defineProperty(globalThis, key, desc);
  }
}
for (const nodeKey of ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'AbortController', 'AbortSignal'] as const) {
  Object.defineProperty(globalThis, nodeKey, { value: nodeGlobal[nodeKey], configurable: true, writable: true });
}
(globalThis.performance as unknown as { markResourceTiming?: () => void }).markResourceTiming ??= () => undefined;

import '../../jest.setup.jsdom';
import React from 'react';
import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { act, cleanup, configure, fireEvent, render, screen, within } from '@testing-library/react';
import type { ChatStore } from '@/frontend/chat/store';
import type { ChatSetup, FileReference } from '@/shared/types/chatPage';
import type { MeetingPlan } from '@/shared/types/meeting';
import type { Model } from '@/shared/types/model';
import { StandInDevice } from '../frontend/chat/standInServer';
import { letTheBrowserMeasure } from '../helpers/browserParts';
import { RealChatServer } from '../helpers/realChatServer';
import { stubMatchMedia } from '../helpers/scrollStub';
import { waitUntil } from '../helpers/waitFor';

const fleetDataDirAls = new AsyncLocalStorage<string>();
(globalThis as Record<string, unknown>).__roomsFurtherDataDir = () =>
  fleetDataDirAls.getStore() ?? process.env.FLUJO_DATA_DIR!;

jest.mock('@/utils/paths', () => ({
  ...jest.requireActual('@/utils/paths'),
  getDataDir: () => ((globalThis as Record<string, unknown>).__roomsFurtherDataDir as () => string)(),
}));
jest.mock('@/backend/services/fleet/patientFetch', () => ({
  ...jest.requireActual('@/backend/services/fleet/patientFetch'),
  patientFetch: (...args: Parameters<typeof fetch>) => globalThis.fetch(...args),
}));
jest.mock('react', () => {
  const ng = (Buffer.constructor as FunctionConstructor)('return globalThis')() as Record<string, unknown>;
  for (const key of Object.getOwnPropertyNames(ng)) {
    if (!(key in globalThis)) {
      const desc = Object.getOwnPropertyDescriptor(ng, key);
      if (desc) Object.defineProperty(globalThis, key, desc);
    }
  }
  for (const nodeKey of ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'AbortController', 'AbortSignal'] as const) {
    Object.defineProperty(globalThis, nodeKey, { value: ng[nodeKey], configurable: true, writable: true });
    if (typeof window !== 'undefined') {
      Object.defineProperty(window, nodeKey, { value: ng[nodeKey], configurable: true, writable: true });
    }
  }
  (globalThis.performance as unknown as { markResourceTiming?: () => void }).markResourceTiming ??= () => undefined;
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
jest.mock('react-markdown', () => ({ __esModule: true, default: ({ children }: { children: string }) => children }));
jest.mock('remark-gfm', () => ({ __esModule: true, default: () => undefined }));
jest.mock('@/frontend/components/UsageSignalNotice', () => ({ __esModule: true, default: () => null }));

configure({ defaultHidden: true, asyncUtilTimeout: 15_000, getElementError: message => new Error((message ?? 'Element query failed').split('\n')[0]) });
jest.setTimeout(180_000);

const h = React.createElement;

class FetchXmlHttpRequest {
  method = 'GET';
  url = '';
  headers: Record<string, string> = {};
  status = 0;
  responseText = '';
  upload: { onprogress?: (event: { loaded: number }) => void } = {};
  onload?: () => void;
  onerror?: () => void;
  onabort?: () => void;
  onloadend?: () => void;
  private controller = new AbortController();

  open(method: string, url: string): void {
    this.method = method;
    this.url = url;
  }

  setRequestHeader(name: string, value: string): void {
    this.headers[name] = value;
  }

  abort(): void {
    this.controller.abort();
  }

  send(body?: Blob | null): void {
    void (async () => {
      try {
        const bytes = body ? Buffer.from(await body.arrayBuffer()) : undefined;
        const response = await globalThis.fetch(this.url, {
          method: this.method,
          headers: this.headers,
          body: bytes,
          signal: this.controller.signal,
        });
        this.upload.onprogress?.({ loaded: bytes?.length ?? 0 });
        this.status = response.status;
        this.responseText = await response.text();
        this.onload?.();
      } catch {
        if (this.controller.signal.aborted) this.onabort?.();
        else this.onerror?.();
      } finally {
        this.onloadend?.();
      }
    })();
  }
}

interface Row {
  what: string;
  state: string;
  run: () => Promise<void>;
}

let flujo: RealChatServer;
let restoreMedia: (() => void) | undefined;
let seq = 0;
const nextId = (prefix: string) => `${prefix}-${(seq += 1)}`;

const wait = (reached: () => boolean | Promise<boolean>, waitingFor: string, timeoutMs = 15_000) =>
  waitUntil(reached, { waitingFor, timeoutMs });

async function untilFound<T>(find: () => T | null | undefined | false, waitingFor: string, timeoutMs = 15_000): Promise<T> {
  let latest: T | null | undefined | false;
  await waitUntil(() => {
    latest = find();
    return Boolean(latest);
  }, { waitingFor, timeoutMs });
  return latest as T;
}

async function clickButton(element: HTMLElement): Promise<void> {
  await act(async () => {
    fireEvent.pointerDown(element);
    fireEvent.mouseDown(element);
    element.focus();
    fireEvent.click(element);
  });
}

async function typeInField(field: HTMLElement, value: string): Promise<void> {
  await act(async () => {
    field.focus();
    fireEvent.change(field, { target: { value } });
  });
}

function talkText(): string {
  const talk = document.querySelector<HTMLElement>('[data-talk]');
  return talk?.textContent ?? '';
}

async function ensureSecondAi(id = 'played-two', name = 'Played Two'): Promise<void> {
  const models = (await (await fetch('/api/model')).json()) as Model[];
  if (models.some(m => m.id === id)) return;
  const played = models.find(m => m.id === 'played')!;
  const res = await fetch('/api/model', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      id,
      name,
      provider: 'openai',
      adapter: 'openai',
      ApiKey: 'played',
      baseUrl: played.baseUrl,
    } satisfies Model),
  });
  expect(res.status).toBe(201);
}

async function connectEchoApp(name: string, echoText: string): Promise<void> {
  const saved = await flujo.withApps(apps =>
    apps.updateServerConfig(
      name,
      {
        name,
        transport: 'stdio',
        command: process.execPath,
        args: [path.resolve('__tests__/mcp/fixtures/classicStdioServer.mjs')],
        env: { ECHO: echoText },
        disabled: false,
      } as never,
      { add: true },
    ),
  );
  expect(saved).toMatchObject({ name });
}

function encodedTool(server: string, tool: string): string {
  const names = flujo.part<typeof import('@/backend/execution/flow/handlers/toolNamespace')>(
    'backend/execution/flow/handlers/toolNamespace',
  );
  return names.encodeToolName(server, tool);
}

async function uploadBytes(name: string, body: Buffer | string, type: string): Promise<FileReference> {
  const id = randomUUID();
  const bytes = typeof body === 'string' ? Buffer.from(body, 'utf8') : body;
  const up = await fetch(`/api/uploads/${id}?offset=0&size=${bytes.byteLength}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/octet-stream' },
    body: new Uint8Array(bytes),
  });
  expect(up.status).toBe(200);
  const res = await fetch(`/api/chat/attachments/${id}?${new URLSearchParams({ name, type })}`, {
    method: 'PUT',
  });
  expect(res.status).toBe(200);
  return (await res.json()) as FileReference;
}

const saidIn = async (chatId: string) =>
  (await flujo.api().openChat(chatId, {})).messages.flatMap(({ agentMessage, content }) =>
    agentMessage ? [`${agentMessage.senderName}: ${String(content)}`] : [],
  );

async function answerAi(needle: string, said: Parameters<RealChatServer['ai']['goOn']>[1] = 'Done.'): Promise<void> {
  try {
    await wait(async () => {
      if (needle !== 'If nothing is durable enough to retain' && flujo.ai.isThinkingAbout('If nothing is durable enough to retain')) {
        await flujo.ai.goOn('If nothing is durable enough to retain', 'Done.');
      }
      return flujo.ai.isThinkingAbout(needle);
    }, `AI prompt "${needle}"`);
  } catch (error) {
    const recent = flujo.ai.told.slice(-3).map(s => s.slice(-220)).join(' || ');
    throw new Error(`${error instanceof Error ? error.message : String(error)} [open=${flujo.ai.thinkersAbout('')}, recent=${recent}]`);
  }
  await flujo.ai.goOn(needle, said);
}

const roomEnds = (chatId: string) =>
  wait(
    async () => {
      const snap = await flujo.api().openChat(chatId, {});
      if (snap.run !== undefined || snap.outbox.some(entry => entry.state === 'waiting')) return false;
      if (snap.setup?.answerer.kind !== 'meeting') return snap.messages.length > 0;
      const meeting = await flujo.api().meeting(chatId).catch(() => undefined);
      return meeting !== undefined && meeting.status !== 'draft' && meeting.status !== 'running';
    },
    `${chatId} to finish running`,
  );

async function restAtMost(label = 'flujo.rest'): Promise<void> {
  const { deliveries } = (globalThis as { __flujoChatDelivery?: { deliveries: Map<string, unknown> } }).__flujoChatDelivery!;
  const { getConversationPublicationDiagnostics } = flujo.part<typeof import('@/backend/execution/flow/conversationPublication')>(
    'backend/execution/flow/conversationPublication',
  );
  const { getFlowRunAdmissionDiagnostics } = flujo.part<typeof import('@/backend/execution/flow/runAdmission')>(
    'backend/execution/flow/runAdmission',
  );
  const beingNamed = () => (globalThis as { __flujoChatsBeingNamed?: Map<string, unknown> }).__flujoChatsBeingNamed;
  try {
    await wait(
      () =>
        deliveries.size === 0 &&
        !beingNamed()?.size &&
        getFlowRunAdmissionDiagnostics().activeRuns === 0 &&
        getConversationPublicationDiagnostics().owners === 0,
      label,
    );
  } catch (err) {
    throw new Error(
      `${String(err)} [deliveries=${deliveries.size}, named=${beingNamed()?.size ?? 0}, runs=${JSON.stringify(getFlowRunAdmissionDiagnostics())}, pub=${JSON.stringify(getConversationPublicationDiagnostics())}]`,
    );
  }
}

async function personasAtRest(label = 'personasAtRest'): Promise<void> {
  flujo.ai.thinks = false;
  flujo.ai.finishAll();
  await restAtMost(`${label}:rest1`);
  await flujo
    .part<typeof import('@/backend/services/enduringAgents/behaviorMaintenance')>(
      'backend/services/enduringAgents/behaviorMaintenance',
    )
    .reconcileBehaviorMaintenanceRuns();
  flujo.ai.finishAll();
  const dispatcher = () =>
    flujo.part<typeof import('@/backend/services/enduringAgents/personaDispatcher')>(
      'backend/services/enduringAgents/personaDispatcher',
    );
  try {
    await wait(
      async () => {
        flujo.ai.finishAll();
        return (await dispatcher().listPersonaFlowDispatches()).every(
          ({ state }) => state !== 'queued' && state !== 'running',
        );
      },
      `${label}:dispatches`,
    );
  } catch (err) {
    const dispatches = await dispatcher().listPersonaFlowDispatches();
    throw new Error(`${String(err)} [dispatches=${JSON.stringify(dispatches)}]`);
  }
  await flujo
    .part<typeof import('@/backend/services/enduringAgents/behaviorMaintenance')>(
      'backend/services/enduringAgents/behaviorMaintenance',
    )
    .reconcileBehaviorMaintenanceRuns();
  flujo.ai.finishAll();
  await restAtMost(`${label}:rest2`);
}

async function createMemoryAgent(
  name: string,
  memory: string,
  options: { coreFlowRef?: string; appRefs?: string[] } = {},
) {
  const { rolesService } = require('@/frontend/services/roles') as typeof import('@/frontend/services/roles');
  const { personasService } = require('@/frontend/services/personas') as typeof import('@/frontend/services/personas');
  const role = await rolesService.create({
    name: `${name} Role ${nextId('r')}`,
    prompt: `You are ${name}.`,
  });
  const { persona } = await personasService.create({
    name,
    mission: `Help as ${name}`,
    roleVersionId: role.currentVersionId,
    ...(options.coreFlowRef ? { coreFlowRef: options.coreFlowRef } : {}),
    interruptionPolicy: 'queue',
    appRefs: options.appRefs ?? [],
    behaviorFlowRefs: [],
    idempotencyKey: randomUUID(),
    initialMemories: [{ content: memory }],
  });
  return persona;
}

async function bootUltrateam(): Promise<void> {
  await flujo
    .part<typeof import('@/backend/services/ultrateam')>('backend/services/ultrateam')
    .sweepUltrateamRuntime();
}

async function killInMemoryTeamsForRestart(): Promise<void> {
  const map = (
    globalThis as {
      __flujoUltrateams?: Map<
        string,
        {
          busy: Map<string, unknown>;
          loops: Map<string, AbortController>;
          team: { close: () => Promise<void> };
        }
      >;
    }
  ).__flujoUltrateams;
  if (!map) return;
  for (const live of map.values()) {
    for (const [name, ctrl] of live.loops) {
      if (!live.busy.has(name)) ctrl.abort();
    }
    await live.team.close().catch(() => undefined);
  }
  map.clear();
}

async function restartFlujo(): Promise<void> {
  cleanup();
  await killInMemoryTeamsForRestart();
  await flujo.restart();
  await bootUltrateam();
}

const openedChatInUrl = () => new URLSearchParams(window.location.search).get('conversation');

interface MountedChatPage {
  store: ChatStore;
  device: StandInDevice;
  unmount: () => void;
  reload: (atChatId?: string | null) => Promise<MountedChatPage>;
  restartAndReload: (atChatId?: string | null) => Promise<MountedChatPage>;
}

async function mountChatPage(options: { chatId?: string | null; device?: StandInDevice } = {}): Promise<MountedChatPage> {
  const device = options.device ?? new StandInDevice();
  if (options.chatId !== undefined) {
    window.history.replaceState(null, '', options.chatId ? `/chat?conversation=${encodeURIComponent(options.chatId)}` : '/chat');
  }
  const { ThemeProvider } = require('@mui/material/styles') as typeof import('@mui/material/styles');
  const { createAppTheme } = require('@/frontend/utils/muiTheme') as typeof import('@/frontend/utils/muiTheme');
  const { createChatPageApi } = require('@/frontend/chat/api') as typeof import('@/frontend/chat/api');
  const { createChatStore } = require('@/frontend/chat/store') as typeof import('@/frontend/chat/store');
  const { ChatStoreProvider } = require('@/frontend/chat/store/react') as typeof import('@/frontend/chat/store/react');
  const { SetupServicesContext, createSetupServices } = require('@/frontend/chat/setup/services') as typeof import('@/frontend/chat/setup/services');
  const { FrameWithChats } = require('@/frontend/chat/ChatFrame') as typeof import('@/frontend/chat/ChatFrame');
  const { ChatPage } = require('@/frontend/chat/ChatPage') as typeof import('@/frontend/chat/ChatPage');
  const { I18nProvider } = require('@/frontend/contexts/I18nContext') as typeof import('@/frontend/contexts/I18nContext');
  const StorageContext = (require('@/frontend/contexts/StorageContext') as typeof import('@/frontend/contexts/StorageContext')).default;

  const store = createChatStore(createChatPageApi(), device.storage());
  let rendered!: ReturnType<typeof render>;
  await act(async () => {
    rendered = render(
      h(
        I18nProvider,
        null,
        h(
          ThemeProvider,
          { theme: createAppTheme('light') },
          h(
            StorageContext.Provider,
            { value: { settings: {}, globalEnvVars: {} } as never },
            h(
              SetupServicesContext.Provider,
              { value: { ...createSetupServices(), subscriptions: async () => [] } },
              h(ChatStoreProvider, { create: () => store }, h(FrameWithChats, null, h(ChatPage))),
            ),
          ),
        ),
      ),
    );
  });

  const close = () => rendered.unmount();
  return {
    store,
    device,
    unmount: close,
    async reload(atChatId) {
      const target = atChatId === undefined ? openedChatInUrl() : atChatId;
      close();
      return mountChatPage({ chatId: target, device });
    },
    async restartAndReload(atChatId) {
      const target = atChatId === undefined ? openedChatInUrl() : atChatId;
      close();
      await restartFlujo();
      return mountChatPage({ chatId: target, device });
    },
  };
}

beforeAll(async () => {
  letTheBrowserMeasure();
  URL.createObjectURL = jest.fn(() => 'blob:flujo-test');
  URL.revokeObjectURL = jest.fn();
  Object.assign(globalThis, { XMLHttpRequest: FetchXmlHttpRequest });
  Object.assign(window, { XMLHttpRequest: FetchXmlHttpRequest });
  flujo = await RealChatServer.start();
  await ensureSecondAi();
  await connectEchoApp('echoapp', 'echo-ok-42');
  await bootUltrateam();
});

afterAll(async () => {
  cleanup();
  await killInMemoryTeamsForRestart();
  await flujo?.close();
});

beforeEach(() => {
  window.localStorage.clear();
  window.sessionStorage.clear();
  window.history.replaceState(null, '', '/chat');
  restoreMedia = stubMatchMedia(query => query.includes('min-width: 1000px'));
});

afterEach(async () => {
  cleanup();
  restoreMedia?.();
  restoreMedia = undefined;
  flujo.ai.thinks = false;
  flujo.ai.refusesWith = undefined;
  flujo.ai.finishAll();
  const ultrateam = flujo.part<typeof import('@/backend/services/ultrateam')>('backend/services/ultrateam');
  for (const team of await ultrateam.listUltrateams().catch(() => [])) {
    if (!ultrateam.hasUltrateamEnded(team)) await ultrateam.stopUltrateam(team.teamId).catch(() => null);
  }
  await personasAtRest();
});

const rows: Row[] = [
  {
    what: 'restarts while an agent with memory in a meeting asks the person a question and then a tool approval on the page, and cleans up when stopped',
    state: 'persona seat with memory and app waits for question and tool approval across two FLUJO restarts after the other seat already spoke',
    run: async () => {
      const { flowService } = require('@/frontend/services/flow') as typeof import('@/frontend/services/flow');
      const mkNode = (id: string, type: string, properties: Record<string, unknown> = {}) => ({
        id,
        type,
        position: { x: 0, y: 0 },
        data: { label: id, type, properties },
      });
      const askingFlow = {
        id: nextId('persona-core-flow'),
        name: 'Persona Meeting Core',
        nodes: [
          mkNode('start', 'start'),
          mkNode('echo-mcp', 'mcp', { boundServer: 'echoapp', enabledTools: ['echo'] }),
          mkNode('work', 'process', { boundModel: 'played', promptTemplate: 'You are Maya in a meeting.', allowQuestion: true }),
        ],
        edges: [
          { id: 'start-work', source: 'start', target: 'work', data: { edgeType: 'standard' } },
          { id: 'mcp-work', source: 'echo-mcp', target: 'work', data: { edgeType: 'mcp' } },
        ],
      } as never;
      expect((await flowService.addFlow(askingFlow)).success).toBe(true);

      const maya = await createMemoryAgent('Maya', 'Cloud budget cap is 50k.', {
        coreFlowRef: (askingFlow as { id: string }).id,
        appRefs: ['echoapp'],
      });
      const echoTool = encodedTool('echoapp', 'echo');
      const meetingChat = nextId('persona-ask-meeting');
      const plan: MeetingPlan = {
        participants: [
          { id: 'ben', name: 'Ben', modelId: 'played-two' },
          { id: 'maya', name: 'Maya', personaId: maya.id },
        ],
        policy: { maxRounds: 1 },
      };
      const setup: ChatSetup = {
        answerer: { kind: 'meeting', id: 'meeting', name: '' },
        apps: [],
        level: 'ask',
        meeting: plan,
      };

      flujo.ai.thinks = true;
      await flujo.api().sendMessage(meetingChat, {
        clientId: 'pam-1',
        text: 'Choose our region and verify the echo check.',
        when: 'now',
        setup,
      });

      // Ben finishes his turn first so Maya (the agent with memory) is the ONLY remaining speaker in the round!
      await answerAi('You are Ben', 'Ben votes for a single region.');
      await wait(async () => (await saidIn(meetingChat)).includes('Ben: Ben votes for a single region.'), 'Ben answer in meeting');

      // Maya calls question
      await answerAi('Cloud budget cap is 50k.', [
        {
          name: 'question',
          args: {
            questions: [{ prompt: 'Which cloud region fits the 50k budget?', options: ['eu-west', 'us-east'] }],
          },
        },
      ]);

      await wait(
        async () => (await flujo.api().needsYou()).matters.some(m => m.chat === meetingChat && m.kind === 'question'),
        'Maya question matter to appear under meetingChat',
      );
      const qBefore = (await flujo.api().needsYou()).matters.find(m => m.chat === meetingChat && m.kind === 'question')!;
      await wait(async () => {
        const raw = await fs.readFile(flujo.inDb('conversations', `${qBefore.helper}.json`), 'utf8').catch(() => '{}');
        return ((JSON.parse(raw) as { pendingInputs?: unknown[] }).pendingInputs?.length ?? 0) > 0;
      }, 'Maya pending question persisted on disk');

      // Restart FLUJO while Maya is parked waiting for the person's answer!
      let view = await mountChatPage({ chatId: meetingChat });
      try {
        view = await view.restartAndReload(meetingChat);
        flujo.ai.thinks = true;

        // The meeting must NOT have been killed with ROUND_CUT_OFF; Ben's message and Maya's question card must stand on the page!
        await untilFound(() => talkText().includes('Ben votes for a single region.'), 'Ben message on page after restart');
        await untilFound(() => screen.queryByText('Which cloud region fits the 50k budget?'), 'Maya QuestionCard on page after restart');

        const optionRadio = await untilFound(() => screen.queryByRole('radio', { name: /eu-west/i }), 'eu-west radio option on page');
        await clickButton(optionRadio);
        const sendAnswerBtn = await untilFound(() => screen.queryByRole('button', { name: /^Send$/i }), 'Send button on QuestionCard');
        await clickButton(sendAnswerBtn);

        // Maya resumes with the person's answer ("eu-west") and now calls echoapp (which requires approval under level: 'ask')
        await answerAi('eu-west', [{ name: echoTool, args: {} }]);
        await wait(
          async () => (await flujo.api().needsYou()).matters.some(m => m.chat === meetingChat && m.kind === 'approval'),
          'Maya tool approval matter to appear under meetingChat',
        );
        const aBefore = (await flujo.api().needsYou()).matters.find(m => m.chat === meetingChat && m.kind === 'approval')!;
        await wait(async () => {
          const raw = await fs.readFile(flujo.inDb('conversations', `${aBefore.helper}.json`), 'utf8').catch(() => '{}');
          return ((JSON.parse(raw) as { pendingInputs?: unknown[] }).pendingInputs?.length ?? 0) > 0;
        }, 'Maya pending tool approval persisted on disk');

        // Restart FLUJO a second time while Maya waits for tool approval!
        view = await view.restartAndReload(meetingChat);
        flujo.ai.thinks = true;

        const allowBtn = await untilFound(() => screen.queryByRole('button', { name: 'Allow' }), 'Allow button on Maya ApprovalCard after second restart');
        await clickButton(allowBtn);

        await answerAi('echo-ok-42', 'Maya picked eu-west under the 50k cap after echo-ok-42.');
        flujo.ai.thinks = false;
        flujo.ai.finishAll();
        await roomEnds(meetingChat);
        await personasAtRest();

        await untilFound(() => talkText().includes('Maya picked eu-west under the 50k cap after echo-ok-42.'), 'Maya final answer on page');
        expect((await flujo.api().meeting(meetingChat)).status).toBe('completed');

        // Second step: start a new round where Maya asks another question, restart FLUJO, then click Stop on the meeting page;
        // stopping must drop Maya's parked question so Needs You has no orphan matter left behind!
        flujo.ai.thinks = true;
        const oneMoreBtn = await untilFound(() => screen.queryByRole('button', { name: 'One more round' }), 'One more round button');
        await clickButton(oneMoreBtn);
        await answerAi('You are Ben', 'Ben has nothing further.');
        await answerAi('Cloud budget cap is 50k.', [
          {
            name: 'question',
            args: {
              questions: [{ prompt: 'Should we reserve instances now?', options: ['Yes', 'Later'] }],
            },
          },
        ]);
        await wait(
          async () => (await flujo.api().needsYou()).matters.some(m => m.chat === meetingChat && m.kind === 'question'),
          'round 2 Maya question in needsYou',
        );
        view = await view.restartAndReload(meetingChat);
        flujo.ai.thinks = false;
        await view.store.stopChat(meetingChat);
        await roomEnds(meetingChat);
        await personasAtRest();

        await wait(
          async () => !(await flujo.api().needsYou()).matters.some(m => m.chat === meetingChat && m.kind === 'question'),
          'stopped meeting clears Maya question from needsYou',
        );
      } finally {
        view.unmount();
      }
    },
  },
  {
    what: 'asks for a second opinion in a chat with an agent with memory when the other AI fails once, reads the opinion on the page across reload and restart, and goes on chatting',
    state: 'chat with Persona and attached file shows failed opinion Ask again button, then shows the second opinion text on the page immediately, across reload and after restart before Maya hears it once',
    run: async () => {
      const { personasService } = require('@/frontend/services/personas') as typeof import('@/frontend/services/personas');
      const maya = await createMemoryAgent('Maya', 'Staging freeze starts Thursday.');
      const mayaChat = nextId('maya-opinion-page');
      await personasService.startConversation({
        id: mayaChat,
        title: 'Thursday ship check',
        flowId: null,
        personaTargetId: maya.id,
        createdAt: Date.now(),
        updatedAt: Date.now(),
      });

      const specFile = await uploadBytes('rollout.txt', 'Rollout step 1: migrate schema.', 'text/plain');
      flujo.ai.thinks = true;
      await flujo.api().sendMessage(mayaChat, {
        clientId: 'mop-1',
        text: 'Can we roll out Thursday noon?',
        files: [specFile],
        when: 'after',
        setup: {
          answerer: { kind: 'memory', id: maya.id, name: maya.name },
          apps: [],
          level: 'never',
        },
      });
      await answerAi('Rollout step 1: migrate schema.', 'Thursday noon looks tight because staging freeze starts Thursday.');
      await personasAtRest();
      await roomEnds(mayaChat);

      let view = await mountChatPage({ chatId: mayaChat });
      try {
        await untilFound(() => talkText().includes('Thursday noon looks tight'), 'Maya answer on page');

        flujo.ai.thinks = true;
        await view.store.askAnotherAi(mayaChat, 'mop-1', {
          answerers: [{ kind: 'ai', id: 'played-two', name: 'Played Two' }],
          question: 'What could break during schema migration?',
        });
        await answerAi('What could break during schema migration?', { refusal: 'Invalid model request', status: 400 });
        flujo.ai.thinks = false;

        await wait(
          () => view.store.getState().work.get(mayaChat)?.opinions?.[0]?.state === 'failed',
          'second opinion state to reach failed in store',
          8_000,
        );
        const failedCardBtn = await untilFound(
          () => [...document.querySelectorAll('button')].find(b => (b.textContent ?? '').includes('Played Two') && b.hasAttribute('aria-expanded')),
          'failed SecondOpinions LineCard button for Played Two',
        );
        if (failedCardBtn.getAttribute('aria-expanded') === 'false') {
          await clickButton(failedCardBtn);
        }
        const askAgainBtn = await untilFound(() => screen.queryByRole('button', { name: 'Ask again' }), 'Ask again button on failed second opinion card');

        flujo.ai.thinks = true;
        await clickButton(askAgainBtn);
        await answerAi('What could break during schema migration?', 'Lock contention on large tables can stall reads.');
        flujo.ai.thinks = false;

        await untilFound(
          () => screen.queryByRole('button', { name: /Played Two/i }) && screen.queryByRole('button', { name: 'Open as meeting' }),
          'Open as meeting button once second opinion answers',
        );

        await untilFound(
          () => talkText().includes('Lock contention on large tables can stall reads.'),
          'Second opinion answer text visible on the Persona chat page',
        );

        view = await view.reload(mayaChat);
        await untilFound(
          () => talkText().includes('Lock contention on large tables can stall reads.'),
          'Second opinion answer text still visible on the Persona chat page after reload',
        );

        view = await view.restartAndReload(mayaChat);
        await untilFound(
          () => talkText().includes('Lock contention on large tables can stall reads.'),
          'Second opinion answer text still visible on the Persona chat page after FLUJO restart',
        );

        flujo.ai.thinks = true;
        const box = await untilFound(() => screen.queryByRole<HTMLTextAreaElement>('textbox', { name: 'Message' }), 'Message input');
        await typeInField(box, 'How do we avoid that lock contention?');
        await act(async () => { fireEvent.keyDown(box, { key: 'Enter' }); });

        await answerAi('Lock contention on large tables can stall reads.', 'Use expand-and-contract migrations with concurrent indexes.');
        await personasAtRest();
        await untilFound(
          () => talkText().includes('Use expand-and-contract migrations with concurrent indexes.'),
          'Maya follow-up answer on page',
        );

        const snap = await flujo.api().openChat(mayaChat, { limit: 100 });
        const opinions = snap.messages.filter(m => String(m.content).includes('Lock contention on large tables can stall reads.'));
        expect(opinions).toHaveLength(1);
      } finally {
        view.unmount();
      }
    },
  },
  {
    what: 'going back, undoing, and correcting or asking to answer again in a chat while an AI team works holds the replaced or reverted team',
    state: 'chat whose turn already finished while its AI team keeps working holds the team on Go back and on Edit / Answer again, and resumes it on Undo of Go back',
    run: async () => {
      const ultrateam = () => flujo.part<typeof import('@/backend/services/ultrateam')>('backend/services/ultrateam');
      const teamChat = nextId('team-goback-fork');
      const chatSetup: ChatSetup = {
        answerer: { kind: 'agent', id: 'agent', name: 'Agent' },
        apps: [],
        level: 'never',
      };

      flujo.ai.thinks = false;
      await flujo.api().sendMessage(teamChat, {
        clientId: 'tgf-1',
        text: 'First outline the release plan.',
        when: 'now',
        setup: chatSetup,
      });
      await roomEnds(teamChat);
      await restAtMost();

      let view = await mountChatPage({ chatId: teamChat });
      try {
        await untilFound(() => talkText().includes('First outline the release plan.'), 'Turn 1 on page');

        flujo.ai.thinks = true;
        await flujo.api().sendMessage(teamChat, {
          clientId: 'tgf-2',
          text: '/ultrateam Build the release checklist',
          when: 'now',
          setup: chatSetup,
        });
        await answerAi('Build the release checklist', [
          {
            name: 'team_start',
            args: {
              goal: 'Build the release checklist',
              members: [
                { name: 'planner', role: 'lead' },
                { name: 'builder', role: 'builder' },
                { name: 'reviewer', role: 'reviewer' },
              ],
            },
          },
        ]);
        await answerAi('The team is at work.', 'Team 1 is on the checklist.');
        await wait(
          async () => (await flujo.api().openChat(teamChat, {})).run === undefined,
          'Turn 2 chat turn to complete while Team 1 continues running',
        );

        const teams1 = await ultrateam().listChatUltrateams(teamChat);
        expect(teams1).toHaveLength(1);
        const team1Id = teams1[0]!.teamId;
        expect((await ultrateam().loadUltrateam(team1Id))?.status).toBe('working');

        // Go back to Turn 2 while Team 1 is actively working: Team 1 must be held (paused), not left burning turns!
        const preview = await flujo.api().previewGoBack(teamChat, 'tgf-2');
        await view.store.goBack(teamChat, preview, 'chat-only', { text: '/ultrateam Build the release checklist' });

        await wait(
          async () => (await ultrateam().loadUltrateam(team1Id))?.status === 'paused',
          'Go back to hold running Team 1',
          6_000,
        );

        const undoBtn = await untilFound(() => screen.queryByRole('button', { name: 'Undo' }), 'Undo button on ChatPage after Go back');
        await clickButton(undoBtn);
        await wait(
          async () => (await ultrateam().loadUltrateam(team1Id))?.status === 'working',
          'Undo of Go back to resume Team 1',
          6_000,
        );

        // Go back again for good -> Team 1 stays paused
        const previewAgain = await flujo.api().previewGoBack(teamChat, 'tgf-2');
        await view.store.goBack(teamChat, previewAgain, 'chat-only');
        await wait(
          async () => (await ultrateam().loadUltrateam(team1Id))?.status === 'paused',
          'second Go back to hold Team 1 again',
          6_000,
        );

        // Now send a new Turn 2 starting Team 2, then correct Turn 2 ("Edit" / "Answer again" -> sendCorrected)
        await flujo.api().sendMessage(teamChat, {
          clientId: 'tgf-3',
          text: '/ultrateam Build the migration suite',
          when: 'now',
          setup: chatSetup,
        });
        await answerAi('Build the migration suite', [
          {
            name: 'team_start',
            args: {
              goal: 'Build the migration suite',
              members: [
                { name: 'planner', role: 'lead' },
                { name: 'builder', role: 'builder' },
                { name: 'reviewer', role: 'reviewer' },
              ],
            },
          },
        ]);
        await answerAi('The team is at work.', 'Team 2 is on the migration suite.');
        await wait(
          async () => (await flujo.api().openChat(teamChat, {})).run === undefined,
          'Turn 3 chat turn to complete while Team 2 continues running',
        );

        const teams2 = (await ultrateam().listChatUltrateams(teamChat)).filter(t => t.teamId !== team1Id);
        expect(teams2).toHaveLength(1);
        const team2Id = teams2[0]!.teamId;
        expect((await ultrateam().loadUltrateam(team2Id))?.status).toBe('working');

        flujo.ai.thinks = true;
        const newVersionChat = await view.store.sendCorrected(teamChat, 'tgf-3', {
          text: '/ultrateam Build smoke checks instead',
        });
        await answerAi('Build smoke checks instead', [
          {
            name: 'team_start',
            args: {
              goal: 'Build smoke checks instead',
              members: [
                { name: 'planner', role: 'lead' },
                { name: 'builder', role: 'builder' },
                { name: 'reviewer', role: 'reviewer' },
              ],
            },
          },
        ]);
        await answerAi('The team is at work.', 'Team 3 is on the smoke checks.');
        await wait(
          async () => (await flujo.api().openChat(newVersionChat, {})).run === undefined,
          'newVersionChat turn to complete while Team 3 runs',
        );
        expect((await ultrateam().loadUltrateam(team2Id))?.status).toBe('paused');

        const teams3 = await ultrateam().listChatUltrateams(newVersionChat);
        expect(teams3).toHaveLength(1);
        const team3Id = teams3[0]!.teamId;
        expect((await ultrateam().loadUltrateam(team3Id))?.status).toBe('working');

        const latestUserMsg = (await flujo.api().openChat(newVersionChat, {})).messages.findLast(m => m.role === 'user')!;
        flujo.ai.thinks = false;
        flujo.ai.finishAll();
        const answeredAgainChat = await view.store.sendCorrected(
          newVersionChat,
          latestUserMsg.id,
          { text: '/ultrateam Build smoke checks instead' },
          { again: true },
        );
        await roomEnds(answeredAgainChat);
        expect((await ultrateam().loadUltrateam(team3Id))?.status).toBe('paused');
      } finally {
        view.unmount();
      }
    },
  },
];

jest.setTimeout(45_000);

describe('everyday work in meetings, second opinions, AI teams and linked machines (second round)', () => {
  it.each(rows)('$what ($state)', async ({ run }) => {
    await run();
  });
});
