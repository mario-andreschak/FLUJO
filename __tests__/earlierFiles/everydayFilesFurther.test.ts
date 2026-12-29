/**
 * @jest-environment ./jest.environment.jsdom.cjs
 * @jest-environment-options {"customExportConditions": ["node", "node-addons"]}
 */
/**
 * Second-round everyday combinations for working with a person's files and bringing them back:
 * the real Chat, Details (Files, FileChanges, Steps/WhatStepDid), GoBackSheet, SetupSheet
 * (FolderChooser, FolderBrowser, BranchChooser), FileStatesSettings (ChangedApart,
 * EarlierFileStateValues, open-folder, cleanup), MachineChangesList/MachineChangeSheet,
 * and ChangeHistoryDialog pages in jsdom against the real FLUJO server, across reloads,
 * restarts, two open windows, hand edits, slow or failing AI, year-old data, and thousands
 * of changed files — only the AI is played.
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
import { execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { act, cleanup, configure, fireEvent, render, screen, within } from '@testing-library/react';
import { newAgent } from '@/frontend/components/Agents/create/newAgent';
import { createSetupServices } from '@/frontend/chat/setup/services';
import { folderOf, projectOf, type Folder } from '@/frontend/chat/setup/folders';
import type { ChatStore } from '@/frontend/chat/store';
import { chatService } from '@/frontend/services/chat';
import { flowService } from '@/frontend/services/flow';
import type { ChatSetup } from '@/shared/types/chatPage';
import type { FleetLinkRecord } from '@/shared/types/fleet';
import { StorageKey } from '@/shared/types/storage';
import { canonicalRealpath } from '@/utils/realpath';
import { accountsFixture, ids, NOW } from '../accounts/fixtures';
import { StandInDevice } from '../frontend/chat/standInServer';
import { letTheBrowserMeasure } from '../helpers/browserParts';
import { RealChatServer } from '../helpers/realChatServer';
import { stubMatchMedia } from '../helpers/scrollStub';
import { waitUntil } from '../helpers/waitFor';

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
jest.mock('next/navigation', () => jest.requireActual('../frontend/components/chatList/navigation'));
jest.mock('react-markdown', () => ({ __esModule: true, default: ({ children }: { children: string }) => children }));
jest.mock('remark-gfm', () => ({ __esModule: true, default: () => undefined }));
jest.mock('@/frontend/components/UsageSignalNotice', () => ({ __esModule: true, default: () => null }));

jest.setTimeout(180_000);

const h = React.createElement;

let flujo: RealChatServer;
let tempRoot = '';
let seq = 0;
let beforeBaseUrl: string | undefined;
let restoreMedia: (() => void) | undefined;

const nextId = (prefix: string) => `${prefix}-${(seq += 1)}`;
const open = (id: string) => flujo.api().openChat(id, { limit: 1_000 });

function bootToolSets(): void {
  flujo.part<typeof import('@/backend/execution/flow/ultracode/ultracodeTools')>(
    'backend/execution/flow/ultracode/ultracodeTools',
  ).registerUltracodeToolSets();
}

async function restartFlujo(meanwhile?: () => Promise<void>): Promise<void> {
  await flujo.restart(meanwhile);
  process.env.FLUJO_BASE_URL = flujo.address;
  bootToolSets();
  flowService.forgetFlows();
}

function encodeTool(server: string, tool: string): string {
  return flujo.part<typeof import('@/backend/execution/flow/handlers/toolNamespace')>(
    'backend/execution/flow/handlers/toolNamespace',
  ).encodeToolName(server, tool);
}

async function goOn(match: string, said: Parameters<typeof flujo.ai.goOn>[1] = 'Done.'): Promise<void> {
  try {
    await waitUntil(() => flujo.ai.isThinkingAbout(match), {
      waitingFor: `AI turn "${match}"`,
    });
  } catch (error) {
    throw new Error(
      `${error instanceof Error ? error.message : String(error)}\nRecent AI prompts: ${flujo.ai.told.slice(-2).map(t => t.slice(-220)).join(' || ')}`,
    );
  }
  await flujo.ai.goOn(match, said);
}

async function makeDir(name: string): Promise<string> {
  const dir = path.join(tempRoot, `${name}-${(seq += 1)}`);
  await fs.mkdir(dir, { recursive: true });
  return canonicalRealpath(dir);
}

function filesSetup(folder?: Folder): ChatSetup {
  return {
    answerer: { kind: 'ai', id: 'played', name: 'played' },
    apps: [{ server: 'filesystem' }, { server: 'bash' }],
    level: 'never',
    ...(folder ? { folder } : {}),
  };
}

function gitIn(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: 'Lena',
      GIT_AUTHOR_EMAIL: 'lena@example.com',
      GIT_COMMITTER_NAME: 'Lena',
      GIT_COMMITTER_EMAIL: 'lena@example.com',
    },
  }).trim();
}

interface MountedChatWindow {
  container: HTMLElement;
  store: ChatStore;
  device: StandInDevice;
  unmount: () => void;
  reload: (atChatId?: string | null, details?: string) => Promise<MountedChatWindow>;
  restartAndReload: (atChatId?: string | null, details?: string) => Promise<MountedChatWindow>;
}

const openedChatInUrl = () => new URLSearchParams(window.location.search).get('conversation');

async function mountChatWindow(options: {
  chatId?: string | null;
  details?: string;
  device?: StandInDevice;
  separateContainer?: boolean;
} = {}): Promise<MountedChatWindow> {
  const device = options.device ?? new StandInDevice();
  if (options.chatId !== undefined) {
    const params = new URLSearchParams();
    if (options.chatId) params.set('conversation', options.chatId);
    if (options.details) params.set('details', options.details);
    const qs = params.toString();
    window.history.replaceState(null, '', qs ? `/chat?${qs}` : '/chat');
  }
  const { createChatPageApi } = require('@/frontend/chat/api') as typeof import('@/frontend/chat/api');
  const { createChatStore } = require('@/frontend/chat/store') as typeof import('@/frontend/chat/store');
  const { ChatStoreProvider } = require('@/frontend/chat/store/react') as typeof import('@/frontend/chat/store/react');
  const { FrameWithChats } = require('@/frontend/chat/ChatFrame') as typeof import('@/frontend/chat/ChatFrame');
  const { ChatPage } = require('@/frontend/chat/ChatPage') as typeof import('@/frontend/chat/ChatPage');
  const { I18nProvider } = require('@/frontend/contexts/I18nContext') as typeof import('@/frontend/contexts/I18nContext');
  const StorageContext = (require('@/frontend/contexts/StorageContext') as typeof import('@/frontend/contexts/StorageContext')).default;

  const hostEl = options.separateContainer ? document.body.appendChild(document.createElement('div')) : undefined;
  const store = createChatStore(createChatPageApi(), device.storage());
  let rendered!: ReturnType<typeof render>;
  await act(async () => {
    rendered = render(
      h(
        I18nProvider,
        null,
        h(
          StorageContext.Provider,
          { value: { settings: {}, globalEnvVars: {}, updateSettings: async () => undefined } as never },
          h(ChatStoreProvider, { create: () => store, children: h(FrameWithChats, null, h(ChatPage)) }),
        ),
      ),
      hostEl ? { container: hostEl } : undefined,
    );
  });

  const close = () => {
    rendered.unmount();
    hostEl?.remove();
  };

  return {
    container: rendered.container,
    store,
    device,
    unmount: close,
    async reload(atChatId, details) {
      const target = atChatId === undefined ? openedChatInUrl() : atChatId;
      close();
      return mountChatWindow({ chatId: target, details, device, separateContainer: options.separateContainer });
    },
    async restartAndReload(atChatId, details) {
      const target = atChatId === undefined ? openedChatInUrl() : atChatId;
      close();
      await restartFlujo();
      return mountChatWindow({ chatId: target, details, device, separateContainer: options.separateContainer });
    },
  };
}

async function mountWithProviders(element: () => React.ReactElement): Promise<{
  container: HTMLElement;
  unmount: () => void;
}> {
  const { I18nProvider } = require('@/frontend/contexts/I18nContext') as typeof import('@/frontend/contexts/I18nContext');
  const StorageContext = (require('@/frontend/contexts/StorageContext') as typeof import('@/frontend/contexts/StorageContext')).default;
  const hostEl = document.body.appendChild(document.createElement('div'));
  let rendered!: ReturnType<typeof render>;
  await act(async () => {
    rendered = render(
      h(
        I18nProvider,
        null,
        h(
          StorageContext.Provider,
          { value: { settings: {}, globalEnvVars: {}, updateSettings: async () => undefined } as never },
          element(),
        ),
      ),
      { container: hostEl },
    );
  });
  return {
    container: rendered.container,
    unmount: () => {
      rendered.unmount();
      hostEl.remove();
    },
  };
}

const until = (reached: () => boolean | Promise<boolean>, waitingFor: string, timeoutMs = 15_000) =>
  waitUntil(reached, { waitingFor, timeoutMs });

async function untilFound<T>(find: () => T | null | undefined | false, waitingFor: string, timeoutMs = 15_000): Promise<T> {
  let latest: T | null | undefined | false;
  await waitUntil(() => {
    latest = find();
    return Boolean(latest);
  }, { waitingFor, timeoutMs });
  return latest as T;
}

function talkMessage(root: ParentNode, match: string | RegExp): HTMLElement | undefined {
  const nodes = [...root.querySelectorAll<HTMLElement>('[data-talk] [data-message]')];
  return nodes.find(el => {
    const content = el.textContent ?? '';
    return typeof match === 'string' ? content.includes(match) : match.test(content);
  });
}

async function activateMessage(root: ParentNode, match: string | RegExp, label = String(match)): Promise<HTMLElement> {
  const el = await untilFound(() => talkMessage(root, match), `message ${label}`);
  await act(async () => { el.focus(); });
  return el;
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

const detailsOf = (root: HTMLElement) => within(root).getByRole('complementary', { name: 'Details' });
const queryDetailsOf = (root: HTMLElement) => within(root).queryByRole('complementary', { name: 'Details' });

beforeAll(async () => {
  configure({ defaultHidden: true, asyncUtilTimeout: 15_000, getElementError: message => new Error((message ?? 'Element query failed').split('\n')[0]) });
  letTheBrowserMeasure();
  URL.createObjectURL = jest.fn(() => 'blob:flujo-test');
  URL.revokeObjectURL = jest.fn();
  beforeBaseUrl = process.env.FLUJO_BASE_URL;
  flujo = await RealChatServer.start();
  process.env.FLUJO_BASE_URL = flujo.address;
  bootToolSets();
  tempRoot = await canonicalRealpath(await fs.mkdtemp(path.join(os.tmpdir(), 'flujo-everyday-files-further-')));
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
  jest.restoreAllMocks();
  if (!flujo) return;
  flujo.ai.finishAll();
  await flujo.rest();
});

afterAll(async () => {
  cleanup();
  await flujo?.close();
  if (beforeBaseUrl === undefined) delete process.env.FLUJO_BASE_URL;
  else process.env.FLUJO_BASE_URL = beforeBaseUrl;
  if (tempRoot) await fs.rm(tempRoot, { recursive: true, force: true });
});

type Row = readonly [title: string, run: () => Promise<void>];

const ROWS: readonly Row[] = [
  [
    'moved and edited files on the page: pairing move+edit, inspecting full pre-move and post-move diffs, and single-file Undo and Redo in FilesCard across two open windows and restart',
    async () => {
      const setup = createSetupServices();
      const dir = await makeDir('move-and-edit-ui');
      const added = await setup.changeProjects('add', { path: dir });
      const folder = folderOf(projectOf(added.projects, dir)!);

      const pureSrc = path.join(dir, 'pure-old.txt');
      const pureDst = path.join(dir, 'pure-new.txt');
      const draftSrc = path.join(dir, 'draft.md');
      const handbookDst = path.join(dir, 'guides', 'handbook.md');
      const siblingFile = path.join(dir, 'keep-me.txt');
      await fs.writeFile(pureSrc, 'unchanged body\n', 'utf8');
      await fs.writeFile(draftSrc, '# Title\nOld paragraph\n', 'utf8');
      await fs.writeFile(siblingFile, 'sibling v1\n', 'utf8');

      const chatId = nextId('move-edit-chat');
      flujo.ai.thinks = true;
      await flujo.api().sendMessage(chatId, {
        clientId: 'me1',
        text: 'rename and polish files',
        when: 'now',
        setup: filesSetup(folder),
      });
      await goOn('rename and polish files', [
        { name: encodeTool('filesystem', 'move'), args: { source: 'pure-old.txt', destination: 'pure-new.txt' } },
        { name: encodeTool('filesystem', 'edit_file'), args: { path: 'draft.md', edits: [{ oldText: 'Old paragraph', newText: 'Middle paragraph' }] } },
      ]);
      await goOn('rename and polish files', [
        { name: encodeTool('filesystem', 'move'), args: { source: 'draft.md', destination: 'guides/handbook.md' } },
        { name: encodeTool('filesystem', 'write_file'), args: { path: 'keep-me.txt', content: 'sibling v2\n' } },
      ]);
      await goOn('rename and polish files', [
        { name: encodeTool('filesystem', 'edit_file'), args: { path: 'guides/handbook.md', edits: [{ oldText: 'Middle paragraph', newText: 'Final paragraph' }] } },
      ]);
      await goOn('rename and polish files', 'Renamed and polished.');
      flujo.ai.thinks = false;
      await flujo.rest();

      const changed = await chatService.getChangedFiles(chatId);
      expect(changed.files.find(f => f.path === draftSrc)).toBeUndefined();
      const handbookEntry = changed.files.find(f => f.path === handbookDst);
      expect(handbookEntry?.from).toBe('draft.md');

      const handbookSteps = await chatService.getStepsOfFile(chatId, handbookDst);
      expect(handbookSteps.length).toBe(3);
      expect(handbookSteps.some(s => s.lines.some(l => l.kind === 'removed' && l.text.includes('Old paragraph')))).toBe(true);
      expect(handbookSteps.some(s => s.from === 'draft.md')).toBe(true);
      expect(handbookSteps.some(s => s.lines.some(l => l.kind === 'added' && l.text.includes('Final paragraph')))).toBe(true);

      const win1 = await mountChatWindow({ chatId, separateContainer: true });
      const win2 = await mountChatWindow({ chatId, separateContainer: true });
      try {
        const undoPure1 = await untilFound(
          () => within(win1.container).queryByRole('button', { name: 'Undo: pure-new.txt' }),
          'Undo button for pure-new.txt in Window 1',
        );
        await clickButton(undoPure1);
        await until(() => within(win2.container).queryByRole('button', { name: 'Redo: pure-new.txt' }) !== null, 'Window 2 sees Redo for pure-new.txt via SSE');
        await until(() => within(win1.container).queryAllByRole('status').some(el => el.textContent === 'Undone: pure-new.txt'), 'Window 1 Undo request settled');
        expect(await fs.readFile(pureSrc, 'utf8')).toBe('unchanged body\n');
        await expect(fs.stat(pureDst)).rejects.toThrow();

        const redoPure1 = await untilFound(
          () => within(win1.container).queryByRole('button', { name: 'Redo: pure-new.txt' }),
          'Redo button for pure-new.txt in Window 1',
        );
        await clickButton(redoPure1);
        await until(() => within(win2.container).queryByRole('button', { name: 'Undo: pure-new.txt' }) !== null, 'Window 2 sees Undo again after Redo of pure-new.txt');
        expect(await fs.readFile(pureDst, 'utf8')).toBe('unchanged body\n');
        await expect(fs.stat(pureSrc)).rejects.toThrow();

        const undoHandbook = await untilFound(
          () => within(win1.container).queryByRole('button', { name: 'Undo: guides/handbook.md' }),
          'Undo button for guides/handbook.md in Window 1',
        );
        await clickButton(undoHandbook);
        await until(() => within(win2.container).queryByRole('button', { name: 'Redo: guides/handbook.md' }) !== null, 'Window 2 sees Redo for guides/handbook.md');
        expect(await fs.readFile(draftSrc, 'utf8')).toBe('# Title\nOld paragraph\n');
        await expect(fs.stat(handbookDst)).rejects.toThrow();
        expect(await fs.readFile(siblingFile, 'utf8')).toBe('sibling v2\n');

        const redoHandbookWin2 = within(win2.container).getByRole('button', { name: 'Redo: guides/handbook.md' });
        await clickButton(redoHandbookWin2);
        await until(() => within(win1.container).queryByRole('button', { name: 'Undo: guides/handbook.md' }) !== null, 'Window 1 sees Undo after Window 2 Redo');
        expect(await fs.readFile(handbookDst, 'utf8')).toBe('# Title\nFinal paragraph\n');
        await expect(fs.stat(draftSrc)).rejects.toThrow();
      } finally {
        win2.unmount();
        win1.unmount();
      }

      await restartFlujo();
      const afterRestart = await mountChatWindow({ chatId, details: 'files' });
      try {
        await untilFound(() => within(afterRestart.container).queryByText('handbook.md'), 'handbook.md listed in Details -> Files after restart');
        expect(within(afterRestart.container).queryByText('draft.md')).toBeNull();
      } finally {
        afterRestart.unmount();
      }
    },
  ],
];

describe('everyday files and bringing them back (second round)', () => {
  it.each(ROWS)('%s', async (_title, run) => {
    await run();
  });
});
