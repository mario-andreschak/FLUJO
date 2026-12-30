/** @jest-environment node */
/**
 * A model or agent of a linked machine sits in a meeting or gives a second opinion as a Fleet model: the one saved
 * here, run by the ordinary Fleet adapter, with the meeting's Stop, its answers and its failures shown as they are.
 * Only the network to the other machine is replaced.
 */
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const LINKED = 'm_abcdefghijklmnopqrstuvwxyz';

const patientFetch = jest.fn<Promise<Response>, [string, RequestInit]>();
const fleetFetch = jest.fn();
const machine = { name: 'Build Box' };

jest.mock('flujo-factory/team', () => jest.requireActual('../ultrateam/fakeFactoryTeam'), { virtual: true });
jest.mock('@/utils/logger', () => ({
  ...jest.requireActual('@/utils/logger'),
  createLogger: () => ({ verbose: jest.fn(), debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() }),
}));
jest.mock('@/backend/services/fleet/patientFetch', () => ({ patientFetch: (url: string, init: RequestInit) => patientFetch(url, init) }));
jest.mock('@/backend/services/fleet/localOrigin', () => ({ localOrigin: () => 'http://127.0.0.1:4321' }));
jest.mock('@/backend/services/fleet/identity', () => ({ getThisMachine: async () => ({ card: { name: 'Laptop' } }), nameOfThisMachine: async () => 'Laptop' }));
jest.mock('@/backend/services/fleet/links', () => ({
  getLink: async (machineId: string) => (machineId === LINKED
    ? { machineId, card: { name: 'box-1' }, localName: machine.name, scopesHeld: ['read', 'models'], scopesGranted: [], pairedAt: '' }
    : null),
  linkName: (link: { localName?: string; card: { name: string } }) => link.localName ?? link.card.name,
  listLinks: async () => [],
}));
jest.mock('@/backend/services/a2a/client', () => ({ ...jest.requireActual('@/backend/services/a2a/client'), tryAgainMs: () => 20 }));
jest.mock('@/backend/services/fleet/client', () => ({
  fleetFetch: (...args: unknown[]) => fleetFetch(...args),
  fleetReachability: () => ({}),
  fleetJson: async () => ({
    models: [{ id: 'm1', name: 'Big Model', callAs: 'model-Big Model' }],
    agents: [{ id: 'f1', name: 'Builder', callAs: 'flow-Builder' }],
    tools: [],
  }),
}));

// Main's clean-up of a run's Bash sessions starts at the run's end without anyone waiting for it. No Bash server runs here.
jest.mock('@/backend/services/mcp/ownerScope', () => ({
  ...jest.requireActual('@/backend/services/mcp/ownerScope'),
  releaseRunOwnedBashSessions: async () => undefined,
}));

import type { CreateMeetingParticipantInput, MeetingEvent } from '@/shared/types/meeting';
import type { RawExecutionEvent } from '@/shared/types/execution/events';
import { FLEET_ASK_METADATA, FLEET_ASK_NOT_KNOWN, FLEET_UNREACHABLE_STATUS, type FleetAgentStatus } from '@/shared/fleetModels';
import { waitUntil } from '../helpers/waitFor';
import { meetingEngine } from '@/backend/execution/meeting';
import { meetingForApi } from '@/backend/execution/meeting/participantTargets';
import { withLivenessChecks } from '@/backend/execution/meeting/remoteAndModelParticipants';
import { executionEventBus } from '@/backend/execution/flow/engine/ExecutionEventBus';
import { isConversationExecutionLocked } from '@/backend/execution/flow/conversationExecutionLock';
import { loadConversationState } from '@/backend/execution/flow/loadConversationState';
import { getMeeting } from '@/backend/services/meetings/store';
import { readMeetingEvents } from '@/backend/services/meetings/eventLog';
import { modelService } from '@/backend/services/model';

const BUILDER: CreateMeetingParticipantInput = { name: 'Builder', fleet: { machineId: LINKED, target: 'flow-Builder', targetKind: 'agent' } };
const BIG: CreateMeetingParticipantInput = { name: 'Big', fleet: { machineId: LINKED, target: 'model-Big Model', targetKind: 'model' } };

const responsesUrl = `http://127.0.0.1:4321/api/fleet/machines/${LINKED}/v1/responses`;
const bodyOf = (init: RequestInit) => JSON.parse(String(init.body)) as { model: string; input: unknown[]; previous_response_id?: string; metadata: Record<string, string> };

function sse(...events: Array<Record<string, unknown>>): Response {
  return new Response(events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(''), { headers: { 'content-type': 'text/event-stream' } });
}

function answered(text: string, status: FleetAgentStatus = 'completed'): Response {
  const response = { id: 'resp_1', status: 'completed', output: [], flujo_fleet_agent: { conversationId: 'there-1', status } };
  return sse(
    { type: 'response.created', response: { ...response, status: 'in_progress' } },
    ...(text ? [{ type: 'response.output_text.delta', delta: text }] : []),
    { type: 'response.completed', response },
  );
}

/** The machine is switched off after it wrote this much. */
function switchedOffAfter(text: string, kept?: true): Response {
  const pieces = [
    { type: 'response.created', response: { id: 'resp_1', status: 'in_progress', output: [], flujo_fleet_agent: { conversationId: 'there-1', kept } } },
    { type: 'response.output_text.delta', delta: text },
  ].map((event) => new TextEncoder().encode(`data: ${JSON.stringify(event)}\n\n`));
  return new Response(new ReadableStream<Uint8Array>({
    pull(controller) {
      const piece = pieces.shift();
      if (piece) controller.enqueue(piece);
      else controller.error(new TypeError('terminated'));
    },
  }), { headers: { 'content-type': 'text/event-stream' } });
}

const refused = (message: string) => new Response(JSON.stringify({ error: { message, code: 'SCOPE_DENIED' } }), { status: 403, headers: { 'content-type': 'application/json' } });

let dataDir: string;

async function eventsOf<T extends MeetingEvent['type']>(meetingId: string, type: T): Promise<Array<Extract<MeetingEvent, { type: T }>>> {
  return (await readMeetingEvents(meetingId)).filter((event): event is Extract<MeetingEvent, { type: T }> => event.type === type);
}

async function runMeeting(participants: CreateMeetingParticipantInput[], maxRounds = 1) {
  const { id } = await meetingEngine.create({ title: 'Deploy', openingPrompt: 'How do we deploy?', participants, policy: { maxRounds } });
  return meetingEngine.runToCompletion(id);
}

/** Stops a meeting and sees that this ends it: its run is over and calls the machine no more. */
async function stop(id: string): Promise<void> {
  await meetingEngine.cancel(id);
  await waitUntil(() => !meetingEngine.isRunning(id));
  const turns = () => patientFetch.mock.calls.filter(([url]) => url === responsesUrl).length;
  const before = turns();
  for (const { conversationId } of (await getMeeting(id))!.participants) {
    await waitUntil(() => !isConversationExecutionLocked(conversationId));
    expect((await loadConversationState(conversationId))!.status).not.toBe('running');
  }
  expect(turns()).toBe(before);
  expect(await getMeeting(id)).toMatchObject({ status: 'cancelled', roundNumber: 1 });
}

beforeEach(async () => {
  dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'flujo-fleet-participants-'));
  process.env.FLUJO_DATA_DIR = dataDir;
  machine.name = 'Build Box';
  patientFetch.mockReset();
  fleetFetch.mockReset().mockImplementation(async () => new Response('{}'));
});

afterEach(async () => {
  delete process.env.FLUJO_DATA_DIR;
  await fs.rm(dataDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }).catch(() => undefined);
});

describe('a linked machine in a meeting', () => {
  it('runs as the saved Fleet model and keeps its context over the rounds', async () => {
    patientFetch.mockImplementation(async (_url, init) => answered(`${bodyOf(init).model} answers`));
    const meeting = await runMeeting([BUILDER, BIG], 2);
    expect(meeting.status).toBe('completed');

    const calls = patientFetch.mock.calls.filter(([, init]) => bodyOf(init).model === 'flow-Builder');
    expect(patientFetch.mock.calls.every(([url]) => url === responsesUrl)).toBe(true);
    expect(calls).toHaveLength(2);
    expect(bodyOf(calls[0][1]).input).toHaveLength(1);
    expect(JSON.stringify(bodyOf(calls[1][1]).input)).toContain('flow-Builder answers');

    const [seat] = meeting.participants;
    const model = (await modelService.loadModels()).find((candidate) => candidate.id === seat.modelId);
    expect(model).toMatchObject({ provider: 'fleet', name: 'flow-Builder' });
    expect(seat.fleet).toEqual({ machineId: LINKED, machineName: 'Build Box', target: 'flow-Builder', targetKind: 'agent' });
    const [spoke] = await eventsOf(meeting.id, 'participant:spoke');
    expect(spoke.fleetRun).toEqual({ machineId: LINKED, machineName: 'Build Box', conversationId: 'there-1' });
  });

  it('reuses the saved model and its key for the next guest', async () => {
    const seats = (participants: CreateMeetingParticipantInput[]) => meetingEngine.create({ title: 'Deploy', openingPrompt: 'How?', participants });
    const [seat] = (await seats([BUILDER, BIG])).participants;
    const models = await modelService.loadModels();
    const model = models.find((candidate) => candidate.id === seat.modelId);
    const again = await seats([{ ...BUILDER, name: 'Second' }, { name: 'Third', modelId: model!.displayName }]);
    expect(again.participants.map((participant) => participant.modelId)).toEqual([model!.id, model!.id]);
    expect(again.participants[1].fleet).toMatchObject({ machineId: LINKED, target: 'flow-Builder', targetKind: 'agent' });
    const after = await modelService.loadModels();
    expect(after).toHaveLength(models.length);
    expect(after.find((candidate) => candidate.id === model!.id)!.ApiKey).toBe(model!.ApiKey);
  });

  it('shows the name the machine has here now', async () => {
    patientFetch.mockImplementation(async () => answered('Yes.'));
    const meeting = await runMeeting([BUILDER, BIG]);
    machine.name = 'Basement';
    expect((await meetingForApi(meeting)).participants[0].fleet?.machineName).toBe('Basement');
  });

  it('shows a refusal in the machine\'s own words and keeps the other answers', async () => {
    patientFetch.mockImplementation(async (_url, init) => (bodyOf(init).model === 'flow-Builder' ? refused('Build Box does not allow this.') : answered('Use blue-green.')));
    const meeting = await runMeeting([BUILDER, BIG], 2);
    expect(meeting.status).toBe('completed');
    expect((await eventsOf(meeting.id, 'participant:error')).map((event) => event.error)).toEqual([expect.stringContaining('Build Box does not allow this.')]);
    expect((await eventsOf(meeting.id, 'participant:spoke')).map((event) => event.content)).toEqual(['Use blue-green.', 'Use blue-green.']);
    expect(patientFetch.mock.calls.filter(([, init]) => bodyOf(init).model === 'flow-Builder')).toHaveLength(1);
  });

  it('gets the question once after a turn that failed, whether or not that turn still reached its conversation', async () => {
    const asked = 'How do we deploy?';
    const inputOf = (model: string) => patientFetch.mock.calls.filter(([, init]) => bodyOf(init).model === model).map(([, init]) => JSON.stringify(bodyOf(init).input));
    const times = (text: string) => text.split(asked).length - 1;
    patientFetch.mockImplementation(async () => refused('Not now.'));
    const { id, participants } = await meetingEngine.create({ title: 'Deploy', openingPrompt: asked, participants: [BUILDER, BIG], policy: { maxRounds: 1 } });
    const gone = (await modelService.loadModels()).find((model) => model.id === participants[0].modelId)!;
    await modelService.deleteModel(gone.id);
    await meetingEngine.runToCompletion(id);
    expect((await eventsOf(id, 'participant:error')).map((event) => event.error)).toEqual([
      expect.stringContaining('no longer in the model list'), expect.stringContaining('Not now.'),
    ]);
    expect(inputOf('flow-Builder')).toEqual([]);

    await modelService.addModel(gone);
    patientFetch.mockImplementation(async (_url, init) => answered(`${bodyOf(init).model} answers`));
    await meetingEngine.resume(id);
    await meetingEngine.runToCompletion(id);
    expect(inputOf('flow-Builder').map(times)).toEqual([1]);
    expect(inputOf('model-Big Model').map(times)).toEqual([1, 1]);
  });

  it('never gives half an answer to the others, and says why there is none', async () => {
    patientFetch.mockImplementation(async (_url, init) => (bodyOf(init).model === 'flow-Builder' ? answered('First we', 'stopped') : answered('Agreed.')));
    const meeting = await runMeeting([BUILDER, BIG]);
    expect((await eventsOf(meeting.id, 'participant:spoke')).map(({ content }) => content)).toEqual(['Agreed.']);
    expect(await eventsOf(meeting.id, 'participant:error')).toEqual([
      expect.objectContaining({ error: expect.stringContaining('The run was stopped on Build Box before it answered.'), fleetRun: expect.objectContaining({ notice: 'stopped' }) }),
    ]);
  });

  it('says where to approve a tool when the machine waits for that and answered nothing', async () => {
    patientFetch.mockImplementation(async (_url, init) => (bodyOf(init).model === 'flow-Builder' ? answered('', 'awaiting_tool_approval') : answered('Agreed.')));
    const meeting = await runMeeting([BUILDER, BIG]);
    const [error] = await eventsOf(meeting.id, 'participant:error');
    expect(error).toMatchObject({ error: expect.stringMatching(/The run on Build Box waits for an answer there.*Open its chat on Build Box/), fleetRun: { notice: 'awaiting-approval', conversationId: 'there-1' } });
    expect(await eventsOf(meeting.id, 'participant:silent')).toEqual([]);
  }, 60_000);

  it('ends the call to the machine when the person stops the meeting, and Continue asks the question once', async () => {
    const signals: AbortSignal[] = [];
    patientFetch.mockImplementation((_url, init) => new Promise((_resolve, reject) => {
      signals.push(init.signal!);
      init.signal!.addEventListener('abort', () => reject(new DOMException('stopped', 'AbortError')));
    }));
    const { id } = await meetingEngine.create({ title: 'Deploy', openingPrompt: 'How?', participants: [BUILDER, BIG], policy: { maxRounds: 1 } });
    await meetingEngine.start(id);
    await waitUntil(() => signals.length === 2);
    await stop(id);
    expect(signals.every((signal) => signal.aborted)).toBe(true);
    expect((await eventsOf(id, 'participant:error'))).toEqual([]);
    expect((await eventsOf(id, 'meeting:cancelled'))).toHaveLength(1);
    patientFetch.mockReset().mockImplementation(async () => answered('Yes.'));
    await meetingEngine.resume(id);
    await meetingEngine.runToCompletion(id);
    const inputs = patientFetch.mock.calls.map(([, init]) => JSON.stringify(bodyOf(init).input));
    expect(inputs.map((input) => input.split('Opening brief:').length - 1)).toEqual([1, 1]);
  }, 60_000);

  describe('that is switched off', () => {
    const askBuilder = async () => {
      const asked = await meetingEngine.create({ title: 'Second opinion', openingPrompt: 'How do we deploy?', mode: 'consult', participants: [BUILDER], policy: { maxRounds: 1 } });
      return meetingEngine.start(asked.id);
    };
    const notDelivered = () => new Response(
      JSON.stringify({ error: { message: 'Build Box cannot be reached right now.', type: 'fleet_error', code: 'PEER_UNREACHABLE', undelivered: true } }),
      { status: 502, headers: { 'content-type': 'application/json' } });
    const notKnown = () => new Response(JSON.stringify({ error: { message: 'This run is not known here.', code: FLEET_ASK_NOT_KNOWN } }), { status: 404, headers: { 'content-type': 'application/json' } });

    it.each([
      ['in the middle of its answer is waited for, and asked only what became of it', () => switchedOffAfter('First we', true), false],
      ['before the question arrives is waited for, and asked when it is back', notDelivered, true],
    ])('%s', async (_what, first, sendsQuestion) => {
      let isAway = true;
      patientFetch.mockImplementationOnce(async () => first()).mockImplementation(async () => (isAway ? notDelivered() : answered('Use blue-green.')));
      const { id } = await askBuilder();
      await waitUntil(async () => (await getMeeting(id))!.participants[0].unreachable === true);
      expect((await getMeeting(id))!.status).toBe('running');

      isAway = false;
      const meeting = await meetingEngine.runToCompletion(id);
      expect(meeting.status).toBe('completed');
      expect(meeting.participants[0].unreachable).toBeUndefined();
      expect((await eventsOf(id, 'participant:spoke')).map((event) => event.content)).toEqual(['Use blue-green.']);
      expect(await eventsOf(id, 'participant:error')).toEqual([]);
      const asked = patientFetch.mock.calls.map(([, init]) => bodyOf(init));
      expect(new Set(asked.map(({ metadata }) => metadata[FLEET_ASK_METADATA])).size).toBe(1);
      expect(asked.at(-1)!.input).toEqual(sendsQuestion ? asked[0].input : undefined);
    }, 60_000);

    it('is not asked any more once the person presses Stop', async () => {
      patientFetch.mockImplementationOnce(async () => switchedOffAfter('First we', true)).mockImplementation(async () => notDelivered());
      const { id } = await askBuilder();
      await waitUntil(async () => (await getMeeting(id))!.participants[0].unreachable === true);
      await stop(id);
      expect(await eventsOf(id, 'participant:error')).toEqual([]);
    }, 60_000);

    it('says why there is no answer when it no longer knows the run once it is back', async () => {
      patientFetch.mockImplementationOnce(async () => switchedOffAfter('First we', true)).mockImplementation(async () => notKnown());
      const { id } = await askBuilder();
      await meetingEngine.runToCompletion(id);
      expect((await eventsOf(id, 'participant:error')).map((event) => event.error)).toEqual([expect.stringContaining('Build Box no longer knows this run')]);
      expect(patientFetch).toHaveBeenCalledTimes(2);
    }, 60_000);

    it('is asked again at once when only the line broke', async () => {
      patientFetch.mockImplementationOnce(async () => switchedOffAfter('First we', true)).mockImplementation(async () => answered('Use blue-green.'));
      const { id } = await askBuilder();
      await meetingEngine.runToCompletion(id);
      expect((await eventsOf(id, 'participant:spoke')).map((event) => event.content)).toEqual(['Use blue-green.']);
    }, 60_000);
  });

  it('cancels the answer the machine keeps when Stop comes while it waits for this one', async () => {
    let waiting = false;
    let numberThere = '';
    patientFetch.mockImplementation((_url, init) => {
      const { previous_response_id: continued, model, metadata } = bodyOf(init);
      if (model !== 'flow-Builder') return Promise.resolve(answered('Agreed.'));
      if (!continued) {
        const response = { id: metadata[FLEET_ASK_METADATA], status: 'in_progress', output: [], flujo_fleet_agent: { conversationId: 'there-1' } };
        const call = { type: 'function_call', id: 'fc_1', call_id: 'c1', name: 'meeting_send_private', arguments: JSON.stringify({ to: ['Big'], content: 'Psst' }) };
        return Promise.resolve(sse(
          { type: 'response.created', response },
          { type: 'response.output_item.done', item: call },
          { type: 'response.completed', response: { ...response, status: 'completed', output: [call], flujo_fleet_agent: { conversationId: 'there-1', status: 'awaiting_caller_tools' } } },
        ));
      }
      waiting = true;
      numberThere = metadata[FLEET_ASK_METADATA];
      return new Promise((_resolve, reject) => {
        init.signal!.addEventListener('abort', () => reject(new DOMException('stopped', 'AbortError')));
      });
    });
    const { id } = await meetingEngine.create({ title: 'Deploy', openingPrompt: 'How?', participants: [BUILDER, BIG], policy: { maxRounds: 1 } });
    await meetingEngine.start(id);
    await waitUntil(() => waiting);
    await stop(id);
    expect(fleetFetch.mock.calls.filter(([, address]) => String(address).endsWith('/cancel'))).toEqual([[LINKED, `/v1/responses/${numberThere}/cancel`, { method: 'POST' }]]);
  });
});

describe('a machine that shows nothing for a long time', () => {
  function quietTurn(isThere: () => Promise<boolean>, goOnAfterMs?: number) {
    let finish!: (text: string) => void;
    let signal!: AbortSignal;
    const onReachable = jest.fn(async (_reachable: boolean) => undefined);
    const turn = withLivenessChecks(
      { conversationId: 'c-quiet', name: 'Builder', signal: new AbortController().signal, isThere, onReachable, quietMs: 10, goOnAfterMs },
      (given) => new Promise<string>((resolve, reject) => {
        signal = given;
        finish = resolve;
        given.addEventListener('abort', () => reject(new Error('aborted')));
      }),
    );
    return { turn, signal: () => signal, finish: (text: string) => finish(text), reachable: () => onReachable.mock.calls.map(([there]) => there) };
  }

  it('may work on for as long as it answers', async () => {
    const isThere = jest.fn(async () => true);
    const { turn, signal, finish, reachable } = quietTurn(isThere, 1);
    await waitUntil(() => isThere.mock.calls.length >= 3);
    expect(signal().aborted).toBe(false);
    expect(reachable()).toEqual([]);
    finish('Done after a long tool step.');
    await expect(turn).resolves.toBe('Done after a long tool step.');
  });

  it('is waited for while it is away, and the person sees once that it is away and once that it is back', async () => {
    let isAway = true;
    const isThere = jest.fn(async () => { if (isAway) throw new Error('unreachable'); return true; });
    const { turn, signal, finish, reachable } = quietTurn(isThere);
    await waitUntil(() => isThere.mock.calls.length >= 5);
    expect(reachable()).toEqual([false]);
    isAway = false;
    await waitUntil(() => reachable().length === 2);
    expect(reachable()).toEqual([false, true]);
    expect(signal().aborted).toBe(false);
    finish('Back again.');
    await expect(turn).resolves.toBe('Back again.');
  });

  it('counts as away until it is said to be back, also while FLUJO asks it again and again', async () => {
    const { turn, finish, reachable } = quietTurn(async () => true);
    const says = (event: RawExecutionEvent) => executionEventBus.emit('c-quiet', event);
    says({ type: 'model:status', kind: FLEET_UNREACHABLE_STATUS, state: 'waiting' });
    says({ type: 'model:dispatch-result', dispatchId: 'again', outcome: 'error' });
    expect(reachable()).toEqual([false]);
    says({ type: 'model:status', kind: FLEET_UNREACHABLE_STATUS, state: 'back' });
    expect(reachable()).toEqual([false, true]);
    finish('Back again.');
    await turn;
  });

  it('is left out of a meeting that others wait in, with what to do next', async () => {
    const { turn, signal } = quietTurn(async () => false, 30);
    await expect(turn).rejects.toThrow(/Builder could not be reached.*Continue the meeting to ask it again/);
    expect(signal().aborted).toBe(true);
  });
});
