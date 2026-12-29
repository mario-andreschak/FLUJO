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
import { createHash } from 'node:crypto';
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

const until = (reached: () => boolean | Promise<boolean>, waitingFor: string, timeoutMs?: number) =>
  waitUntil(reached, { waitingFor, timeoutMs });

async function untilFound<T>(find: () => T | null | undefined | false, waitingFor: string, timeoutMs?: number): Promise<T> {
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
  configure({ defaultHidden: true, asyncUtilTimeout: 60_000, getElementError: message => new Error((message ?? 'Element query failed').split('\n')[0]) });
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
      const largeSrc = path.join(dir, 'large-draft.txt');
      const largeDst = path.join(dir, 'guides', 'large-handbook.txt');
      const turn1CreatedSrc = path.join(dir, 'created-turn1.md');
      const turn2MovedDst = path.join(dir, 'guides', 'published-turn2.md');
      const siblingFile = path.join(dir, 'keep-me.txt');
      const largeBody = Array.from({ length: 9000 }, (_unused, i) => `Large line ${String(i + 1).padStart(5, '0')} padding text for over 256KB`).join('\n') + '\n';
      await fs.writeFile(pureSrc, 'unchanged body\n', 'utf8');
      await fs.writeFile(draftSrc, '# Title\nOld paragraph\n', 'utf8');
      await fs.writeFile(largeSrc, largeBody, 'utf8');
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
        { name: encodeTool('filesystem', 'edit_file'), args: { path: 'large-draft.txt', edits: [{ oldText: 'Large line 00001 padding text for over 256KB', newText: 'Large line 00001 edited before move' }] } },
        { name: encodeTool('filesystem', 'write_file'), args: { path: 'created-turn1.md', content: 'Turn 1 draft\n' } },
      ]);
      await goOn('rename and polish files', [
        { name: encodeTool('filesystem', 'move'), args: { source: 'draft.md', destination: 'guides/handbook.md' } },
        { name: encodeTool('filesystem', 'move'), args: { source: 'large-draft.txt', destination: 'guides/large-handbook.txt' } },
        { name: encodeTool('filesystem', 'write_file'), args: { path: 'keep-me.txt', content: 'sibling v2\n' } },
      ]);
      await goOn('rename and polish files', [
        { name: encodeTool('filesystem', 'edit_file'), args: { path: 'guides/handbook.md', edits: [{ oldText: 'Middle paragraph', newText: 'Final paragraph' }] } },
      ]);
      await goOn('rename and polish files', 'Renamed and polished.');

      await flujo.api().sendMessage(chatId, {
        clientId: 'me2',
        text: 'move and edit turn 1 file',
        when: 'now',
        setup: filesSetup(folder),
      });
      await goOn('move and edit turn 1 file', [
        { name: encodeTool('filesystem', 'move'), args: { source: 'created-turn1.md', destination: 'guides/published-turn2.md' } },
      ]);
      await goOn('move and edit turn 1 file', [
        { name: encodeTool('filesystem', 'edit_file'), args: { path: 'guides/published-turn2.md', edits: [{ oldText: 'Turn 1 draft', newText: 'Turn 2 published' }] } },
      ]);
      await goOn('move and edit turn 1 file', 'Published.');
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

      const largeSteps = await chatService.getStepsOfFile(chatId, largeDst);
      expect(largeSteps.length).toBe(2);
      expect(largeSteps.every(s => s.noLines === undefined)).toBe(true);
      expect(largeSteps.some(s => s.lines.some(l => l.kind === 'added' && l.text.includes('Large line 00001 edited before move')))).toBe(true);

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

        const undoPublished = await untilFound(
          () => within(win1.container).queryByRole('button', { name: 'Undo: guides/published-turn2.md' }),
          'Undo button for Turn 2 moved+edited file created in Turn 1',
        );
        await clickButton(undoPublished);
        await until(() => within(win1.container).queryByRole('button', { name: 'Redo: guides/published-turn2.md' }) !== null, 'Turn 2 moved+edited file shows Redo');
        expect(await fs.readFile(turn1CreatedSrc, 'utf8')).toBe('Turn 1 draft\n');
        await expect(fs.stat(turn2MovedDst)).rejects.toThrow();

        await clickButton(within(win1.container).getByRole('button', { name: 'Redo: guides/published-turn2.md' }));
        await until(() => within(win1.container).queryByRole('button', { name: 'Undo: guides/published-turn2.md' }) !== null, 'Turn 2 moved+edited file back to Undo');
        expect(await fs.readFile(turn2MovedDst, 'utf8')).toBe('Turn 2 published\n');
        await expect(fs.stat(turn1CreatedSrc)).rejects.toThrow();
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
  [
    'FileChanges details pane across page reload, two open windows, and follow-up edits: Redo survives reload and clears when redone or edited elsewhere, and 450-line FileLines unfolds',
    async () => {
      const setup = createSetupServices();
      const dir = await makeDir('file-changes-pane');
      const added = await setup.changeProjects('add', { path: dir });
      const folder = folderOf(projectOf(added.projects, dir)!);

      const longFile = path.join(dir, 'ledger.txt');
      const originalText = Array.from({ length: 455 }, (_unused, i) => `Old row ${i + 1}`).join('\n') + '\n';
      const updatedText = Array.from({ length: 455 }, (_unused, i) => `New row ${i + 1}`).join('\n') + '\n';
      await fs.writeFile(longFile, originalText, 'utf8');

      const chatId = nextId('pane-chat');
      flujo.ai.thinks = true;
      await flujo.api().sendMessage(chatId, {
        clientId: 'pc1',
        text: 'rewrite ledger rows',
        when: 'now',
        setup: filesSetup(folder),
      });
      await goOn('rewrite ledger rows', [
        { name: encodeTool('filesystem', 'write_file'), args: { path: 'ledger.txt', content: updatedText } },
      ]);
      await goOn('rewrite ledger rows', 'Rewrote ledger.');
      flujo.ai.thinks = false;
      await flujo.rest();

      let win1 = await mountChatWindow({ chatId, details: 'files', separateContainer: true });
      const win2 = await mountChatWindow({ chatId, details: 'files', separateContainer: true });
      try {
        const row1 = await untilFound(() => {
          const pane = queryDetailsOf(win1.container);
          return pane && within(pane).queryByText('ledger.txt');
        }, 'ledger.txt in win1 Details');
        await clickButton(row1);
        const row2 = await untilFound(() => {
          const pane = queryDetailsOf(win2.container);
          return pane && within(pane).queryByText('ledger.txt');
        }, 'ledger.txt in win2 Details');
        await clickButton(row2);

        const showMore1 = await untilFound(
          () => within(detailsOf(win1.container)).queryByRole('button', { name: /^Show more \(/ }),
          'first Show more lines button in FileChanges',
        );
        expect(within(detailsOf(win1.container)).queryByText('New row 450')).toBeNull();
        await clickButton(showMore1);
        const showMore2 = await untilFound(
          () => within(detailsOf(win1.container)).queryByRole('button', { name: /^Show more \(/ }),
          'second Show more lines button in FileChanges',
        );
        await clickButton(showMore2);
        await until(() => within(detailsOf(win1.container)).queryByText('New row 450') !== null, 'unfolded row 450 visible');
        const openLink = within(detailsOf(win1.container)).getByRole('link', { name: 'Open' });
        expect((await fetch(openLink.getAttribute('href')!)).status).toBe(200);

        const undoBtn1 = within(detailsOf(win1.container)).getByRole('button', { name: 'Undo' });
        await clickButton(undoBtn1);
        await until(async () => (await fs.readFile(longFile, 'utf8')) === originalText, 'ledger.txt reverted on disk');
        await until(() => within(detailsOf(win1.container)).queryByRole('button', { name: 'Redo' }) !== null, 'win1 FileChanges shows Redo');
        await until(() => within(detailsOf(win2.container)).queryByRole('button', { name: 'Redo' }) !== null, 'win2 FileChanges shows Redo');

        win1 = await win1.reload(chatId, 'files');
        const redoAfterReload = await untilFound(
          () => {
            const pane = queryDetailsOf(win1.container);
            return pane && within(pane).queryByRole('button', { name: 'Redo' });
          },
          'Redo button in FileChanges after page reload',
        );
        expect(within(detailsOf(win1.container)).getByText('This file is as it was before.')).toBeInTheDocument();
        await clickButton(redoAfterReload);
        await until(async () => (await fs.readFile(longFile, 'utf8')) === updatedText, 'ledger.txt redone after reload');

        const undoAgain1 = await untilFound(
          () => {
            const btn = within(detailsOf(win1.container)).queryByRole<HTMLButtonElement>('button', { name: 'Undo' });
            return btn && !btn.disabled ? btn : null;
          },
          'Undo in win1 after Redo',
        );
        await until(() => within(detailsOf(win2.container)).queryByRole('button', { name: 'Undo' }) !== null, 'win2 to follow the Redo of win1');
        await clickButton(undoAgain1);
        await until(() => within(detailsOf(win1.container)).queryByRole('button', { name: 'Redo' }) !== null, 'win1 back to Redo');

        const redoInWin2 = await untilFound(() => within(detailsOf(win2.container)).queryByRole('button', { name: 'Redo' }), 'Redo in win2');
        await clickButton(redoInWin2);
        const undoBeforeTurn2 = await untilFound(
          () => {
            const btn = within(detailsOf(win1.container)).queryByRole<HTMLButtonElement>('button', { name: 'Undo' });
            return btn && !btn.disabled ? btn : null;
          },
          'win1 switches back to Undo when win2 redoes file',
        );
        expect(within(detailsOf(win1.container)).queryByRole('button', { name: 'Redo' })).toBeNull();

        await clickButton(undoBeforeTurn2);
        await until(() => within(detailsOf(win1.container)).queryByRole('button', { name: 'Redo' }) !== null, 'win1 at Redo before Turn 2');

        const sideNoteFile = path.join(dir, 'side-note.txt');
        flujo.ai.thinks = true;
        await flujo.api().sendMessage(chatId, {
          clientId: 'pc2',
          text: 'turn two fresh ledger edit',
          when: 'now',
          setup: filesSetup(folder),
        });
        await goOn('turn two fresh ledger edit', [
          { name: encodeTool('filesystem', 'write_file'), args: { path: 'ledger.txt', content: 'Turn 2 fresh ledger\n' } },
          { name: encodeTool('filesystem', 'write_file'), args: { path: 'side-note.txt', content: 'Turn 2 side note\n' } },
        ]);
        await goOn('turn two fresh ledger edit', 'Turn 2 done.');
        flujo.ai.thinks = false;
        await flujo.rest();

        await until(() => within(detailsOf(win1.container)).queryByRole('button', { name: 'Undo' }) !== null, 'win1 FileChanges shows Undo after Turn 2 agent edit');
        expect(within(detailsOf(win1.container)).queryByRole('button', { name: 'Redo' })).toBeNull();
        const showTurn2More = await untilFound(
          () => within(detailsOf(win1.container)).queryAllByRole('button', { name: /^Show more \(/ })[0] ?? null,
          'Turn 2 Show more button in FileChanges',
        );
        await clickButton(showTurn2More);
        await until(() => within(detailsOf(win1.container)).queryByText('Turn 2 fresh ledger') !== null, 'Turn 2 diff shown in win1 FileChanges');

        const undoAllTurn2 = await untilFound(
          () => within(win1.container).queryByRole('button', { name: 'Undo all' }),
          'Turn 2 Undo all button in talk',
        );
        await clickButton(undoAllTurn2);
        await until(() => within(detailsOf(win1.container)).queryByRole('button', { name: 'Redo' }) !== null, 'win1 FileChanges shows Redo after Undo all');
        await expect(fs.stat(sideNoteFile)).rejects.toThrow();

        await clickButton(within(detailsOf(win1.container)).getByRole('button', { name: 'Redo' }));
        await until(() => {
          const btn = within(detailsOf(win1.container)).queryByRole<HTMLButtonElement>('button', { name: 'Undo' });
          return Boolean(btn && !btn.disabled);
        }, 'Redo in FileChanges settled back to Undo');
        expect(await fs.readFile(longFile, 'utf8')).toBe('Turn 2 fresh ledger\n');
        await expect(fs.stat(sideNoteFile)).rejects.toThrow();
        expect(within(win1.container).getByRole('button', { name: 'Redo: side-note.txt' })).toBeInTheDocument();
      } finally {
        win2.unmount();
        win1.unmount();
      }
    },
  ],
  [
    'creating a folder in one turn and writing inside it in the next: undoing all files marks the folder creation undone in FilesCard and avoids false isForgotten after cleanup',
    async () => {
      const setup = createSetupServices();
      const dir = await makeDir('folder-across-turns');
      const added = await setup.changeProjects('add', { path: dir });
      const folder = folderOf(projectOf(added.projects, dir)!);

      const chatId = nextId('folder-turns-chat');
      flujo.ai.thinks = true;
      await flujo.api().sendMessage(chatId, {
        clientId: 'ft1',
        text: 'turn 1 make folder only',
        when: 'now',
        setup: filesSetup(folder),
      });
      await goOn('turn 1 make folder only', [
        { name: encodeTool('filesystem', 'create_directory'), args: { path: 'staged-reports' } },
      ]);
      await goOn('turn 1 make folder only', 'Folder ready.');

      await flujo.api().sendMessage(chatId, {
        clientId: 'ft2',
        text: 'turn 2 write file inside folder',
        when: 'now',
        setup: filesSetup(folder),
      });
      await goOn('turn 2 write file inside folder', [
        { name: encodeTool('filesystem', 'write_file'), args: { path: 'staged-reports/q4.txt', content: 'Q4 revenue\n' } },
      ]);
      await goOn('turn 2 write file inside folder', 'Report written.');
      flujo.ai.thinks = false;
      await flujo.rest();

      const stagedDir = path.join(dir, 'staged-reports');
      const q4File = path.join(stagedDir, 'q4.txt');

      let win = await mountChatWindow({ chatId, details: 'files' });
      try {
        const undoFolderEarly = await untilFound(() => within(win.container).queryByRole('button', { name: 'Undo: staged-reports' }), 'Turn 1 FilesCard Undo for staged-reports');
        await untilFound(() => within(win.container).queryByRole('button', { name: 'Undo: staged-reports/q4.txt' }), 'Turn 2 FilesCard Undo for q4.txt');

        await clickButton(undoFolderEarly);
        await until(
          () => within(win.container).queryByText('staged-reports was changed since then, so it stays as it is.') !== null,
          'non-empty folder Undo reports stays instead of falsely marking undone',
        );
        expect(within(win.container).queryByRole('button', { name: 'Redo: staged-reports' })).toBeNull();
        expect((await fs.stat(stagedDir)).isDirectory()).toBe(true);

        const fileRow = await untilFound(() => {
          const pane = queryDetailsOf(win.container);
          return pane && within(pane).queryByText('q4.txt');
        }, 'q4.txt in Details');
        await clickButton(fileRow);
        const undoInPane = await untilFound(() => {
          const pane = queryDetailsOf(win.container);
          return pane && within(pane).queryByRole('button', { name: 'Undo' });
        }, 'Undo in FileChanges');
        await clickButton(undoInPane);

        await until(async () => fs.stat(stagedDir).then(() => false, () => true), 'staged-reports directory removed on undo');
        await expect(fs.stat(q4File)).rejects.toThrow();

        await until(() => within(win.container).queryByRole('button', { name: 'Redo: staged-reports/q4.txt' }) !== null, 'Turn 2 FilesCard shows Redo');
        await until(() => within(win.container).queryByRole('button', { name: 'Redo: staged-reports' }) !== null, 'Turn 1 FilesCard shows Redo for staged-reports');

        await clickButton(within(win.container).getByRole('button', { name: 'Redo: staged-reports/q4.txt' }));
        await until(() => within(win.container).queryByRole('button', { name: 'Undo: staged-reports/q4.txt' }) !== null, 'Turn 2 back to Undo after redoing q4.txt');
        await until(() => within(win.container).queryByRole('button', { name: 'Undo: staged-reports' }) !== null, 'Turn 1 folder also flips back to Undo when q4.txt is redone');
        expect(await fs.readFile(q4File, 'utf8')).toBe('Q4 revenue\n');

        const enabledUndoInPane = (label: string) => untilFound(() => {
          const btn = within(detailsOf(win.container)).queryByRole<HTMLButtonElement>('button', { name: 'Undo' });
          return btn && !btn.disabled ? btn : null;
        }, label);

        await clickButton(await enabledUndoInPane('Undo q4.txt again in FileChanges'));
        await until(() => within(win.container).queryByRole('button', { name: 'Redo: staged-reports' }) !== null, 'Turn 1 shows Redo again');

        await clickButton(within(win.container).getByRole('button', { name: 'Redo: staged-reports' }));
        await until(() => within(win.container).queryByRole('button', { name: 'Undo: staged-reports' }) !== null, 'Turn 1 back to Undo after redoing folder');
        await until(() => within(win.container).queryByRole('button', { name: 'Undo: staged-reports/q4.txt' }) !== null, 'Turn 2 back to Undo after redoing folder');
        await until(
          () => within(win.container).queryByText('staged-reports was changed since then, so it stays as it is.') === null,
          'Redo folder HTTP response settled',
        );
        expect(within(win.container).queryByText('FLUJO does not keep how staged-reports was before, so it stays as it is.')).toBeNull();

        await clickButton(await enabledUndoInPane('Undo q4.txt final time before cleanup'));
        await until(() => within(win.container).queryByRole('button', { name: 'Redo: staged-reports' }) !== null, 'Turn 1 undone before cleanup');

        await clickButton(within(detailsOf(win.container)).getByRole('button', { name: 'Back' }));
        const cleanupRes = await fetch('/api/snapshots/cleanup', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'delete-all', confirmation: 'DELETE SNAPSHOTS' }),
        });
        expect(cleanupRes.status).toBe(200);

        const { earlierFilesFolder } = flujo.part<typeof import('@/backend/services/earlierFiles/earlierFilesWorker')>(
          'backend/services/earlierFiles/earlierFilesWorker',
        );
        const snapDir = earlierFilesFolder();
        const savedDevice = win.device;
        win.unmount();
        await restartFlujo(async () => {
          await fs.rm(snapDir, { recursive: true, force: true });
        });
        win = await mountChatWindow({ chatId, details: 'files', device: savedDevice });
        await until(() => {
          const pane = queryDetailsOf(win.container);
          return pane !== null && within(pane).queryByText('No file was changed in this chat.') !== null;
        }, 'Details -> Files shows none, not forgotten');
        expect((await chatService.getChangedFiles(chatId)).isForgotten).toBe(false);
      } finally {
        win.unmount();
      }
    },
  ],

  [
    'slow or failing AI with Answer again and GoBackSheet on the page: mid-turn failure keeps FilesCard undoable, slow or failed retry still offers AnswerAgainFiles Undo/Redo, and GoBackSheet stops a slow run, refreshes on hand edits, and retries held files',
    async () => {
      const setup = createSetupServices();
      const dir = await makeDir('slow-fail-goback');
      const added = await setup.changeProjects('add', { path: dir });
      const folder = folderOf(projectOf(added.projects, dir)!);

      const invoiceFile = path.join(dir, 'invoice.txt');
      await fs.writeFile(invoiceFile, '100 EUR\n', 'utf8');

      const failChat = nextId('midturn-fail-chat');
      flujo.ai.thinks = true;
      await flujo.api().sendMessage(failChat, {
        clientId: 'mf1',
        text: 'update invoice then fail',
        when: 'now',
        setup: filesSetup(folder),
      });
      await goOn('update invoice then fail', [
        { name: encodeTool('filesystem', 'write_file'), args: { path: 'invoice.txt', content: '999 EUR wrong\n' } },
      ]);
      await goOn('update invoice then fail', { refusal: 'Provider overloaded' });
      flujo.ai.thinks = false;
      await flujo.rest();

      let win = await mountChatWindow({ chatId: failChat });
      try {
        const undoFailedTurn = await untilFound(
          () => within(win.container).queryByRole('button', { name: 'Undo: invoice.txt' }),
          'FilesCard Undo button on mid-turn failed run',
        );
        await clickButton(undoFailedTurn);
        await until(async () => (await fs.readFile(invoiceFile, 'utf8')) === '100 EUR\n', 'invoice.txt reverted from failed turn FilesCard');
      } finally {
        win.unmount();
      }

      const retryChat = nextId('answer-again-fail-chat');
      flujo.ai.thinks = true;
      await flujo.api().sendMessage(retryChat, {
        clientId: 'aa1',
        text: 'draft invoice v1',
        when: 'now',
        setup: filesSetup(folder),
      });
      await goOn('draft invoice v1', [
        { name: encodeTool('filesystem', 'write_file'), args: { path: 'invoice.txt', content: '250 EUR attempt 1\n' } },
      ]);
      await goOn('draft invoice v1', 'First invoice answer.');
      flujo.ai.thinks = false;
      await flujo.rest();

      win = await mountChatWindow({ chatId: retryChat });
      try {
        const ansEl = await activateMessage(win.container, 'First invoice answer.');
        flujo.ai.thinks = true;
        await clickButton(within(ansEl).getByRole('button', { name: 'Answer again' }));
        await until(() => flujo.ai.isThinkingAbout('draft invoice v1'), 'Attempt 2 thinking');

        await goOn('draft invoice v1', { refusal: 'Model temporarily unavailable' });
        flujo.ai.thinks = false;
        await flujo.rest();

        const v2Id = openedChatInUrl()!;
        await untilFound(
          () => within(win.container).queryByText('The files changed by the earlier answer are still changed.'),
          'AnswerAgainFiles card shown after Attempt 2 failed without assistant message',
        );
        const retriedUserMsg = win.store.getState().chats.get(v2Id)!.pages.flatMap(p => p.messages).find(m => m.answerAgainFiles?.length)!;
        const { answerAgainFiles: _omitted, ...withoutAgainFiles } = retriedUserMsg;
        const { executionEventBus } = flujo.part<typeof import('@/backend/execution/flow/engine/ExecutionEventBus')>(
          'backend/execution/flow/engine/ExecutionEventBus',
        );
        executionEventBus.emit(v2Id, {
          type: 'message',
          message: { ...withoutAgainFiles, disabled: true },
        });
        await until(
          () => win.store.getState().chats.get(v2Id)?.pages.flatMap(p => p.messages).find(m => m.id === retriedUserMsg.id)?.disabled === true,
          'live message update without answerAgainFiles processed by placeMessage',
        );
        const cardEl = within(win.container).getByText('The files changed by the earlier answer are still changed.').closest<HTMLElement>('[data-card]')
          ?? win.container;
        await clickButton(within(cardEl).getByRole('button', { name: 'Undo' }));
        await until(async () => (await fs.readFile(invoiceFile, 'utf8')) === '100 EUR\n', 'invoice.txt undone via AnswerAgainFiles');
        await until(
          () => within(win.container).queryByText('The files changed by the earlier answer were taken back.') !== null,
          'AnswerAgainFiles title updates to undone',
        );

        win = await win.reload(v2Id);
        const redoCardEl = await untilFound(
          () => within(win.container).queryByText('The files changed by the earlier answer were taken back.')?.closest<HTMLElement>('[data-card]') ?? null,
          'AnswerAgainFiles undone card after reload',
        );
        await clickButton(within(redoCardEl).getByRole('button', { name: 'Redo' }));
        await until(async () => (await fs.readFile(invoiceFile, 'utf8')) === '250 EUR attempt 1\n', 'invoice.txt redone via AnswerAgainFiles');
      } finally {
        win.unmount();
      }

      const heldDir = path.join(dir, 'held-gb');
      const heldFile = path.join(heldDir, 'locked.txt');
      const freeFile = path.join(dir, 'free-gb.txt');
      await fs.mkdir(heldDir, { recursive: true });
      await fs.writeFile(heldFile, 'before-gb\n', 'utf8');
      await fs.writeFile(freeFile, 'free-before\n', 'utf8');

      const gbChat = nextId('goback-ui-chat');
      flujo.ai.thinks = true;
      await flujo.api().sendMessage(gbChat, {
        clientId: 'gbu1',
        text: 'turn one gb changes',
        when: 'now',
        setup: filesSetup(folder),
      });
      await goOn('turn one gb changes', [
        { name: encodeTool('filesystem', 'write_file'), args: { path: 'held-gb/locked.txt', content: 'agent-locked\n' } },
        { name: encodeTool('filesystem', 'write_file'), args: { path: 'free-gb.txt', content: 'agent-free\n' } },
      ]);
      await goOn('turn one gb changes', 'Turn 1 complete.');

      await flujo.api().sendMessage(gbChat, {
        clientId: 'gbu2',
        text: 'turn two slow thinking',
        when: 'now',
        setup: filesSetup(folder),
      });
      await until(() => flujo.ai.isThinkingAbout('turn two slow thinking'), 'Turn 2 slow AI thinking');

      win = await mountChatWindow({ chatId: gbChat });
      try {
        const u1El = await activateMessage(win.container, 'turn one gb changes');
        await clickButton(within(u1El).getByRole('button', { name: 'Go back to here' }));
        const dialog = await untilFound(() => screen.queryByRole('dialog', { name: 'Go back to here' }), 'GoBackSheet dialog');
        await until(() => within(dialog).queryByText(/The agent is still working/i) !== null, 'GoBackSheet warns agent is working');

        await clickButton(within(dialog).getByRole('button', { name: 'Stop the agent' }));
        flujo.ai.thinks = false;
        flujo.ai.forgetOpen();
        await until(() => within(dialog).queryByRole('button', { name: 'Go back' }) !== null, 'GoBackSheet loads preview after Stop');

        const foldSummary = within(dialog).getByText('free-gb.txt').closest('summary') ?? within(dialog).getByText('free-gb.txt');
        await clickButton(foldSummary as HTMLElement);
        await until(() => within(dialog).queryByText('agent-free') !== null, 'FileLines diff loaded inside GoBackSheet');

        await fs.writeFile(freeFile, 'hand-edited-while-open\n', 'utf8');
        await clickButton(within(dialog).getByRole('button', { name: 'Go back' }));
        await until(
          () => within(dialog).queryByText(/changed since: stays, and the earlier one is put next to it/i) !== null,
          'GoBackSheet auto-refreshes preview showing hand-edited file fate',
        );

        if (process.platform !== 'win32') await fs.chmod(heldDir, 0o555);
        try {
          const goBackReady = await untilFound(
            () => {
              const btn = within(dialog).queryByRole<HTMLButtonElement>('button', { name: 'Go back' });
              return btn && !btn.disabled ? btn : null;
            },
            'Go back button enabled after preview refresh',
          );
          await clickButton(goBackReady);
          await until(() => screen.queryByRole('dialog', { name: 'Go back to here' }) === null, 'GoBackSheet closes after Go back');
          await flujo.rest();

          expect(await fs.readFile(freeFile, 'utf8')).toBe('hand-edited-while-open\n');
          const dirNames = await fs.readdir(dir);
          expect(dirNames.some(n => /^free-gb \(\d{4}-\d\d-\d\d \d\d\.\d\d\)\.txt$/.test(n))).toBe(true);
          expect(within(win.container).getByRole<HTMLTextAreaElement>('textbox', { name: 'Message' }).value).toBe('turn one gb changes');

          if (process.platform !== 'win32') {
            const tryAgainBtn = await untilFound(
              () => within(win.container).queryByRole('button', { name: 'Try again' }),
              'Try again button for held file after Go back',
            );
            await fs.chmod(heldDir, 0o755);
            await clickButton(tryAgainBtn);
            await until(async () => (await fs.readFile(heldFile, 'utf8')) === 'before-gb\n', 'held file restored after Try again');
          }

          win = await win.restartAndReload(gbChat);
          await until(
            () => within(win.container).getByRole<HTMLTextAreaElement>('textbox', { name: 'Message' }).value === 'turn one gb changes',
            'draft words still in message box after restart',
          );
        } finally {
          if (process.platform !== 'win32') await fs.chmod(heldDir, 0o755).catch(() => undefined);
        }
      } finally {
        win.unmount();
      }
    },
  ],
  [
    'SetupSheet FolderChooser, FolderBrowser, and BranchChooser on the page: invalid path recovery, hidden folders, branch switch, per-chat worktree copy, dirty-copy delete refusal, Undo + delete copy across reload and restart',
    async () => {
      const repoDir = await makeDir('git-ui-project');
      gitIn(repoDir, 'init', '-b', 'main');
      await fs.mkdir(path.join(repoDir, '.hidden-cache'), { recursive: true });
      await fs.writeFile(path.join(repoDir, 'index.ts'), 'export const main = 1;\n', 'utf8');
      gitIn(repoDir, 'add', '.');
      gitIn(repoDir, 'commit', '-m', 'Initial');
      gitIn(repoDir, 'branch', 'release');

      const chatId = nextId('setup-git-chat');
      await flujo.api().sendMessage(chatId, {
        clientId: 'sg0',
        text: 'hello git setup',
        when: 'now',
        setup: filesSetup(),
      });
      await flujo.rest();

      let win = await mountChatWindow({ chatId });
      try {
        await until(() => talkMessage(win.container, 'hello git setup') !== undefined, 'initial chat loaded');

        const folderBtn = await untilFound(() => within(win.container).queryByRole('button', { name: /^Folder:/i }), 'Folder button in MessageBox');
        await clickButton(folderBtn);
        const folderDialog = () => screen.getByRole('dialog', { name: 'Folder' });
        const chooseFolderBtn = await untilFound(() => within(folderDialog()).queryByRole('button', { name: 'Choose a folder' }), 'Choose a folder button');
        await clickButton(chooseFolderBtn);

        const pathField = await untilFound(
          () => within(folderDialog()).queryByRole<HTMLInputElement>('textbox', { name: 'Type a path and press Enter' }),
          'FolderBrowser path input',
        );
        await typeInField(pathField, path.join(tempRoot, 'does-not-exist-999'));
        await act(async () => { fireEvent.submit(pathField.closest('form')!); });
        await until(
          () => within(folderDialog()).queryByText(/This folder cannot be opened/i) !== null,
          'invalid folder warning in FolderBrowser',
        );

        await typeInField(pathField, repoDir);
        await act(async () => { fireEvent.submit(pathField.closest('form')!); });
        await until(() => within(folderDialog()).queryByText(/1 file: index\.ts/i) !== null, 'repoDir files shown in FolderBrowser');
        expect(within(folderDialog()).getByText('2 hidden folders')).toBeInTheDocument();

        await clickButton(within(folderDialog()).getByRole('button', { name: 'Select this folder' }));
        await until(() => win.store.getState().chats.get(chatId)?.setup?.folder?.path === repoDir, 'chat bound to repoDir');

        await clickButton(within(win.container).getByRole('button', { name: /^Folder:/i }));
        const branchSection = await untilFound(
          () => within(folderDialog()).queryByRole('region', { name: 'Branch' }),
          'BranchChooser section',
        );
        const newBranchInput = within(branchSection).getByRole<HTMLInputElement>('textbox', { name: 'New branch' });
        await typeInField(newBranchInput, 'agent copy');
        expect(newBranchInput.value).toBe('agent-copy');
        await clickButton(within(branchSection).getByRole('button', { name: 'Make a separate copy' }));

        await until(
          () => {
            const currentPath = win.store.getState().chats.get(chatId)?.setup?.folder?.path;
            return Boolean(currentPath && currentPath !== repoDir && currentPath.includes('.worktrees'));
          },
          'chat switched to new managed worktree copy',
        );
        const worktreePath = win.store.getState().chats.get(chatId)!.setup!.folder!.path;

        flujo.ai.thinks = true;
        const msgBox = within(win.container).getByRole<HTMLTextAreaElement>('textbox', { name: 'Message' });
        await typeInField(msgBox, 'write in worktree copy');
        await act(async () => { fireEvent.keyDown(msgBox, { key: 'Enter' }); });
        await goOn('write in worktree copy', [
          { name: encodeTool('filesystem', 'write_file'), args: { path: 'wt-only.ts', content: 'export const wt = true;\n' } },
        ]);
        await goOn('write in worktree copy', 'Wrote in worktree.');
        flujo.ai.thinks = false;
        await flujo.rest();

        expect(await fs.readFile(path.join(worktreePath, 'wt-only.ts'), 'utf8')).toBe('export const wt = true;\n');
        await expect(fs.stat(path.join(repoDir, 'wt-only.ts'))).rejects.toThrow();

        await clickButton(within(win.container).getByRole('button', { name: /^Folder:/i }));
        const deleteCopyBtn = await untilFound(
          () => within(folderDialog()).queryByRole('button', { name: 'Delete this copy, keep its branch' }),
          'Delete copy button in BranchChooser',
        );
        await clickButton(deleteCopyBtn);
        await until(() => within(folderDialog()).queryByText(/The copy could not be deleted\./) !== null, 'dirty worktree refusal shown');
        expect(await fs.readFile(path.join(worktreePath, 'wt-only.ts'), 'utf8')).toBe('export const wt = true;\n');

        win = await win.reload(chatId);
        const undoWtFile = await untilFound(
          () => within(win.container).queryByRole('button', { name: 'Undo: wt-only.ts' }),
          'Undo wt-only.ts after reload',
        );
        await clickButton(undoWtFile);
        await until(async () => fs.stat(path.join(worktreePath, 'wt-only.ts')).then(() => false, () => true), 'wt-only.ts removed');

        await clickButton(within(win.container).getByRole('button', { name: /^Folder:/i }));
        const deleteCleanBtn = await untilFound(
          () => within(folderDialog()).queryByRole('button', { name: 'Delete this copy, keep its branch' }),
          'Delete copy button after undo',
        );
        await clickButton(deleteCleanBtn);
        await until(() => win.store.getState().chats.get(chatId)?.setup?.folder?.path === repoDir, 'chat falls back to main repoDir');

        win = await win.restartAndReload(chatId);
        await until(() => win.store.getState().chats.get(chatId)?.setup?.folder?.path === repoDir, 'main repoDir binding persists across restart');
      } finally {
        win.unmount();
      }
    },
  ],
  [
    'scale, background programs, WhatStepDid, and year-old FLUJO 3.51 history on the page: 1,050 changed files in one turn, live goesOn program, unfolding WhatStepDid in talk, and adopting year-old git snapshots',
    async () => {
      const setup = createSetupServices();
      const dir = await makeDir('scale-and-age');
      const added = await setup.changeProjects('add', { path: dir });
      const folder = folderOf(projectOf(added.projects, dir)!);

      await fs.writeFile(path.join(dir, 'readme.txt'), 'line alpha\nline beta\n', 'utf8');

      const scaleChat = nextId('scale-chat');
      const flagFile = path.join(tempRoot, `${scaleChat}-stop.flag`);
      const flagPosix = flagFile.replaceAll('\\', '/');
      flujo.ai.thinks = true;
      await flujo.api().sendMessage(scaleChat, {
        clientId: 'sc1',
        text: 'generate 1050 files and start watcher',
        when: 'now',
        setup: filesSetup(folder),
      });
      await goOn('generate 1050 files and start watcher', [
        { name: encodeTool('filesystem', 'read_file'), args: { path: 'readme.txt' } },
        { name: encodeTool('filesystem', 'edit_file'), args: { path: 'readme.txt', edits: [{ oldText: 'line beta', newText: 'line gamma' }] } },
        {
          name: encodeTool('bash', 'run'),
          args: {
            shell: 'bash',
            command: 'node -e "const fs=require(\'fs\');fs.mkdirSync(\'bulk\',{recursive:true});for(let i=0;i<1050;i++)fs.writeFileSync(\'bulk/item-\'+String(i).padStart(4,\'0\')+\'.txt\',\'v\'+i);"',
          },
        },
      ]);
      await goOn('generate 1050 files and start watcher', [
        {
          name: encodeTool('bash', 'start'),
          args: {
            shell: 'bash',
            detached: true,
            command: `printf "live\\n" > bg-live.txt; while [ ! -f "${flagPosix}" ]; do sleep 0.05; done; printf "late\\n" > bg-late.txt`,
          },
        },
      ]);
      await goOn('generate 1050 files and start watcher', 'Generated 1,050 files and started background job.');
      flujo.ai.thinks = false;
      await flujo.rest();

      let win = await mountChatWindow({ chatId: scaleChat });
      try {
        const moreBtn = await untilFound(
          () => within(win.container).queryByRole('button', { name: /^Show 1,\d{3} more files$/i }),
          'Show 1,040+ more files button on FilesCard',
        );
        await clickButton(moreBtn);

        await until(
          () => {
            const pane = queryDetailsOf(win.container);
            return pane !== null && within(pane).queryByText('A program is still running and may change more files.') !== null;
          },
          'goesOn notice in Details -> Files while background bash session runs',
        );
        await fs.writeFile(flagFile, 'stop\n', 'utf8');
        await until(async () => !(await chatService.getChangedFiles(scaleChat)).goesOn, 'background bash session finishes');
        await fs.rm(flagFile, { force: true });

        const stepsFoldBtn = await untilFound(
          () => within(win.container).queryByRole('button', { name: /\d+ actions\b/i }),
          'folded actions button in talk',
        );
        await clickButton(stepsFoldBtn);
        const editStepBtn = await untilFound(
          () => [...win.container.querySelectorAll<HTMLButtonElement>('[data-talk] button[aria-expanded="false"]')].find(b => /Changed.*readme\.txt/i.test(b.textContent ?? '')),
          'collapsed step button for readme.txt in talk',
        );
        await clickButton(editStepBtn);
        await until(() => within(win.container).queryByText('line gamma') !== null, 'WhatStepDid renders diff line for edit_file');

        await clickButton(within(detailsOf(win.container)).getByRole('tab', { name: 'Steps' }));
        await until(() => within(detailsOf(win.container)).queryByText('All of the work') !== null, 'Details -> Steps tab renders WorkTree');

        await until(() => within(win.container).queryByRole('button', { name: /1,053 files changed$/ }) !== null, 'both files of the background program in the talk');
        const undoAllBtn = within(win.container).getByRole('button', { name: 'Undo all' });
        await clickButton(undoAllBtn);
        await until(() => within(win.container).queryByRole('button', { name: 'Redo all' }) !== null, 'Redo all shown after undoing 1,050+ files');
        const undoAnywayBtn = await untilFound(() => within(win.container).queryByRole('button', { name: 'Undo anyway' }), 'the way back for the file of the background program');
        expect(within(win.container).getByText('You may have changed bg-late.txt yourself, so it stays as it is.')).toBeTruthy();
        expect(await fs.readFile(path.join(dir, 'bg-late.txt'), 'utf8')).toBe('late\n');
        await clickButton(undoAnywayBtn);
        await until(() => within(win.container).queryByRole('button', { name: 'Undo anyway' }) === null, 'the file of the background program taken back too');
        expect((await fs.readdir(dir)).filter(name => name !== '.git')).toEqual(['readme.txt']);
        expect(await fs.readFile(path.join(dir, 'readme.txt'), 'utf8')).toBe('line alpha\nline beta\n');
        await expect(fs.stat(path.join(dir, 'bulk', 'item-0500.txt'))).rejects.toThrow();
      } finally {
        await fs.writeFile(flagFile, 'stop\n', 'utf8').catch(() => undefined);
        win.unmount();
      }

      const oldDir = await makeDir('year-old-351');
      await setup.changeProjects('add', { path: oldDir });
      const oldFolder = folderOf(projectOf((await setup.projects()), oldDir)!);
      const oldPriceFile = path.join(oldDir, 'Preise-2025.txt');
      await fs.writeFile(oldPriceFile, 'Brot 3,40 EUR\n', 'utf8');

      const { earlierFilesFolder } = flujo.part<typeof import('@/backend/services/earlierFiles/earlierFilesWorker')>(
        'backend/services/earlierFiles/earlierFilesWorker',
      );
      const oldRepo = path.join(earlierFilesFolder(), createHash('sha1').update(path.resolve(oldDir)).digest('hex').slice(0, 16), 'git');
      await fs.mkdir(oldRepo, { recursive: true });
      const snapTree = () => {
        gitIn(oldDir, `--git-dir=${oldRepo}`, `--work-tree=${oldDir}`, 'init');
        gitIn(oldDir, `--git-dir=${oldRepo}`, `--work-tree=${oldDir}`, 'add', '-A', '.');
        return gitIn(oldDir, `--git-dir=${oldRepo}`, `--work-tree=${oldDir}`, 'write-tree');
      };
      const startSnap = snapTree();
      await fs.writeFile(oldPriceFile, 'Brot 4,10 EUR\n', 'utf8');
      const endSnap = snapTree();

      const oldChat = nextId('year-old-chat');
      await flujo.api().sendMessage(oldChat, {
        clientId: 'yo1',
        text: 'update bakery prices a year ago',
        when: 'now',
        setup: filesSetup(oldFolder),
      });
      await flujo.rest();

      const yearAgo = Date.now() - 366 * 86_400_000;
      await fs.utimes(oldRepo, yearAgo / 1000, yearAgo / 1000);
      await fs.utimes(oldPriceFile, yearAgo / 1000, yearAgo / 1000);
      const { executionEventBus } = flujo.part<typeof import('@/backend/execution/flow/engine/ExecutionEventBus')>(
        'backend/execution/flow/engine/ExecutionEventBus',
      );
      const { flushConversationLog } = flujo.part<typeof import('@/backend/execution/flow/conversationLog')>(
        'backend/execution/flow/conversationLog',
      );
      executionEventBus.emit(oldChat, {
        type: 'node:changed-files',
        node: { nodeId: 'work', nodeType: 'process', nodeName: 'Work' },
        root: oldDir,
        startSnapshot: startSnap,
        endSnapshot: endSnap,
        changedFiles: [{ path: 'Preise-2025.txt', status: 'M' }],
      });
      await flushConversationLog(oldChat);

      await restartFlujo();
      win = await mountChatWindow({ chatId: oldChat, details: 'files' });
      try {
        const oldRow = await untilFound(() => {
          const pane = queryDetailsOf(win.container);
          return pane && within(pane).queryByText('Preise-2025.txt');
        }, 'year-old 3.51 file in Details -> Files');
        await clickButton(oldRow);
        await until(() => within(detailsOf(win.container)).queryByText('Brot 3,40 EUR') !== null, 'year-old diff line rendered in FileChanges');
        await clickButton(within(detailsOf(win.container)).getByRole('button', { name: 'Undo' }));
        await until(async () => (await fs.readFile(oldPriceFile, 'utf8')) === 'Brot 3,40 EUR\n', 'year-old file restored byte-for-byte');
      } finally {
        win.unmount();
      }
    },
  ],
  [
    'Round 1 left-outs on their real pages: MachineChangesList & MachineChangeSheet for linked-machine file edits, FileStatesSettings (open-folder, apart Undo/Redo across reload, legacy retention limits, cleanup), ChangeHistoryDialog (/api/history), and /api/git',
    async () => {
      const setup = createSetupServices();
      const dir = await makeDir('machine-and-settings');
      await setup.changeProjects('add', { path: dir });

      const STUDIO = 'm_abcdefghijklmnopqrstuvwxyz';
      const { mutateLinks } = flujo.part<typeof import('@/backend/services/fleet/linkStore')>('backend/services/fleet/linkStore');
      await mutateLinks(links => ({
        links: [
          ...links.filter(l => l.machineId !== STUDIO),
          {
            machineId: STUDIO,
            localName: 'Studio PC',
            card: { machineId: STUDIO, name: 'Studio PC', publicKey: 'pk-studio' } as FleetLinkRecord['card'],
            scopesGranted: [],
            scopesHeld: [],
            pairedAt: new Date().toISOString(),
          },
        ],
        result: undefined,
      }));

      const handFile = path.join(dir, 'contract.txt');
      const heldSubDir = path.join(dir, 'held-machine');
      const heldMachineFile = path.join(heldSubDir, 'schedule.txt');
      await fs.mkdir(heldSubDir, { recursive: true });
      await fs.writeFile(handFile, 'Clause 1: Original\n', 'utf8');
      await fs.writeFile(heldMachineFile, '9:00 Start\n', 'utf8');

      const runAsStudio = async (tool: string, args: Record<string, unknown>) => {
        const { actingAsPerson, runForLinkedMachine } = flujo.part<typeof import('@/backend/services/fleet/fleetCaller')>(
          'backend/services/fleet/fleetCaller',
        );
        return runForLinkedMachine(actingAsPerson(STUDIO), () =>
          flujo.withApps(apps => apps.callTool('filesystem', tool, args)),
        );
      };

      expect((await runAsStudio('write_file', { path: handFile, content: 'Clause 1: Studio draft\n' })).success).toBe(true);
      expect((await runAsStudio('write_file', { path: heldMachineFile, content: '10:00 Delayed\n' })).success).toBe(true);

      const notices: string[] = [];
      const MachineChangesList = (require('@/frontend/components/MachineChanges/MachineChangesList') as typeof import('@/frontend/components/MachineChanges/MachineChangesList')).default;
      const MachineChangeMark = (require('@/frontend/components/MachineChanges/MachineChangeMark') as typeof import('@/frontend/components/MachineChanges/MachineChangeMark')).default;
      const { checkMachineChangesAgain } = require('@/frontend/components/MachineChanges/machineChanges') as typeof import('@/frontend/components/MachineChanges/machineChanges');

      const mcView = await mountWithProviders(() =>
        h(React.Fragment, null, h(MachineChangeMark, { kind: 'files', itemId: dir }), h(MachineChangesList, { onNotice: text => notices.push(text) })),
      );
      try {
        checkMachineChangesAgain();
        const itemRow = await untilFound(
          () => within(mcView.container).queryByText(`Files in "${path.basename(dir)}"`),
          'Files in dir item in MachineChangesList',
        );
        expect(within(mcView.container).getAllByText(/Changed by Studio PC/i).length).toBeGreaterThanOrEqual(1);
        await clickButton(itemRow);

        const sheet = await untilFound(() => screen.queryByRole('dialog'), 'MachineChangeSheet dialog');
        await until(() => within(sheet).queryByText('contract.txt') !== null, 'contract.txt diff in MachineChangeSheet');
        expect(within(sheet).getByText(/Clause 1: Studio draft/)).toBeInTheDocument();

        const extraStudioFile = path.join(dir, 'extra-studio.txt');
        expect((await runAsStudio('write_file', { path: extraStudioFile, content: 'added meanwhile\n' })).success).toBe(true);
        const undoSheetBtn = await untilFound(() => within(sheet).queryByRole('button', { name: 'Undo' }), 'Undo button in MachineChangeSheet');
        await until(() => !(undoSheetBtn as HTMLButtonElement).disabled, 'Undo button enabled');
        await clickButton(undoSheetBtn);

        await until(
          () => within(sheet).queryByText(/This changed again while you were looking/i) !== null,
          'MachineChangeSheet shows changedAgain alert and reloads diff',
        );
        await until(() => within(sheet).queryByText('extra-studio.txt') !== null, 'extra-studio.txt shown in refreshed MachineChangeSheet');

        await fs.writeFile(handFile, 'Clause 1: My own final wording\n', 'utf8');
        if (process.platform !== 'win32') await fs.chmod(heldSubDir, 0o555);
        try {
          const undoRefreshed = await untilFound(() => within(sheet).queryByRole('button', { name: 'Undo' }), 'Undo after refresh');
          await until(() => !(undoRefreshed as HTMLButtonElement).disabled, 'Undo enabled after refresh');
          await clickButton(undoRefreshed);

          if (process.platform !== 'win32') {
            const tryAgainMc = await untilFound(() => within(sheet).queryByRole('button', { name: 'Try again' }), 'Try again for held file in MachineChangeSheet');
            await fs.chmod(heldSubDir, 0o755);
            await clickButton(tryAgainMc);
          }

          await until(() => screen.queryByRole('dialog') === null, 'MachineChangeSheet closes once all files settled');
          expect(await fs.readFile(handFile, 'utf8')).toBe('Clause 1: My own final wording\n');
          expect((await fs.readdir(dir)).some(n => /^contract \(\d{4}-\d\d-\d\d \d\d\.\d\d\)\.txt$/.test(n))).toBe(true);
          expect(await fs.readFile(heldMachineFile, 'utf8')).toBe('9:00 Start\n');
          await expect(fs.stat(extraStudioFile)).rejects.toThrow();
          expect(notices.some(n => n.includes('back to how it was'))).toBe(true);
        } finally {
          if (process.platform !== 'win32') await fs.chmod(heldSubDir, 0o755).catch(() => undefined);
        }

        const keptStudioFile = path.join(dir, 'kept-studio.txt');
        expect((await runAsStudio('write_file', { path: keptStudioFile, content: 'keep me\n' })).success).toBe(true);
        checkMachineChangesAgain();
        const itemRow2 = await untilFound(
          () => within(mcView.container).queryByText(`Files in "${path.basename(dir)}"`),
          'second Studio PC change in MachineChangesList',
        );
        await clickButton(itemRow2);
        const sheet2 = await untilFound(() => screen.queryByRole('dialog'), 'MachineChangeSheet for Keep it');
        await until(() => within(sheet2).queryByText('kept-studio.txt') !== null, 'kept-studio.txt loaded');
        await clickButton(within(sheet2).getByRole('button', { name: 'Keep it' }));
        await until(() => screen.queryByRole('dialog') === null, 'MachineChangeSheet closed after Keep it');
        expect(await fs.readFile(keptStudioFile, 'utf8')).toBe('keep me\n');
      } finally {
        mcView.unmount();
      }

      const { saveItem } = flujo.part<typeof import('@/utils/storage/backend')>('utils/storage/backend');
      await saveItem(StorageKey.SNAPSHOT_RETENTION_POLICY, {
        enabled: true,
        automaticCleanup: true,
        maxBytes: 2 * 1024 ** 3,
        maxAgeMs: 30 * 86_400_000,
      });

      const apartTarget = path.join(dir, 'apart-ui.txt');
      await fs.writeFile(apartTarget, 'before apart\n', 'utf8');
      expect((await flujo.withApps(apps => apps.callTool('filesystem', 'write_file', { path: apartTarget, content: 'after apart\n' }))).success).toBe(true);

      const { earlierFilesFolder } = flujo.part<typeof import('@/backend/services/earlierFiles/earlierFilesWorker')>(
        'backend/services/earlierFiles/earlierFilesWorker',
      );
      const FileStatesSettings = (require('@/frontend/components/Settings/FileStatesSettings') as typeof import('@/frontend/components/Settings/FileStatesSettings')).default;
      let settingsView = await mountWithProviders(() => h(FileStatesSettings));
      try {
        const letDecideBtn = await untilFound(
          () => within(settingsView.container).queryByRole('button', { name: 'Let FLUJO decide' }),
          'Let FLUJO decide button',
        );
        await clickButton(letDecideBtn);
        await until(() => within(settingsView.container).queryByRole('button', { name: 'Let FLUJO decide' }) === null, 'legacy limit cleared');

        const openFolderBtn = await untilFound(
          () => within(settingsView.container).queryByRole('button', { name: 'Open the folder' }),
          'Open the folder button in FileStatesSettings',
        );
        await clickButton(openFolderBtn);
        await until(
          () =>
            within(settingsView.container).queryByText('The folder is open on the computer FLUJO runs on.') !== null
            || within(settingsView.container).queryByText(/The folder did not open\./) !== null,
          'open-folder outcome shown',
        );
        expect(existsSync(earlierFilesFolder())).toBe(true);
        expect(settingsView.container.textContent ?? '').not.toContain(earlierFilesFolder());

        const undoApartBtn = await untilFound(
          () => within(settingsView.container).queryByRole('button', { name: `Undo: ${apartTarget}` }),
          'Undo apart file button',
        );
        await clickButton(undoApartBtn);
        await until(async () => (await fs.readFile(apartTarget, 'utf8')) === 'before apart\n', 'apart file undone');
        await until(() => within(settingsView.container).queryByRole('button', { name: `Redo: ${apartTarget}` }) !== null, 'Redo button in ChangedApart');

        settingsView.unmount();
        settingsView = await mountWithProviders(() => h(FileStatesSettings));
        const redoApartAfterReload = await untilFound(
          () => within(settingsView.container).queryByRole('button', { name: `Redo: ${apartTarget}` }),
          'Redo button in ChangedApart after reload',
        );
        await clickButton(redoApartAfterReload);
        await until(async () => (await fs.readFile(apartTarget, 'utf8')) === 'after apart\n', 'apart file redone after reload');

        const deleteAllBtn = await untilFound(
          () => within(settingsView.container).queryByRole('button', { name: 'Delete all' }),
          'Delete all button',
        );
        await clickButton(deleteAllBtn);
        const confirmDialog = await untilFound(() => screen.queryByRole('dialog', { name: 'Delete all earlier states?' }), 'Delete snapshots Question dialog');
        await clickButton(within(confirmDialog).getByRole('button', { name: 'Delete all' }));
        await until(() => within(settingsView.container).queryByText('Nothing is kept right now.') !== null, 'count drops to 0 after Delete all');
      } finally {
        settingsView.unmount();
      }

      const originBare = await makeDir('app-origin-bare');
      gitIn(originBare, 'init', '--bare', '-b', 'main');
      const publisher = await makeDir('app-publisher');
      gitIn(publisher, 'init', '-b', 'main');
      await fs.writeFile(path.join(publisher, 'tool.js'), 'module.exports = "v1";\n', 'utf8');
      gitIn(publisher, 'add', '.');
      gitIn(publisher, 'commit', '-m', 'v1');
      gitIn(publisher, 'remote', 'add', 'origin', originBare);
      gitIn(publisher, 'push', 'origin', 'main');

      const clonedApp = path.join(flujo.inDb('..', 'mcp-servers'), 'sample-git-app');
      await fs.mkdir(path.dirname(clonedApp), { recursive: true });
      gitIn(tempRoot, 'clone', '-c', 'core.autocrlf=false', originBare, clonedApp);

      await fs.writeFile(path.join(publisher, 'tool.js'), 'module.exports = "v2";\n', 'utf8');
      gitIn(publisher, 'add', '.');
      gitIn(publisher, 'commit', '-m', 'v2');
      gitIn(publisher, 'push', 'origin', 'main');

      await fs.writeFile(path.join(clonedApp, 'tool.js'), 'module.exports = "my-local-edit";\n', 'utf8');

      const checkRes = await fetch('/api/git', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'checkUpdates', savePath: clonedApp }),
      });
      expect(checkRes.status).toBe(200);
      const checkJson = await checkRes.json() as { updateAvailable: boolean; hasLocalChanges: boolean };
      expect(checkJson.updateAvailable).toBe(true);
      expect(checkJson.hasLocalChanges).toBe(true);

      const pullRes = await fetch('/api/git', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'pullUpdates', savePath: clonedApp }),
      });
      expect(pullRes.status).toBe(200);
      const pullJson = await pullRes.json() as { updated: boolean; keptAs?: string };
      expect(pullJson.updated).toBe(true);
      expect(pullJson.keptAs).toBeTruthy();
      expect(await fs.readFile(path.join(clonedApp, 'tool.js'), 'utf8')).toBe('module.exports = "v2";\n');

      const { getDataDir } = flujo.part<typeof import('@/utils/paths')>('utils/paths');
      const { mutateAccounts, resetAccountsStoreCache } = flujo.part<typeof import('@/backend/services/accounts/store')>(
        'backend/services/accounts/store',
      );
      const { createAccountSession } = flujo.part<typeof import('@/backend/services/accounts/sessions')>(
        'backend/services/accounts/sessions',
      );
      const { ACCOUNT_SESSION_COOKIE_HTTP } = flujo.part<typeof import('@/shared/types/accounts')>('shared/types/accounts');
      const accounts = await mutateAccounts(() =>
        accountsFixture({
          workspaces: {
            'default-workspace': { ownerType: 'team', ownerId: ids.sales, assignedAt: NOW - 100 },
          },
        }),
      );
      const benUser = accounts.users.find(u => u.id === ids.ben)!;
      const { token: benToken } = await createAccountSession(benUser);
      const benCookie = `${ACCOUNT_SESSION_COOKIE_HTTP}=${benToken}`;

      const rawFetch = globalThis.fetch;
      globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
        const headers = new Headers(init?.headers);
        if (!headers.has('cookie')) headers.set('cookie', benCookie);
        if (!headers.has('x-flujo-owner-action')) headers.set('x-flujo-owner-action', '1');
        return rawFetch(input, { ...init, headers });
      }) as typeof fetch;

      try {
        const histFlow = newAgent('History Agent V1', {
          name: 'StepOne',
          model: { id: 'played', name: 'played' },
          instructions: 'PROMPT_VERSION_ONE',
          apps: [],
        });
        expect((await flowService.addFlow(histFlow)).success).toBe(true);
        const updatedFlow = { ...histFlow, name: 'History Agent V2' };
        expect((await flowService.saveChanges(histFlow, updatedFlow, { keepsVersion: true })).name).toBe('History Agent V2');

        let restoredPayload: unknown;
        const ChangeHistoryDialog = (require('@/frontend/components/shared/sharedEditing/ChangeHistoryDialog') as typeof import('@/frontend/components/shared/sharedEditing/ChangeHistoryDialog')).default;
        const histView = await mountWithProviders(() =>
          h(ChangeHistoryDialog, {
            open: true,
            kind: 'flow',
            itemId: histFlow.id,
            onClose: () => undefined,
            onRestored: item => { restoredPayload = item; },
          }),
        );
        try {
          const histDialog = await untilFound(() => screen.queryByRole('dialog', { name: 'Who changed this agent' }), 'ChangeHistoryDialog');
          const viewBtns = await untilFound(
            () => {
              const btns = within(histDialog).queryAllByRole('button', { name: 'View' });
              return btns.length >= 2 ? btns : null;
            },
            'two View buttons in ChangeHistoryDialog',
          );
          await clickButton(viewBtns[1]);
          await until(() => within(histDialog).queryByText(/History Agent V1/) !== null, 'viewed V1 snapshot JSON');

          await clickButton(within(histDialog).getByRole('button', { name: 'Restore this version' }));
          await until(() => within(histDialog).queryByText(/is the newest version again/i) !== null, 'restored status banner');
          expect((restoredPayload as { name?: string })?.name).toBe('History Agent V1');
        } finally {
          histView.unmount();
        }
      } finally {
        globalThis.fetch = rawFetch;
        await fs.rm(path.join(getDataDir(), 'accounts'), { recursive: true, force: true });
        await fs.rm(path.join(getDataDir(), 'workspaces', '.sign-in.json'), { force: true });
        resetAccountsStoreCache();
      }
    },
  ],
];

describe('everyday files and bringing them back (second round)', () => {
  it.each(ROWS)('%s', async (_title, run) => {
    await run();
  });
});
