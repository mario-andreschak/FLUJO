/** The work of an agent with memory goes on by itself: after a restart, a sleep of the computer and a used-up plan. */
import { promises as fs } from 'node:fs';
import type { SharedState } from '@/backend/execution/flow/types';
import type { Flow } from '@/shared/types/flow';
import { matterOfEnd } from '@/shared/types/chatPage';
import type { StorageKey } from '@/shared/types/storage';
import { chatWithJim } from '../helpers/chatWithJim';
import { realSetup } from '../helpers/realChatServer';
import { waitUntil } from '../helpers/waitFor';

jest.setTimeout(120_000);

const jim = chatWithJim();
const refusal = 'You have reached your usage limit. Try again in 3 hours.';
const { now } = Date;
afterEach(() => { Date.now = now; });

const begin = async (chat: string, more: object = { autonomyLevel: 'locked' }) => {
  jim.chat = chat;
  jim.setup = await jim.newJim(chat, more);
  jim.flujo.ai.thinks = true;
  await jim.send('first', { text: `first for ${chat}` });
  await jim.isThinkingAbout(`first for ${chat}`);
};
const talk = async () => (await jim.open()).messages.filter(({ flujoNotice }) => !flujoNotice).map(({ content }) => content);
const isTold = (...texts: string[]) => waitUntil(async () => (await talk()).join() === texts.join(), { waitingFor: `the talk to be ${texts.join()}` });

it('is not kept from the next message by the upkeep of his memory when the plan of his AI is used up', async () => {
  await begin('before-upkeep', {});
  await jim.flujo.ai.goOn('first for before-upkeep');
  await jim.flujo.ai.goOn('only supplied evidence', { refusal });
  jim.chat = 'after-upkeep';
  await jim.send('second', { text: 'second for Jim' });
  await jim.flujo.ai.goOn('second for Jim');
  await isTold('second for Jim', 'Done.');
});

describe('the plan of his AI is used up', () => {
  const threeHoursLater = () => { Date.now = () => now() + 3 * 60 * 60_000 + 60_000; };
  const look = () => jim.flujo.part<typeof import('@/backend/services/pendingInputs/goOnAfterRestart')>('backend/services/pendingInputs/goOnAfterRestart')
    .goOnAfterRestart({ full: false });
  let tests = 0;
  let asked = '';
  beforeEach(async () => {
    const chat = `plan-empty-${tests += 1}`;
    asked = `first for ${chat}`;
    await begin(chat);
    await jim.flujo.ai.goOn(asked, { refusal });
    jim.flujo.ai.finishAll();
    await waitUntil(async () => (await jim.open()).row.resumesAt !== undefined, { waitingFor: 'the chat to stand still' });
    await waitUntil(async () => (await jim.dispatcher().listPersonaFlowDispatches(jim.setup.answerer.id)).some(({ state }) => state === 'waiting'),
      { waitingFor: 'Jim to put the work aside' });
  });

  it.each(['running', 'restarted'])('he goes on by himself when it is full again (%s)', async kind => {
    if (kind === 'restarted') await jim.flujo.restart();
    await look();
    expect(await talk()).toEqual([asked]);
    threeHoursLater();
    await look();
    await isTold(asked, 'Done.');
    await jim.isDone();
    expect((await jim.open()).row).not.toHaveProperty('resumesAt');
  });

  it('he does not when the person pressed Stop', async () => {
    await jim.flujo.api().stopChat(jim.chat, { messages: ['first'] });
    threeHoursLater();
    await look();
    await jim.isDone();
    expect(await talk()).toEqual([asked]);
    expect((await jim.open()).row).not.toHaveProperty('resumesAt');
  });

  it('another agent goes on when the person chooses one', async () => {
    await jim.flujo.api().changeSetup(jim.chat, realSetup);
    await isTold(asked, 'Done.');
    expect((await jim.open()).messages.at(-1)!.answeredBy).toMatchObject({ kind: 'agent' });
  });
});

it('works on after the computer slept', async () => {
  await begin('slept');
  Date.now = () => now() + 8 * 60 * 60_000;
  expect((await fetch(`/v1/personas/${jim.setup.answerer.id}`)).status).toBe(200);
  jim.flujo.ai.finishAll();
  await isTold('first for slept', 'Done.');
});

const saved = async (id: string) => JSON.parse(await fs.readFile(jim.flujo.inDb('conversations', `${id}.json`), 'utf8')) as SharedState;
const write = (chat: SharedState) => fs.writeFile(jim.flujo.inDb('conversations', `${chat.conversationId}.json`), JSON.stringify(chat));

/** He waits for a helper, and that one asks the person. */
async function hisHelperAsks(name: string): Promise<{ matter: string; asked: string; helper: string }> {
  const { flujo } = jim;
  const step = (id: string, type: string, properties: object) => ({ id, type, position: { x: 0, y: 0 }, data: { label: id, type, properties } });
  const line = (source: string, target: string) => ({ id: `${source}-${target}`, source, target, data: { edgeType: 'standard' } });
  const flows = flujo.part<typeof import('@/backend/services/flow')>('backend/services/flow').flowService;
  await flows.saveFlow({
    id: `asks-helper-${name}`, name: `Asks a helper ${name}`,
    nodes: [
      step('start', 'start', {}), step('work', 'process', { boundModel: 'played', promptTemplate: 'You ask the helper.' }),
      step('helper_step', 'subflow', { subflowId: 'agent', name: 'helper_step' }),
    ],
    edges: [line('start', 'work'), line('work', 'helper_step')],
  } as unknown as Flow);
  await begin(name, { coreFlowRef: `asks-helper-${name}`, autonomyLevel: 'locked' });
  await flujo.ai.goOn(`first for ${name}`, [{ name: 'call_subflow_helper_step', args: { task: 'Look at the garden.' } }]);
  await flujo.ai.goOn('Look at the garden.', [{ name: 'question', args: { questions: [{ prompt: 'Which one?', options: ['Mine'] }] } }]);
  await waitUntil(async () => (await saved(jim.chat)).pendingInputs?.length === 1, { waitingFor: 'the question of the helper in the chat' });
  const { matters: [{ id: matter, helper }] } = await flujo.api().needsYou();
  return { matter, asked: matter.slice(`${helper}~`.length), helper: helper! };
}

const heGoesOnWithTheAnswer = async (told: string) => {
  await jim.flujo.ai.goOn(told, 'The garden is fine.');
  await jim.flujo.ai.goOn('The garden is fine.', 'All is well.');
  await waitUntil(async () => (await talk()).at(-1) === 'All is well.', { waitingFor: 'Jim to say what the helper found' });
  expect(await jim.flujo.api().needsYou()).toMatchObject({ matters: [] });
};

it('goes on with a helper that has its answer when FLUJO was killed before he was told', async () => {
  const { flujo } = jim;
  const { asked, helper } = await hisHelperAsks('has-helper');

  await flujo.restart(async () => {
    const { settlePendingInput } = require('@/backend/execution/flow/pendingInputs') as typeof import('@/backend/execution/flow/pendingInputs');
    const chat = await saved(helper);
    settlePendingInput(chat, asked, { action: 'answer', toolResult: 'The person says "Mine"' });
    await write(chat);
  });
  await heGoesOnWithTheAnswer('The person says');
});

it('takes the answer to a helper that asks before the chat that waits for it was taken over', async () => {
  const { flujo } = jim;
  const { matter } = await hisHelperAsks('is-taken-over');
  jest.spyOn(flujo, 'goOnWithLeftWork').mockResolvedValueOnce(undefined);
  await flujo.restart(async () => write({ ...await saved(jim.chat), status: 'running', pendingInputs: undefined }));
  const answer = flujo.api().answerMatter(matter, { action: 'answer', answers: [['Mine']] });
  const looksWhetherItIsFree = jest.spyOn(jim.dispatcher().PersonaFlowDispatcher.prototype, 'pump');
  await Promise.race([answer, waitUntil(() => looksWhetherItIsFree.mock.calls.length > 0, { waitingFor: 'the answer to wait' })]);
  await flujo.goOnWithLeftWork({ full: true });
  await answer;
  await heGoesOnWithTheAnswer('User has answered your questions');
});

it('takes the answer to a helper whose chat was read again while the answer waited for the work', async () => {
  const { flujo } = jim;
  const { matter } = await hisHelperAsks('is-read-again');
  await flujo.restart();
  await waitUntil(async () => (await flujo.api().needsYou()).matters.length === 1 && (await saved(jim.chat)).status === 'awaiting_tool_approval',
    { waitingFor: 'the question after the restart' });
  const { getConversationStates } = flujo.part<typeof import('@/backend/execution/flow/conversationStateRegistry')>('backend/execution/flow/conversationStateRegistry');
  const { prototype } = jim.dispatcher().PersonaFlowDispatcher;
  const { resume } = prototype;
  jest.spyOn(prototype, 'resume').mockImplementationOnce(function (this: typeof prototype, ...input) {
    getConversationStates().delete(jim.chat);
    return resume.apply(this, input);
  });
  await flujo.api().answerMatter(matter, { action: 'answer', answers: [['Mine']] });
  await heGoesOnWithTheAnswer('User has answered your questions');
});

it('leaves what he could not finish at that when the person puts it away, also after a restart, and takes the next message', async () => {
  const { flujo } = jim;
  await begin('put-away');
  await flujo.ai.goOn('first for put-away', { refusal: 'No money.' });
  const asks = async () => (await flujo.api().needsYou()).matters.map(({ id }) => id);
  await waitUntil(async () => (await asks()).includes(matterOfEnd(jim.chat)), { waitingFor: 'the chat to say why it ended' });
  await flujo.api().answerMatter(matterOfEnd(jim.chat), { action: 'put-away' });
  expect(await asks()).toEqual([]);
  await flujo.restart();
  expect(await asks()).toEqual([]);
  await jim.send('second', { when: 'now' });
  await flujo.ai.goOn('second for Jim');
  await isTold('first for put-away', 'second for Jim', 'Done.');
});

it('ends his work when the person presses Stop where he asks whether something happened', async () => {
  const { flujo } = jim;
  await begin('stop-instead');
  await flujo.ai.goOn('first for stop-instead', [{ name: 'question', args: { questions: [{ prompt: 'Which one?', options: ['Mine'] }] } }]);
  await waitUntil(async () => (await saved(jim.chat)).pendingInputs?.length === 1, { waitingFor: 'his question in the chat' });
  const { matters: [{ id }] } = await flujo.api().needsYou();
  await flujo.restart(async () => {
    const { askWhetherItHappened } = require('@/backend/execution/flow/pendingInputs') as typeof import('@/backend/execution/flow/pendingInputs');
    const chat = await saved(jim.chat);
    const [{ toolCallId }] = chat.pendingInputs!;
    chat.pendingInputs = undefined;
    askWhetherItHappened(chat, { id: toolCallId!, type: 'function', function: { name: 'send_it', arguments: '{}' } }, { startedAt: 1 });
    chat.status = 'awaiting_tool_approval';
    await write(chat);
  });
  await waitUntil(async () => (await jim.open()).matters.some(({ actions }) => actions.includes('happened')), { waitingFor: 'the question whether it happened' });
  await flujo.api().answerMatter(`${jim.chat}~${id.slice(`${jim.chat}~`.length)}`, { action: 'stop' }).catch(async () => {
    const [{ id: now }] = (await jim.open()).matters;
    await flujo.api().answerMatter(now, { action: 'stop' });
  });
  expect((await jim.open()).matters).toEqual([]);
  expect((await jim.open()).row).not.toHaveProperty('waitingFor');
});

describe('FLUJO is killed while he works', () => {
  const saveSetting = (goOnAfterRestart: boolean) =>
    jim.flujo.part<typeof import('@/utils/storage/backend')>('utils/storage/backend').saveItem('speech_settings' as StorageKey, { goOnAfterRestart });

  it('he goes on with what he had begun, and then with what waited for him', async () => {
    await begin('killed');
    await jim.send('later');
    await jim.flujo.restart();
    await jim.flujo.ai.goOn('first for killed', 'Begun again.');
    jim.flujo.ai.finishAll();
    await isTold('first for killed', 'Begun again.', 'later for Jim', 'Done.');
    expect((await jim.open()).messages.filter(({ flujoNotice }) => flujoNotice === 'restarted')).toHaveLength(1);
  });

  it('he does nothing more when the person does not want that, and takes the next message', async () => {
    await begin('killed-for-good');
    await saveSetting(false);
    await jim.flujo.restart();
    await waitUntil(async () => (await jim.open()).row.status === 'error', { waitingFor: 'the chat to say that the work stopped' });
    expect(jim.flujo.ai.isThinkingAbout('first for killed-for-good')).toBe(false);
    await jim.send('second', { when: 'now' });
    await jim.flujo.ai.goOn('second for Jim');
    await isTold('first for killed-for-good', 'second for Jim', 'Done.');
    await saveSetting(true);
  });
});
