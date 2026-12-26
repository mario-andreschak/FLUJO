/** What waits in a chat with an agent that has memory, when it asks something, gets work back, or gives its place to somebody else. */
import { promises as fs } from 'node:fs';
import type { SharedState } from '@/backend/execution/flow/types';
import type { ChatSetup } from '@/shared/types/chatPage';
import type { StorageKey } from '@/shared/types/storage';
import { chatWithJim } from '../helpers/chatWithJim';
import { realSetup } from '../helpers/realChatServer';
import { waitUntil } from '../helpers/waitFor';

jest.setTimeout(120_000);

const jim = chatWithJim();

describe('a question he asks', () => {
  const matters = async () => (await jim.flujo.api().needsYou()).matters.filter(matter => matter.chat === jim.chat);
  const isAsked = () => waitUntil(async () => (await matters()).length === 1, { waitingFor: 'the question of Jim' });
  const isSaved = () => waitUntil(async () => (JSON.parse(await fs.readFile(jim.flujo.inDb('conversations', `${jim.chat}.json`), 'utf8')) as SharedState).pendingInputs?.length === 1,
    { waitingFor: 'the question to be saved' });
  const ask = (id: string) => jim.send(id, { text: `${id} of ${jim.chat}` });
  let questions = 0;

  beforeEach(async () => {
    questions += 1;
    jim.chat = `asked-by-jim-${questions}`;
    jim.setup = await jim.newJim(jim.chat, { coreFlowRef: 'agent', autonomyLevel: 'locked' });
    jim.flujo.ai.thinks = true;
    await ask('first');
    await jim.flujo.ai.goOn(`first of ${jim.chat}`, [{ name: 'question', args: { questions: [{ prompt: 'Go on?', options: ['Yes'] }] } }]);
    await isAsked();
  });

  const park = async () => {
    jim.flujo.part<typeof import('@/backend/execution/flow/runParking')>('backend/execution/flow/runParking').parkRun(jim.chat);
    await waitUntil(async () => (await jim.dispatcher().listPersonaFlowDispatches(jim.setup.answerer.id)).some(({ state }) => state === 'waiting'),
      { waitingFor: 'Jim to be put aside' });
  };
  const closedOnTheWay = async () => {
    await park();
    const [dispatch] = (await jim.dispatcher().listPersonaFlowDispatches(jim.setup.answerer.id)).filter(({ state }) => state === 'waiting');
    const now = Date.now();
    await jim.flujo.part<typeof import('@/utils/storage/backend')>('utils/storage/backend').saveCollectionItem('persona-flow-dispatches', dispatch.id, {
      ...dispatch, state: 'queued', waitingReason: undefined, resumeRequestedAt: now, resumeSettledAt: undefined, resumeReason: 'approval',
      resumeFromWaitingReason: 'approval', resumePreparationRequired: true, updatedAt: now,
    });
  };
  const moments: Array<[string, () => Promise<void>]> = [
    ['while he waits', async () => undefined],
    ['when he was put aside to save memory', park],
    ['after a restart', async () => { await isSaved(); await jim.flujo.restart(); }],
    ['when he was put aside and FLUJO started again', async () => { await park(); await jim.flujo.restart(); }],
    ['when FLUJO was closed before an answer reached him', closedOnTheWay],
  ];

  it.each(moments)('is answered at once %s: he goes on with the answer, and what waits behind it goes out', async (_when, happens) => {
    await ask('second');
    await happens();
    await isAsked();
    const [{ id }] = await matters();
    await jim.flujo.api().answerMatter(id, { action: 'answer', answers: [['Yes']] });
    expect(await matters()).toEqual([]);
    await jim.flujo.ai.goOn('\\"Go on?\\" = \\"Yes\\"', 'He went on.');
    await jim.flujo.ai.goOn(`second of ${jim.chat}`);
    await jim.isDone();
    const { messages } = await jim.open();
    expect(messages.map(({ role, content }) => role === 'assistant' && !content ? 'asked' : role === 'tool' ? 'answered' : content))
      .toEqual([`first of ${jim.chat}`, 'asked', 'answered', 'He went on.', `second of ${jim.chat}`, 'Done.']);
  });

  it.each(moments)('is over with Stop %s, and a new message goes on', async (_when, happens) => {
    await happens();
    await isAsked();
    const { run } = await jim.open();
    await jim.flujo.api().stopChat(jim.chat, { ...(run ? { run: run.id } : {}), messages: [] });
    await waitUntil(async () => (await matters()).length === 0, { waitingFor: 'the question to be gone' });
    expect((await jim.open()).row).toMatchObject({ recovery: { classification: 'cancelled' } });
    await ask('second');
    await jim.isThinkingAbout(`second of ${jim.chat}`);
    expect(await jim.said()).toEqual(['first', 'second']);
  });
});

it('gets the result of a workflow whose helpers work in a chat beside it', async () => {
  jim.chat = 'with-a-workflow';
  jim.setup = jim.setups.queue;
  await jim.send('hello');
  await jim.isSaid('hello');
  await jim.isDone();
  jim.flujo.ai.thinks = true;
  const { startWorkflowRun } = jim.flujo.part<typeof import('@/backend/execution/flow/ultracode/workflowEngine')>('backend/execution/flow/ultracode/workflowEngine');
  const started = await startWorkflowRun({ conversationId: jim.chat, script: "export const meta = { name: 'Look around' };\nreturn await agent('look around for Jim');" });
  expect(started).toMatchObject({ ok: true, run: { conversationId: jim.chat } });
  await jim.flujo.ai.goOn('look around for Jim', 'Nobody there.');
  jim.flujo.ai.finishAll();
  await waitUntil(() => jim.flujo.ai.told.some(text => text.includes('hello for Jim') && text.includes('Nobody there.')), { waitingFor: 'Jim to read the result' });
  await waitUntil(async () => (await jim.open()).outbox.length === 0, { waitingFor: 'the result to stand in the talk' });
  expect((await jim.open()).messages.filter(({ content }) => String(content).includes('Nobody there.'))).toHaveLength(1);
  const [beside] = await jim.flujo.api().helpers(jim.chat);
  expect(beside).toMatchObject({ title: 'Workflow: Look around' });
});

const answeredBy = async () => (await jim.open()).messages.flatMap(message => message.answeredBy?.kind ?? []);
const choose = (next: ChatSetup) => jim.flujo.api().changeSetup(jim.chat, next);

it('gets what waits when he was chosen while somebody else answered, and leaves the next to whoever is chosen then', async () => {
  jim.chat = 'chosen-meanwhile';
  jim.setup = realSetup;
  jim.flujo.ai.thinks = true;
  await jim.send('first');
  await jim.isThinkingAbout('first for Jim');
  jim.setup = jim.setups.queue;
  await choose(jim.setup);
  await jim.send('second');
  await jim.flujo.ai.goOn('first for Jim');
  await jim.isThinkingAbout('second for Jim');
  await choose(realSetup);
  await jim.send('third');
  jim.flujo.ai.finishAll();
  await jim.isSaid('first', 'second', 'third');
  await jim.flujo.rest();
  expect(await answeredBy()).toEqual(['agent', 'memory', 'agent']);
});

it('gets a new message although an answer waited for the person when he was chosen', async () => {
  jim.chat = 'waited-for-the-person';
  jim.setup = realSetup;
  await jim.send('first');
  await jim.isSaid('first');
  await jim.flujo.rest();
  const { loadConversationState } = jim.flujo.part<typeof import('@/backend/execution/flow/loadConversationState')>('backend/execution/flow/loadConversationState');
  const { persistConversationState } = jim.flujo.part<typeof import('@/backend/execution/flow/persistConversationState')>('backend/execution/flow/persistConversationState');
  const state = (await loadConversationState(jim.chat))!;
  state.status = 'awaiting_tool_approval';
  state.pendingToolCalls = [{ id: 'call', type: 'function', function: { name: 'write_it', arguments: '{}' } }];
  await persistConversationState(`conversations/${jim.chat}` as StorageKey, state);
  jim.setup = jim.setups.queue;
  await choose(jim.setup);
  await jim.send('now', { when: 'now' });
  await jim.isSaid('first', 'now');
  await jim.flujo.rest();
  expect(await answeredBy()).toEqual(['agent', 'memory']);
});

it('leaves what waits for him, when he is deleted, to whoever is chosen instead', async () => {
  jim.chat = 'left-behind';
  jim.setup = jim.setups.allow_urgent;
  await jim.send('hello');
  await jim.isSaid('hello');
  await jim.isDone();
  await jim.turn('disabled');
  await jim.send('too-late');
  await jim.isInHisInbox();
  await jim.send('second');
  const preview = await fetch(`/v1/personas/${jim.setup.answerer.id}/deletion-preview`);
  const { previewToken } = await preview.json() as { previewToken: string };
  await jim.change('DELETE', { previewToken, archivePolicy: 'anonymize', confirmation: 'DELETE' });
  await jim.flujo.rest();
  expect((await jim.open()).setup.missing).toMatchObject({ kind: 'memory' });
  expect(await jim.waiting()).toEqual(['too-late failed', 'second waiting']);
  await jim.flujo.api().patchMessage(jim.chat, 'too-late', {});
  await jim.flujo.rest();
  expect(await jim.waiting()).toEqual(['too-late waiting', 'second waiting']);
  await choose(realSetup);
  await jim.isSaid('hello', 'too-late', 'second');
  await jim.flujo.rest();
  expect(await answeredBy()).toEqual(['memory', 'agent', 'agent']);
});
