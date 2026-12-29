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

        flujo.ai.thinks = true;
        await flujo.api().sendMessage(chatId, {
          clientId: 'pc2',
          text: 'turn two fresh ledger edit',
          when: 'now',
          setup: filesSetup(folder),
        });
        await goOn('turn two fresh ledger edit', [
          { name: encodeTool('filesystem', 'write_file'), args: { path: 'ledger.txt', content: 'Turn 2 fresh ledger\n' } },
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
        await untilFound(() => within(win.container).queryByRole('button', { name: 'Undo: staged-reports' }), 'Turn 1 FilesCard Undo for staged-reports');
        await untilFound(() => within(win.container).queryByRole('button', { name: 'Undo: staged-reports/q4.txt' }), 'Turn 2 FilesCard Undo for q4.txt');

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

        await untilFound(
          () => within(win.container).queryByText('The files changed by the earlier answer are still changed.'),
          'AnswerAgainFiles card shown after Attempt 2 failed without assistant message',
        );
        const cardEl = within(win.container).getByText('The files changed by the earlier answer are still changed.').closest<HTMLElement>('[data-card]')
          ?? win.container;
        await clickButton(within(cardEl).getByRole('button', { name: 'Undo' }));
        await until(async () => (await fs.readFile(invoiceFile, 'utf8')) === '100 EUR\n', 'invoice.txt undone via AnswerAgainFiles');
        await until(
          () => within(win.container).queryByText('The files changed by the earlier answer were taken back.') !== null,
          'AnswerAgainFiles title updates to undone',
        );

        const v2Id = openedChatInUrl()!;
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


];

describe('everyday files and bringing them back (second round)', () => {
  it.each(ROWS)('%s', async (_title, run) => {
    await run();
  });
});
