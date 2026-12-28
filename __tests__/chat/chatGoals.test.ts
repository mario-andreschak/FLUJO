/**
 * Goals in chats with an agent (#1225), through the real chat path: the goal
 * route, the flow-run announcement, the goal runtime, runFlow, the flow engine
 * and the OpenAI-compatible adapter against a loopback stand-in model that
 * records what reaches it. Only the model's answers are scripted.
 */
import { promises as fs } from 'node:fs';
import { createServer, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Flow, FlowNode } from '@/shared/types/flow';
import type { Model } from '@/shared/types/model';
import type { ChatGoal } from '@/shared/types/chatGoal';
import type { FlujoChatMessage } from '@/shared/types/chat';
import { makeLocalRequest } from '../utils/localRequest';

const mockFlows = new Map<string, Flow>();
let mockBaseUrl = '';
// Naming the chat asks the model once more, in the background (chatNames.test.ts); here only the turns count.
jest.mock('@/backend/execution/flow/chatName', () => ({
  ...jest.requireActual('@/backend/execution/flow/chatName'), nameChatByItsAi: () => undefined,
}));
jest.mock('@/backend/services/flow', () => ({
  flowService: {
    getFlow: async (id: string) => mockFlows.get(id) ?? null,
    getFlowByName: async (name: string) => [...mockFlows.values()].find((flow) => flow.name === name) ?? null,
    loadFlows: async () => [...mockFlows.values()],
  },
}));
jest.mock('@/backend/services/model', () => ({
  modelService: {
    getModel: async (id: string): Promise<Model> => ({
      id, name: 'goal-fixture', provider: 'openai', adapter: 'openai', ApiKey: '', baseUrl: mockBaseUrl,
    }),
    loadModels: async () => [{ id: 'goal-model', name: 'goal-fixture' }],
    resolveAndDecryptApiKey: async () => 'loopback-fixture-key',
  },
}));
jest.mock('@/utils/encryption/lockGate', () => ({ assertUnlocked: async () => undefined }));

import { runForAutomationStarter } from '@/backend/services/accounts/context';
import { runFlow } from '@/backend/execution/flow/runFlow';
import { FlowExecutor } from '@/backend/execution/flow/FlowExecutor';
import { loadConversationState } from '@/backend/execution/flow/loadConversationState';
import { executionEventBus } from '@/backend/execution/flow/engine/ExecutionEventBus';
import { GET, PATCH, POST, DELETE } from '@/app/v1/chat/conversations/[conversationId]/goal/route';
import { POST as CANCEL } from '@/app/v1/chat/conversations/[conversationId]/cancel/route';
import { loadChatGoal, mutateChatGoal } from '@/backend/services/chatGoals/chatGoalStore';
import { checkChatGoal, ensureChatGoalListener, scheduleChatGoalCheck, type ChatGoalCheck } from '@/backend/services/chatGoals/chatGoalRuntime';
import { isAnythingAtWork } from '@/backend/services/stayAwake/atWork';
import { getFlowRunEventBus, isFlowSignalEvent } from '@/backend/services/scheduler/flowRunEventBus';
import { saveCollectionItem, saveItem } from '@/utils/storage/backend';
import { StorageKey } from '@/shared/types/storage';
import { goOnAfterRestart } from '@/backend/services/pendingInputs/goOnAfterRestart';
import { pausedUntil } from '@/backend/execution/flow/pendingInputs';
import { waitUntil } from '../helpers/waitFor';

jest.setTimeout(90_000);

function node(id: string, type: string, properties: Record<string, unknown> = {}): FlowNode {
  return { id, type, position: { x: 0, y: 0 }, data: { label: id, type, properties } } as FlowNode;
}

/** Start -> Process, an agent with one model step and no tools. */
function agentFlow(id: string): Flow {
  const definition = {
    id,
    name: id,
    nodes: [
      node('start', 'start', { promptTemplate: 'You are a helpful agent.' }),
      node('process', 'process', { boundModel: 'goal-model', promptTemplate: 'Do what is asked.' }),
    ],
    edges: [{ id: 'start-process', source: 'start', target: 'process', data: { edgeType: 'standard' } }],
  } as unknown as Flow;
  mockFlows.set(id, definition);
  return definition;
}

type WireMessage = { role: string; content: unknown; [key: string]: unknown };
type WireBody = { stream?: boolean; stream_options?: { include_usage?: boolean }; messages?: WireMessage[] };

const text = (content: unknown) => (typeof content === 'string' ? content : JSON.stringify(content ?? ''));

/** The reply the stand-in model gives: to a goal turn (with its round) or to the person. */
type Planner = (lastUser: string, round: number | undefined) => string | { status: number; message: string; headers?: Record<string, string> };
let planner: Planner = () => 'ok';
/** While set, the model holds its answer until the promise settles. */
let hold: Promise<void> | undefined;
const requests: WireBody[] = [];

async function answer(response: ServerResponse, body: WireBody) {
  const lastUser = [...(body.messages ?? [])].reverse().find((message) => message.role === 'user');
  const userText = text(lastUser?.content);
  const round = /^Goal \(round (\d+)\):/.exec(userText)?.[1];
  if (hold) await hold;
  const planned = planner(userText, round ? Number(round) : undefined);
  if (typeof planned !== 'string') {
    response.writeHead(planned.status, { 'Content-Type': 'application/json', ...planned.headers });
    response.end(JSON.stringify({ error: { message: planned.message, type: 'invalid_request_error' } }));
    return;
  }
  const message = { role: 'assistant', content: planned, refusal: null };
  if (body.stream) {
    response.writeHead(200, { 'Content-Type': 'text/event-stream' });
    response.write(`data: ${JSON.stringify({ id: 'c', object: 'chat.completion.chunk', created: 1, model: 'goal-fixture',
      choices: [{ index: 0, delta: message, finish_reason: 'stop' }] })}\n\n`);
    if (body.stream_options?.include_usage) {
      response.write(`data: ${JSON.stringify({ id: 'c', object: 'chat.completion.chunk', created: 1, model: 'goal-fixture',
        choices: [], usage: { prompt_tokens: 10, completion_tokens: 2, total_tokens: 12 } })}\n\n`);
    }
    response.end('data: [DONE]\n\n');
    return;
  }
  response.writeHead(200, { 'Content-Type': 'application/json' });
  response.end(JSON.stringify({ id: 'c', object: 'chat.completion', created: 1, model: 'goal-fixture',
    choices: [{ index: 0, message, finish_reason: 'stop' }], usage: { prompt_tokens: 10, completion_tokens: 2, total_tokens: 12 } }));
}

let server: Server;
/** The chat of every run FLUJO announced as finished, in order. */
const finishedRuns: string[] = [];
let stopListening: () => void = () => undefined;

beforeAll(async () => {
  server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on('data', (chunk) => chunks.push(Buffer.from(chunk)));
    request.on('end', () => {
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as WireBody;
      requests.push(body);
      void answer(response, body);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  mockBaseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;
  stopListening = getFlowRunEventBus().subscribe((event) => {
    if (!isFlowSignalEvent(event)) finishedRuns.push(event.conversationId);
  });
  await saveItem(StorageKey.MODELS, [{ id: 'goal-model', name: 'goal-fixture', provider: 'openai', adapter: 'openai', ApiKey: '', baseUrl: mockBaseUrl }]);
});

afterAll(async () => {
  stopListening();
  server.closeAllConnections();
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

beforeEach(() => {
  requests.length = 0;
  planner = () => 'ok';
  hold = undefined;
  FlowExecutor.clearFlowCache();
});

const params = (conversationId: string) => ({ params: Promise.resolve({ conversationId }) });
const setGoal = (conversationId: string, goalText: string) =>
  POST(makeLocalRequest({ body: { text: goalText } }) as never, params(conversationId));
const patchGoal = (conversationId: string, action: string) =>
  PATCH(makeLocalRequest({ body: { action } }) as never, params(conversationId));

/** A person's turn in the chat, the way the chat page sends it. */
const personTurn = (conversationId: string, prompt: string) => runFlow({
  conversationId, flowId: conversationId, messages: [{ role: 'user', content: prompt }],
  source: 'chat', mode: 'conversation', userTurn: true, resumeAsNewTurn: true,
});

async function waitFor<T>(read: () => Promise<T>, done: (value: T) => boolean, what: string, timeoutMs = 45_000): Promise<T> {
  let last!: T;
  try {
    await waitUntil(async () => done(last = await read()), { timeoutMs, waitingFor: what });
  } catch (error) {
    throw new Error(`${(error as Error).message}; last value: ${JSON.stringify(last)}`);
  }
  return last;
}

/** The looks at a chat's goal that FLUJO has planned or is running; a look is what starts a goal turn. */
const goalChecksOf = (conversationId: string) => [
  ...((globalThis as { __flujoChatGoalChecks?: Map<string, unknown> }).__flujoChatGoalChecks?.keys() ?? []),
].filter((key) => key.endsWith(`\u0000${conversationId}`));

/**
 * No further goal turn starts: every look FLUJO planned at the chat has run,
 * and one more look now ends with `status` instead of starting a turn.
 */
async function expectNoNextGoalTurn(conversationId: string, status: ChatGoalCheck) {
  await waitUntil(() => goalChecksOf(conversationId).length === 0, { waitingFor: 'the planned goal checks to finish' });
  expect(await checkChatGoal(conversationId)).toBe(status);
}

const goalOf = (conversationId: string) => loadChatGoal(conversationId);
async function makeGoalRetryDue(conversationId: string) {
  const waiting = await waitFor(() => goalOf(conversationId),
    (goal) => goal?.rounds === 1 && goal.retryAt !== undefined, 'the goal to schedule its next try');
  expect(waiting!.retryAt).toBeGreaterThan(Date.now());
  expect(goalChecksOf(conversationId)).toHaveLength(1);
  await mutateChatGoal(conversationId, (goal) => ({ goal: { ...goal!, retryAt: Date.now() - 1 }, result: undefined }));
  scheduleChatGoalCheck(conversationId, 0);
}
const settledIdle = async (conversationId: string) => {
  const state = await loadConversationState(conversationId);
  return state?.status !== 'running';
};
const goalTurns = (messages: FlujoChatMessage[]) => messages.filter((message) => message.goalTurn);

/** A chat with one finished exchange; only later requests are counted. */
async function startChat(conversationId: string) {
  agentFlow(conversationId);
  await personTurn(conversationId, 'Hello');
  await waitFor(() => settledIdle(conversationId), Boolean, 'the first turn to end');
  requests.length = 0;
}

describe('goals in a chat with an agent', () => {
  it('keeps the agent working, one turn after another, until it says the goal is met', async () => {
    const id = 'goal-reached';
    agentFlow(id);
    await startChat(id);
    planner = (_user, round) => (round === undefined ? 'ok'
      : round < 2 ? 'Made the first change.' : 'Checked every file.\nGOAL ACHIEVED');

    const response = await setGoal(id, 'Tidy up every file');
    expect(response.status).toBe(201);
    expect(await response.json()).toMatchObject({ goal: { state: 'active', text: 'Tidy up every file' }, running: false });

    await makeGoalRetryDue(id);
    const goal = await waitFor(() => goalOf(id), (value) => value?.state === 'achieved', 'the goal to be reached');
    expect(goal).toMatchObject({ rounds: 2, quietRounds: 0, lastNote: 'Checked every file.' });

    // Only the person's turn and two goal turns reached the model.
    expect(requests).toHaveLength(2);
    const firstGoalTurn = text(requests[0].messages?.at(-1)?.content);
    expect(firstGoalTurn).toMatch(/^Goal \(round 1\): Tidy up every file/);
    expect(firstGoalTurn).toContain('GOAL ACHIEVED');
    expect(text(requests[1].messages?.at(-1)?.content)).toMatch(/^Goal \(round 2\):/);
    // The goal marker is display-only; it never reaches the model.
    expect(JSON.stringify(requests)).not.toContain('goalTurn');

    const state = await loadConversationState(id);
    expect(goalTurns(state!.messages).map((message) => message.goalTurn)).toEqual([
      { goalId: goal!.id, round: 1 },
      { goalId: goal!.id, round: 2 },
    ]);
    expect(state!.messages.at(-1)).toMatchObject({ role: 'assistant', content: 'Checked every file.\nGOAL ACHIEVED' });

    // A reached goal starts no more turns.
    await expectNoNextGoalTurn(id, 'achieved');
    expect(requests).toHaveLength(2);
  });

  it('is looked at less and less often while it cannot be read', async () => {
    const id = 'goal-unreadable';
    const { readFile } = fs;
    const unreadable = jest.spyOn(fs, 'readFile').mockImplementation((async (...args: Parameters<typeof readFile>) => {
      if (String(args[0]).includes(id)) throw Object.assign(new Error('EISDIR: illegal operation on a directory, read'), { code: 'EISDIR' });
      return readFile(...args);
    }) as typeof readFile);
    const checks = (globalThis as { __flujoChatGoalChecks?: Map<string, { dueAt: number }> }).__flujoChatGoalChecks!;
    const nextLook = () => checks.get(goalChecksOf(id)[0]);
    const lookAfter = async (before?: { dueAt: number }) => {
      await waitUntil(() => nextLook() !== undefined && nextLook() !== before, { waitingFor: 'the next look to be planned' });
      return { ...nextLook()!, look: nextLook(), pause: nextLook()!.dueAt - Date.now() };
    };
    scheduleChatGoalCheck(id, 0);
    const first = await lookAfter(nextLook());
    const second = await lookAfter(first.look);
    unreadable.mockRestore();
    expect(first.pause).toBeGreaterThan(500);
    expect(second.pause).toBeGreaterThan(first.pause * 1.5);
    await waitUntil(() => nextLook() === undefined, { waitingFor: 'the look that can read it' });
  });

  it('tells the open chat whenever the goal is another one', async () => {
    const id = 'goal-tells';
    let heard = 0;
    const forget = executionEventBus.subscribe(id, ({ type }) => { if (type === 'goal:update') heard += 1; });
    const announce = jest.spyOn(executionEventBus, 'announce');
    const heardAfter = async (change: () => Promise<unknown>) => {
      const before = heard;
      await change();
      await Promise.all(announce.mock.results.map(({ value }) => value));
      return heard - before;
    };
    const goal = { id: 'g', conversationId: id, text: 'Tidy up', state: 'paused', createdAt: 1, updatedAt: 1, rounds: 0, quietRounds: 0, failedRounds: 0 } as ChatGoal;
    expect(await heardAfter(() => mutateChatGoal(id, () => ({ goal, result: undefined })))).toBe(1);
    expect(await heardAfter(() => mutateChatGoal(id, () => ({ result: undefined })))).toBe(0);
    expect(await heardAfter(() => mutateChatGoal(id, () => ({ goal: null, result: undefined })))).toBe(1);
    expect(await heardAfter(() => mutateChatGoal(id, () => ({ goal: null, result: undefined })))).toBe(0);
    forget();
  });

  it('works for whoever set it or let it go on, not for whoever wrote last', async () => {
    const id = 'goal-of-a-person';
    agentFlow(id);
    const workedFor = async () => (await loadConversationState(id))?.startedBy;
    await runForAutomationStarter('ben', () => personTurn(id, 'Hello'));
    await waitFor(() => settledIdle(id), Boolean, 'the first turn to end');
    expect(await workedFor()).toBe('ben');

    planner = (_user, round) => (round === undefined ? 'ok' : 'I need a decision.\nGOAL BLOCKED: which one?');
    await runForAutomationStarter('cleo', () => setGoal(id, 'Tidy up every file'));
    await waitFor(() => goalOf(id), (goal) => goal?.state === 'paused', 'the goal to wait');
    expect(await workedFor()).toBe('cleo');

    planner = () => 'Done.\nGOAL ACHIEVED';
    await runForAutomationStarter('ben', () => patchGoal(id, 'resume'));
    await waitFor(() => goalOf(id), (goal) => goal?.state === 'achieved', 'the goal to be reached');
    expect(await workedFor()).toBe('ben');
  });

  it('starts at once in a new chat with no messages', async () => {
    const id = 'goal-new-chat';
    agentFlow(id);
    await saveCollectionItem('conversations', id, {
      conversationId: id, title: 'New chat', flowId: id, messages: [], source: 'chat', createdAt: 1, updatedAt: 1,
      trackingInfo: { executionId: `exec-${id}`, startTime: 1, nodeExecutionTracker: [] },
    });
    planner = () => 'Done.\nGOAL ACHIEVED';
    expect((await setGoal(id, 'Say hello')).status).toBe(201);
    const goal = await waitFor(() => goalOf(id), (value) => value?.state === 'achieved', 'the goal to be reached');
    expect(goal?.rounds).toBe(1);
    const state = await loadConversationState(id);
    expect(state!.messages.filter((message) => message.role !== 'system').map((message) => message.role))
      .toEqual(['user', 'assistant']);
    expect(state!.messages.find((message) => message.role === 'user')?.goalTurn).toEqual({ goalId: goal!.id, round: 1 });
  });

  it('pauses when the same no-action answer proves a real circle, and goes on once the person writes', async () => {
    const id = 'goal-quiet';
    agentFlow(id);
    await startChat(id);
    planner = (_user, round) => (round === undefined ? 'Sure, I will try.' : 'Still thinking about it.');
    await setGoal(id, 'Write the report');

    await makeGoalRetryDue(id);
    const paused = await waitFor(() => goalOf(id), (value) => value?.state === 'paused', 'the goal to pause');
    expect(paused).toMatchObject({ rounds: 2, quietRounds: 2, pause: { reason: 'no_progress' } });
    expect(text(requests[1].messages?.at(-1)?.content)).toContain('Your last reply took no action. Do something concrete now');
    await expectNoNextGoalTurn(id, 'paused');
    expect(requests).toHaveLength(2);

    planner = (_user, round) => (round === undefined ? 'Sure, I will try.' : 'Report written and checked.\nGOAL ACHIEVED');
    await personTurn(id, 'Use the notes in the folder.');
    const reached = await waitFor(() => goalOf(id), (value) => value?.state === 'achieved', 'the goal to go on and be reached');
    expect(reached).toMatchObject({ rounds: 3, quietRounds: 0 });
  });

  it('waits for the person when the agent says it is blocked', async () => {
    const id = 'goal-blocked';
    agentFlow(id);
    await startChat(id);
    planner = (_user, round) => (round === undefined ? 'ok' : 'I cannot reach the server.\nGOAL BLOCKED: I need the server password');
    await setGoal(id, 'Deploy the site');
    const goal = await waitFor(() => goalOf(id), (value) => value?.state === 'paused', 'the goal to wait');
    expect(goal?.pause).toMatchObject({ reason: 'blocked', detail: 'I need the server password' });
    expect(goal?.rounds).toBe(1);
  });

  it('pauses with the error when a goal turn fails and cannot be retried', async () => {
    const id = 'goal-error';
    agentFlow(id);
    await startChat(id);
    planner = (_user, round) => (round === undefined ? 'ok' : { status: 400, message: 'The model rejected the request.' });
    await setGoal(id, 'Fix the build');
    const goal = await waitFor(() => goalOf(id), (value) => value?.state === 'paused', 'the goal to pause');
    expect(goal?.pause?.reason).toBe('error');
    expect(goal?.failedRounds).toBe(1);
  });

  it('waits in the turn itself when the plan of its AI is used up, and goes on with it', async () => {
    const id = 'goal-plan-empty';
    await startChat(id);
    planner = () => ({ status: 429, message: 'You have reached your usage limit.' });
    await setGoal(id, 'Count the files');
    const resumesAt = await waitFor(async () => pausedUntil((await loadConversationState(id))!), (time) => time !== undefined, 'the chat to pause');
    expect(await checkChatGoal(id)).toBe('waiting');
    expect(await goalOf(id)).toMatchObject({ state: 'active', rounds: 1, failedRounds: 0 });

    planner = () => 'There are 3 files.\nGOAL ACHIEVED';
    const { now } = Date;
    try {
      Date.now = () => resumesAt! + 1;
      await goOnAfterRestart({ full: false });
    } finally {
      Date.now = now;
    }
    expect(await waitFor(() => goalOf(id), (value) => value?.state === 'achieved', 'the goal to be reached')).toMatchObject({ rounds: 1, failedRounds: 0 });
  });

  it('retries a failed goal turn once its wait is over', async () => {
    const id = 'goal-retry';
    agentFlow(id);
    await startChat(id);
    // A transient failure was looked at already and FLUJO waits until retryAt.
    await mutateChatGoal(id, () => {
      const goal: ChatGoal = {
        id: 'goal_retry', conversationId: id, text: 'Count the files', state: 'active', createdAt: 1, updatedAt: 1,
        rounds: 1, quietRounds: 0, failedRounds: 1, retryAt: Date.now() + 60_000,
      };
      return { goal, result: undefined };
    });
    const state = await loadConversationState(id);
    await mutateChatGoal(id, (goal) => ({ goal: { ...goal!, reviewedMessageId: state!.messages.at(-1)!.id }, result: undefined }));
    expect(await checkChatGoal(id)).toBe('later');
    expect(requests).toHaveLength(0);

    planner = () => 'There are 3 files.\nGOAL ACHIEVED';
    await mutateChatGoal(id, (goal) => ({ goal: { ...goal!, retryAt: Date.now() - 1 }, result: undefined }));
    expect(await checkChatGoal(id)).toBe('started');
    const goal = await waitFor(() => goalOf(id), (value) => value?.state === 'achieved', 'the retried goal to be reached');
    expect(goal).toMatchObject({ rounds: 2, failedRounds: 0 });
  });

  it('keeps the computer awake until its next try tonight, and no longer once the person paused it', async () => {
    const id = 'goal-tonight';
    agentFlow(id);
    await startChat(id);
    planner = () => ({ status: 400, message: 'no' });
    const waitsUntil = (retryAt: number) => mutateChatGoal(id, () => ({ goal: {
      id: 'goal_tonight', conversationId: id, text: 'Count the files', state: 'active', createdAt: 1, updatedAt: 1,
      rounds: 1, quietRounds: 0, failedRounds: 1, retryAt,
    } satisfies ChatGoal, result: undefined }));
    ensureChatGoalListener();
    expect(await isAnythingAtWork()).toBe(false);
    await waitsUntil(Date.now() + 3 * 60 * 60_000);
    expect(await isAnythingAtWork()).toBe(true);
    await waitsUntil(Date.now() + 100 * 60 * 60_000);
    expect(await isAnythingAtWork()).toBe(false);
    await waitsUntil(Date.now() + 3 * 60 * 60_000);
    await patchGoal(id, 'pause');
    expect(await isAnythingAtWork()).toBe(false);
  });

  it('keeps the computer awake while a chat waits hours for its AI, whether its run goes on meanwhile or not', async () => {
    const id = 'chat-tonight';
    agentFlow(id);
    planner = () => ({ status: 429, message: 'Too many requests', headers: { 'retry-after': '18000' } });
    await personTurn(id, 'Hello');
    expect(pausedUntil((await loadConversationState(id))!)).toBeGreaterThan(Date.now());
    expect(await isAnythingAtWork()).toBe(true);
    await CANCEL(makeLocalRequest({ body: {} }) as never, params(id));
    expect(await isAnythingAtWork()).toBe(false);
  });

  it('holds the goal when the person presses Stop, and goes on after their next message', async () => {
    const id = 'goal-stop';
    agentFlow(id);
    await startChat(id);
    let release!: () => void;
    hold = new Promise<void>((resolve) => { release = resolve; });
    planner = (_user, round) => (round === undefined ? 'ok' : 'Working…');
    await setGoal(id, 'Rename the photos');
    await waitFor(async () => requests.length, (count) => count >= 1, 'the first goal turn to reach the model');

    const stopped = await CANCEL(makeLocalRequest() as never, params(id));
    expect(stopped.status).toBe(200);
    expect((await goalOf(id))?.pause?.reason).toBe('stopped');
    hold = undefined;
    release();
    await waitFor(() => settledIdle(id), Boolean, 'the stopped turn to end');
    await expectNoNextGoalTurn(id, 'paused');
    expect(requests).toHaveLength(1);
    expect((await goalOf(id))?.state).toBe('paused');

    planner = (_user, round) => (round === undefined ? 'Got it.' : 'All photos renamed.\nGOAL ACHIEVED');
    await personTurn(id, 'Use the date as the name.');
    const goal = await waitFor(() => goalOf(id), (value) => value?.state === 'achieved', 'the goal to go on after the message');
    expect(goal?.rounds).toBe(2);
  });

  it('pauses on /goal pause until /goal resume, even when the person writes, and clears on /goal clear', async () => {
    const id = 'goal-controls';
    agentFlow(id);
    await startChat(id);
    let release!: () => void;
    hold = new Promise<void>((resolve) => { release = resolve; });
    planner = (_user, round) => (round === undefined ? 'ok' : 'Step done.');
    await setGoal(id, 'Sort the inbox');
    await waitFor(async () => requests.length, (count) => count >= 1, 'the first goal turn to reach the model');

    const pausedResponse = await patchGoal(id, 'pause');
    expect(pausedResponse.status).toBe(200);
    expect(await pausedResponse.json()).toMatchObject({ goal: { state: 'paused', pause: { reason: 'person' } } });
    hold = undefined;
    release();
    await waitFor(() => settledIdle(id), Boolean, 'the running goal turn to end');
    const runsBefore = finishedRuns.filter((runId) => runId === id).length;
    await personTurn(id, 'How is it going?');
    // The person's finished turn is what makes FLUJO look at the goal again.
    await waitUntil(() => finishedRuns.filter((runId) => runId === id).length > runsBefore, {
      waitingFor: "the person's turn to be announced",
    });
    await expectNoNextGoalTurn(id, 'paused');
    expect(requests).toHaveLength(2);
    expect((await goalOf(id))?.state).toBe('paused');

    planner = (_user, round) => (round === undefined ? 'ok' : 'Inbox sorted.\nGOAL ACHIEVED');
    const resumed = await patchGoal(id, 'resume');
    expect(await resumed.json()).toMatchObject({ goal: { state: 'active' } });
    await waitFor(() => goalOf(id), (value) => value?.state === 'achieved', 'the resumed goal to be reached');

    const shown = await GET(makeLocalRequest() as never, params(id));
    expect(await shown.json()).toMatchObject({ goal: { state: 'achieved', text: 'Sort the inbox' } });
    const cleared = await DELETE(makeLocalRequest() as never, params(id));
    expect(await cleared.json()).toMatchObject({ goal: { text: 'Sort the inbox' } });
    expect(await goalOf(id)).toBeNull();
    expect((await patchGoal(id, 'resume')).status).toBe(404);
  });

  it('refuses goals for unknown chats and empty text', async () => {
    expect((await setGoal('goal-missing', 'Anything')).status).toBe(404);

    agentFlow('goal-text');
    await personTurn('goal-text', 'Hello');
    expect((await setGoal('goal-text', '   ')).status).toBe(400);
    expect(await goalOf('goal-text')).toBeNull();
  });
});
