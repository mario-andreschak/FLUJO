/**
 * @jest-environment ./jest.environment.jsdom.cjs
 * @jest-environment-options {"customExportConditions": ["node", "node-addons"]}
 */
/** The list of chats as a person uses it: the real page beside the real server, with its files and its index. */
import { letPagesRun, showPage, until, untilFound } from '../helpers/pageBesideServer';
import React from 'react';
import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import isEqual from 'lodash/isEqual';
import isMatch from 'lodash/isMatch';
import pick from 'lodash/pick';
import { act, cleanup, fireEvent, screen, within } from '@testing-library/react';
import type { SharedState } from '@/backend/execution/flow/types';
import type { ChatStore } from '@/frontend/chat/store';
import type { ChatSetup } from '@/shared/types/chatPage';
import { StandInDevice } from '../frontend/chat/standInServer';
import { RealChatServer, realSetup } from '../helpers/realChatServer';
import { stubMatchMedia } from '../helpers/scrollStub';

jest.setTimeout(180_000);

const HOUR = 3_600_000;
/** Two chats a day, at 18:00 and at 6:00, far enough from midnight for every time zone that changes its clocks. */
const evening = new Date().setHours(18, 0, 0, 0);

let flujo: RealChatServer;
let restoreMedia: () => void;
let asked: string[];

beforeAll(() => {
  letPagesRun();
  // FLUJO answers whenever it is ready, not within an `act`.
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: false });
});
beforeEach(async () => {
  restoreMedia = stubMatchMedia(query => query.includes('min-width: 1000px'));
  window.localStorage.clear();
  window.sessionStorage.clear();
  flujo = await RealChatServer.start();
  asked = [];
  const ask = globalThis.fetch;
  jest.spyOn(globalThis, 'fetch').mockImplementation((input, init) => {
    if (String(input).includes('/conversations/list?')) asked.push(String(input));
    return ask(input, init);
  });
  await fs.mkdir(flujo.inDb('conversations'), { recursive: true });
  await fs.mkdir(flujo.inDb('conversation-marks'), { recursive: true });
  await fs.writeFile(
    flujo.inDb('conversation-marks', `${createHash('sha256').update('workspace-owner').digest('hex')}.json`),
    JSON.stringify({ person: 'workspace-owner', since: Date.now(), marks: {} }),
  );
});
afterEach(async () => {
  cleanup();
  jest.restoreAllMocks();
  await flujo.close();
  restoreMedia();
});

async function saveChat(id: string, at: number, more: Partial<SharedState> = {}) {
  const file = flujo.inDb('conversations', `${id}.json`);
  await fs.writeFile(file, JSON.stringify({
    conversationId: id, title: `Chat ${id}`, flowId: 'agent', status: 'completed', source: 'chat', createdAt: at, updatedAt: at, lastUserMessageAt: at,
    messages: [{ id: `${id}-m`, role: 'user', content: `Hello ${id}`, timestamp: at }], ...more,
  }));
  await fs.utimes(file, at / 1000, at / 1000);
}

/** FLUJO has read all its chats. */
const untilRead = (count: number) => until(
  async () => (await flujo.api().list({ runs: 'all', limit: 1 })).total === count && !(await flujo.api().list({ limit: 1 })).isReading, `FLUJO to know ${count} chats`);

/** FLUJO in a window of its own. A reload is another window with the same local storage. */
async function openFlujo(address = '/chat'): Promise<ChatStore> {
  cleanup();
  const { createChatPageApi } = require('@/frontend/chat/api') as typeof import('@/frontend/chat/api');
  const { createChatStore } = require('@/frontend/chat/store') as typeof import('@/frontend/chat/store');
  const { ChatStoreProvider } = require('@/frontend/chat/store/react') as typeof import('@/frontend/chat/store/react');
  const { FrameWithChats } = require('@/frontend/chat/ChatFrame') as typeof import('@/frontend/chat/ChatFrame');
  const { ChatPage } = require('@/frontend/chat/ChatPage') as typeof import('@/frontend/chat/ChatPage');
  const StorageContext = (require('@/frontend/contexts/StorageContext') as typeof import('@/frontend/contexts/StorageContext')).default;
  const store = createChatStore(createChatPageApi(), new StandInDevice().storage());
  await showPage(
    <StorageContext.Provider value={{ settings: {}, globalEnvVars: {} } as never}>
      <ChatStoreProvider create={() => store}><FrameWithChats><ChatPage /></FrameWithChats></ChatStoreProvider>
    </StorageContext.Provider>,
    address,
  );
  await until(() => store.getState().list.loaded, 'the list of chats');
  return store;
}

const list = () => screen.getByRole('region', { name: 'Chats' });
const headings = () => [...list().querySelectorAll<HTMLElement>('section h3')].map(heading => heading.textContent!);
const numbers = () => Object.fromEntries(headings().map(heading => heading.split('· ')).map(([name, count]) => [name, Number(count)]));
const untilNumbers = (expected: Record<string, number>) => until(() => isEqual(numbers(), expected), `the numbers ${JSON.stringify(expected)}`);
const headingOf = (name: string) => untilFound(
  () => [...list().querySelectorAll<HTMLElement>('section h3 button')].find(button => button.firstElementChild!.textContent === name), `the heading "${name}"`);
const namesBelow = async (name: string) =>
  [...(await headingOf(name)).closest('section')!.querySelectorAll('[data-part="title"]')].map(title => title.textContent!);
/** All chats that are seen. */
const names = () => [...list().querySelectorAll('section [data-part="title"]')].map(title => title.textContent!);
const click = (element: HTMLElement) => act(async () => { fireEvent.click(element); });

/** Does something in the window "Filter and group" and closes it again. */
async function inFilter(act: (dialog: ReturnType<typeof within>) => Promise<unknown>) {
  await click(screen.getByRole('button', { name: 'More for the chat list' }));
  await click(await untilFound(() => screen.queryByRole('menuitem', { name: 'Filter and group…' }), 'the menu of the list'));
  const dialog = await untilFound(() => screen.queryByRole('dialog', { name: 'Filter and group' }), 'the window for the filter');
  await act(within(dialog));
  await click(dialog.parentElement!.querySelector<HTMLElement>('.MuiBackdrop-root')!);
  await until(() => !screen.queryByRole('dialog', { name: 'Filter and group' }), 'the window for the filter to close');
}
const groupBy = (by: string) => inFilter(async dialog => {
  await act(async () => { fireEvent.change(dialog.getByRole('combobox', { name: 'Group by' }), { target: { value: by } }); });
});

const closeAll = () => inFilter(async dialog => {
  await click(dialog.getByRole('button', { name: 'Close all' }));
  expect(dialog.getByRole('button', { name: 'Close all' })).toHaveProperty('disabled', true);
});

describe('a filter', () => {
  it('stays after a reload and in another chat, and a link opens a chat it hides and shows its row', async () => {
    await saveChat('old', evening - 40 * 24 * HOUR);
    await saveChat('fine', evening - 30 * HOUR);
    await saveChat('broken', evening - 31 * HOUR, { status: 'error' });
    await saveChat('broken-long-ago', evening - 41 * 24 * HOUR, { status: 'error' });
    await untilRead(4);
    await openFlujo();
    await until(() => names().length === 4, 'all four chats');
    await inFilter(async dialog => {
      await act(async () => { fireEvent.change(dialog.getByRole('combobox', { name: 'State' }), { target: { value: 'failed' } }); });
      await click(dialog.getByRole('button', { name: '7 days' }));
    });
    const line = () => within(list()).queryByText('Failed, 7 days · 1 of 4 chats') !== null;
    await until(() => isEqual(names(), ['Chat broken']) && line(), 'the chat that failed this week');

    await openFlujo('/chat?conversation=old');
    await until(() => isEqual(names(), ['Chat old', 'Chat broken']) && line(), 'the chat of the link above the one that failed');
    await until(() => screen.queryByText('Hello old') !== null, 'what was said in the chat of the link');
    await click([...list().querySelectorAll<HTMLElement>('[data-chat="broken"] a')][0]);
    await until(() => isEqual(names(), ['Chat broken']) && line(), 'only the chats of the filter');

    await click(within(list()).getByRole('button', { name: 'Show all chats' }));
    await until(() => names().length === 4, 'all four chats again');
    await openFlujo();
    await until(() => names().length === 4, 'all four chats after another reload');
  });
});

/** The row of a chat, by its name. */
const rowOf = (name: string) => untilFound(
  () => [...list().querySelectorAll<HTMLElement>('[data-part="title"]')].find(title => title.textContent === name)?.closest('li'), `the row "${name}"`);
const inRow = async (name: string) => within(await rowOf(name));

describe('a row', () => {
  const playedAi: ChatSetup = { answerer: { kind: 'ai', id: 'played', name: 'played' }, apps: [], level: 'never' };

  it('says who answered and where the chat came from, when the person wants to see it, and something more important first', async () => {
    flujo.ai.thinks = false;
    await flujo.api().sendMessage('by-agent', { clientId: 'a', text: 'Ask the agent', when: 'now', setup: realSetup });
    await flujo.api().sendMessage('by-ai', { clientId: 'b', text: 'Ask the model', when: 'now', setup: playedAi });
    await flujo.rest();
    await flujo.api().renameChat('by-agent', 'To an agent');
    await flujo.api().renameChat('by-ai', 'To a model');
    await saveChat('run', evening - 30 * HOUR, { title: 'Daily news', source: 'schedule' });
    await saveChat('program', evening - 31 * HOUR, { source: 'api' });
    await saveChat('far', evening - 32 * HOUR, {
      messages: [{ id: 'far-m', role: 'assistant', content: 'Hi', timestamp: evening - 32 * HOUR, fleetRun: { machineId: 'attic', machineName: 'Attic' } }] as never,
    });
    await saveChat('broken', evening - 33 * HOUR, { status: 'error' });
    await openFlujo();
    await until(() => names().length === 6, 'all chats');
    const secondLine = async (name: string) => (await rowOf(name)).querySelector('[data-part="second"]')?.firstChild?.textContent;
    expect([await secondLine('To an agent'), await secondLine('To a model'), await secondLine('Chat far')]).toEqual([undefined, undefined, undefined]);

    await inFilter(async dialog => click(dialog.getByRole('checkbox', { name: 'Show who answered' })));
    const all = async () => Promise.all(['To an agent', 'To a model', 'Daily news', 'Chat program', 'Chat far', 'Chat broken'].map(secondLine));
    const said = ['Agent', 'played', 'Agent · Automation', 'Agent · Another program', 'Agent · on Attic', 'Not finished'];
    expect(await all()).toEqual(said);
    await openFlujo();
    await until(() => names().length === 6, 'all chats after a reload');
    expect(await all()).toEqual(said);
  });

  it('stops its chat while that works, and gives the others a star', async () => {
    await saveChat('quiet', evening - 30 * HOUR);
    flujo.ai.thinks = true;
    await flujo.api().sendMessage('busy', { clientId: 'a', text: 'Count to a million', when: 'now', setup: realSetup });
    await flujo.api().renameChat('busy', 'Counting');
    await openFlujo();
    await until(() => flujo.ai.isThinkingAbout('a million'), 'the AI to think');
    expect((await inRow('Counting')).queryByRole('button', { name: 'Star Counting' })).toBeNull();
    await click((await inRow('Counting')).getByRole('button', { name: 'Stop Counting' }));
    await until(() => !flujo.ai.isThinkingAbout('a million'), 'the AI to be stopped');
    await until(async () => (await inRow('Counting')).queryByRole('button', { name: 'Star Counting' }) !== null, 'the star instead of Stop');

    await click((await inRow('Chat quiet')).getByRole('button', { name: 'Star Chat quiet' }));
    await until(async () => (await namesBelow('Starred')).includes('Chat quiet'), 'the chat under "Starred"');
    await openFlujo();
    expect(await namesBelow('Starred')).toEqual(['Chat quiet']);
    await click((await inRow('Chat quiet')).getByRole('button', { name: 'Unstar Chat quiet' }));
    await until(() => !headings().some(heading => heading.startsWith('Starred')), 'no chat with a star');
  });
});

describe('the headings of 300 chats', () => {
  const CHATS = 260;
  const RUNS = 40;
  const at = (index: number) => evening - index * 12 * HOUR;
  const partOf = (index: number) => ['Shop', 'Site', undefined][index % 3];
  const dayGroup = (index: number) => {
    const daysAgo = Math.floor(index / 2);
    if (daysAgo <= 1) return ['Today', 'Yesterday'][daysAgo];
    if (daysAgo <= 6) return 'Last 7 days';
    const day = new Date(at(index));
    return day.toLocaleDateString('en', { month: 'long', ...(day.getFullYear() === new Date(evening).getFullYear() ? {} : { year: 'numeric' }) });
  };
  const countBy = (groupOf: (index: number) => string) => {
    const counts: Record<string, number> = {};
    for (let index = 0; index < CHATS; index += 1) counts[groupOf(index)] = (counts[groupOf(index)] ?? 0) + 1;
    return counts;
  };

  beforeEach(async () => {
    const { addProject, bindChatProject } = flujo.part<typeof import('@/backend/services/projects/projectStore')>('backend/services/projects/projectStore');
    const projects: Record<string, string> = {};
    for (const part of ['Shop', 'Site']) {
      await fs.mkdir(flujo.inDb('work', part), { recursive: true });
      projects[part] = await addProject(flujo.inDb('work', part));
    }
    for (let index = 0; index < CHATS; index += 1) {
      const part = partOf(index);
      if (part) await bindChatProject(`chat-${index}`, projects[part]);
      await saveChat(`chat-${index}`, at(index), { source: part === 'Shop' ? 'api' : 'chat', flowId: part ?? null, statisticsFlowName: part } as Partial<SharedState>);
    }
    for (let index = 0; index < RUNS; index += 1) {
      await saveChat(`run-${index}`, at(index) - HOUR, {
        title: 'Daily news', source: 'schedule', plannedExecutionId: 'daily', statisticsPlannedExecutionName: 'Daily news', statisticsFlowName: 'Site',
      });
    }
    await untilRead(CHATS + RUNS);
  });

  const count = ({ Shop = 0, Site = 0, none = 0 }) => ({ Shop, Site, none });
  const third = count(countBy(index => partOf(index) ?? 'none'));
  it.each([
    ['day', countBy(dayGroup), 'Yesterday'],
    ['folder', { Shop: third.Shop, Site: third.Site, 'Without a folder': third.none }, 'Shop'],
    ['agent', { Shop: third.Shop, Site: third.Site, 'Without an agent': third.none }, 'Site'],
    ['source', { 'Other programs': third.Shop, 'Started by you': third.Site + third.none }, 'Started by you'],
    ['automation', { 'Daily news': RUNS, 'Without an automation': CHATS }, 'Without an automation'],
  ] as const)('by %s say the real number, fold, and stay folded after a reload', async (by, expected, opened) => {
    let store = await openFlujo();
    if (by !== 'day') await groupBy(by);
    await until(() => store.getState().list.by === by && store.getState().list.loaded, `the list by ${by}`);
    await closeAll();
    const real = by === 'automation' ? expected : { Automations: 1, ...expected };
    await untilNumbers(real);
    expect(store.getState().list.order.length).toBeLessThan((CHATS + RUNS) / 2);

    asked = [];
    store = await openFlujo();
    await untilNumbers(real);
    expect(names()).toEqual([]);
    const loaded = (address: string) => flujo.api().list(Object.fromEntries(new URL(address, flujo.address).searchParams) as never);
    expect((await Promise.all(asked.map(loaded))).flatMap(({ rows }) => rows)).toEqual([]);

    await click(await headingOf(opened));
    await until(async () => (await namesBelow(opened)).length > 1, `the chats below "${opened}"`);
    expect(names()).toEqual(await namesBelow(opened));
    expect(numbers()).toMatchObject(pick(expected, opened));
  });

  it('close and open all at once, and what needs the person stays above them', async () => {
    await saveChat('asks', at(70), {
      status: 'awaiting_tool_approval', pendingToolCalls: [{ id: 'call', type: 'function', function: { name: 'send_mail', arguments: '{}' } }],
    });
    await untilRead(CHATS + RUNS + 1);
    await openFlujo();
    await closeAll();
    expect(names()).toEqual(['Chat asks']);
    await until(() => isMatch(numbers(), { 'Needs you': 1, Today: 2 }), 'the numbers beside the closed headings');
    await inFilter(dialog => click(dialog.getByRole('button', { name: 'Open all' })));
    await until(async () => (await namesBelow('Last 7 days')).length === 10, 'all groups to be open again');
  });

  it('by automation name its runs by their time', async () => {
    await openFlujo();
    await groupBy('automation');
    await until(async () => (await namesBelow('Daily news')).length > 10, 'the runs of the automation');
    const names = await namesBelow('Daily news');
    expect(names.filter(name => name === 'Daily news')).toEqual([]);
    expect(new Set(names).size).toBeGreaterThan(2);
  });
});
