/**
 * @jest-environment ./jest.environment.jsdom.cjs
 * @jest-environment-options {"customExportConditions": ["node", "node-addons"]}
 */
import '../../jest.setup.jsdom';
import '../helpers/pageBesideRealServer';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { cleanup, fireEvent, screen, within } from '@testing-library/react';
import { textOf } from '@/frontend/chat/talk/messageContent';
import { draftOf, inputOf } from '@/frontend/components/automations/form/automationDraft';
import { plannedExecutionsService } from '@/frontend/services/plannedExecutions';
import { DEFAULT_FLUJO_AGENT_ID } from '@/shared/flujoAgent';
import { type NetworkExposure, StorageKey } from '@/shared/types/storage';
import { RealChatServer, realSetup } from '../helpers/realChatServer';
import { waitUntil } from '../helpers/waitFor';
import { buttonOf, follow, found, keepSignIns, linkOf, openApp, openBrowser, press, typeAndEnter, wordsOf } from '../helpers/wholeApp';

jest.setTimeout(180_000);

const HOUR_MS = 3_600_000;
const QUESTION = 'What should we do?';
const COUNTING = /FLUJO counts once a day how many people use it/;
const ON_THE_PHONE = 'Use FLUJO on your phone';

let flujo: RealChatServer;
let seq = 0;

beforeAll(async () => {
  Object.assign(process.env, { NO_UPDATE_NOTIFIER: '1', FLUJO_TELEMETRY_URL: 'http://127.0.0.1:9' });
  flujo = await RealChatServer.start();
});
beforeEach(async () => {
  openBrowser();
  const { saveItem } = flujo.part<typeof import('@/utils/storage/backend')>('utils/storage/backend');
  await saveItem(StorageKey.TELEMETRY_STATE, {});
});
afterEach(async () => {
  cleanup();
  Object.assign(flujo.ai, { thinks: false });
  flujo.ai.finishAll();
  const chats = await chatsHere();
  if (chats.length) await flujo.api().deleteChats(chats.map(({ id }) => id));
  await flujo.rest();
});
afterAll(() => flujo.close());

async function chatsHere() {
  const { groups, rows } = await flujo.api().list({});
  return [...Object.values(groups).flat(), ...rows];
}
const send = (chat: string) => flujo.api().sendMessage(chat, { clientId: `message-${chat}`, text: `Work on ${chat}`, when: 'now', setup: realSetup });
async function letAsk(chat: string): Promise<void> {
  flujo.ai.thinks = true;
  await send(chat);
  await flujo.ai.goOn(`Work on ${chat}`, [{ name: 'question', args: { questions: [{ prompt: `Color of ${chat}?`, options: ['Blue', 'Green'] }] } }]);
}
const openedChat = () => found(() => new URLSearchParams(window.location.search).get('conversation'), 'the address of the chat');
const cardOf = (name: string) => found(() => screen.queryByRole('group', { name }), `the card of "${name}"`);
const isGone = (find: () => unknown, what: string) => waitUntil(() => !find(), { waitingFor: `${what} to go` });

describe('everyday work that begins on Start', () => {
  it('helps on the first visit, and says later once what a person should know', async () => {
    await openApp('/');
    const examples = await found(() => screen.queryByRole('group', { name: 'Examples' }), 'the examples');
    expect(within(examples).getAllByRole('button')).toHaveLength(3);
    for (const words of [/ticket/i, COUNTING, ON_THE_PHONE]) expect(screen.queryByText(words)).toBeNull();

    await press('Help me answer a customer who complains');
    const box = screen.getByRole('textbox', { name: 'Message' });
    expect(box).toHaveValue('Help me answer a customer who complains');
    fireEvent.keyDown(box, { key: 'Enter' });
    const chat = await openedChat();
    await wordsOf(COUNTING);
    expect((await flujo.api().openChat(chat, {})).messages.map(textOf)).toContain('Help me answer a customer who complains');
    await press('Fine');
    await isGone(() => screen.queryByText(COUNTING), 'the line about counting');

    await openApp('/');
    await wordsOf('New ticket');
    await linkOf(ON_THE_PHONE);
    expect(screen.queryByRole('group', { name: 'Examples' })).toBeNull();
    expect(screen.queryByText(COUNTING)).toBeNull();
  });

  it('shows what waits and works, lets a person answer there, and leads to the rest', async () => {
    for (const chat of ['apples', 'pears', 'plums', 'figs']) await letAsk(chat);
    for (const chat of ['bread', 'cake']) await send(chat);

    await openApp('/');
    const card = await cardOf('Work on figs');
    await cardOf('Work on plums');
    await cardOf('Work on pears');
    expect(screen.queryByRole('group', { name: 'Work on apples' })).toBeNull();
    await linkOf('2 chats are at work');

    const blue = within(card).getByRole('radio', { name: 'Blue' });
    fireEvent.click(blue);
    await waitUntil(() => (blue as HTMLInputElement).checked, { waitingFor: 'the choice' });
    fireEvent.click(within(card).getByRole('button', { name: 'Send' }));
    await waitUntil(() => flujo.ai.isThinkingAbout('Work on figs'), { waitingFor: 'the answer to reach the AI' });
    await cardOf('Work on apples');
    await isGone(() => screen.queryByRole('group', { name: 'Work on figs' }), 'the answered card');

    await send('soup');
    await linkOf('4 chats are at work');
    await letAsk('rice');
    await follow('1 more needs you');
    await found(() => screen.queryByRole('heading', { name: /^Needs you/ }), 'the chats that wait in the list');
  });

  it('says in one line what happened while the person was away, until all of it was seen', async () => {
    await send(`before-${seq += 1}`);
    await flujo.rest();
    await openApp('/');
    await wordsOf(QUESTION);
    await isGone(() => !Object.keys(window.localStorage).some(key => key.includes('visits')), 'the time without a noted visit');
    cleanup();
    const note = Object.keys(window.localStorage).find(key => key.includes('visits'))!;
    const { hereAt } = JSON.parse(window.localStorage.getItem(note)!) as { hereAt: number };
    await send('tea');
    await flujo.rest();
    await letAsk('milk');
    await waitUntil(async () => (await flujo.api().list({})).groups.needsYou.length === 1, { waitingFor: 'the question' });
    window.localStorage.setItem(note, JSON.stringify({ hereAt: hereAt - HOUR_MS }));
    await openApp('/');
    await follow(/^Since .*: 2 finished, 1 waits for you$/);
    await wordsOf(/^Since .* · 3 chats$/);
    for (const { id: chat } of await chatsHere()) {
      await linkOf(/^Since/);
      await openApp(`/chat?conversation=${chat}`);
      await waitUntil(async () => (await chatsHere()).find(({ id }) => id === chat)!.seenAt !== undefined, { waitingFor: `${chat} to be seen` });
      await openApp('/');
    }
    await linkOf(ON_THE_PHONE);
    expect(screen.queryByRole('link', { name: /^Since/ })).toBeNull();
  });

  it('keeps what has to be done as a ticket, which FLUJO can be asked about', async () => {
    await send(`before-${seq += 1}`);
    await flujo.rest();
    await openApp('/');
    await press('New ticket');
    const sheet = await found(() => screen.queryByRole('dialog', { name: 'New ticket' }), 'the form');
    fireEvent.change(within(sheet).getByRole('textbox', { name: 'Name (optional)' }), { target: { value: 'Printer' } });
    fireEvent.change(within(sheet).getByRole('textbox', { name: 'What needs doing?' }), { target: { value: 'It prints only blue' } });
    fireEvent.click(within(sheet).getByRole('button', { name: 'Create' }));
    await wordsOf('It prints only blue');

    await press('Ask FLUJO');
    await wordsOf('Ticket - Printer.md');
    await typeAndEnter('Message', 'Can you help?');
    await openedChat();
    await waitUntil(() => flujo.ai.told.some(told => told.includes('Can you help?') && told.includes('It prints only blue')), { waitingFor: 'the ticket to reach the AI' });

    await openApp('/');
    await press('More for Printer');
    fireEvent.click(await found(() => screen.queryByRole('menuitem', { name: 'Delete ticket' }), 'the menu'));
    await isGone(() => screen.queryByText('It prints only blue'), 'the ticket');
    await press('Undo');
    await wordsOf('It prints only blue');
    await press('Mark as done');
    await isGone(() => screen.queryByText('It prints only blue'), 'the ticket that is done');

    await flujo.restart();
    await openApp('/');
    await press('See all tickets');
    await waitUntil(() => screen.queryByRole('dialog')?.textContent?.includes('Printer') === true, { waitingFor: 'the ticket in the list' });
  });

  it('shows the newest answers of automations, and how many more there are', async () => {
    const draft = { ...draftOf(), flowId: 'agent', trigger: { type: 'schedule' as const, cron: '0 3 1 1 *' } };
    for (const name of ['Mail', 'News', 'Weather', 'Prices', 'Backup']) {
      const { execution } = await plannedExecutionsService.create(inputOf({ ...draft, prompt: `Look at ${name}` }, name));
      flujo.ai.thinks = true;
      await plannedExecutionsService.runNow(execution!.id);
      await flujo.ai.goOn(`Look at ${name}`, `All about ${name}`);
    }
    await flujo.rest();
    await openApp('/');
    const news = await found(() => screen.queryByRole('region', { name: 'New answers' }), 'the new answers');
    await waitUntil(() => news.textContent?.includes('2 new') === true, { waitingFor: 'how many more there are' });
    for (const name of ['Backup', 'Prices', 'Weather']) expect(news).toHaveTextContent(`${name}All about ${name}`);
    await press(/^Backup/);
    await openedChat();
    await openApp('/');
    await waitUntil(() => screen.queryByRole('region', { name: 'New answers' })?.textContent?.includes('1 new') === true, { waitingFor: 'one fewer' });
    await follow('1 new');
    await isGone(() => window.location.search, 'the part of the list in the address');
  });

  it('offers the chats of another program until the person looked at them', async () => {
    const project = path.join(process.env.CLAUDE_CONFIG_DIR!, 'projects', 'garden');
    await fs.mkdir(project, { recursive: true });
    await fs.writeFile(path.join(project, '0b0b0b0b-0000-4000-8000-000000000001.jsonl'), [
      { type: 'user', uuid: 'u1', timestamp: '2026-04-01T10:00:00Z', message: { role: 'user', content: 'Plan the garden' } },
      { type: 'assistant', uuid: 'a1', parentUuid: 'u1', timestamp: '2026-04-01T10:00:05Z', message: { role: 'assistant', content: [{ type: 'text', text: 'Roses first' }] } },
    ].map(line => `${JSON.stringify(line)}\n`).join(''));
    await openApp('/');
    await press(/^Bring in your chats from/);
    const sheet = await found(() => screen.queryByRole('dialog', { name: 'Bring in chats' }), 'the choice of chats');
    fireEvent.click(await found(() => within(sheet).queryByText('Plan the garden'), 'the chat of the other program'));
    fireEvent.click(within(sheet).getByRole('button', { name: /^Bring in/ }));
    await waitUntil(async () => (await chatsHere()).some(({ title }) => title === 'Plan the garden'), { waitingFor: 'the chat to come' });
    await openApp('/');
    await linkOf(ON_THE_PHONE);
    expect(screen.queryByRole('button', { name: /^Bring in your chats from/ })).toBeNull();
  });
});

describe('everyday work that begins in Help', () => {
  it('asks the helper of FLUJO as every other chat, and leaves the next new chat as it was', async () => {
    await flujo.api().sendMessage('mine', { clientId: 'mine', text: 'My own chat', when: 'now', setup: { ...realSetup, level: 'ask' } });
    await flujo.rest();
    await flujo.part<typeof import('@/backend/services/flow/defaultAgent')>('backend/services/flow/defaultAgent').bringBackDefaultFlujoAgent();
    await openApp('/docs');
    await typeAndEnter('Ask FLUJO', 'How do I begin?');
    const chat = await openedChat();
    await flujo.rest();
    expect((await flujo.api().openChat(chat, {})).setup).toMatchObject({ answerer: { kind: 'agent', id: DEFAULT_FLUJO_AGENT_ID }, level: 'ask' });
    expect((await flujo.api().openChat(chat, {})).messages.map(textOf)).toEqual(['How do I begin?', 'Done.']);

    await openApp('/');
    await buttonOf(/Agent/);
    const { flowService } = flujo.part<typeof import('@/backend/services/flow')>('backend/services/flow');
    await flowService.saveFlow({ ...(await flowService.getFlow(DEFAULT_FLUJO_AGENT_ID))!, name: 'My helper' });
    await openApp('/docs');
    await typeAndEnter('Ask FLUJO', 'And now?');
    const next = await openedChat();
    await flujo.rest();
    expect((await flujo.api().openChat(next, {})).messages.map(textOf)).toEqual(['And now?', 'Done.']);
  });

  it('writes a report of this FLUJO that holds nothing of what was said', async () => {
    await send('secret');
    await flujo.rest();
    await openApp('/docs');
    await press('A report about this FLUJO, to send along');
    await press('Create report');
    const report = await found(() => screen.queryByRole<HTMLTextAreaElement>('textbox', { name: /^Report/ }), 'the report');
    expect(report.value).toMatch(/^ {2}Runs: [1-9]/m);
    expect(report.value).not.toContain('secret');
  });
});

describe('everyday looks at Usage', () => {
  const rowsOf = async (name: string) => within(await found(() => screen.queryByRole('table', { name }), `the table "${name}"`))
    .getAllByRole('rowheader').map(({ textContent }) => textContent);

  it('counts all chats with an AI alone as one row, which leads to their numbers and back', async () => {
    for (const chat of ['first', 'second']) {
      const answerer = { kind: 'ai', id: 'played', name: 'played' } as const;
      await flujo.api().sendMessage(chat, { clientId: chat, text: 'Ask the AI itself', when: 'now', setup: { ...realSetup, answerer } });
    }
    await send('with-an-agent');
    await flujo.rest();
    await openApp('/');
    await follow('Usage');
    fireEvent.click(await found(() => screen.queryByRole('tab', { name: 'By agent' }), 'the tab of the agents'));
    await linkOf('Agent');
    const names = await rowsOf('By agent');
    expect(names.filter(name => /Without an agent|Quick Chat|first|second/.test(name!))).toEqual(['Without an agent']);

    await follow('Without an agent');
    await wordsOf('Agent: Without an agent');
    await press('Single runs');
    const runs = await found(() => screen.queryAllByText('Without an agent · Done').length, 'the single runs');
    expect(runs).toBeGreaterThanOrEqual(2);
    await wordsOf(`${runs} of ${runs}`);
    expect(screen.queryByText(/^Agent ·/)).toBeNull();

    await press('Close');
    await isGone(() => screen.queryByRole('dialog'), 'the list');
    window.history.back();
    await found(() => screen.queryByRole('tab', { name: 'By agent', selected: true }), 'the table that was left');
    expect(await rowsOf('By agent')).toEqual(names);
  });
});

describe('everyday opens FLUJO for the phone', () => {
  const PASSWORD = 'a long word for a test';
  const reach = async () => (await fetch('/api/network-exposure')).json() as Promise<NetworkExposure>;

  it('asks for a first sign-in, says what is left to do, and closes again without leaving that sign-in', async () => {
    const isOver = keepSignIns();
    await openApp('/phone');
    await press('Open FLUJO for the home network');
    for (const field of ['Password', 'Repeat password']) {
      fireEvent.change(await found(() => screen.queryByLabelText(field), field), { target: { value: PASSWORD } });
    }
    await press('Turn on sign-in');
    await wordsOf(/FLUJO has to start again once for this/);
    expect(await reach()).toMatchObject({ chosen: 'network', active: 'localhost', isSignInSetUp: true });

    await openApp('/phone');
    await press('Close FLUJO for my home network again');
    await press('Close it');
    await waitUntil(async () => !(await reach()).isSignInSetUp, { waitingFor: 'the sign-in to go' });
    isOver();
    await openApp('/phone');
    await buttonOf('Open FLUJO for the home network');
    expect(await reach()).toMatchObject({ chosen: 'localhost', active: 'localhost' });
  });
});
