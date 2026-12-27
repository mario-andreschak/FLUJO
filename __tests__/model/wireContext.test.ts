/**
 * The summary of the next fold is written in the background after a reply
 * (#1877), so the request that has to fold history need not wait for one.
 */
import type { FlujoChatMessage } from '@/shared/types/chat';
import type { SharedState } from '@/backend/execution/flow/types';
import type { Model } from '@/shared/types/model';

const mockStates = new Map<string, SharedState>();
/** What a restart finds: the chats as they were last saved. */
const mockDisk = new Map<string, string>();
jest.mock('@/backend/execution/flow/conversationStateRegistry', () => ({ getConversationStates: () => mockStates }));
jest.mock('@/backend/execution/flow/persistConversationState', () => ({
  persistConversationAtRest: async (id: string, state: unknown) => { mockDisk.set(id, JSON.stringify(state)); },
}));
jest.mock('@/backend/execution/flow/loadConversationState', () => ({
  loadConversationState: async (id: string) => {
    if (!mockStates.has(id) && mockDisk.has(id)) mockStates.set(id, JSON.parse(mockDisk.get(id)!));
    return mockStates.get(id);
  },
}));
const mockMarkTerminal = jest.fn();
jest.mock('@/backend/execution/flow/conversationStateCache', () => ({
  markTerminal: (...args: unknown[]) => mockMarkTerminal(...args), forgetOutdatedCopy: async () => undefined,
}));
jest.mock('@/utils/storage/backend', () => ({ ...jest.requireActual('@/utils/storage/backend'), loadItem: async () => ({}) }));
jest.mock('@/backend/services/runResources', () => ({
  listRunResources: async () => [],
  writeRunResource: async ({ conversationId, name }: { conversationId: string; name: string }) => ({ uri: `flujo://run/${conversationId}/${name}` }),
}));

import { buildWireContext, letRequestGoFirst, prepareNextFold, type WireContextDeps, type WireContextStep } from '@/backend/execution/flow/context/wireContext';
import { contextSummaryLine } from '@/backend/execution/flow/context/contextSummaryLine';
import { COMPACTION_SUMMARY_MARKER } from '@/shared/summaryMarker';
import { withConversationExecutionLock } from '@/backend/execution/flow/conversationExecutionLock';
import { foldsWritten } from '../helpers/foldsWritten';
import { nextTurn, waitForCalls, waitUntil } from '../helpers/waitFor';

const SCOPE = 'agent:full-history';
const WINDOW = 200_000;
type Completion = Awaited<ReturnType<WireContextDeps['generateCompletion']>>;
type Options = NonNullable<Parameters<WireContextDeps['generateCompletion']>[4]>;

const answer = (content: string) => ({ success: true, value: { content, fullResponse: { usage: { prompt_tokens: 1_000, completion_tokens: 50 } } } }) as unknown as Completion;
const generate = jest.fn<Promise<Completion>, Parameters<WireContextDeps['generateCompletion']>>();
const stopped = new Set<string>();
const deps: WireContextDeps = { generateCompletion: generate, isConversationCancelled: id => stopped.has(id) };

let sequence = 0;
const say = (role: 'user' | 'assistant', content: string): FlujoChatMessage => ({ id: `${role}-${++sequence}`, role, content, timestamp: sequence } as FlujoChatMessage);
/** A chat ending with a request, about `share` of the window long. */
function chatOf(share: number, from: readonly FlujoChatMessage[] = []): FlujoChatMessage[] {
  const messages = [...from];
  while (JSON.stringify(messages).length < share * WINDOW * 4) {
    messages.push(say('user', `Task ${sequence}: check module ${sequence}`), say('assistant', `Module ${sequence} is fine. `.padEnd(6_000, '.')));
  }
  return [...messages, say('user', 'And now?')];
}

const step = (conversationId: string, extra: Partial<WireContextStep> = {}): WireContextStep => ({
  conversationId, runId: 'run-1', nodeId: 'agent', view: 'full-history', model: { id: 'model-1', contextWindow: WINDOW }, maxTokens: 8_000, ...extra,
});
function open(conversationId: string, extra: Partial<SharedState> = {}): SharedState {
  const state = { conversationId, status: 'completed', messages: [], ...extra } as unknown as SharedState;
  mockStates.set(conversationId, state);
  return state;
}
/** A summary request that is answered when the test says so, or ends when it is called off. */
function heldSummary() {
  let write!: (text: string) => void;
  let options!: Options;
  generate.mockImplementationOnce(async (...args) => {
    options = args[4]!;
    let text: string | undefined;
    write = value => { text = value; };
    await waitUntil(() => text !== undefined || Boolean(options.shouldAbort?.()), { waitingFor: 'the summary' });
    return text === undefined ? { success: false, error: { message: 'Stopped' } } as Completion : answer(text);
  });
  return { write: (text: string) => write(text), calledOff: () => Boolean(options.shouldAbort?.()) };
}
const savedFold = (id: string) => (JSON.parse(mockDisk.get(id) ?? '{}') as SharedState).preparedFolds?.[SCOPE];
/** The reply to a request the chat's size has brought close to its rolling point. */
async function replied(conversationId: string, messages: FlujoChatMessage[]) {
  prepareNextFold(deps, step(conversationId), [...messages, say('assistant', 'Done.')]);
  await waitUntil(() => Boolean(savedFold(conversationId)), { waitingFor: 'the prepared fold' });
}

beforeEach(() => {
  mockStates.clear();
  mockDisk.clear();
  mockMarkTerminal.mockReset();
  stopped.clear();
  generate.mockReset().mockImplementation(async () => answer('Written while the person waited.'));
});

it('makes one quiet line for one summary boundary', () => {
  const line = contextSummaryLine([], 'answer-1', 'agent', 123)!;
  expect(line).toMatchObject({
    role: 'assistant', content: COMPACTION_SUMMARY_MARKER, timestamp: 123, outOfContext: true,
    processNodeId: 'agent', contextSummary: { boundaryId: 'answer-1' },
  });
  expect(contextSummaryLine([line], 'answer-1', 'agent', 124)).toBeUndefined();
});

it('folds without a summary request of its own when the reply before left one ready', async () => {
  const state = open('ready');
  const early = chatOf(0.3);
  prepareNextFold(deps, step('ready'), [...early, say('assistant', 'Done.')]);
  await foldsWritten();
  expect(generate).not.toHaveBeenCalled();

  generate.mockResolvedValueOnce(answer('Written ahead.'));
  const near = chatOf(0.62, early);
  await replied('ready', near);
  expect(await buildWireContext(deps, step('ready'), near)).toBeNull();

  const onCompacting = jest.fn();
  const result = await buildWireContext(deps, step('ready'), chatOf(0.8, near), onCompacting);
  expect(result!.checkpoint!.summary).toBe('Written ahead.');
  expect(generate).toHaveBeenCalledTimes(1);
  expect(generate.mock.calls[0][4]).toMatchObject({ runId: 'run-1' });
  expect(onCompacting).not.toHaveBeenCalled();
  expect(result!.event.measurement).toMatchObject({ summarizerCalls: 1, usage: { inputTokens: 1_000, outputTokens: 50 } });
  expect(state.preparedFolds).toBeUndefined();
  expect(mockMarkTerminal).toHaveBeenCalledTimes(1);
});

it('is ready after a restart', async () => {
  open('restarted');
  generate.mockResolvedValueOnce(answer('Written before the restart.'));
  const near = chatOf(0.62);
  await replied('restarted', near);

  mockStates.set('restarted', JSON.parse(mockDisk.get('restarted')!) as SharedState);
  const result = await buildWireContext(deps, step('restarted'), chatOf(0.8, near));
  expect(result!.checkpoint!.summary).toBe('Written before the restart.');
  expect(generate).toHaveBeenCalledTimes(1);
});

it('is saved only once the run it began in has let go of the chat, and used by that run before', async () => {
  const state = open('running', { status: 'running' });
  const near = chatOf(0.62);
  generate.mockResolvedValueOnce(answer('Written ahead.'));
  await withConversationExecutionLock('running', async () => {
    prepareNextFold(deps, step('running'), [...near, say('assistant', 'Done.')]);
    await waitUntil(() => Boolean(state.preparedFolds?.[SCOPE]));
    for (let turn = 0; turn < 20; turn++) await nextTurn();
    expect(mockDisk.has('running')).toBe(false);
  });
  await waitUntil(() => Boolean(savedFold('running')));
});

it('is waited for, not written twice, when the request that folds comes before it is ready', async () => {
  open('waiting', { status: 'running' });
  const near = chatOf(0.62);
  const summary = heldSummary();
  prepareNextFold(deps, step('waiting'), [...near, say('assistant', 'Done.')]);
  await waitForCalls(generate);
  prepareNextFold(deps, step('waiting'), [...near, say('assistant', 'Done.')]);

  const onCompacting = jest.fn();
  const run = withConversationExecutionLock('waiting', () => buildWireContext(deps, step('waiting'), chatOf(0.8, near), onCompacting));
  await waitForCalls(onCompacting);
  summary.write('Just in time.');
  expect((await run)!.checkpoint!.summary).toBe('Just in time.');
  expect(generate).toHaveBeenCalledTimes(1);
  expect(onCompacting.mock.calls).toEqual([[true], [false]]);
});

it.each(['Stop', 'the end of the request'])('ends with %s, together with the request that waits for it', async how => {
  open('called-off');
  const near = chatOf(0.62);
  const summary = heldSummary();
  prepareNextFold(deps, step('called-off'), [...near, say('assistant', 'Done.')]);
  await waitForCalls(generate);
  let ended = false;
  const onCompacting = jest.fn();
  const building = buildWireContext(deps, step('called-off', { shouldAbort: () => ended }), chatOf(0.8, near), onCompacting);
  await waitForCalls(onCompacting);
  if (how === 'Stop') stopped.add('called-off');
  else ended = true;

  expect((await building)!.checkpoint!.summary).toBe('');
  expect(summary.calledOff()).toBe(true);
  expect(generate).toHaveBeenCalledTimes(1);
});

it('leaves the fold to write its own summary when a covered message changed meanwhile', async () => {
  open('edited');
  const near = chatOf(0.62);
  generate.mockResolvedValueOnce(answer('Written from the old text.'));
  await replied('edited', near);
  const later = chatOf(0.8, near);
  later[0] = { ...later[0], content: 'A different task' } as FlujoChatMessage;
  const result = await buildWireContext(deps, step('edited'), later);
  expect(result!.checkpoint!.summary).toBe('Written while the person waited.');
});

it('is tried once per fold when the model has no summary to give', async () => {
  const state = open('failing');
  const near = chatOf(0.62);
  generate.mockResolvedValue({ success: false, error: { message: 'No' } } as Completion);
  prepareNextFold(deps, step('failing'), [...near, say('assistant', 'Done.')]);
  await waitUntil(() => Boolean(state.preparedFolds?.[SCOPE]));
  prepareNextFold(deps, step('failing'), [...near, say('assistant', 'Done.')]);
  for (let turn = 0; turn < 20; turn++) await nextTurn();
  expect(generate).toHaveBeenCalledTimes(1);

  generate.mockResolvedValue(answer('It works again.'));
  expect((await buildWireContext(deps, step('failing'), chatOf(0.8, near)))!.checkpoint!.summary).toBe('It works again.');
});

it('is written once, kept and used after the person went back to before the last fold', async () => {
  const state = open('went-back');
  const first = chatOf(0.8);
  const boundaryId = (await buildWireContext(deps, step('went-back'), first))!.checkpoint!.boundaryId;
  const back = first.slice(0, first.findIndex(message => message.id === boundaryId) - 1);
  generate.mockClear();
  generate.mockResolvedValueOnce(answer('Written ahead after going back.'));

  let near = chatOf(0.62, back);
  await replied('went-back', near);
  expect(state.contextCheckpoints).toBeUndefined();
  for (let reply = 0; reply < 3; reply++) {
    near = chatOf(0.62, near);
    expect(await buildWireContext(deps, step('went-back'), near)).toBeNull();
    prepareNextFold(deps, step('went-back'), [...near, say('assistant', 'Done.')]);
    for (let turn = 0; turn < 20; turn++) await nextTurn();
  }

  const result = await buildWireContext(deps, step('went-back'), chatOf(0.8, near));
  expect(result!.checkpoint!.summary).toBe('Written ahead after going back.');
  expect(generate).toHaveBeenCalledTimes(1);
});

it('is called off by "/compact", which folds everything now', async () => {
  const state = open('compacted');
  const near = chatOf(0.62);
  const summary = heldSummary();
  prepareNextFold(deps, step('compacted'), [...near, say('assistant', 'Done.')]);
  await waitForCalls(generate);
  state.compactionRequest = { requestedAt: 1 };

  const result = await buildWireContext(deps, step('compacted'), near);
  expect(summary.calledOff()).toBe(true);
  expect(result!.checkpoint!.summary).toBe('Written while the person waited.');
  for (let turn = 0; turn < 20; turn++) await nextTurn();
  expect(state.preparedFolds).toBeUndefined();
});

it('gives way to the next request on an AI server of the person, whichever chat it is for, unless a chat waits for it', async () => {
  const model = { provider: 'openai', baseUrl: 'http://192.168.1.20:8080/v1' } as Model;
  const onOwnServer = (conversationId: string) => step(conversationId, { modelCatalogAdmission: { model } as WireContextStep['modelCatalogAdmission'] });
  const state = open('own-server');
  const near = chatOf(0.62);
  const calling = { ...say('assistant', ''), tool_calls: [{ id: 'call-1', type: 'function', function: { name: 'read_file', arguments: '{}' } }] } as FlujoChatMessage;
  prepareNextFold(deps, onOwnServer('own-server'), [...near, calling]);
  for (let turn = 0; turn < 20; turn++) await nextTurn();
  expect(generate).not.toHaveBeenCalled();

  const first = heldSummary();
  prepareNextFold(deps, onOwnServer('own-server'), [...near, say('assistant', 'Done.')]);
  await waitForCalls(generate);
  letRequestGoFirst({ ...model, baseUrl: 'http://192.168.1.21:8080/v1' } as Model);
  expect(first.calledOff()).toBe(false);
  letRequestGoFirst(model);
  await waitUntil(first.calledOff);
  for (let turn = 0; turn < 20; turn++) await nextTurn();
  expect(state.preparedFolds).toBeUndefined();

  const second = heldSummary();
  prepareNextFold(deps, onOwnServer('own-server'), [...near, say('assistant', 'Done.')]);
  await waitForCalls(generate, 2);
  const onCompacting = jest.fn();
  const waiting = buildWireContext(deps, onOwnServer('own-server'), chatOf(0.8, near), onCompacting);
  await waitForCalls(onCompacting);
  letRequestGoFirst(model);
  second.write('Needed now.');
  expect((await waiting)!.checkpoint!.summary).toBe('Needed now.');
});

it('is not written at the end of a run that nobody watches', async () => {
  open('automation', { source: 'schedule', unattended: true });
  prepareNextFold(deps, step('automation'), [...chatOf(0.62), say('assistant', 'Done.')]);
  for (let turn = 0; turn < 20; turn++) await nextTurn();
  expect(generate).not.toHaveBeenCalled();
});

it('is not written for a run that ends with this reply and is never continued', async () => {
  const state = open('helper', { ephemeral: true, status: 'running' });
  const near = chatOf(0.62);
  const settle = async () => { for (let turn = 0; turn < 20; turn++) await nextTurn(); };
  prepareNextFold(deps, step('helper'), [...near, say('assistant', 'Done.')]);
  await settle();
  expect(generate).not.toHaveBeenCalled();

  generate.mockResolvedValueOnce(answer('Written between two steps.'));
  const calling = { ...say('assistant', ''), tool_calls: [{ id: 'call-1', type: 'function', function: { name: 'read_file', arguments: '{}' } }] } as FlujoChatMessage;
  prepareNextFold(deps, step('helper'), [...near, calling]);
  await waitUntil(() => Boolean(state.preparedFolds?.[SCOPE]));
  await settle();
  expect(mockDisk.has('helper')).toBe(false);
});
