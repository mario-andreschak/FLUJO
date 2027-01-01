/**
 * @jest-environment ./jest.environment.jsdom.cjs
 * @jest-environment-options {"customExportConditions": ["node", "node-addons"]}
 */
import '../../jest.setup.jsdom';
import '../helpers/pageBesideRealServer';
import React from 'react';
import { act, cleanup, configure, fireEvent, render, screen, within } from '@testing-library/react';
import { letTheBrowserMeasure } from '../helpers/browserParts';
import { chooseOption } from '../helpers/chooseOption';
import { RealChatServer } from '../helpers/realChatServer';
import { stubMatchMedia } from '../helpers/scrollStub';
import { waitUntil } from '../helpers/waitFor';

jest.mock('next/link', () => jest.requireActual('../frontend/components/AgentWithMemory/addressBar').linkModule);

jest.setTimeout(180_000);

let flujo: RealChatServer;

beforeAll(async () => {
  // FLUJO answers whenever it is ready, not within an `act`.
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: false });
  configure({ getElementError: message => new Error(message?.split('\n')[0]) });
  letTheBrowserMeasure();
  stubMatchMedia(() => false);
  flujo = await RealChatServer.start();
});
afterEach(() => {
  cleanup();
  window.localStorage.clear();
});
afterAll(() => flujo.close());

/** Opens an address anew, as after a reload, or in the one window there is. */
async function open(address: string): Promise<void> {
  cleanup();
  window.history.replaceState(null, '', address);
  const { I18nProvider } = require('@/frontend/contexts/I18nContext') as typeof import('@/frontend/contexts/I18nContext');
  const { ThemeProvider } = require('@/frontend/contexts/ThemeContext') as typeof import('@/frontend/contexts/ThemeContext');
  const { AskFlujoProvider } = require('@/frontend/contexts/AskFlujoContext') as typeof import('@/frontend/contexts/AskFlujoContext');
  const { default: AgentWithMemory } = require('@/frontend/components/AgentWithMemory') as typeof import('@/frontend/components/AgentWithMemory');
  const { default: AgentsPage } = require('@/frontend/components/Agents/AgentsPage') as typeof import('@/frontend/components/Agents/AgentsPage');
  const { usePathname } = require('next/navigation') as typeof import('next/navigation');
  function Pages() {
    const id = /^\/personas\/([^/]+)$/.exec(usePathname())?.[1];
    return id ? <AgentWithMemory key={id} agentId={decodeURIComponent(id)} /> : <AgentsPage />;
  }
  await act(async () => { render(<I18nProvider><ThemeProvider><AskFlujoProvider><Pages /></AskFlujoProvider></ThemeProvider></I18nProvider>); });
}

async function found<Part>(find: () => Part | null | undefined, what: string): Promise<Part> {
  let part: Part | null | undefined;
  await waitUntil(() => Boolean(part = find()), { waitingFor: what });
  return part!;
}
const roleOf = (role: string, name: string | RegExp, within_: HTMLElement = document.body) => found(
  () => within(within_).queryAllByRole<HTMLInputElement>(role, { name })[0], `the ${role} "${name}"`);
const press = async (name: string | RegExp) => { fireEvent.click(await roleOf('button', name)); };
const words = (text: string | RegExp) => found(() => screen.queryAllByText(text)[0], `"${text}"`);
const gone = (text: string | RegExp) => waitUntil(() => screen.queryAllByText(text).length === 0, { waitingFor: `"${text}" to be gone` });
const fieldOf = (name: string | RegExp) => found(() => screen.queryAllByLabelText<HTMLInputElement>(name)[0], `the field "${name}"`);
const type = async (name: string | RegExp, value: string) => {
  const field = await fieldOf(name);
  fireEvent.change(field, { target: { value } });
  return field;
};
const tab = async (name: string) => { fireEvent.click(await roleOf('tab', name)); };
const from = async (menu: string | RegExp, item: string | RegExp) => {
  await press(menu);
  fireEvent.click(await roleOf('menuitem', item));
};

/** The agent works, and nothing else is on its way. */
async function atRest(): Promise<void> {
  await flujo.rest();
  const dispatcher = flujo.part<typeof import('@/backend/services/enduringAgents/personaDispatcher')>('backend/services/enduringAgents/personaDispatcher');
  await waitUntil(async () => {
    await dispatcher.reconcilePersonaFlowDispatches();
    return (await dispatcher.listPersonaFlowDispatches()).every(({ state }) => state !== 'queued' && state !== 'running');
  }, { waitingFor: 'the agents with memory to finish' });
  await flujo.rest();
}

async function makeAgent(name: string, mission: string): Promise<string> {
  await open('/flows?new=memory');
  await type('Name', name);
  await type('What is it there for?', mission);
  await press('Create');
  await roleOf('tab', 'Overview');
  return window.location.pathname;
}

/** Undo beside this message. */
async function undo(message: string | RegExp): Promise<void> {
  let part: HTMLElement | null = await words(message);
  while (part && !within(part).queryByRole('button', { name: 'Undo' })) part = part.parentElement;
  fireEvent.click(within(part!).getByRole('button', { name: 'Undo' }));
}
const idOf = (page: string) => page.split('/').pop()!;
const sheetIsClosed = () => waitUntil(() => screen.queryAllByRole('dialog').length === 0, { waitingFor: 'the sheet to close' });

async function addNote(text: string): Promise<void> {
  await press('Add a note');
  await type(/What should it know/, text);
  fireEvent.click(await roleOf('button', 'Add a note', await roleOf('dialog', 'Add a note')));
  await sheetIsClosed();
}

const askIn = (chat: string, page: string, text: string) => flujo.api().sendMessage(chat, {
  clientId: `${chat}-1`, text, when: 'now', setup: { answerer: { kind: 'memory', id: idOf(page), name: 'it' }, apps: [], level: 'never' },
});

async function isThinkingAbout(text: string): Promise<void> {
  await waitUntil(() => flujo.ai.isThinkingAbout(text), { waitingFor: `the AI to think about "${text}"` });
}

describe('an agent with memory on its pages', () => {
  beforeEach(() => { flujo.ai.thinks = true; });
  afterEach(async () => {
    flujo.ai.finishAll();
    await atRest();
  });

  it('is not lost when it is left unfinished, and is made from where it stopped after a restart', async () => {
    await open('/flows?new=memory');
    await type('Name', 'Una');
    await type('What is it there for?', 'Waters the plants.');
    await press('Close');
    await words(/not finished/);
    await flujo.restart();
    await open('/flows?show=memory');
    await press(/Go on/);
    await waitUntil(async () => (await fieldOf('Name')).value === 'Una', { waitingFor: 'the name that was typed' });
    expect(await fieldOf('What is it there for?')).toHaveValue('Waters the plants.');
    await press('Create');
    await roleOf('heading', 'Una');
    await words('Waters the plants.');
  });

  it('keeps notes that are corrected, brought back and kept always in mind, and answers with what they say now', async () => {
    const page = await makeAgent('Ada', 'Keeps the lab notes.');
    await tab('Memory');
    await addNote('The freezer stands in room 7.');
    await words('Remembered (1)');
    await from(/^More for The freezer/, 'Keep always in mind');
    await words('Always in mind (1)');
    fireEvent.click(await roleOf('link', /^The freezer stands/));
    await type(/What should it know/, 'The freezer stands in room 9.');
    await press('Close');
    await words('The freezer stands in room 9.');
    await flujo.restart();
    await open(`${page}?area=memory`);
    await words('Always in mind (1)');
    fireEvent.click(await roleOf('link', /^The freezer stands/));
    await press('Earlier texts (1)');
    await press('Bring back');
    await waitUntil(async () => (await fieldOf(/What should it know/)).value === 'The freezer stands in room 7.', { waitingFor: 'the earlier text in the field' });
    await press('Close');
    await from(/^More for The freezer/, 'Forget');
    await words('Forgotten (1)');
    await undo('1 note forgotten');
    await words('Always in mind (1)');
    await sheetIsClosed();
    await press('Add a note');
    await type(/What should it know/, 'Half a note');
    await press('Close');
    await undo('The note was not added');
    expect(await fieldOf(/What should it know/)).toHaveValue('Half a note');
    await type(/What should it know/, '');
    await press('Close');

    await press('Chat');
    const chat = await found(() => new URLSearchParams(window.location.search).get('conversation'), 'its chat');
    await flujo.api().sendMessage(chat, { clientId: 'ada', text: 'Remember that the lab closes at six.', when: 'now' });
    await isThinkingAbout('the lab closes at six');
    expect(flujo.ai.told.at(-1)).toContain('The freezer stands in room 7.');
    expect(flujo.ai.told.at(-1)).not.toContain('room 9');
    const note = { kind: 'semantic', scope: 'persona', confidence: 0.9, importance: 0.8 };
    await flujo.ai.goOn('the lab closes at six', [
      { name: 'remember', args: { ...note, content: 'The lab closes at six.', user_words: 'Remember that the lab closes at six.' } },
      { name: 'remember', args: { ...note, content: 'The person works late.' } },
      { name: 'remember', args: { ...note, content: 'The person likes tea.' } },
    ]);
    await isThinkingAbout('The person likes tea.');
    flujo.ai.finishAll();
    await atRest();
    await open(`${page}?area=memory`);
    await words(/the lab closes at six/);
    await words('Have a look (2)');
    await from(/^More for The person likes tea/, 'Forget');
    await undo('1 note forgotten');
    await words('Have a look (2)');
    await press('Choose all');
    await press('Keep (2)');
    await gone(/^Have a look/);
    await words('The person likes tea.');
  });

  it('keeps a note for a time, shows what says the opposite, and saves a correction whose first request got lost', async () => {
    await makeAgent('Dot', 'Knows the prices.');
    await tab('Memory');
    await press('Add a note');
    await type(/What should it know/, 'Discount is 10 percent.');
    await press('Only true for a time');
    await type('From', '2031-01-05');
    await type('Until', '2031-01-02');
    await words('The end lies before the beginning.');
    await type('Until', '2031-02-02');
    fireEvent.click(await roleOf('button', 'Add a note', await roleOf('dialog', 'Add a note')));
    await sheetIsClosed();
    await words(/from Jan 5.*until Feb 2/);
    await addNote('The discount is 10 percent.');
    await words('Remembered (2)');
    fireEvent.click(await roleOf('link', /^Discount is 10/));
    await type(/What should it know/, 'Discount is 12 percent.');
    flujo.way.cuts.push({ way: 'there', share: 0 });
    await press('Close');
    await words('Discount is 12 percent.');
    await words(/Says the opposite: “The discount is 10 percent\.”/);
    await type('Search the memory', '12 percent');
    await words('Remembered (1)');
  });

  it('works on its goal, keeps the limits, and is as it was when a stop is taken back', async () => {
    const page = await makeAgent('Gil', 'Runs the shop.');
    await press('Give it a goal');
    await type(/What should it do/, 'Keep the shop tidy');
    await press('Start');
    await flujo.ai.goOn('Keep the shop tidy', [{ name: 'report_activity_outcome', args: { resolution: 'succeeded', summary: 'Swept the floor.', next_action: 'Clean the window' } }]);
    await isThinkingAbout('Swept the floor.');
    flujo.ai.finishAll();
    await atRest();
    await words(/Swept the floor/);
    await tab('Tasks');
    await press('When it ends and how often it works');
    await type(/Break before it goes on/, '30');
    await type(/Times a day, at most/, '5');
    fireEvent.blur(await type(/Times in total, at most/, '7'));
    await words('Saved');
    await press('Pause');
    await words('Paused');
    await from('More for Keep the shop tidy', 'Stop this goal');
    await words('Done and stopped (1)');
    await undo(/was stopped$/);
    await words('Paused');
    await roleOf('button', 'Go on');
    await flujo.restart();
    await open(`${page}?area=tasks`);
    await words('Paused');
    await press('When it ends and how often it works');
    expect(await fieldOf(/Times in total, at most/)).toHaveValue(7);
    expect(await fieldOf(/Times a day, at most/)).toHaveValue(5);
    expect(await fieldOf(/Break before it goes on/)).toHaveValue(30);
    await from('More for Keep the shop tidy', 'Delete');
    await gone('Keep the shop tidy');
    await undo(/Keep the shop tidy.* deleted/);
    await words('Keep the shop tidy');
    flujo.ai.thinks = true;
    await press('Go on');
    await isThinkingAbout('Keep the shop tidy');
  });

  it('is changed on "Setup", where its parts carry its new name after it was renamed', async () => {
    const page = await makeAgent('Sue', 'Writes letters.');
    await tab('Setup');
    await words(/Sue Main agent/);
    await type('Name', 'Susan');
    await type(/What is it for/, 'Writes short letters.');
    await chooseOption(/What it may learn/, 'Nothing by itself');
    await chooseOption(/Language it answers in/, /Deutsch|German/);
    await words('Saved');
    await open(`${page}?area=setup`);
    await words(/Susan Main agent/);
    expect(await fieldOf(/What is it for/)).toHaveValue('Writes short letters.');
    await words('Nothing by itself');
    expect(screen.queryAllByText(/Sue/)).toEqual([]);
    await press('Add ability');
    await press('Own copy of Agent');
    await from(/More for Agent/, 'Remove');
    await undo(/Agent. removed/);
    await roleOf('button', /More for Agent/);
    await chooseOption(/Is it there for work/, /^Off/);
    await press('Turn on');
    await roleOf('button', 'Chat');
  });

  it('says that it waits for an answer as long as it does, also in the list and after a restart', async () => {
    const page = await makeAgent('Quin', 'Paints the house.');
    await askIn('quin', page, 'Paint the door');
    await words('Working');
    expect(screen.queryAllByText(/waits for its turn/)).toEqual([]);
    await flujo.ai.goOn('Paint the door', [{ name: 'question', args: { questions: [{ prompt: 'Which color?', options: ['Red', 'Blue'] }] } }]);
    await words('Waits for your answer');
    await gone('Working');
    await open('/flows?show=memory');
    await roleOf('link', /^Quin.*needs you/i);
    await flujo.restart();
    await open(page);
    await words('Waits for your answer');
    expect(await roleOf('link', 'Open chat')).toHaveAttribute('href', expect.stringContaining('quin'));
    const asked = (await flujo.api().needsYou()).matters.find(({ kind }) => kind === 'question')!;
    await flujo.api().answerMatter(asked.id, { action: 'answer', answers: [['Blue']] });
    await flujo.ai.goOn('Blue', 'Painted it blue.');
    await gone('Waits for your answer');
  });

  it('does its tasks, which are paused, stopped, done and deleted, and each of it can be taken back', async () => {
    await makeAgent('Tom', 'Keeps the house.');
    await tab('Tasks');
    await press('New task');
    await type(/What is to be done/, 'Order the paint');
    await press('Add task');
    await roleOf('dialog', 'Order the paint');
    await press('Close');
    await sheetIsClosed();
    await press('Start');
    await isThinkingAbout('Order the paint');
    await words('Working');
    await press('Pause');
    await words('Paused');
    await press('Go on');
    await isThinkingAbout('Order the paint');
    await words('Working');
    await from('More for Order the paint', 'Stop');
    await words('Done and stopped (1)');
    await undo(/was stopped$/);
    await words('Working');
    await press('Pause');
    await words('Paused');
    await from('More for Order the paint', 'Mark as done');
    await words('Done and stopped (1)');
    await undo(/is done$/);
    await words('Paused');
    await from('More for Order the paint', 'Delete');
    await words(/No tasks yet/);
    await from('More options', /Recently deleted/);
    await press('Restore');
    await words('Order the paint');
  });

  it('shows what it did, also after a restart, and only the chats that are still there', async () => {
    const page = await makeAgent('Hal', 'Answers.');
    for (const [chat, question, answer] of [['peru', 'The capital of Peru?', 'It is Lima.'], ['chile', 'The capital of Chile?', 'It is Santiago.']]) {
      flujo.ai.thinks = true;
      await askIn(chat, page, question);
      await flujo.ai.goOn(question, answer);
      flujo.ai.finishAll();
      await atRest();
    }
    await flujo.restart();
    await open(`${page}?area=history`);
    await words('It is Santiago.');
    await waitUntil(() => screen.queryAllByRole('button', { name: 'Details' }).length === 4, { waitingFor: 'all four entries' });
    fireEvent.click(screen.getAllByRole('button', { name: 'Details' }).at(-1)!);
    await words('What was asked');
    await words('The capital of Peru?');
    await chooseOption('Kind', 'Chat');
    await gone('Looked through a chat for things to remember');
    await type('Since', '2099-12-31');
    await words('Nothing matches.');
    await press('Show all again');
    await words('It is Lima.');
    await waitUntil(() => screen.queryAllByRole('link', { name: 'Open chat' }).length === 4, { waitingFor: 'the ways to the chats' });
    await fetch('/v1/chat/conversations/peru', { method: 'DELETE' });
    await waitUntil(() => screen.queryAllByRole('link', { name: 'Open chat' }).length === 3, { waitingFor: 'the deleted chat to be no longer linked' });
    await words('It is Lima.');
  });

  it('is deleted at once and comes back with everything, from its page and from "Recently deleted"', async () => {
    const page = await makeAgent('Del', 'Goes away.');
    await tab('Memory');
    await addNote('Keep this.');
    await from('More for Del', 'Delete agent');
    await words(/Del. was deleted/);
    await press('Bring it back');
    await words('Keep this.');
    await from('More for Del', 'Delete agent');
    await roleOf('button', 'Bring it back');
    await flujo.restart();
    await open('/flows?show=memory');
    await from('More for this list', /Recently deleted/);
    await press('Restore');
    await words('Nothing was deleted recently.');
    await open(`${page}?area=memory`);
    await words('Keep this.');
  });
});
