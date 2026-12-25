/** An agent with memory has an inbox of its own. Its chat takes messages in the same safe step as every other chat. */
import { randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import type { SharedState } from '@/backend/execution/flow/types';
import type { ChatSetup, SendMessage } from '@/shared/types/chatPage';
import type { StorageKey } from '@/shared/types/storage';
import { RealChatServer, realSetup } from '../helpers/realChatServer';
import { waitUntil } from '../helpers/waitFor';

jest.setTimeout(120_000);

let flujo: RealChatServer;
const policies = ['queue', 'related_only', 'allow_urgent'] as const;
const setups = {} as Record<(typeof policies)[number], ChatSetup>;
async function newJim(idempotencyKey: string, more: object = {}): Promise<ChatSetup> {
  const { TEST_ROLE_VERSION_ID } = require('../enduringAgents/fixtures/personaFactory') as typeof import('../enduringAgents/fixtures/personaFactory');
  const made = await fetch('/v1/personas', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'Jim', roleVersionId: TEST_ROLE_VERSION_ID, idempotencyKey, ...more }),
  });
  const { persona } = await made.json() as { persona: { id: string; name: string } };
  return { answerer: { kind: 'memory', id: persona.id, name: persona.name }, apps: [], level: 'never' };
}

const withoutUpkeep = { autonomyLevel: 'locked' };

beforeAll(async () => {
  flujo = await RealChatServer.start();
  const { passphrase, unlockPrivateFixtureInCurrentWorkspace } = require('../utils/privateProfileFixture') as typeof import('../utils/privateProfileFixture');
  const { ensureTestRole } = require('../enduringAgents/fixtures/personaFactory') as typeof import('../enduringAgents/fixtures/personaFactory');
  await unlockPrivateFixtureInCurrentWorkspace();
  flujo.passphrase = passphrase;
  await ensureTestRole();
  for (const interruptionPolicy of policies) setups[interruptionPolicy] = await newJim(interruptionPolicy, { interruptionPolicy });
});
afterEach(async () => {
  flujo.ai.finishAll();
  await flujo.rest();
  await dispatcher().reconcilePersonaFlowDispatches();
});
afterAll(() => flujo.close());

const dispatcher = () =>
  flujo.part<typeof import('@/backend/services/enduringAgents/personaDispatcher')>('backend/services/enduringAgents/personaDispatcher');

let chat: string;
let setup: ChatSetup;
const send = (clientId: string, more: Partial<SendMessage> = {}, to = chat) =>
  flujo.api().sendMessage(to, { clientId, text: `${clientId} for Jim`, when: 'after', setup, ...more });
const open = () => flujo.api().openChat(chat, {});
const said = async () => (await open()).messages.filter(({ role }) => role === 'user').map(({ id }) => id);
const waiting = async () => (await open()).outbox.map(({ clientId, state }) => `${clientId} ${state}`);
const isSaid = (...ids: string[]) => waitUntil(async () => (await said()).join() === ids.join(), { waitingFor: `${ids.join()} in the talk` });
const isThinkingAbout = (text: string) => waitUntil(() => flujo.ai.isThinkingAbout(text), { waitingFor: `Jim to think about ${text}` });

it.each(policies)('takes each message once, now or when its work is done (%s)', async policy => {
  chat = `with-jim-${policy}`;
  setup = setups[policy];
  flujo.ai.thinks = true;
  await send('first');
  await isSaid('first');
  expect((await open()).setup.answerer).toEqual({ kind: 'memory', id: setup.answerer.id, name: 'Jim' });
  await isThinkingAbout('first for Jim');
  await send('later');
  await send('back');
  await send('now', { when: 'now' });
  await send('now', { when: 'now' });
  await flujo.api().deleteMessage(chat, 'back');
  expect((await open()).outbox.map(({ clientId }) => clientId)).toContain('later');
  flujo.ai.finishAll();
  await waitUntil(async () => (await said()).length === 3 && (await open()).outbox.length === 0, { waitingFor: 'all messages in the talk' });
  await flujo.rest();
  expect(await said()).toEqual(['first', 'now', 'later']);
  expect((await send('later')).entry.state).toBe('delivered');
  expect(await said()).toHaveLength(3);
});

/** The message lies in the inbox of the agent from now on, and its chat still shows it as waiting. */
const isInHisInbox = () => waitUntil(async () => (await dispatcher().listPersonaFlowDispatches(setup.answerer.id))
  .some(({ state, flowInput, mailboxItemId }) => state === 'queued' && mailboxItemId && flowInput?.conversationId === chat), { waitingFor: 'the message in the inbox of Jim' });

const change = async (method: 'PATCH' | 'DELETE', body: unknown) => {
  const answer = await fetch(`/v1/personas/${setup.answerer.id}`, {
    method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  expect(answer.status).toBe(200);
};
const turn = (lifecycleState: 'disabled' | 'idle') => change('PATCH', { lifecycleState });

describe.each(['queue', 'related_only'] as const)('a message that waits for him while he is switched off (%s)', policy => {
  let tests = 0;

  beforeEach(async () => {
    tests += 1;
    chat = `off-${policy}-${tests}`;
    setup = setups[policy];
    await send('hello');
    await isSaid('hello');
    await flujo.rest();
    await dispatcher().reconcilePersonaFlowDispatches();
    await turn('disabled');
    await send('waits');
    await isInHisInbox();
    await send('second');
    expect(await waiting()).toEqual(['waits waiting', 'second waiting']);
  });
  afterEach(() => turn('idle'));

  it('comes to him once, also after a restart', async () => {
    await flujo.restart();
    expect(await waiting()).toEqual(['waits waiting', 'second waiting']);
    await turn('idle');
    await isSaid('hello', 'waits', 'second');
    await flujo.rest();
    expect(await said()).toEqual(['hello', 'waits', 'second']);
    expect(await waiting()).toEqual([]);
  });

  it('goes on waiting after Stop until the person says something', async () => {
    await flujo.api().stopChat(chat, { messages: ['waits'] });
    await flujo.restart();
    await turn('idle');
    await flujo.rest();
    expect(await said()).toEqual(['hello']);
    expect(await waiting()).toEqual(['waits waiting', 'second waiting']);
    await flujo.api().patchMessage(chat, 'waits', { when: 'now' });
    await isSaid('hello', 'waits', 'second');
  });
});

describe.each(['queue', 'related_only'] as const)('a message that waits for him while he works elsewhere (%s)', policy => {
  let elsewhere: string;
  let tests = 0;

  beforeEach(async () => {
    tests += 1;
    chat = `here-${policy}-${tests}`;
    elsewhere = `elsewhere-${policy}-${tests}`;
    setup = setups[policy];
    flujo.ai.thinks = true;
    await send(elsewhere, {}, elsewhere);
    await isThinkingAbout(`${elsewhere} for Jim`);
    await send('waits');
    await isInHisInbox();
    expect(await waiting()).toEqual(['waits waiting']);
  });

  it('is held by Stop, and he works on in the other chat', async () => {
    await flujo.api().stopChat(chat, { messages: ['waits'] });
    expect(await waiting()).toEqual(['waits waiting']);
    expect(flujo.ai.isThinkingAbout(`${elsewhere} for Jim`)).toBe(true);
    flujo.ai.finishAll();
    await flujo.rest();
    expect(await said()).toEqual([]);
    await send('again');
    await isSaid('again', 'waits');
  });

  it('can be changed and taken back', async () => {
    await send('second');
    await flujo.api().patchMessage(chat, 'waits', { text: 'Other words for Jim' });
    await flujo.api().deleteMessage(chat, 'second');
    await isInHisInbox();
    expect((await open()).outbox).toEqual([expect.objectContaining({ clientId: 'waits', text: 'Other words for Jim', state: 'waiting' })]);
    flujo.ai.finishAll();
    await isSaid('waits');
    await flujo.rest();
    expect(await said()).toEqual(['waits']);
    expect((await open()).messages[0].content).toBe('Other words for Jim');
  });

  it('is sent again when his work on it was called off', async () => {
    const entry = (await dispatcher().listPersonaFlowDispatches(setup.answerer.id)).find(({ state }) => state === 'queued')!;
    await dispatcher().cancelPersonaFlowDispatchById({ personaId: setup.answerer.id, dispatchId: entry.id, reason: 'Called off.' });
    await waitUntil(async () => (await waiting()).join() === 'waits failed', { waitingFor: 'the message to say so' });
    await flujo.api().patchMessage(chat, 'waits', { when: 'after' });
    flujo.ai.finishAll();
    await isSaid('waits');
  });
});

const refusal = 'You have reached your usage limit. Try again in 3 hours.';

it('is not kept from the next message by the upkeep of his memory when the plan of his AI is used up', async () => {
  setup = await newJim('upkeep');
  flujo.ai.thinks = true;
  for (const next of ['before-upkeep', 'after-upkeep']) {
    chat = next;
    await send('first', { text: `first for ${chat}` });
    await flujo.ai.goOn(`first for ${chat}`);
    if (chat === 'before-upkeep') await flujo.ai.goOn('only supplied evidence', { refusal });
  }
  await waitUntil(async () => (await open()).messages.some(({ content }) => content === 'Done.'), { waitingFor: 'the answer of Jim' });
  await turn('disabled');
});

describe('the plan of his AI is used up', () => {
  const { now } = Date;
  const threeHoursLater = () => { Date.now = () => now() + 3 * 60 * 60_000 + 60_000; };
  const look = () => flujo.part<typeof import('@/backend/services/pendingInputs/goOnAfterRestart')>('backend/services/pendingInputs/goOnAfterRestart')
    .goOnAfterRestart({ full: false });
  const answers = async () => (await open()).messages.filter(({ role }) => role === 'assistant').map(({ content }) => content);
  const hisWork = () => dispatcher().listPersonaFlowDispatches(setup.answerer.id);
  let tests = 0;
  beforeEach(async () => {
    chat = `plan-empty-${tests += 1}`;
    setup = await newJim(chat, withoutUpkeep);
    flujo.ai.thinks = true;
    await send('first', { text: `first for ${chat}` });
    await flujo.ai.goOn(`first for ${chat}`, { refusal });
    flujo.ai.finishAll();
    await waitUntil(async () => (await open()).row.resumesAt !== undefined, { waitingFor: 'the chat to stand still' });
    await waitUntil(async () => (await hisWork())
      .some(({ state, flowInput }) => state === 'waiting' && flowInput?.conversationId === chat), { waitingFor: 'Jim to put the work aside' });
  });
  afterEach(() => { Date.now = now; });

  it.each(['running', 'restarted'])('he goes on by himself when it is full again (%s)', async kind => {
    if (kind === 'restarted') await flujo.restart();
    await look();
    expect(await answers()).toEqual([]);
    threeHoursLater();
    await look();
    await waitUntil(async () => (await answers()).join() === 'Done.', { waitingFor: 'the answer of Jim' });
    await flujo.rest();
    expect(await said()).toEqual(['first']);
    expect((await open()).row).not.toHaveProperty('resumesAt');
  });

  it('he does not when the person pressed Stop', async () => {
    await flujo.api().stopChat(chat, { messages: ['first'] });
    threeHoursLater();
    await look();
    await flujo.rest();
    expect(await answers()).toEqual([]);
    expect((await open()).row).not.toHaveProperty('resumesAt');
  });

  it('another agent goes on when the person chooses one', async () => {
    await choose(realSetup);
    await waitUntil(async () => (await answers()).join() === 'Done.', { waitingFor: 'the other answer' });
    await flujo.rest();
    expect(await answeredBy()).toEqual(['agent']);
  });
});

it('he works on after the computer slept', async () => {
  chat = 'slept';
  setup = await newJim(chat, withoutUpkeep);
  flujo.ai.thinks = true;
  await send('first');
  await isThinkingAbout('first for Jim');
  const { now } = Date;
  Date.now = () => now() + 8 * 60 * 60_000;
  try {
    expect((await fetch(`/v1/personas/${setup.answerer.id}`)).status).toBe(200);
    flujo.ai.finishAll();
    await waitUntil(async () => (await open()).run === undefined, { waitingFor: 'Jim to end his work' });
    expect((await open()).messages.map(({ content }) => content)).toEqual(['first for Jim', 'Done.']);
  } finally {
    Date.now = now;
  }
});

describe('FLUJO is killed while he works', () => {
  let tests = 0;
  const saveSetting = (goOnAfterRestart: boolean) =>
    flujo.part<typeof import('@/utils/storage/backend')>('utils/storage/backend').saveItem('speech_settings' as StorageKey, { goOnAfterRestart });
  const isRestarted = async () => (await open()).messages.some(({ flujoNotice }) => flujoNotice === 'restarted');
  const talk = async () => (await open()).messages.filter(({ flujoNotice }) => !flujoNotice).map(({ content }) => content);

  beforeEach(async () => {
    chat = `killed-${tests += 1}`;
    setup = await newJim(chat, withoutUpkeep);
    flujo.ai.thinks = true;
    await send('first');
    await isThinkingAbout('first for Jim');
  });

  it('he goes on with what he had begun, and then with what waited for him', async () => {
    await send('later');
    await flujo.restart();
    await flujo.ai.goOn('first for Jim', 'Begun again.');
    flujo.ai.finishAll();
    await waitUntil(async () => (await talk()).length === 4, { waitingFor: 'Jim to end his work' });
    expect(await talk()).toEqual(['first for Jim', 'Begun again.', 'later for Jim', 'Done.']);
    expect(await isRestarted()).toBe(true);
  });

  it('he does nothing more when the person does not want that, and takes the next message', async () => {
    await saveSetting(false);
    await flujo.restart();
    await waitUntil(async () => (await open()).run === undefined, { waitingFor: 'the chat to say that the work stopped' });
    expect((await open()).row.status).toBe('error');
    expect(flujo.ai.isThinkingAbout('first for Jim')).toBe(false);
    await send('second', { when: 'now' });
    await flujo.ai.goOn('second for Jim');
    await waitUntil(async () => (await open()).run === undefined, { waitingFor: 'Jim to end his work' });
    expect(await talk()).toEqual(['first for Jim', 'second for Jim', 'Done.']);
    await saveSetting(true);
  });
});

it('Stop ends his work in the chat, and what waits stays', async () => {
  chat = 'stopped';
  setup = setups.queue;
  flujo.ai.thinks = true;
  await send('first');
  await isThinkingAbout('first for Jim');
  await send('second');
  await flujo.api().stopChat(chat, { messages: ['first'] });
  await flujo.rest();
  expect((await open()).run).toBeUndefined();
  expect(await waiting()).toEqual(['second waiting']);
  await send('third');
  await isThinkingAbout('third for Jim');
  flujo.ai.finishAll();
  await isSaid('first', 'third', 'second');
});

it('Stop does not wait for a file that is read for him', async () => {
  chat = 'stopped-while-reading';
  setup = setups.queue;
  flujo.ai.thinks = true;
  const id = randomUUID();
  const upload = await fetch(`/api/chat/attachments/${id}?${new URLSearchParams({ name: 'plan.txt', type: 'text/plain' })}`, { method: 'PUT', body: 'Dig the hole.' });
  let goOn: () => void = () => undefined;
  const isRead = new Promise<void>(resolve => { goOn = resolve; });
  let isBeingRead = false;
  const { readFile } = fs;
  const reading = jest.spyOn(fs, 'readFile').mockImplementation((async (...args: Parameters<typeof readFile>) => {
    if (String(args[0]).includes(chat) && String(args[0]).includes(id)) {
      isBeingRead = true;
      await isRead;
    }
    return readFile(...args);
  }) as typeof readFile);
  await send('first', { files: [await upload.json()] });
  await waitUntil(() => isBeingRead, { waitingFor: 'the file to be read' });
  await flujo.api().stopChat(chat, { messages: ['first'] });
  expect(await waiting()).toEqual(['first waiting']);
  await send('second');
  await isThinkingAbout('second for Jim');
  goOn();
  flujo.ai.finishAll();
  await isSaid('second', 'first');
  reading.mockRestore();
});

describe('a question he asks', () => {
  const matters = async () => (await flujo.api().needsYou()).matters.filter(matter => matter.chat === chat);
  const isAsked = () => waitUntil(async () => (await matters()).length === 1, { waitingFor: 'the question of Jim' });
  const isSaved = () => waitUntil(async () => (JSON.parse(await fs.readFile(flujo.inDb('conversations', `${chat}.json`), 'utf8')) as SharedState).pendingInputs?.length === 1,
    { waitingFor: 'the question to be saved' });
  const ask = (id: string) => send(id, { text: `${id} of ${chat}` });
  let questions = 0;

  beforeEach(async () => {
    questions += 1;
    chat = `asked-by-jim-${questions}`;
    setup = await newJim(chat, { coreFlowRef: 'agent' });
    flujo.ai.thinks = true;
    await ask('first');
    await flujo.ai.goOn(`first of ${chat}`, [{ name: 'question', args: { questions: [{ prompt: 'Go on?', options: ['Yes'] }] } }]);
    await isAsked();
  });

  it('is answered at once, and what waits behind it goes out', async () => {
    await ask('second');
    const [{ id }] = await matters();
    await flujo.api().answerMatter(id, { action: 'answer', answers: [['Yes']] });
    expect(await matters()).toEqual([]);
    await flujo.ai.goOn('Yes');
    await isThinkingAbout(`second of ${chat}`);
    expect(await said()).toEqual(['first', 'second']);
  });

  const park = async () => {
    flujo.part<typeof import('@/backend/execution/flow/runParking')>('backend/execution/flow/runParking').parkRun(chat);
    await waitUntil(async () => (await dispatcher().listPersonaFlowDispatches(setup.answerer.id)).some(({ state }) => state === 'waiting'),
      { waitingFor: 'Jim to be put aside' });
  };
  it.each([
    ['while he waits', async () => undefined],
    ['when he was put aside to save memory', park],
    ['after a restart', async () => { await isSaved(); await flujo.restart(); }],
    ['when he was put aside and FLUJO started again', async () => { await park(); await flujo.restart(); }],
  ])('is over with Stop %s, and a new message goes on', async (_when, happens) => {
    await happens();
    await isAsked();
    const { run } = await open();
    await flujo.api().stopChat(chat, { ...(run ? { run: run.id } : {}), messages: [] });
    await waitUntil(async () => (await matters()).length === 0, { waitingFor: 'the question to be gone' });
    expect((await open()).row).toMatchObject({ recovery: { classification: 'cancelled' } });
    await ask('second');
    await isThinkingAbout(`second of ${chat}`);
    expect(await said()).toEqual(['first', 'second']);
  });
});

it('gets the result of a workflow whose helpers work in a chat beside it', async () => {
  chat = 'with-jim-queue';
  setup = setups.queue;
  flujo.ai.thinks = true;
  const { startWorkflowRun } = flujo.part<typeof import('@/backend/execution/flow/ultracode/workflowEngine')>('backend/execution/flow/ultracode/workflowEngine');
  const started = await startWorkflowRun({ conversationId: chat, script: "export const meta = { name: 'Look around' };\nreturn await agent('look around for Jim');" });
  expect(started).toMatchObject({ ok: true, run: { conversationId: chat } });
  await flujo.ai.goOn('look around for Jim', 'Nobody there.');
  flujo.ai.finishAll();
  await waitUntil(() => flujo.ai.told.some(text => text.includes('later for Jim') && text.includes('Nobody there.')), { waitingFor: 'Jim to read the result' });
  await waitUntil(async () => (await open()).outbox.length === 0, { waitingFor: 'the result to stand in the talk' });
  expect((await open()).messages.filter(({ content }) => String(content).includes('Nobody there.'))).toHaveLength(1);
  const [beside] = await flujo.api().helpers(chat);
  expect(beside).toMatchObject({ title: 'Workflow: Look around' });
});

const answeredBy = async () => (await open()).messages.flatMap(message => message.answeredBy?.kind ?? []);
const choose = (next: ChatSetup) => flujo.api().changeSetup(chat, next);

it('gets what waits when he was chosen while somebody else answered, and leaves the next to whoever is chosen then', async () => {
  chat = 'chosen-meanwhile';
  setup = realSetup;
  flujo.ai.thinks = true;
  await send('first');
  await isThinkingAbout('first for Jim');
  setup = setups.queue;
  await choose(setup);
  await send('second');
  await flujo.ai.goOn('first for Jim');
  await isThinkingAbout('second for Jim');
  await choose(realSetup);
  await send('third');
  flujo.ai.finishAll();
  await isSaid('first', 'second', 'third');
  await flujo.rest();
  expect(await answeredBy()).toEqual(['agent', 'memory', 'agent']);
});

it('gets a new message although an answer waited for the person when he was chosen', async () => {
  chat = 'waited-for-the-person';
  setup = realSetup;
  await send('first');
  await isSaid('first');
  await flujo.rest();
  const { loadConversationState } = flujo.part<typeof import('@/backend/execution/flow/loadConversationState')>('backend/execution/flow/loadConversationState');
  const { persistConversationState } = flujo.part<typeof import('@/backend/execution/flow/persistConversationState')>('backend/execution/flow/persistConversationState');
  const state = (await loadConversationState(chat))!;
  state.status = 'awaiting_tool_approval';
  state.pendingToolCalls = [{ id: 'call', type: 'function', function: { name: 'write_it', arguments: '{}' } }];
  await persistConversationState(`conversations/${chat}` as StorageKey, state);
  setup = setups.queue;
  await choose(setup);
  await send('now', { when: 'now' });
  await isSaid('first', 'now');
  await flujo.rest();
  expect(await answeredBy()).toEqual(['agent', 'memory']);
});

it('leaves what waits for him, when he is deleted, to whoever is chosen instead', async () => {
  chat = 'left-behind';
  setup = setups.allow_urgent;
  await send('hello');
  await isSaid('hello');
  await flujo.rest();
  await dispatcher().reconcilePersonaFlowDispatches();
  await turn('disabled');
  await send('too-late');
  await isInHisInbox();
  await send('second');
  const preview = await fetch(`/v1/personas/${setup.answerer.id}/deletion-preview`);
  const { previewToken } = await preview.json() as { previewToken: string };
  await change('DELETE', { previewToken, archivePolicy: 'anonymize', confirmation: 'DELETE' });
  await flujo.rest();
  expect((await open()).setup.missing).toMatchObject({ kind: 'memory' });
  expect(await waiting()).toEqual(['too-late failed', 'second waiting']);
  await flujo.api().patchMessage(chat, 'too-late', {});
  await flujo.rest();
  expect(await waiting()).toEqual(['too-late waiting', 'second waiting']);
  await choose(realSetup);
  await isSaid('hello', 'too-late', 'second');
  await flujo.rest();
  expect(await answeredBy()).toEqual(['memory', 'agent', 'agent']);
});
