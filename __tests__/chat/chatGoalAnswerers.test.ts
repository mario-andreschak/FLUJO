/** Whoever answers in a chat works towards its goal: an agent with memory, and always the one who was chosen last. */
import { listPersonaFlowDispatches, listPersonas, deletePersona, createPersonaFromRole, PersonaDeletionConflictError, previewPersonaDeletion, pumpPersonaFlowDispatches } from '@/backend/services/enduringAgents';
import { loadConversationState } from '@/backend/execution/flow/loadConversationState';
import { acquireWorkspaceRunBarrier, heldBackWaiters } from '@/backend/execution/flow/runBarrier';
import { stopChat } from '@/backend/execution/flow/stopChat';
import { runForAutomationStarter } from '@/backend/services/accounts/context';
import { checkChatGoal, holdChatGoal, resumeChatGoal, scheduleChatGoalCheck, setChatGoal } from '@/backend/services/chatGoals/chatGoalRuntime';
import { loadChatGoal, mutateChatGoal } from '@/backend/services/chatGoals/chatGoalStore';
import { flowService } from '@/backend/services/flow';
import type { ChatGoal } from '@/shared/types/chatGoal';
import { ensureTestRole, TEST_ROLE_VERSION_ID } from '../enduringAgents/fixtures/personaFactory';
import { ChatsWithAis } from '../helpers/chatsWithAis';
import { waitUntil } from '../helpers/waitFor';

jest.mock('@/utils/logger', () => ({ createLogger: () => ({ debug: () => {}, verbose: () => {}, info: () => {}, warn: () => {}, error: () => {} }) }));
jest.setTimeout(180_000);

let chats: ChatsWithAis;
beforeAll(async () => {
  chats = await ChatsWithAis.start();
  await chats.connectAi('one');
  await chats.connectAi('two');
  await chats.saveAgent('first', 'one', 'I am the first agent.');
  await chats.saveAgent('core', 'two', 'I am an agent with memory.');
  await ensureTestRole();
});
beforeEach(() => {
  chats.asked.length = 0;
  chats.toolsToUse = [];
  chats.says = () => undefined;
});
afterEach(async () => {
  chats.letAnswer();
  await Promise.all((await listPersonas()).map(({ id }) => pumpPersonaFlowDispatches(id)));
});
afterAll(() => chats.stop());

const newPersona = async (name: string) =>
  (await createPersonaFromRole({ name, roleVersionId: TEST_ROLE_VERSION_ID, coreFlowRef: 'core' })).persona.id;
const memory = (id: string) => ({ kind: 'memory', id });
const ai = (id: string) => ({ kind: 'ai', id });
/** The round an AI is asked to work on. An agent with memory also looks back on what it did, and finds these words as data. */
const roundOf = (said: string) => said.split(/^Goal \(round /m).slice(1).at(-1)?.split(')')[0];
const goalTurns = () => chats.asked.flatMap(({ model, said }) => roundOf(said) ? [`${model} ${roundOf(said)}`] : []);
const reachesIt = () => { chats.says = ({ said }) => roundOf(said) ? 'Done.\nGOAL ACHIEVED' : undefined; };

async function newChat(chat: string, answerer: { kind: string; id: string }) {
  await chats.newChat(chat);
  await chats.setup(chat, { answerer });
}

async function goalIs(chat: string, wanted: (goal: ChatGoal) => boolean, waitingFor: string): Promise<ChatGoal> {
  let goal: ChatGoal | null = null;
  await waitUntil(async () => {
    goal = await loadChatGoal(chat);
    return goal !== null && wanted(goal);
  }, { waitingFor }).catch((error) => { throw new Error(`${(error as Error).message}: ${JSON.stringify(goal)}`); });
  return goal!;
}
const isReached = (chat: string) => goalIs(chat, ({ state }) => state === 'achieved', 'the goal to be reached');

/** An answer without any work is followed by a pause. This ends it. */
async function nextTurnIsDue(chat: string) {
  await goalIs(chat, ({ retryAt }) => retryAt !== undefined, 'the pause before the next turn');
  await mutateChatGoal(chat, goal => ({ goal: { ...goal!, retryAt: Date.now() - 1 }, result: undefined }));
  scheduleChatGoalCheck(chat, 0);
}

async function keepBusy(persona: string, chat: string) {
  await newChat(chat, memory(persona));
  chats.holdAnswers();
  const answer = chats.send(chat, 'Think about this first.', { personaId: persona });
  await waitUntil(() => chats.asked.some(({ said }) => said.includes('Think about this first.')), { waitingFor: 'the agent to be busy' });
  return answer;
}
const waitsInLine = (persona: string, chat: string) => waitUntil(async () => (await listPersonaFlowDispatches(persona))
  .some(({ state, flowInput }) => state === 'queued' && flowInput?.conversationId === chat), { waitingFor: 'the turn to wait for the agent' });

it('goes on with an agent with memory that was chosen meanwhile, until that one reaches it', async () => {
  const jim = await newPersona('Jim');
  await newChat('to-jim', ai('one'));
  await setChatGoal('to-jim', 'Tidy up');
  await goalIs('to-jim', ({ retryAt }) => retryAt !== undefined, 'the first turn to end');
  await chats.setup('to-jim', { answerer: memory(jim) });
  await nextTurnIsDue('to-jim');
  await goalIs('to-jim', ({ rounds, turn }) => rounds === 2 && !turn, 'the turn of the agent with memory to end');
  reachesIt();
  await nextTurnIsDue('to-jim');

  expect(await isReached('to-jim')).toMatchObject({ rounds: 3, lastNote: 'Done.' });
  expect(goalTurns()).toEqual(['one 1', 'two 2', 'two 3']);
  const { messages } = await chats.read('to-jim');
  expect(messages.flatMap(({ answeredBy }) => answeredBy ? [answeredBy.kind] : [])).toEqual(['ai', 'memory', 'memory']);
  expect(messages.flatMap(({ goalTurn }) => goalTurn ? [goalTurn.round] : [])).toEqual([1, 2, 3]);
});

it('takes a turn back that waits for a busy agent with memory once somebody else is chosen', async () => {
  const eve = await newPersona('Eve');
  const busy = await keepBusy(eve, 'eve-is-busy');
  await newChat('not-eve', memory(eve));
  await setChatGoal('not-eve', 'Write it down');
  await waitsInLine(eve, 'not-eve');
  expect(await checkChatGoal('not-eve')).toBe('waiting');
  expect(await loadChatGoal('not-eve')).toMatchObject({ rounds: 1, failedRounds: 0, turn: { inboxOf: eve } });

  await chats.setup('not-eve', { answerer: ai('one') });
  scheduleChatGoalCheck('not-eve', 0);
  await waitUntil(() => goalTurns().length > 0, { waitingFor: 'the other AI to get the turn' });
  reachesIt();
  chats.letAnswer();
  expect((await busy).ok).toBe(true);
  expect(await isReached('not-eve')).toMatchObject({ rounds: 1, failedRounds: 0 });
  await pumpPersonaFlowDispatches(eve);
  expect(goalTurns()).toEqual(['one 1']);
});

it('holds the goal when the person presses Stop while an agent with memory works on it', async () => {
  const eve = await newPersona('Eve');
  await newChat('stopped', memory(eve));
  chats.holdAnswers();
  await setChatGoal('stopped', 'Sort it');
  await waitUntil(() => goalTurns().length === 1, { waitingFor: 'the first turn' });
  await stopChat('stopped', 'the-person');
  expect(await loadChatGoal('stopped')).toMatchObject({ state: 'paused', pause: { reason: 'stopped' } });
  chats.letAnswer();
  await pumpPersonaFlowDispatches(eve);
  expect(await checkChatGoal('stopped')).toBe('paused');
  expect(goalTurns()).toEqual(['two 1']);
});

it('takes a waiting turn back when the person pauses the goal, and gives it anew when it goes on', async () => {
  const sue = await newPersona('Sue');
  const busy = await keepBusy(sue, 'sue-is-busy');
  await newChat('paused', memory(sue));
  await setChatGoal('paused', 'Sort it');
  await waitsInLine(sue, 'paused');
  await holdChatGoal('paused');
  expect(await goalIs('paused', ({ turn }) => !turn, 'the turn to be taken back')).toMatchObject({ state: 'paused', rounds: 0, pause: { reason: 'person' } });
  chats.letAnswer();
  await busy;
  await pumpPersonaFlowDispatches(sue);
  expect(goalTurns()).toEqual([]);

  reachesIt();
  await resumeChatGoal('paused');
  expect(await isReached('paused')).toMatchObject({ rounds: 1 });
  expect(goalTurns()).toEqual(['two 1']);
});

it('waits for an automation that works alone, and gives the turn to whoever was chosen in the meantime', async () => {
  await newChat('chosen-late', ai('one'));
  reachesIt();
  const release = acquireWorkspaceRunBarrier('night');
  try {
    await setChatGoal('chosen-late', 'Do it');
    await waitUntil(() => heldBackWaiters() === 1, { waitingFor: 'the goal turn to wait for the automation' });
    expect(goalTurns()).toEqual([]);
    expect(await loadChatGoal('chosen-late')).toMatchObject({ state: 'active', rounds: 0, failedRounds: 0 });
    await chats.setup('chosen-late', { answerer: ai('two') });
  } finally {
    release();
  }
  await isReached('chosen-late');
  expect(goalTurns()).toEqual(['two 1']);
});

it('says that its agent is gone, and goes on once somebody else is chosen', async () => {
  const ann = await newPersona('Ann');
  await newChat('without-ann', memory(ann));
  await chats.ask('without-ann', 'Hello Ann', { personaId: ann });
  await waitUntil(async () => {
    const { previewToken } = await previewPersonaDeletion(ann);
    return deletePersona(ann, { previewToken, archivePolicy: 'anonymize', confirmation: 'DELETE' }).then(() => true, error => {
      if (error instanceof PersonaDeletionConflictError) return false;
      throw error;
    });
  }, { waitingFor: 'the agent with memory to be deleted' });
  await setChatGoal('without-ann', 'Go on');
  expect((await goalIs('without-ann', ({ state }) => state === 'paused', 'the goal to say why it rests')).pause?.reason).toBe('nobody');

  reachesIt();
  await chats.setup('without-ann', { answerer: ai('one') });
  await resumeChatGoal('without-ann');
  await isReached('without-ann');
  expect(goalTurns()).toEqual(['one 1']);
});

it('works for the person who set the goal', async () => {
  await newChat('for-lea', ai('one'));
  reachesIt();
  await runForAutomationStarter('lea', () => setChatGoal('for-lea', 'Do it for me'));
  await isReached('for-lea');
  expect((await loadConversationState('for-lea'))?.startedBy).toBe('lea');
});

it('rests when an agent with two steps only passes the work on and always says the same', async () => {
  const agent = await chats.saveAgent('two-steps', 'one', 'First one step, then the other.');
  const [start, thinks, finish] = agent.nodes;
  const writes = { ...structuredClone(thinks), id: 'writes', data: { ...structuredClone(thinks.data), label: 'Writer' } };
  await flowService.saveFlow({
    ...agent, nodes: [start, thinks, writes, finish],
    edges: [agent.edges[0], { ...agent.edges[0], id: 'on', source: thinks.id, target: 'writes' }, { ...agent.edges[1], source: 'writes' }],
  });
  await newChat('passes-on', { kind: 'agent', id: 'two-steps' });
  chats.toolsToUse = ['handoff'];
  await setChatGoal('passes-on', 'Write a report');
  await goalIs('passes-on', ({ retryAt }) => retryAt !== undefined, 'the first turn to end');
  chats.toolsToUse = ['handoff'];
  await nextTurnIsDue('passes-on');
  expect(await goalIs('passes-on', ({ state }) => state === 'paused', 'the goal to rest'))
    .toMatchObject({ rounds: 2, quietRounds: 2, pause: { reason: 'no_progress' } });
  expect((await chats.read('passes-on')).messages.some(({ role }) => role === 'tool')).toBe(true);
});
