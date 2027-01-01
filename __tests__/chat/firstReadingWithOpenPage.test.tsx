/**
 * @jest-environment ./jest.environment.jsdom.cjs
 * @jest-environment-options {"customExportConditions": ["node", "node-addons"]}
 */
import '../../jest.setup.jsdom';
import React from 'react';
import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { act, cleanup, render, screen } from '@testing-library/react';
import type { SharedState } from '@/backend/execution/flow/types';
import { StandInDevice } from '../frontend/chat/standInServer';
import { letTheBrowserMeasure } from '../helpers/browserParts';
import { RealChatServer } from '../helpers/realChatServer';
import { stubMatchMedia } from '../helpers/scrollStub';
import { waitUntil } from '../helpers/waitFor';

jest.setTimeout(180_000);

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
jest.mock('next/navigation', () => jest.requireActual('../frontend/components/chatList/navigation'));
jest.mock('react-markdown', () => ({ __esModule: true, default: ({ children }: { children: string }) => children }));
jest.mock('remark-gfm', () => ({ __esModule: true, default: () => undefined }));

let flujo: RealChatServer;
let restoreMedia: (() => void) | undefined;

async function writeUnindexedChat(id: string, at: number, more: Partial<SharedState> = {}) {
  const folder = flujo.inDb('conversations');
  await fs.mkdir(folder, { recursive: true });
  const file = path.join(folder, `${id}.json`);
  const state = {
    conversationId: id,
    title: `Chat ${id}`,
    flowId: 'agent',
    status: 'completed',
    source: 'chat',
    createdAt: at,
    updatedAt: at,
    lastUserMessageAt: at,
    messages: [{ id: `${id}-m`, role: 'user', content: `Hello ${id}`, timestamp: at }],
    ...more,
  };
  await fs.writeFile(file, JSON.stringify(state));
  await fs.utimes(file, at / 1000, at / 1000);
}

async function removeSummaries() {
  await fs.rm(flujo.inDb('conversation-summaries'), { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  await fs.rm(flujo.inDb('last_choices.json'), { force: true });
}

function forgetBuiltList() {
  const memory = globalThis as Record<string, unknown>;
  (memory.__flujoConversationIndexes as Map<string, unknown> | undefined)?.clear();
  (memory.__flujoConversationMarks as Map<string, unknown> | undefined)?.clear();
  (memory.__flujoMatterNews as Map<string, unknown> | undefined)?.clear();
  (memory.__flujoFirstLookAtChoices as Map<string, unknown> | undefined)?.clear();
}

async function clearBuiltList() {
  await flujo.part<typeof import('@/backend/execution/flow/conversationIndex')>('backend/execution/flow/conversationIndex').listConversationSummaries();
  await flujo.part<typeof import('@/utils/storage/folderIndex')>('utils/storage/folderIndex').saveIndexesNow();
  await fs.rm(flujo.inDb('conversation-index.json'), { force: true });
  await removeSummaries();
  forgetBuiltList();
}

beforeEach(async () => {
  restoreMedia = stubMatchMedia(query => query.includes('min-width: 1000px'));
  letTheBrowserMeasure();
  window.localStorage.clear();
  window.sessionStorage.clear();
  flujo = await RealChatServer.start();
});

afterEach(async () => {
  cleanup();
  jest.restoreAllMocks();
  await flujo.close();
  restoreMedia?.();
});

describe('building the chat list while a page is open', () => {
  it('updates what happened since the last visit from the list stream without asking again and reads each chat once', async () => {
    const now = Date.now();
    const awayFrom = now - 6 * 3600_000;
    window.localStorage.setItem('flujo-ui:visits', JSON.stringify({ hereAt: awayFrom }));
    window.localStorage.setItem('flujo-ui:default-workspace:visits', JSON.stringify({ hereAt: awayFrom }));
    const marksFolder = flujo.inDb('conversation-marks');
    await fs.mkdir(marksFolder, { recursive: true });
    const marksFile = path.join(marksFolder, `${createHash('sha256').update('workspace-owner').digest('hex')}.json`);
    await fs.writeFile(marksFile, JSON.stringify({ person: 'workspace-owner', since: awayFrom - 1, marks: {} }));

    const totalChats = 75;
    for (let index = 0; index < totalChats; index += 1) {
      const id = `chat-${String(index).padStart(2, '0')}`;
      const at = now - 60_000 * (index + 1);
      await writeUnindexedChat(
        id,
        at,
        index === 1 ? { status: 'error', lastError: { message: 'The AI service did not answer.' } } : {},
      );
    }
    await clearBuiltList();

    const releaseWave = [() => {}, () => {}, () => {}];
    const waveGates = releaseWave.map((_, wave) => new Promise<void>(resolve => { releaseWave[wave] = resolve; }));
    const reachedWave = [false, false, false];
    const chatOpens = new Map<string, number>();
    const noteChatRead = (target: string) => {
      if (!target.includes(`${path.sep}conversations${path.sep}`) && !target.includes('/conversations/')) return undefined;
      const name = path.basename(target, '.json');
      chatOpens.set(name, (chatOpens.get(name) ?? 0) + 1);
      return Number(name.replace('chat-', ''));
    };
    const realOpen = fs.open.bind(fs);
    jest.spyOn(fs, 'open').mockImplementation((async (...args: Parameters<typeof fs.open>) => {
      const index = noteChatRead(String(args[0]));
      if (index === 20) { reachedWave[0] = true; await waveGates[0]; }
      if (index === 40) { reachedWave[1] = true; await waveGates[1]; }
      if (index === 60) { reachedWave[2] = true; await waveGates[2]; }
      return realOpen(...args);
    }) as typeof fs.open);
    const realReadFile = fs.readFile.bind(fs);
    jest.spyOn(fs, 'readFile').mockImplementation((async (...args: Parameters<typeof fs.readFile>) => {
      if (typeof args[0] === 'string' || args[0] instanceof URL || Buffer.isBuffer(args[0])) noteChatRead(String(args[0]));
      return realReadFile(...args);
    }) as typeof fs.readFile);

    const listRequests: string[] = [];
    const baseFetch = globalThis.fetch;
    jest.spyOn(globalThis, 'fetch').mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes('/v1/chat/conversations/list')) listRequests.push(url);
      return baseFetch(input, init);
    });

    window.history.replaceState(null, '', '/chat');
    const { createChatPageApi } = require('@/frontend/chat/api') as typeof import('@/frontend/chat/api');
    const { createChatStore } = require('@/frontend/chat/store') as typeof import('@/frontend/chat/store');
    const { ChatStoreProvider } = require('@/frontend/chat/store/react') as typeof import('@/frontend/chat/store/react');
    const { FrameWithChats } = require('@/frontend/chat/ChatFrame') as typeof import('@/frontend/chat/ChatFrame');
    const { ChatPage } = require('@/frontend/chat/ChatPage') as typeof import('@/frontend/chat/ChatPage');
    const { I18nProvider } = require('@/frontend/contexts/I18nContext') as typeof import('@/frontend/contexts/I18nContext');
    const StorageContext = (require('@/frontend/contexts/StorageContext') as typeof import('@/frontend/contexts/StorageContext')).default;

    const device = new StandInDevice();
    const store = createChatStore(createChatPageApi(), device.storage());
    let rendered!: ReturnType<typeof render>;
    await act(async () => {
      rendered = render(
        <I18nProvider>
          <StorageContext.Provider value={{ settings: {}, globalEnvVars: {} } as never}>
            <ChatStoreProvider create={() => store}><FrameWithChats><ChatPage /></FrameWithChats></ChatStoreProvider>
          </StorageContext.Provider>
        </I18nProvider>,
      );
    });

    try {
      await waitUntil(() => reachedWave[0] && Boolean(document.querySelector('[data-chat="chat-00"]')), {
        waitingFor: 'the newest chats to stand in the list while wave 0 is held',
      });
      await waitUntil(() => screen.queryByText(/Older chats are still being read/) !== null, {
        waitingFor: 'the still-reading note',
      });
      await waitUntil(() => screen.queryByText(/19 finished, 1 could not go on/) !== null, {
        waitingFor: 'SinceLastVisit after the first 20 chats',
      });

      releaseWave[0]();
      await waitUntil(() => reachedWave[1] && screen.queryByText(/39 finished, 1 could not go on/) !== null, {
        waitingFor: 'SinceLastVisit after 40 chats',
      });

      releaseWave[1]();
      await waitUntil(() => reachedWave[2] && screen.queryByText(/59 finished, 1 could not go on/) !== null, {
        waitingFor: 'SinceLastVisit after 60 chats',
      });

      releaseWave[2]();
      await waitUntil(() => screen.queryByText(/74 finished, 1 could not go on/) !== null, {
        waitingFor: 'SinceLastVisit after all 75 chats',
      });
      await waitUntil(() => screen.queryByText(/Older chats are still being read/) === null, {
        waitingFor: 'the still-reading note to go once all chats are read',
      });

      const { listConversationSummaries } = flujo.part<typeof import('@/backend/execution/flow/conversationIndex')>(
        'backend/execution/flow/conversationIndex',
      );
      await listConversationSummaries();

      await act(async () => {
        await store.deleteChats(['chat-01']);
      });
      await waitUntil(
        () => screen.queryByText(/74 finished/) !== null && screen.queryByText(/1 could not go on/) === null,
        { waitingFor: 'SinceLastVisit to drop the deleted failed chat without re-querying' },
      );

      const newsRequests = listRequests.filter(url => url.includes('newsFrom='));
      expect(newsRequests).toHaveLength(1);
      const openedMoreThanOnce = [...chatOpens.entries()].filter(([, count]) => count > 1);
      expect(openedMoreThanOnce).toEqual([]);

      const baseApi = createChatPageApi();
      let releaseMark = () => {};
      const markGate = new Promise<void>(resolve => { releaseMark = resolve; });
      let markHeld = false;
      const secondStore = createChatStore({
        ...baseApi,
        markChats: async (ids, marks, oldPins) => {
          markHeld = true;
          await markGate;
          return baseApi.markChats(ids, marks, oldPins);
        },
      }, new StandInDevice().storage());
      const stopSecond = secondStore.start();
      const seenCounts: number[] = [];
      const stopFollow = secondStore.followNews(awayFrom, now + 1_000, count => seenCounts.push(count.finished));
      let marking: Promise<unknown> | undefined;
      try {
        await waitUntil(() => secondStore.getState().list.loaded && seenCounts.includes(74), {
          waitingFor: 'second window to load the first page and 74 news items',
        });
        expect(secondStore.getState().rows.has('chat-70')).toBe(false);
        marking = secondStore.markChats(['chat-70'], { pinned: true });
        await waitUntil(() => markHeld, { waitingFor: 'optimistic markChats on unloaded chat-70 to be in flight' });
        secondStore.changeDraft('new', { text: 'check' });
        expect(seenCounts).toEqual([74]);
        releaseMark();
        await marking;
        expect(seenCounts).toEqual([74]);
      } finally {
        releaseMark();
        await marking?.catch(() => undefined);
        stopFollow();
        stopSecond();
      }
    } finally {
      releaseWave.forEach(release => release());
      rendered.unmount();
    }
  });

  it('begins to wait for the first look when reading begins, and answers new-chat as soon as a person chat is read', async () => {
    const now = Date.now();
    const projectFolder = await fs.mkdtemp(path.join(flujo.inDb('..'), 'project-'));
    const { addProject } = flujo.part<typeof import('@/backend/services/projects/projectStore')>('backend/services/projects/projectStore');
    await addProject(projectFolder, true);

    await writeUnindexedChat('auto-1', now - 1_000, { source: 'schedule', plannedExecutionId: 'plan-1' });
    await writeUnindexedChat('auto-2', now - 2_000, { source: 'schedule', plannedExecutionId: 'plan-1' });
    await writeUnindexedChat('person-chat', now - 3_000, { source: 'chat' });
    await writeUnindexedChat('older-chat', now - 4_000, { source: 'chat' });
    await clearBuiltList();

    let releaseStat = () => {};
    const statGate = new Promise<void>(resolve => { releaseStat = resolve; });
    let statReached = false;
    let statCalls = 0;
    const realStat = fs.stat.bind(fs);
    jest.spyOn(fs, 'stat').mockImplementation((async (...args: Parameters<typeof fs.stat>) => {
      const target = String(args[0]);
      if (target.endsWith('older-chat.json')) {
        statCalls += 1;
        if (!statReached) {
          statReached = true;
          await statGate;
        }
      }
      return realStat(...args);
    }) as typeof fs.stat);

    let firstLookTimers = 0;
    const realSetTimeout = globalThis.setTimeout;
    jest.spyOn(globalThis, 'setTimeout').mockImplementation(((fn: TimerHandler, ms?: number, ...rest: unknown[]) => {
      if (ms !== undefined && ms <= 1_000 && (new Error().stack ?? '').includes('conversationIndex')) firstLookTimers += 1;
      return realSetTimeout(fn, ms, ...rest);
    }) as typeof setTimeout);

    let lastChoicesReads = 0;
    const realReadFile = fs.readFile.bind(fs);
    jest.spyOn(fs, 'readFile').mockImplementation((async (...args: Parameters<typeof fs.readFile>) => {
      if (String(args[0]).endsWith('last_choices.json')) lastChoicesReads += 1;
      return realReadFile(...args);
    }) as typeof fs.readFile);

    let releasePerson = () => {};
    const personGate = new Promise<void>(resolve => { releasePerson = resolve; });
    let personReached = false;
    let releaseOlder = () => {};
    const olderGate = new Promise<void>(resolve => { releaseOlder = resolve; });
    let olderReached = false;
    const realOpen = fs.open.bind(fs);
    jest.spyOn(fs, 'open').mockImplementation((async (...args: Parameters<typeof fs.open>) => {
      const handle = await realOpen(...args);
      const target = String(args[0]);
      if (target.endsWith('person-chat.json') || target.endsWith('older-chat.json')) {
        const isPerson = target.endsWith('person-chat.json');
        const readFile = handle.readFile.bind(handle);
        handle.readFile = (async (...readArgs: Parameters<typeof handle.readFile>) => {
          const content = await readFile(...readArgs);
          if (isPerson) {
            personReached = true;
            await personGate;
          } else {
            olderReached = true;
            await olderGate;
          }
          return content;
        }) as typeof handle.readFile;
      }
      return handle;
    }) as typeof fs.open);

    let listPromise: Promise<Response> | undefined;
    try {
      listPromise = fetch('/v1/chat/conversations/list?limit=60');
      await waitUntil(() => statReached, { waitingFor: 'folder stat to reach older-chat.json' });
      expect(firstLookTimers).toBe(0);

      releaseStat();
      await waitUntil(() => personReached, { waitingFor: 'reading to reach person-chat.json' });
      expect(firstLookTimers).toBeGreaterThan(0);

      const listResponse = await listPromise;
      const listJson = await listResponse.json() as { rows: Array<{ id: string }>; groups: Record<string, Array<{ id: string }>>; isReading?: boolean };
      const shownIds = [...Object.values(listJson.groups).flat(), ...listJson.rows].map(row => row.id);
      expect(shownIds).toEqual(['auto-1']);
      expect(listJson.isReading).toBe(true);

      let newChatAnswered = false;
      const newChatPromise = fetch('/v1/chat/new-chat').then(async response => {
        newChatAnswered = true;
        return response.json() as Promise<{ level: string }>;
      });
      await waitUntil(() => lastChoicesReads >= 2, {
        waitingFor: 'new-chat to enter areThereChats while person-chat is still held',
      });
      releasePerson();
      await waitUntil(() => olderReached, { waitingFor: 'reading to reach older-chat.json' });
      await waitUntil(() => newChatAnswered, { waitingFor: 'new-chat to answer while older-chat is still held' });
      expect((await newChatPromise).level).toBe('never');
    } finally {
      releaseStat();
      releasePerson();
      releaseOlder();
      await listPromise?.catch(() => undefined);
    }

    const { openWholeConversationIndex } = flujo.part<typeof import('@/backend/execution/flow/conversationIndex')>(
      'backend/execution/flow/conversationIndex',
    );
    await waitUntil(async () => !(await openWholeConversationIndex()).isReading, {
      waitingFor: 'all chats to finish reading',
    });
    expect(statCalls).toBe(1);
  });

  it('does not wake listeners or ask again for unchanged chats when re-reading after an update', async () => {
    const now = Date.now();
    const awayFrom = now - 6 * 3600_000;
    window.localStorage.setItem('flujo-ui:visits', JSON.stringify({ hereAt: awayFrom }));
    window.localStorage.setItem('flujo-ui:default-workspace:visits', JSON.stringify({ hereAt: awayFrom }));
    const marksFolder = flujo.inDb('conversation-marks');
    await fs.mkdir(marksFolder, { recursive: true });
    const marksFile = path.join(marksFolder, `${createHash('sha256').update('workspace-owner').digest('hex')}.json`);
    await fs.writeFile(marksFile, JSON.stringify({ person: 'workspace-owner', since: awayFrom - 1, marks: {} }));

    const totalChats = 30;
    for (let index = 0; index < totalChats; index += 1) {
      const id = `up-${String(index).padStart(2, '0')}`;
      await writeUnindexedChat(id, now - 60_000 * (index + 1));
    }
    await clearBuiltList();

    const { listConversationSummaries, openWholeConversationIndex, watchConversationIndex } = flujo.part<
      typeof import('@/backend/execution/flow/conversationIndex')
    >('backend/execution/flow/conversationIndex');
    const { saveIndexesNow } = flujo.part<typeof import('@/utils/storage/folderIndex')>('utils/storage/folderIndex');
    const { CONVERSATION_SUMMARY_VERSION } = flujo.part<typeof import('@/shared/types/conversationSummary')>(
      'shared/types/conversationSummary',
    );
    await openWholeConversationIndex();
    await saveIndexesNow();

    const indexPath = flujo.inDb('conversation-index.json');
    const savedIndex = await fs.readFile(indexPath, 'utf8');
    const olderIndex = savedIndex
      .replace(`"version":${CONVERSATION_SUMMARY_VERSION}`, `"version":${CONVERSATION_SUMMARY_VERSION - 1}`)
      .replace('"title":"Chat up-05"', '"title":"Old title up-05"');
    await removeSummaries();
    await fs.writeFile(indexPath, olderIndex);
    forgetBuiltList();

    const notified: string[] = [];
    const stopWatching = watchConversationIndex(id => notified.push(id));

    let releaseFirstRead = () => {};
    const firstReadGate = new Promise<void>(resolve => { releaseFirstRead = resolve; });
    let heldFirstRead = false;
    const realOpen = fs.open.bind(fs);
    jest.spyOn(fs, 'open').mockImplementation((async (...args: Parameters<typeof fs.open>) => {
      const target = String(args[0]);
      if (!heldFirstRead && (target.includes(`${path.sep}conversations${path.sep}up-`) || target.includes('/conversations/up-'))) {
        heldFirstRead = true;
        await firstReadGate;
      }
      return realOpen(...args);
    }) as typeof fs.open);

    const listRequests: string[] = [];
    const baseFetch = globalThis.fetch;
    jest.spyOn(globalThis, 'fetch').mockImplementation((input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes('/v1/chat/conversations/list')) listRequests.push(url);
      return baseFetch(input, init);
    });

    window.history.replaceState(null, '', '/chat');
    const { createChatPageApi } = require('@/frontend/chat/api') as typeof import('@/frontend/chat/api');
    const { createChatStore } = require('@/frontend/chat/store') as typeof import('@/frontend/chat/store');
    const { ChatStoreProvider } = require('@/frontend/chat/store/react') as typeof import('@/frontend/chat/store/react');
    const { FrameWithChats } = require('@/frontend/chat/ChatFrame') as typeof import('@/frontend/chat/ChatFrame');
    const { ChatPage } = require('@/frontend/chat/ChatPage') as typeof import('@/frontend/chat/ChatPage');
    const { I18nProvider } = require('@/frontend/contexts/I18nContext') as typeof import('@/frontend/contexts/I18nContext');
    const StorageContext = (require('@/frontend/contexts/StorageContext') as typeof import('@/frontend/contexts/StorageContext')).default;

    const device = new StandInDevice();
    const store = createChatStore(createChatPageApi(), device.storage());
    let rendered!: ReturnType<typeof render>;
    await act(async () => {
      rendered = render(
        <I18nProvider>
          <StorageContext.Provider value={{ settings: {}, globalEnvVars: {} } as never}>
            <ChatStoreProvider create={() => store}><FrameWithChats><ChatPage /></FrameWithChats></ChatStoreProvider>
          </StorageContext.Provider>
        </I18nProvider>,
      );
    });

    try {
      await waitUntil(() => heldFirstRead && screen.queryByText(/30 finished/) !== null, {
        waitingFor: 'old summaries and SinceLastVisit to render before re-reading finishes',
      });
      expect(screen.queryByText('Old title up-05')).not.toBeNull();

      releaseFirstRead();
      await waitUntil(() => screen.queryByText('Chat up-05') !== null, {
        waitingFor: 'the updated chat title to appear',
      });
      await listConversationSummaries();
      await saveIndexesNow();
      const upgraded = await fs.readFile(indexPath, 'utf8');
      expect(upgraded.startsWith(`[{"version":${CONVERSATION_SUMMARY_VERSION}}`)).toBe(true);
      expect(notified).toEqual(['up-05']);
      expect(listRequests.filter(url => url.includes('newsFrom='))).toHaveLength(1);
    } finally {
      releaseFirstRead();
      stopWatching();
      rendered.unmount();
    }
  });
});
