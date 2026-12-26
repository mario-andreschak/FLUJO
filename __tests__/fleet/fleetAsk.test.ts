/**
 * `fleet_ask`: a tool call of a chat asks an agent or an AI of a linked machine. It waits while that machine is away and
 * takes over what was done there, also after a restart of this FLUJO; nothing is done twice and half an answer is never
 * a whole one (docs/features/fleet.md). The link is played; the answers are made by the code that makes them there.
 */
jest.mock('@/backend/services/fleet/client', () => ({ fleetJson: jest.fn(), fleetFetch: jest.fn(), fleetReachability: () => ({}) }));
jest.mock('@/backend/services/fleet/links', () => ({ ...jest.requireActual('@/backend/services/fleet/links'), getLink: jest.fn() }));
jest.mock('@/backend/services/a2a/client', () => ({ tryAgainMs: () => 1 }));

import { FLEET_ASK_NOT_KNOWN, type FleetAgentMark } from '@/shared/fleetModels';
import type { FleetOffers } from '@/shared/types/fleet';
import { getConversationStates } from '@/backend/execution/flow/conversationStateRegistry';
import { executionEventBus } from '@/backend/execution/flow/engine/ExecutionEventBus';
import { stopLinkedRun } from '@/backend/execution/flow/linkedAsk';
import type { SharedState } from '@/backend/execution/flow/types';
import { fleetFetch, fleetJson } from '@/backend/services/fleet/client';
import { FleetError } from '@/backend/services/fleet/errors';
import { getLink } from '@/backend/services/fleet/links';
import { LONGEST_CALL_MS } from '@/backend/services/fleet/patientFetch';
import { askMachine, validateAsk } from '@/backend/services/fleet/remoteWork';
import { loadConversationFile } from '@/backend/execution/flow/conversationFiles';
import { answerOfMachine, brokenAnswer, delta, ended, refusal, type RunChunk } from '../fixtures/fleet/answerOfMachine';
import { waitUntil } from '../helpers/waitFor';

const MACHINE = 'm_abcdefghijklmnopqrstuvwxyz';
const CHAT = 'chat-that-asks';
const KEPT: FleetAgentMark = { conversationId: 'c-1', kept: true };
const OFFERS: FleetOffers = {
  models: [{ id: 'q', name: 'Qwen', callAs: 'model-Qwen' }],
  agents: [{ id: 'w', name: 'Writer', callAs: 'flow-Writer' }, { id: 'default-agent', name: 'FLUJO', callAs: 'flow-FLUJO', isDefault: true }],
  tools: [],
};

interface Sent { path: string; body: Record<string, unknown> & { metadata?: Record<string, string> } }
type There = Response | Error | ((sent: Sent, signal?: AbortSignal | null) => Response | Promise<Response>);

let sent: Sent[] = [];

function machineAnswers(...answers: There[]): void {
  jest.mocked(fleetFetch).mockImplementation(async (_id, path, init) => {
    const request: Sent = { path, body: init?.body ? JSON.parse(String(init.body)) : {} };
    sent.push(request);
    const next = answers.shift() ?? new Error(`${path} was not expected`);
    if (next instanceof Error) throw next;
    return next instanceof Response ? next : next(request, init?.signal);
  });
}

const numberIn = ({ body }: Sent) => body.metadata?.fleetAskId;
const tells = (...chunks: RunChunk[]) => (request: Sent) => answerOfMachine(chunks, { mark: KEPT, asked: numberIn(request) }).response;
const whole = (text: string) => tells(delta(text), ended('completed'), '[DONE]');
const halfOf = (text: string) => (request: Sent) => brokenAnswer(text, { mark: KEPT, asked: numberIn(request)! });
const newNumber = refusal.bind(undefined, 404, FLEET_ASK_NOT_KNOWN);
const plain = (content: unknown, extra: object = {}) => Response.json({ choices: [{ message: { role: 'assistant', content } }], ...extra });
const away = () => FleetError.of('PEER_UNREACHABLE', 'GPU Box cannot be reached right now.', { undelivered: true });
const brokeOnTheWay = () => FleetError.of('PEER_TIMEOUT', 'GPU Box did not answer in time.');
const halfAPlainAnswer = () => new Response(new ReadableStream({
  start(controller) { controller.enqueue(new TextEncoder().encode('{"choices":[{"mess')); controller.error(new Error('terminated')); },
}));

function chatThatAsks(linkedCalls?: SharedState['linkedCalls']) {
  const state = { conversationId: CHAT, logicalRunId: 'run-1', status: 'running', messages: [], linkedCalls } as unknown as SharedState;
  getConversationStates().set(CHAT, state);
  return state;
}
const askAgent = (extra: object = {}, signal?: AbortSignal) =>
  askMachine(MACHINE, validateAsk({ message: 'Build it', agent: 'Writer', call: { run: 'run:run-1', toolCallId: 'call-1' }, ...extra }), signal);
const problemOf = (running: Promise<unknown>) => running.then(() => undefined, (error: unknown) => (error as FleetError).problem);

function whatTheChatSays() {
  const said: Array<string | undefined> = [];
  const stop = executionEventBus.subscribe(CHAT, event => { if (event.type === 'model:status') said.push(`${event.app} ${event.state}`); });
  return { said, stop };
}

beforeEach(() => {
  jest.clearAllMocks();
  sent = [];
  jest.mocked(getLink).mockResolvedValue({ machineId: MACHINE, card: { name: 'GPU Box' } } as never);
  jest.mocked(fleetJson).mockImplementation(async () => structuredClone(OFFERS));
});
afterEach(() => { getConversationStates().delete(CHAT); });

describe('an agent of a machine that tells later what became of a question', () => {
  it('gets the question under a number, and its last words are the answer', async () => {
    machineAnswers(newNumber(), tells(
      delta('I look first.'), { flujo_step: { type: 'tool_call', calls: [{ id: 's1', stepId: 's1', name: 'files__read', arguments: '{}', server: 'files', tool: 'read' }] } },
      { flujo_step: { type: 'tool_result', id: 's1', stepId: 's1', result: 'x', failed: false } as never }, delta('Do'), delta('ne.'), ended('completed'), '[DONE]',
    ));
    expect(await askMachine(MACHINE, validateAsk({ message: 'Build it', conversationId: 'c-1' })))
      .toEqual({ machineId: MACHINE, asked: 'flow-FLUJO', answer: 'Done.', conversationId: 'c-1' });
    expect(sent.map(({ path }) => path)).toEqual(['/v1/responses', '/v1/responses']);
    expect(sent[0].body).not.toHaveProperty('input');
    expect(sent[1].body).toMatchObject({
      model: 'flow-FLUJO', input: [{ role: 'user', content: [{ type: 'input_text', text: 'Build it' }] }],
      metadata: { fleetAgent: 'true', fleetAskId: numberIn(sent[0]), conversationId: 'c-1' },
    });
    expect(jest.mocked(fleetFetch).mock.calls[1][2]!.timeoutMs).toBe(LONGEST_CALL_MS);
  });

  it('is asked what became of it when the line breaks, and the chat says meanwhile that the machine is away', async () => {
    chatThatAsks();
    const { said, stop } = whatTheChatSays();
    machineAnswers(newNumber(), halfOf('Half of'), brokeOnTheWay(), away(), away(), whole('Half of it, and the rest.'));
    expect(await askAgent()).toMatchObject({ answer: 'Half of it, and the rest.' });
    stop();
    expect(sent.slice(2).map(({ body }) => 'input' in body)).toEqual([false, false, false, false]);
    expect(new Set(sent.map(numberIn)).size).toBe(1);
    expect(said).toEqual(['GPU Box waiting', 'GPU Box back']);
  });

  it('keeps the number with the chat as long as the call runs', async () => {
    const state = chatThatAsks();
    let kept: unknown;
    machineAnswers(newNumber(), async request => {
      kept = (await loadConversationFile<SharedState | undefined>(CHAT, undefined))?.linkedCalls;
      return whole('Done.')(request);
    });
    await askAgent();
    expect(kept).toEqual({ 'call-1': { machineId: MACHINE, callAs: 'flow-Writer', id: numberIn(sent[0]) } });
    expect(state.linkedCalls).toBeUndefined();
  });

  it('is asked after a restart only what became of the question', async () => {
    chatThatAsks({ 'call-1': { machineId: MACHINE, callAs: 'flow-Writer', id: 'resp_before' } });
    machineAnswers(away(), whole('Done meanwhile.'));
    expect(await askAgent()).toMatchObject({ asked: 'flow-Writer', answer: 'Done meanwhile.' });
    expect(sent.map(request => [numberIn(request), 'input' in request.body])).toEqual([['resp_before', false], ['resp_before', false]]);
    expect(fleetJson).not.toHaveBeenCalled();
  });

  it('gets the question after a restart when it never arrived', async () => {
    chatThatAsks({ 'call-1': { machineId: MACHINE, callAs: 'flow-Writer', id: 'resp_before' } });
    machineAnswers(newNumber(), whole('Done.'));
    expect(await askAgent()).toMatchObject({ answer: 'Done.' });
    expect('input' in sent[1].body).toBe(true);
  });

  it('is not waited for when it was away from the beginning', async () => {
    machineAnswers(away());
    expect(await problemOf(askAgent())).toMatchObject({ code: 'PEER_UNREACHABLE', message: 'GPU Box cannot be reached right now.' });
  });

  it.each([
    ['stopped', /was stopped on GPU Box/],
    ['awaiting_tool_approval', /waits for an answer there/],
  ])('never gives half an answer as a whole one: %s', async (status, words) => {
    machineAnswers(newNumber(), tells(delta('Half'), ended(status), '[DONE]'));
    expect(await problemOf(askAgent())).toMatchObject({ code: 'PEER_REFUSED', message: expect.stringMatching(words), action: expect.stringContaining('"c-1"') });
  });

  it('stops there when the call stops, also while the machine is away', async () => {
    chatThatAsks();
    const stopped = new AbortController();
    const cancelled = jest.fn();
    machineAnswers(newNumber(), halfOf('Half'), away(), () => { stopped.abort(new Error('stopped')); throw away(); }, ({ path }) => { cancelled(path); return new Response('{}'); });
    await expect(askAgent({}, stopped.signal)).rejects.toThrow('stopped');
    await waitUntil(() => cancelled.mock.calls.length > 0);
    expect(cancelled).toHaveBeenCalledWith(`/v1/responses/${numberIn(sent[1])}/cancel`);
  });

  it('is not stopped when the time of the call is up, and the message says how to go on there', async () => {
    machineAnswers(newNumber(), halfOf('Half'), (_request, signal) => new Promise((_resolve, reject) => { signal!.addEventListener('abort', () => reject(new Error('aborted'))); }));
    expect(await problemOf(askAgent({ timeoutSeconds: 0.2 }))).toMatchObject({
      code: 'PEER_TIMEOUT', message: 'GPU Box did not answer within 0 seconds. It goes on working.', action: expect.stringContaining('conversationId "c-1"'),
    });
    await new Promise(resolve => setTimeout(resolve, 50));
    expect(sent.map(({ path }) => path)).toEqual(['/v1/responses', '/v1/responses', '/v1/responses']);
  });

  it('is waited for while its person has it locked, and hears of a Stop once it is unlocked', async () => {
    chatThatAsks();
    const { said, stop } = whatTheChatSays();
    const locked = refusal.bind(undefined, 423, 'encryption_locked');
    machineAnswers(newNumber(), halfOf('Half'), locked(), locked(), whole('Half and the rest.'));
    expect(await askAgent()).toMatchObject({ answer: 'Half and the rest.' });
    stop();
    expect(said).toEqual(['GPU Box waiting', 'GPU Box back']);

    const cancelled = jest.fn();
    machineAnswers(locked(), () => { cancelled(); return new Response('{}'); });
    await stopLinkedRun(MACHINE, 'resp_locked');
    expect(cancelled).toHaveBeenCalled();
  });

  it('passes its own words on', async () => {
    machineAnswers(newNumber(), refusal(429, 'rate_limit_exceeded', 'Model quota exceeded'));
    expect(await problemOf(askAgent())).toMatchObject({ code: 'PEER_REFUSED', message: 'GPU Box could not answer.', detail: 'Model quota exceeded' });
  });
});

describe('an agent of an older machine', () => {
  const older = () => refusal(400, 'invalid_request', 'input is required');

  it('is asked as before', async () => {
    machineAnswers(older(), plain('Done.', { conversation_id: 'c-1' }));
    expect(await askAgent({ conversationId: 'c-1' })).toEqual({ machineId: MACHINE, asked: 'flow-Writer', answer: 'Done.', conversationId: 'c-1' });
    expect(sent[1]).toEqual({ path: '/v1/chat/completions', body: {
      model: 'flow-Writer', messages: [{ role: 'user', content: 'Build it' }], stream: false, metadata: { conversationId: 'c-1', appendMessages: 'true' },
    } });
  });

  it('is not asked twice when the line breaks: the call says that nobody knows what became of it', async () => {
    machineAnswers(older(), halfAPlainAnswer());
    expect(await problemOf(askAgent())).toMatchObject({ message: expect.stringContaining('cannot tell what became of it. Look on GPU Box what was done') });
    expect(sent).toHaveLength(2);
  });
});

describe('an AI of another machine', () => {
  it('is found by its name, and the parts of its answer are joined', async () => {
    machineAnswers(plain([{ type: 'text', text: 'a' }, { type: 'text', text: 'b' }]));
    expect(await askMachine(MACHINE, validateAsk({ message: 'x', model: 'qwen', timeoutSeconds: 1 }))).toMatchObject({ asked: 'model-Qwen', answer: 'ab' });
    expect(jest.mocked(fleetFetch).mock.calls[0][2]!.timeoutMs).toBe(1_000);
  });

  it('changes nothing there, so it is asked again when the line breaks', async () => {
    machineAnswers(halfAPlainAnswer(), brokeOnTheWay(), plain('All of it.'));
    expect(await askAgent({ agent: undefined, model: 'Qwen' })).toMatchObject({ answer: 'All of it.' });
    expect(sent.map(({ body }) => body.messages)).toEqual(Array(3).fill([{ role: 'user', content: 'Build it' }]));
  });

  it('gets a question of 300,000 characters, and an answer of 6 million comes back whole', async () => {
    const message = 'q'.repeat(300_000);
    machineAnswers(plain('a'.repeat(6_000_000)));
    expect((await askAgent({ message, agent: undefined, model: 'Qwen' })).answer).toHaveLength(6_000_000);
    expect(sent[0].body.messages).toEqual([{ role: 'user', content: message }]);
  });
});

it('says what is missing', async () => {
  expect(() => validateAsk({ message: '  ' })).toThrow('Send a message');
  expect(await problemOf(askAgent({ agent: 'Nobody' }))).toMatchObject({ code: 'INVALID_REQUEST', message: 'That machine has no agent called "Nobody".' });
  jest.mocked(getLink).mockResolvedValue(null);
  expect(await problemOf(askAgent())).toMatchObject({ code: 'NOT_LINKED' });
});
