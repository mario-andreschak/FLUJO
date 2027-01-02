/**
 * @jest-environment ./jest.environment.jsdom.cjs
 * @jest-environment-options {"customExportConditions": ["node", "node-addons"]}
 */
/** What `docs/feature-map/automations.md` promises: the page in front of a real FLUJO, whose AI is played. */
import { clickEl, letPagesRun, showPage, typeValue, until, untilFound } from '../helpers/pageBesideServer';
import { randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { createElement } from 'react';
import { fireEvent, screen, within } from '@testing-library/react';
import { newAgent } from '@/frontend/components/Agents/create/newAgent';
import { calendarDayKey } from '@/frontend/components/automations/plan/dayCalendar';
import { addStep, makeStep } from '@/frontend/components/Agents/steps/stepEdits';
import type { PlannedExecution } from '@/shared/types/plannedExecution';
import {
  connectStdioApp, entryOf, flujo, newWorkFolder, nextId, pageFlowService, pagePlannedExecutions, PLAYED_MODEL, quietHour, restartFlujo, rowOf,
  scheduler, stageAutomations, waitForRuns,
} from '../helpers/automationsStage';
import { chooseOption } from '../helpers/chooseOption';

jest.setTimeout(180_000);

const writer = newAgent('Research Writer', { name: 'Write Step', model: PLAYED_MODEL, instructions: 'Answer concisely.' });
const byTime = { kind: 'schedule', summary: 'Schedule' } as const;
const theList = '/automation/triggers';
const beside = ({ id }: { id: string }) => `${theList}?automation=${id}`;

const agents = () => flujo.part<typeof import('@/backend/services/flow')>('backend/services/flow').flowService;
const allOf = async () => (await pagePlannedExecutions().list({ throwOnError: true })).executions.map(({ execution }) => execution);

const open = (address = theList) => {
  const { default: AutomationsPage } = require('@/frontend/components/automations/AutomationsPage') as typeof import('@/frontend/components/automations/AutomationsPage');
  return showPage(createElement(AutomationsPage), address);
};
const says = (words: string | RegExp, where: () => Element | undefined = () => document.body) =>
  until(() => Boolean(where()?.textContent?.match(words)), `the page to say ${words}`);
const rowSays = (name: string, words: string | RegExp) => says(words, () => rowOf(name));
const press = async (name: string | RegExp) => clickEl(await screen.findByRole('button', { name }));
const pick = async (menu: string, item: string | RegExp) => {
  await press(menu);
  await clickEl(await screen.findByRole('menuitem', { name: item }));
};
const sheet = () => screen.findByRole('dialog');

async function automate(name: string, more: Partial<PlannedExecution> = {}): Promise<PlannedExecution> {
  const { execution, error } = await pagePlannedExecutions().create({
    name, enabled: true, flowId: writer.id, prompt: `Work on ${name}`, trigger: { type: 'schedule', cron: `0 ${quietHour} * * *` }, ...more,
  });
  if (!execution) throw new Error(error);
  return execution;
}

/** It works until the test lets the AI go on about it. */
async function startsToWork(automation: PlannedExecution) {
  flujo.ai.thinks = true;
  const { completion: ended } = await scheduler().queueFire(automation, byTime);
  await until(() => flujo.ai.isThinkingAbout(automation.prompt), `${automation.name} to work`);
  return { ended };
}

async function waitInLine(automation: PlannedExecution, starts: number) {
  for (let start = 0; start < starts; start += 1) void scheduler().queueFire(automation, byTime);
  await until(async () => (await entryOf(automation.id)).status.waitingStarts === starts, `${starts} starts in line`);
}

async function agentWithMemory(name: string) {
  const { rolesService } = require('@/frontend/services/roles') as typeof import('@/frontend/services/roles');
  const { personasService } = require('@/frontend/services/personas') as typeof import('@/frontend/services/personas');
  const role = await rolesService.create({ name: nextId('Role'), prompt: 'Help and keep notes.' });
  const { persona } = await personasService.create({
    name, mission: 'Help and remember.', roleVersionId: role.currentVersionId, idempotencyKey: nextId('agent'),
  });
  return { persona, personasService };
}

/** An app that reports what happens. */
async function connectReportingApp(): Promise<string> {
  const name = nextId('reporting-app');
  const memory = path.join(await fs.realpath(process.env.FLUJO_DATA_DIR!), name);
  await fs.mkdir(memory);
  await connectStdioApp(name, { args: [path.resolve('__tests__/mcp/fixtures/eventSourceServer.mjs'), memory] });
  return name;
}

beforeAll(letPagesRun);
stageAutomations();
beforeAll(() => agents().saveFlow(writer));
afterEach(async () => {
  window.localStorage.clear();
  for (const { id } of await scheduler().listConfigs()) await scheduler().delete(id);
});

describe('the list', () => {
  it('says of each automation when it starts, who works, when it starts next and how it went, and what it used this month', async () => {
    const digest = await automate('Morning Digest');
    await scheduler().runNow(digest.id);
    await open(beside(digest));
    await rowSays('Morning Digest', /Every day at .* · Research Writer/);
    await rowSays('Morning Digest', /Next: /);
    await rowSays('Morning Digest', /Last: done/);
    expect(await screen.findByRole('link', { name: /^This month: .*\b1 run\b/ })).toHaveAttribute('href', expect.stringContaining(digest.id));
  });

  it('says which one works, which waits for it, which is off, and that all are paused', async () => {
    const alone = await automate('Works Alone', { superExclusive: true, startRestriction: 'exclusive' });
    const waiting = await automate('Waiting Follower');
    await automate('Switched Off One', { enabled: false });
    const { ended } = await startsToWork(alone);
    const { completion: goesOn } = await scheduler().queueFire(waiting, byTime);
    await open();
    await rowSays('Works Alone', /Working/);
    await rowSays('Waiting Follower', /Waits until “Works Alone” is done/);
    await rowSays('Switched Off One', /Switched off/);
    expect(flujo.ai.isThinkingAbout(waiting.prompt)).toBe(false);

    await flujo.ai.goOn(alone.prompt);
    await flujo.ai.goOn(waiting.prompt);
    expect([await ended, await goesOn]).toEqual([expect.objectContaining({ status: 'completed' }), expect.objectContaining({ status: 'completed' })]);
    await press('Pause all');
    await rowSays('Waiting Follower', /Paused/);
  });

  it('says that a run stands in the debugger until somebody lets it go on, also after FLUJO started again', async () => {
    const watched = await automate('Debugger Watch');
    await startsToWork(watched);
    const chat = async () => (await entryOf(watched.id)).now?.[0]?.conversationId;
    await until(async () => Boolean(await chat()), 'the chat of the run');
    const debug = async (what: string) => expect((await fetch(`/v1/chat/conversations/${await chat()}/debug/${what}`, { method: 'POST' })).status).toBe(200);
    await debug('attach');
    await flujo.ai.goOn(watched.prompt, 'Half of it.');
    await waitForRuns(watched.id, ([run]) => run?.pausedInDebugger === true, 'the run to stand in the debugger');

    const { unmount } = await open(beside(watched));
    await rowSays('Debugger Watch', /Needs you.*It stands in the debugger until you let it go on/);
    unmount();
    await restartFlujo();
    await open(beside(watched));
    await rowSays('Debugger Watch', /Needs you.*It stands in the debugger until you let it go on/);

    await debug('continue');
    await waitForRuns(watched.id, runs => runs.length === 1 && runs[0].status === 'completed', 'the run to end');
    await rowSays('Debugger Watch', /Last: done/);
    expect(rowOf('Debugger Watch')).not.toHaveTextContent('debugger');
  });

  it('finds an automation by its name, its start, its agent and its message', async () => {
    const analyst = newAgent('Special Analyst', { name: 'Analyze', model: PLAYED_MODEL, instructions: 'Analyze numbers.' });
    await agents().saveFlow(analyst);
    await automate('Alpha Ledger');
    await automate('Beta Orders', { flowId: analyst.id, prompt: 'Count the parcels', trigger: { type: 'webhook', token: randomUUID() } });
    await open();
    await rowSays('Beta Orders', /Special Analyst/);
    for (const [words, found, other] of [
      ['alpha led', 'Alpha Ledger', 'Beta Orders'],
      ['address is called', 'Beta Orders', 'Alpha Ledger'],
      ['special analyst', 'Beta Orders', 'Alpha Ledger'],
      ['parcels', 'Beta Orders', 'Alpha Ledger'],
    ]) {
      await typeValue(screen.getByRole('searchbox'), words);
      await until(() => Boolean(rowOf(found)) && !rowOf(other), `only ${found} for “${words}”`);
    }
  });
});

describe('a new automation', () => {
  it('says what is missing, names itself after its message and stands in the list at once', async () => {
    await open(`${theList}?add=1`);
    const form = within(await sheet());
    expect(await form.findByRole('button', { name: 'When it asks you: Ask when it matters' })).toBeInTheDocument();
    await until(() => form.getByRole<HTMLInputElement>('combobox', { name: 'Who answers' }).value !== '', 'who answers');
    await clickEl(form.getByRole('radio', { name: 'When files change' }));
    await clickEl(form.getByRole('button', { name: 'Create' }));
    expect(await form.findByRole('alert')).toHaveTextContent(/folder/);
    await clickEl(form.getByRole('radio', { name: 'At a set time' }));
    await typeValue(form.getByRole('textbox', { name: /Message/ }), 'Check all morning shipments.');
    await clickEl(form.getByRole('button', { name: 'Create' }));
    await rowSays('Check all morning shipments', /Every day at/);
  });

  it('shows the next three starts, and makes up by itself only for what starts once a day or less', async () => {
    await open(`${theList}?add=1`);
    const makesUp = () => screen.getByRole('checkbox', { name: /Make up for a start missed/ });
    await sheet();
    expect(makesUp()).toBeChecked();
    await chooseOption('How often', 'Every few minutes');
    expect(makesUp()).not.toBeChecked();
    await chooseOption('How often', 'Every month');
    await chooseOption('Day of the month', /First Monday/);
    expect(makesUp()).toBeChecked();
    await until(() => screen.queryAllByRole('status').some(({ textContent }) => textContent?.startsWith('Next:') && textContent.split(' · ').length === 3), 'three starts');
  });

  it('asks for a later time when its only start is over', async () => {
    await open(`${theList}?add=1`);
    await chooseOption('How often', 'Once');
    await says(/Next: /, () => screen.getByRole('status'));
    await typeValue(screen.getByLabelText('Day'), '2026-01-05');
    expect(await screen.findByText('Choose a time that is still to come.')).toBeInTheDocument();
  });

  it('offers for a report of an app only the ways it has, and sends chat messages into a chat by its address', async () => {
    const app = await connectReportingApp();
    await open(`${theList}?add=1`);
    const form = within(await sheet());
    await clickEl(form.getByRole('radio', { name: 'When an app reports something' }));
    await chooseOption('App', app);
    await chooseOption('What the app reports', 'message.received');
    await clickEl(form.getByRole('button', { name: 'How the reports arrive' }));
    const way = await form.findByRole('combobox', { name: 'Way' });
    const chosen = way.textContent!;
    fireEvent.mouseDown(way);
    const ways = (await screen.findAllByRole('option')).map(({ textContent }) => textContent);
    expect(ways).toHaveLength(2);
    expect(ways).toContain(chosen);
    await clickEl(screen.getAllByRole('option')[0]);

    await clickEl(form.getByRole('switch', { name: 'Take chat messages instead of reports' }));
    await says(/while FLUJO or the app is off gets lost/);
    const chat = form.getByRole('textbox', { name: 'Send it into a chat that is working' });
    await typeValue(chat, `${flujo.address}/chat?conversation=target-chat-99`);
    expect(chat).toHaveValue('target-chat-99');
    await flujo.withApps(apps => apps.deleteServerConfig(app));
  });

  it('names the apps that are switched off or do not answer, and opens them beside the form', async () => {
    await connectStdioApp('QuietCalendar', { disabled: true });
    await connectStdioApp('SilentMailer', { args: ['-e', 'process.exit(1)'] });
    await open(`${theList}?add=1`);
    const form = within(await sheet());
    await clickEl(form.getByRole('radio', { name: 'When something is new in an app' }));
    await chooseOption('App', /SilentMailer.*does not answer/);
    await chooseOption('App', /QuietCalendar.*switched off/);
    const way = await form.findByRole('link', { name: 'Open QuietCalendar' });
    expect(way).toHaveAttribute('href', '/mcp?server=QuietCalendar');
    expect(way).toHaveAttribute('target', '_blank');
    await flujo.withApps(async apps => { for (const app of ['QuietCalendar', 'SilentMailer']) await apps.deleteServerConfig(app); });
  });

  it('works with the chosen ability of an agent with memory', async () => {
    const invoices = newAgent('Invoice Ability', { name: 'Invoice Step', model: PLAYED_MODEL, instructions: 'Handle invoices in euros.' });
    await agents().saveFlow(invoices);
    const { persona, personasService } = await agentWithMemory('Skilled Agent');
    await personasService.addBehavior(persona.id, { sourceFlowRef: invoices.id, mode: 'shared' });
    await open(`${theList}?add=1`);
    const form = within(await sheet());
    await chooseOption('Who answers', /Skilled Agent/);
    await chooseOption('What it should use', 'Invoice Ability');
    await typeValue(form.getByRole('textbox', { name: /Message/ }), 'Sort the March bills');
    await clickEl(form.getByRole('button', { name: 'Create' }));
    await until(async () => (await allOf()).length === 1, 'the new automation');
    await scheduler().runNow((await allOf())[0].id);
    await until(() => flujo.ai.told.some(told => told.includes('Sort the March bills') && told.includes('Handle invoices in euros.')), 'the ability at work');
  });
});

describe('what starts it', () => {
  it('a website that changed is tried again until the run succeeds, and the page says so after three failures', async () => {
    let words = 'version-1';
    const site = createServer((_request, response) => { response.end(words); });
    await new Promise<void>(resolve => { site.listen(0, '127.0.0.1', resolve); });
    try {
      const watch = await automate('Website Watcher', {
        trigger: { type: 'url-watch', url: `http://127.0.0.1:${(site.address() as AddressInfo).port}/`, cron: '* * * * * *' },
      });
      const { loadExecutionState } = flujo.part<typeof import('@/backend/services/scheduler/state')>('backend/services/scheduler/state');
      await until(async () => Boolean((await loadExecutionState(watch.id)).lastHash), 'the first look at the website');
      flujo.ai.thinks = true;
      words = 'version-2';
      for (let failures = 0; failures < 3; failures += 1) await flujo.ai.goOn(watch.prompt, { refusal: 'Bad request' });
      await until(async () => (await entryOf(watch.id)).status.startProblem?.kind === 'keeps-failing', 'three failures');
      await open();
      await rowSays('Website Watcher', /It failed 3 times\. FLUJO keeps trying, with longer pauses/);
    } finally {
      await new Promise(resolve => { site.close(resolve); });
    }
  });

  it('the finished work of an agent with memory starts the next one, sorting its notes does not', async () => {
    const { persona, personasService } = await agentWithMemory('Memory Worker');
    const { core, coreFlowRef } = await personasService.getComposition(persona.id);
    const first = await automate('Memory Upstream', { personaId: persona.id, flowId: core?.effectiveFlowRef ?? coreFlowRef ?? '' });
    const next = await automate('After Memory', { trigger: { type: 'flow-event', source: { personaId: persona.id }, on: ['completed'] } });
    await scheduler().runNow(first.id);
    await waitForRuns(next.id, runs => runs.some(({ status }) => status === 'completed'));
    const { listPersonaFlowDispatches, reconcilePersonaFlowDispatches } =
      flujo.part<typeof import('@/backend/services/enduringAgents/personaDispatcher')>('backend/services/enduringAgents/personaDispatcher');
    await until(async () => {
      await reconcilePersonaFlowDispatches();
      return (await listPersonaFlowDispatches(persona.id)).some(({ admission, state }) => admission.kind === 'maintenance' && state === 'completed');
    }, 'the notes to be sorted');
    await flujo.rest();
    expect((await pagePlannedExecutions().loadRuns(next.id))?.runs).toHaveLength(1);
  });

  it('another program tells the agent what it sent together with the message', async () => {
    const token = randomUUID();
    const shipments = await automate('Shipments', { trigger: { type: 'webhook', token } });
    const { status } = await fetch(`/api/webhooks/${shipments.id}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Flujo-Token': token }, body: JSON.stringify({ shipment: 'SHP-7788' }),
    });
    expect(status).toBe(202);
    await waitForRuns(shipments.id, runs => runs.some(run => run.status === 'completed'));
    expect(flujo.ai.told.some(told => told.includes(shipments.prompt) && told.includes('SHP-7788'))).toBe(true);
  });
});

describe('one automation', () => {
  it('names every rule that somebody set', async () => {
    const folder = await newWorkFolder(nextId('rules-folder'));
    await open(beside(await automate('All Rules', {
      workFolder: folder, given: { instructions: 'Write in euros.' }, aiGate: { mode: 'llm-gate', modelId: PLAYED_MODEL.id, condition: 'Invoices arrived' },
      tell: 'problems', overlapStrategy: 'skip', startRestriction: 'exclusive', superExclusive: true,
    })));
    for (const rule of [path.basename(folder), 'Write in euros.', 'Invoices arrived', /something is wrong/, /left out/, /other automations wait while it works/]) await says(rule);
  });

  it('is copied with its folder and switched off, but with a secret address of its own', async () => {
    const token = randomUUID();
    const original = await automate('Order Desk', { enabled: false, folder: 'Finance', trigger: { type: 'webhook', token } });
    await open(beside(original));
    await pick('More for Order Desk', 'Duplicate');
    await clickEl(within(await sheet()).getByRole('button', { name: 'Create' }));
    await until(async () => (await allOf()).length === 2, 'the copy');
    const copy = (await allOf()).find(({ id }) => id !== original.id)!;
    expect(copy).toMatchObject({ enabled: false, folder: 'Finance', trigger: { type: 'webhook', token: expect.any(String) } });
    expect(copy.trigger).not.toMatchObject({ token });
  });

  it('is deleted at once while its run goes on, and comes back with Undo', async () => {
    const working = await automate('Deleted Midway');
    const { ended } = await startsToWork(working);
    await open(beside(working));
    await pick('More for Deleted Midway', 'Delete');
    expect(await screen.findByRole('button', { name: 'Stop it' })).toBeInTheDocument();
    await until(async () => (await allOf()).length === 0, 'the automation to be gone');
    await press('Undo');
    await until(async () => (await allOf()).length === 1, 'the automation to be back');
    await flujo.ai.goOn(working.prompt);
    expect(await ended).toMatchObject({ status: 'completed' });
  });

  it('skips its next start or pauses, and goes on with Undo', async () => {
    const daily = await automate('Skippable');
    const next = async () => (await entryOf(daily.id)).status.nextRun!;
    const before = await next();
    await open(`${theList}?view=day&day=${calendarDayKey(Date.parse(before))}`);
    await pick('Skip or pause “Skippable”', /^Skip the next start \(/);
    await until(async () => await next() > before, 'the start after the next one');
    await press('Undo');
    await until(async () => await next() === before, 'the next start again');
    await pick('Skip or pause “Skippable”', /^Pause until/);
    await clickEl(within(await sheet()).getByRole('button', { name: /^Pause/ }));
    await until(async () => Boolean((await entryOf(daily.id)).execution.pausedUntil), 'the pause');
  });

  it.each([
    ['its switch', () => clickEl(screen.getByRole('switch', { name: 'Switched on' }))],
    ['the bar for several', async () => {
      await pick('More for this list', 'Choose several');
      await press('Choose all');
      await press('Switch off');
    }],
  ])('keeps its pause when it was switched off with %s and Undo brings it back', async (_what, switchOff) => {
    const pausedUntil = new Date(Date.now() + 3 * 24 * 60 * 60_000).toISOString();
    const resting = await automate('Resting', { pausedUntil });
    await open(beside(resting));
    await says(/Paused until/);
    await switchOff();
    await until(async () => !(await entryOf(resting.id)).execution.enabled, 'it to be off');
    await press('Undo');
    await until(async () => (await entryOf(resting.id)).execution.enabled, 'it to be on again');
    expect((await entryOf(resting.id)).execution).toMatchObject({ pausedUntil });
    await says(/Paused until/);
  });

  it('loses its waiting starts with one click, gets them back with Undo, and FLUJO can do the same', async () => {
    const busy = await automate('Busy Line');
    await startsToWork(busy);
    await waitInLine(busy, 2);
    const { id } = busy;
    const inLine = async () => (await entryOf(id)).status.waitingStarts;
    await open(beside(busy));
    await rowSays('Busy Line', /2 starts waiting since /);
    await press(/Clear them/);
    await until(async () => await inLine() === 0, 'an empty line');
    await says('Cleared by hand while it was waiting');
    await press('Undo');
    await until(async () => await inLine() === 2, 'both starts again');
    const { internalCallTool } = flujo.part<typeof import('@/backend/services/mcp/internalTools')>('backend/services/mcp/internalTools');
    expect(JSON.stringify(await flujo.withApps(apps => internalCallTool(apps, 'clear_waiting_starts', { execution: 'Busy Line' })))).toContain('\\"cleared\\": 2');
    expect(await inLine()).toBe(0);
  });

  it('comes back from "Recently deleted" with its runs and the starts that waited', async () => {
    const kept = await automate('Restorable');
    const { ended } = await startsToWork(kept);
    await waitInLine(kept, 1);
    await pagePlannedExecutions().setPaused(true);
    await flujo.ai.goOn(kept.prompt);
    await ended;
    await open();
    await rowSays('Restorable', /1 start waiting/);
    await pick('More for Restorable', 'Delete');
    await press('Recently deleted');
    const gone = within((await within(await sheet()).findByText('Restorable')).parentElement!.parentElement!);
    expect(gone.getByRole('button', { name: 'Delete for good' })).toBeInTheDocument();
    expect(gone.getByText(/Kept until/)).toBeInTheDocument();
    await clickEl(gone.getByRole('button', { name: 'Restore' }));
    await until(async () => (await allOf()).length === 1, 'the automation to be back');
    expect((await pagePlannedExecutions().loadRuns(kept.id))?.runs).toHaveLength(1);
    expect((await entryOf(kept.id)).status.waitingStarts).toBe(1);
  });
});

it('"Pause all" keeps the starts in line, and "Go on" lets them run', async () => {
  const line = await automate('Long Line');
  const { ended: first } = await startsToWork(line);
  const { completion: second } = await scheduler().queueFire(line, byTime);
  await open();
  await rowSays('Long Line', /1 start waiting/);
  await press('Pause all');
  await says('All automations are paused.');
  await until(async () => (await pagePlannedExecutions().list({ throwOnError: true })).paused, 'the pause');
  await flujo.ai.goOn(line.prompt);
  await first;
  const { completion: third } = await scheduler().queueFire(line, byTime);
  await until(async () => (await entryOf(line.id)).status.waitingStarts === 2, 'two starts in line');
  flujo.ai.thinks = false;
  await press('Go on');
  expect([await second, await third]).toEqual([expect.objectContaining({ status: 'completed' }), expect.objectContaining({ status: 'completed' })]);
});

describe('the runs', () => {
  it('say what a run waits for while the AI does not answer, and stop it', async () => {
    const calling = await automate('Patient Caller');
    const { ended } = await startsToWork(calling);
    await open(beside(calling));
    const runs = within(await screen.findByRole('region', { name: 'Last runs' }));
    await until(async () => {
      if (flujo.ai.isThinkingAbout(calling.prompt)) await flujo.ai.goOn(calling.prompt, { refusal: 'Overloaded', status: 503 });
      return Boolean(runs.queryByText(/The AI does not answer\. Next try: /));
    }, 'the next try');
    expect(runs.getByRole('link', { name: 'Open the chat' })).toBeInTheDocument();
    await clickEl(runs.getByRole('button', { name: 'Stop' }));
    expect(await ended).toMatchObject({ reason: { kind: 'stopped' } });
  });

  it('go back to the first one with "Show more", and open with what started them and what came out', async () => {
    const history = await automate('Long History');
    flujo.ai.thinks = true;
    for (let count = 1; count <= 7; count += 1) {
      const ended = scheduler().runNow(history.id);
      await flujo.ai.goOn(history.prompt, count === 1 ? { refusal: 'Broken request 9912' } : `Answer number ${count}`);
      await ended;
    }
    await open(beside(history));
    const runs = within(await screen.findByRole('region', { name: 'Last runs' }));
    await runs.findByText(/Answer number 7/);
    expect(runs.queryByRole('button', { name: /Failed/ })).toBeNull();
    await clickEl(runs.getByRole('button', { name: 'Show more' }));
    await clickEl(runs.getByRole('button', { name: /Answer number 2/ }));
    expect(within(await sheet()).getByRole('region', { name: 'Result' })).toHaveTextContent('Answer number 2');
    await says('Started by hand');
    await clickEl(within(await sheet()).getAllByRole('button', { name: 'Close' })[0]);
    await until(() => !screen.queryByRole('dialog'), 'the run to close');
    await clickEl(runs.getByRole('button', { name: /Failed/ }));
    await clickEl(within(await sheet()).getByRole('button', { name: 'Details' }));
    await says('Broken request 9912');
  });

  it('carry the name of the automation as chats, which say why they ran and when they run next', async () => {
    const orders = await automate('Overnight Orders');
    const { record } = await scheduler().runNow(orders.id);
    const { row, messages } = await flujo.api().openChat(record!.conversationId, { limit: 50 });
    expect(row.title).toBe('Overnight Orders');
    const { MessageView } = require('@/frontend/chat/talk/MessageView') as typeof import('@/frontend/chat/talk/MessageView');
    const { TalkContext } = require('@/frontend/chat/talk/talkContext') as typeof import('@/frontend/chat/talk/talkContext');
    const nothing = () => undefined;
    await showPage(createElement(TalkContext.Provider, {
      value: { unfolded: new Set<string>(), onReadHelper: nothing, onUnfold: nothing, onAction: nothing, onOpenVersion: nothing },
    }, createElement(MessageView, { message: messages.find(({ role }) => role === 'user')!, as: 'request' })), '/chat');
    await says(/Started by hand · Next: /);
    await says(orders.prompt);
    expect(screen.getByText('Details').closest('details')).not.toHaveAttribute('open');
  });

  it('list the problems a step reported, with the way to their tickets', async () => {
    const reporting = await automate('Reporting', { tell: 'always' });
    const { ended } = await startsToWork(reporting);
    await flujo.ai.goOn(reporting.prompt, [
      { name: 'report_problem', args: { kind: 'tool_failure', detail: 'The shop timed out twice.', can_continue: true } },
    ]);
    await flujo.ai.goOn(reporting.prompt);
    await ended;
    await open(beside(reporting));
    await clickEl(await within(await screen.findByRole('region', { name: 'Last runs' })).findByRole('button', { name: /1 problem reported/ }));
    const run = within(await sheet());
    expect(await run.findByText(/The shop timed out twice\./)).toBeInTheDocument();
    expect(run.getByRole('link', { name: 'Show the tickets' })).toHaveAttribute('href', '/?tickets=problem-report');
  });

  it('say that a step used all its rounds, and show its summary', async () => {
    const bounded = addStep(pageFlowService().createNewFlow('Bounded Agent'), makeStep('process', {
      label: 'Bounded Step', properties: { boundModel: PLAYED_MODEL.id, modelName: PLAYED_MODEL.name, maxTurns: 1 },
    }));
    await agents().saveFlow(bounded);
    const limited = await automate('Limited', { flowId: bounded.id });
    const { ended } = await startsToWork(limited);
    await flujo.ai.goOn(limited.prompt, [{ name: 'report_problem', args: { kind: 'other', detail: 'Round one.', can_continue: true } }]);
    await flujo.ai.goOn(limited.prompt, 'Step A is done, step B remains.');
    await ended;
    await open(beside(limited));
    await clickEl(await within(await screen.findByRole('region', { name: 'Last runs' })).findByRole('button', { name: /Stopped at its limit/ }));
    const run = within(await sheet());
    expect(await run.findByText(/A step used all its rounds, so FLUJO asked it to sum up what it did and what is left\./)).toBeInTheDocument();
    expect(run.getByRole('region', { name: 'Result' })).toHaveTextContent('Step A is done, step B remains.');
  });
});

describe('what is wrong', () => {
  it('leads to the app that is off or missing, also while the automation is switched off', async () => {
    await connectStdioApp('TeamChat', { disabled: true });
    const missing = await automate('Needs A Lost App', { enabled: false, given: { apps: [{ server: 'vanished-crm' }] } });
    const off = await automate('Needs The Team Chat', { given: { apps: [{ server: 'TeamChat' }] } });
    const { unmount } = await open(beside(missing));
    await says(/vanished-crm.*is missing/);
    expect(screen.getByRole('button', { name: 'Choose another app' })).toBeInTheDocument();
    unmount();
    await open(beside(off));
    expect(await screen.findByRole('link', { name: 'Open TeamChat' })).toHaveAttribute('href', '/mcp?server=TeamChat');
    await flujo.withApps(apps => apps.deleteServerConfig('TeamChat'));
  });

  it('asks the person, or fails where nobody may be asked', async () => {
    const app = nextId('approval-app');
    await connectStdioApp(app);
    const careful = newAgent('Careful Agent', {
      name: 'App Step', model: PLAYED_MODEL, instructions: 'Use echo when asked.', apps: [{ server: app, name: app, tools: ['echo'] }],
    });
    await agents().saveFlow(careful);
    const { encodeToolName } = flujo.part<typeof import('@/backend/execution/flow/handlers/toolNamespace')>('backend/execution/flow/handlers/toolNamespace');
    const useApp = [{ name: encodeToolName(app, 'echo'), args: { message: 'hi' } }];
    const asking = await automate('Asks First', { flowId: careful.id, approvalPolicy: 'pause' });
    await startsToWork(asking);
    await flujo.ai.goOn(asking.prompt, useApp);
    const alone = await automate('Nobody There', { flowId: careful.id, approvalPolicy: 'fail' });
    const { ended } = await startsToWork(alone);
    await flujo.ai.goOn(alone.prompt, useApp);
    expect(await ended).toMatchObject({ reason: { kind: 'had-to-ask' } });
    await open(beside(asking));
    await rowSays('Asks First', /Needs you/);
    expect((await screen.findAllByRole('link', { name: 'Open the chat' }))[0]).toBeInTheDocument();
    await rowSays('Nobody There', /Failed.*nobody/);
  });

  it('says of a used-up AI what a chat says, and offers another one beside the next start', async () => {
    const poor = await automate('Out Of Credit', { flowId: '', modelId: PLAYED_MODEL.id });
    const { ended } = await startsToWork(poor);
    await flujo.ai.goOn(poor.prompt, { refusal: 'You exceeded your current quota, please check your plan and billing details.', status: 402 });
    await ended;
    await open(beside(poor));
    await rowSays('Out Of Credit', /Failed/);
    await rowSays('Out Of Credit', /Next: /);
    await says(/No credit left at/);
    expect([...screen.queryAllByRole('button', { name: 'Use another AI' }), ...screen.queryAllByRole('link', { name: 'Use another AI' })]).not.toHaveLength(0);
  });
});

describe('the day and the map', () => {
  it('show what ran above now, and lead from day to day', async () => {
    const daily = await automate('Ran Today');
    await scheduler().runNow(daily.id);
    await automate('Every Five Minutes', { trigger: { type: 'schedule', cron: '*/5 * * * *' } });
    await automate('Waits For A Call', { trigger: { type: 'webhook', token: randomUUID() } });
    await open(`${theList}?view=day`);
    for (const name of ['Today', 'Start when something happens']) expect(await screen.findByRole('heading', { name })).toBeInTheDocument();
    await says(/Ran Today.*Now,/);
    // Late in the evening only few starts are left today, so the whole next day shows what starts often.
    await press('Next day');
    for (const name of ['Starts on this day', 'Many times a day']) expect(await screen.findByRole('heading', { name })).toBeInTheDocument();
    expect(window.location.search).toContain('day=');
    await press('Today');
    expect(await screen.findByRole('heading', { name: 'Today' })).toBeInTheDocument();
    await press('Previous day');
    expect(await screen.findByRole('heading', { name: 'Ran on this day' })).toBeInTheDocument();
  });

  it('lead from a planned start to its automation, and from a run that failed to what helps and to the map', async () => {
    const first = await automate('Upstream', { flowId: '', modelId: PLAYED_MODEL.id });
    await automate('Downstream', { trigger: { type: 'flow-event', source: { executionId: first.id }, on: ['completed'] } });
    flujo.ai.refusesWith = 'Temporary overload';
    await scheduler().runNow(first.id);
    const { unmount } = await open(`${theList}?view=day`);
    await press('Next day');
    await screen.findByRole('heading', { name: 'Starts on this day' });
    await clickEl((await screen.findAllByRole('button', { name: /^(?!Skip).*Upstream/ }))[0]);
    expect(await screen.findByRole('heading', { level: 2, name: 'Upstream' })).toBeInTheDocument();
    unmount();

    await open(`${theList}?view=day`);
    await clickEl(await untilFound(() => screen.queryAllByRole('button', { name: /Upstream.*Failed|Failed.*Upstream/ })[0], 'the run that failed'));
    const run = within(await sheet());
    await until(() => Boolean(run.queryByRole('button', { name: 'Use another AI' }) ?? run.queryByRole('link', { name: 'Use another AI' })), 'another AI');
    await clickEl(run.getByRole('button', { name: 'Upstream' }));
    await pick('More for Upstream', 'Show on the map');
    await says(/What follows from “Upstream”/);
  });

  it('share the choice between everything, what was made here and one package', async () => {
    const packaged = newAgent('Packaged Agent', { name: 'Packaged Step', model: PLAYED_MODEL, instructions: 'Run.' });
    await agents().saveFlow(packaged);
    const delivered = await automate('Delivered', { flowId: packaged.id });
    const { packageService } = require('@/frontend/services/packages') as typeof import('@/frontend/services/packages');
    const id = nextId('filter-package');
    const { package: manifest } = await packageService.build(
      { flowIds: [packaged.id], mcpServerNames: [], plannedExecutionIds: [delivered.id] }, { id, name: 'Shared Package', version: '1.0.0' },
    );
    await scheduler().delete(delivered.id);
    await agents().deleteFlow(packaged.id);
    const install = async (agreed: object) => (await fetch('/api/packages/install', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ source: 'file', manifest, ...agreed }),
    })).json() as Promise<{ reviewDigest: string }>;
    const { reviewDigest } = await install({ consentGranted: false });
    await install({ consentGranted: true, reviewDigest });
    const local = await automate('Made Here');
    await automate('Chained', { trigger: { type: 'flow-event', source: { executionId: local.id }, on: ['completed'] } });

    await open(`${theList}?view=day&day=${calendarDayKey(Date.parse((await entryOf(local.id)).status.nextRun!))}`);
    fireEvent.mouseDown(await screen.findByRole('combobox', { name: 'Show' }));
    expect((await screen.findAllByRole('option')).map(({ textContent }) => textContent)).toEqual(['Everything', 'Made here', 'Shared Package']);
    await clickEl(screen.getByRole('option', { name: 'Made here' }));
    expect(await screen.findAllByRole('button', { name: /Made Here/ })).not.toHaveLength(0);
    await clickEl(screen.getByRole('tab', { name: 'Map' }));
    expect(await screen.findByRole('combobox', { name: 'Show' })).toHaveTextContent('Made here');
    await fetch(`/api/packages/${id}`, { method: 'DELETE' });
  });
});
