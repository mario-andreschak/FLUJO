import { randomUUID } from 'crypto';

import type { FlowRunInput, FlowRunResult } from '@/backend/execution/flow/runFlow';
import type { SharedState } from '@/backend/execution/flow/types';
import {
  clearSteeringInbox,
  peekSteeringMessages,
} from '@/backend/execution/flow/steeringInbox';
import { executionEventBus } from '@/backend/execution/flow/engine/ExecutionEventBus';
import { meetingEngine } from '@/backend/execution/meeting';
import { bringToRoom } from '@/backend/execution/meeting/room/meetingRoom';
import {
  MEETING_START_INTENT_TTL_MS,
  MeetingEngine,
} from '@/backend/execution/meeting/MeetingEngine';
import { meetingEventBus } from '@/backend/services/meetings/MeetingEventBus';
import { deleteMeeting, getMeeting, loadCopiedChat, saveMeeting } from '@/backend/services/meetings/store';
import { readMeetingEvents } from '@/backend/services/meetings/eventLog';
import { FLEET_UNREACHABLE_STATUS } from '@/shared/fleetModels';
import type { FlujoChatMessage } from '@/shared/types/chat';
import { StorageKey } from '@/shared/types/storage';
import { saveItem } from '@/utils/storage/backend';
import type { MeetingToolAction } from '@/shared/types/meeting';
import { translate } from '@/frontend/i18n/messages';
import { waitUntil } from '../helpers/waitFor';
import { buildConversationTitle } from '@/utils/shared/conversationTitle';

const runFlowMock = jest.fn<Promise<FlowRunResult>, [FlowRunInput]>();
const loadConversationStateMock = jest.fn<Promise<SharedState | undefined>, [string]>();
const getFlowMock = jest.fn();
const writeRunResourceMock = jest.fn();
const getRunResourceLocalPathMock = jest.fn();

jest.mock('@/backend/execution/flow/runFlow', () => ({
  runFlow: (input: FlowRunInput) => runFlowMock(input),
}));

jest.mock('@/backend/execution/flow/loadConversationState', () => ({
  loadConversationState: (conversationId: string) => loadConversationStateMock(conversationId),
}));

jest.mock('@/backend/execution/flow/FlowExecutor', () => ({
  FlowExecutor: { conversationStates: new Map() },
}));

jest.mock('@/backend/services/flow', () => ({
  flowService: { getFlow: (...args: unknown[]) => getFlowMock(...args) },
}));

jest.mock('@/backend/services/meetings/store', () => {
  const actual = jest.requireActual('@/backend/services/meetings/store');
  return { ...actual, saveMeeting: jest.fn(actual.saveMeeting) };
});

jest.mock('@/backend/services/runResources', () => ({
  copyRunResourceToConversation: jest.fn(),
  getRunResourceLocalPath: (...args: unknown[]) => getRunResourceLocalPathMock(...args),
  writeRunResource: (...args: unknown[]) => writeRunResourceMock(...args),
}));

const meetingIds: string[] = [];

function flow(id: string) {
  return {
    id,
    name: id,
    nodes: [{ id: `${id}-start`, type: 'start', data: { type: 'start' } }],
    edges: [],
  };
}

function installFlowRuntime(
  actionsFor: (input: FlowRunInput) => MeetingToolAction[] = () => [],
): void {
  const states = new Map<string, SharedState>();
  const betaFinished = new Map<string, { finish: () => void; finished: Promise<void> }>();
  const betaFinishedIn = (roundId: string) => {
    if (!betaFinished.has(roundId)) {
      let finish!: () => void;
      const finished = new Promise<void>((resolve) => { finish = resolve; });
      betaFinished.set(roundId, { finish, finished });
    }
    return betaFinished.get(roundId)!;
  };
  getFlowMock.mockImplementation(async (id: string) => flow(id));
  loadConversationStateMock.mockImplementation(async (conversationId: string) => states.get(conversationId));
  runFlowMock.mockImplementation(async (input) => {
    const participant = input.meetingParticipant!;
    const roundId = input.meetingTurn!.roundId;
    // Make the second roster entry settle first. The event transcript must
    // still commit in roster order.
    if (participant.participantId === 'alpha') {
      const round = (await getMeeting(participant.meetingId))?.activeRound;
      if (round?.id === roundId && round.eligibleParticipantIds.includes('beta')) {
        await betaFinishedIn(roundId).finished;
      }
    }
    const assistant: FlujoChatMessage = {
      role: 'assistant',
      content: `${participant.participantName} contribution for ${input.meetingTurn!.roundId}`,
      id: randomUUID(),
      timestamp: Date.now(),
    };
    const messages = [...(input.messages as FlujoChatMessage[]), assistant];
    const state = {
      trackingInfo: { executionId: randomUUID(), startTime: Date.now(), nodeExecutionTracker: [] },
      messages,
      conversationId: input.conversationId,
      flowId: input.flowId,
      meetingParticipant: input.meetingParticipant,
      meetingTurn: {
        ...input.meetingTurn!,
        actions: actionsFor(input),
      },
      usage: {
        promptTokens: 10,
        completionTokens: 5,
        totalTokens: 15,
        costUsd: 0,
        byNode: {},
      },
    } as unknown as SharedState;
    states.set(input.conversationId!, state);
    if (participant.participantId === 'beta') betaFinishedIn(roundId).finish();
    return {
      status: 'completed',
      conversationId: input.conversationId!,
      runId: randomUUID(),
      outputText: assistant.content as string,
      messages,
      usage: state.usage,
      sharedState: state,
    };
  });
}

async function createMeeting(maxRounds: number) {
  const id = `meeting-${randomUUID()}`;
  meetingIds.push(id);
  return meetingEngine.create({
    id,
    title: 'Design council',
    openingPrompt: 'Choose a safe coordination design and explain the tradeoffs.',
    participants: [
      { id: 'alpha', name: 'Alpha', flowId: 'flow-alpha', conversationId: randomUUID() },
      { id: 'beta', name: 'Beta', flowId: 'flow-beta', conversationId: randomUUID() },
    ],
    policy: { maxRounds, concurrencyLimit: 2, allSilentBehavior: 'continue' },
  });
}

describe('MeetingEngine', () => {
  beforeEach(async () => {
    await saveItem(StorageKey.SPEECH_SETTINGS, {});
    runFlowMock.mockReset();
    loadConversationStateMock.mockReset();
    getFlowMock.mockReset();
    writeRunResourceMock.mockReset();
    getRunResourceLocalPathMock.mockReset();
    writeRunResourceMock.mockImplementation(async ({ conversationId, name }: { conversationId: string; name?: string }) => ({
      id: `resource-${conversationId}`,
      uri: `flujo://run/${conversationId}/opening-file`,
      conversationId,
      name,
    }));
    getRunResourceLocalPathMock.mockResolvedValue('C:\\meeting-files\\opening.md');
    installFlowRuntime();
  });

  afterEach(async () => {
    for (const id of meetingIds.splice(0)) {
      meetingEventBus.clear(id);
      await deleteMeeting(id);
    }
  });

  it('runs one frozen barrier in parallel and writes every answer down as soon as it is there', async () => {
    const meeting = await createMeeting(1);
    const completed = await meetingEngine.runToCompletion(meeting.id);
    const events = await readMeetingEvents(meeting.id);
    const speeches = events.filter((event) => event.type === 'participant:spoke');

    expect(completed.status).toBe('completed');
    expect(runFlowMock).toHaveBeenCalledTimes(2);
    expect(speeches.map((event) => event.participantId).sort()).toEqual(['alpha', 'beta']);
    for (const [input] of runFlowMock.mock.calls) {
      expect(input).toMatchObject({
        source: 'meeting',
        userTurn: true,
        processNodeId: `${input.flowId}-start`,
      });
      expect(input.executionAuthority).toBeDefined();
      expect((input.messages as FlujoChatMessage[]).at(-1)?.role).toBe('user');
      const asked = String((input.messages as FlujoChatMessage[]).at(-1)?.content);
      expect(asked).toContain('Opening brief');
      expect(buildConversationTitle(asked)).toBe(`Meeting: ${completed.title}`);
    }
  });

  it('delivers only committed peer speech as user context on the next round', async () => {
    const meeting = await createMeeting(2);
    await meetingEngine.runToCompletion(meeting.id);

    const secondRound = runFlowMock.mock.calls
      .map(([input]) => input)
      .filter((input) => input.meetingTurn?.roundId.endsWith('round-2'));
    expect(secondRound).toHaveLength(2);
    const alpha = secondRound.find((input) => input.meetingParticipant?.participantId === 'alpha')!;
    const beta = secondRound.find((input) => input.meetingParticipant?.participantId === 'beta')!;
    const alphaInbox = String((alpha.messages as FlujoChatMessage[]).at(-1)?.content);
    const betaInbox = String((beta.messages as FlujoChatMessage[]).at(-1)?.content);

    expect(alphaInbox).toContain('[Beta]');
    expect(alphaInbox).not.toContain('[Alpha]');
    expect(betaInbox).toContain('[Alpha]');
    expect(betaInbox).not.toContain('[Beta]');
    expect((alpha.messages as FlujoChatMessage[]).at(-1)?.role).toBe('user');
  });

  it('says that somebody cannot be reached while the machine their AI is on is away', async () => {
    const answer = runFlowMock.getMockImplementation()!;
    let goOn = () => undefined as void;
    runFlowMock.mockImplementation(async (input) => {
      if (input.meetingParticipant?.participantId !== 'alpha') return answer(input);
      const says = (state: 'waiting' | 'back') => executionEventBus.emit(input.conversationId!, { type: 'model:status', kind: FLEET_UNREACHABLE_STATUS, state, app: 'Laptop' });
      says('waiting');
      await new Promise<void>((resolve) => { goOn = resolve; });
      says('back');
      return answer(input);
    });
    const meeting = await createMeeting(1);
    await meetingEngine.start(meeting.id);
    const alphaIsAway = async () => (await getMeeting(meeting.id))?.participants.find(({ id }) => id === 'alpha')?.unreachable === true;
    await waitUntil(alphaIsAway);
    goOn();
    await waitUntil(async () => (await getMeeting(meeting.id))?.status === 'completed');
    expect(await alphaIsAway()).toBe(false);
  });

  it('goes on without somebody whose AI is used up, and gives them a turn again once the AI may be asked', async () => {
    const answer = runFlowMock.getMockImplementation()!;
    const now = Date.now;
    let later = 0;
    const clock = jest.spyOn(Date, 'now').mockImplementation(() => now() + later);
    runFlowMock.mockImplementation(async (input) => {
      const { participantId } = input.meetingParticipant!;
      const round = input.meetingTurn!.roundId.slice(-1);
      if (participantId === 'ana' && round === '2') later = MEETING_START_INTENT_TTL_MS / 2;
      if (participantId === 'ana' || round !== '1') return answer(input);
      executionEventBus.emitterFor(input.conversationId!)({
        type: 'recovery:retry', attempt: 2, waitingSince: Date.now(), retryAt: Date.now() + MEETING_START_INTENT_TTL_MS / 2,
        failure: { category: 'rate_limit', message: 'The limit is used up.', retryable: true },
      });
      await new Promise((resolve) => input.abortSignal!.addEventListener('abort', resolve));
      return { status: 'error', error: { message: 'Execution cancelled by user.' }, messages: input.messages, sharedState: {} } as never;
    });
    const id = `meeting-${randomUUID()}`;
    meetingIds.push(id);
    await meetingEngine.create({
      id, title: 'Tea shop', openingPrompt: 'Which name?', policy: { maxRounds: 3 },
      participants: ['ana', 'ben'].map((name) => ({ id: name, name, flowId: `flow-${name}`, conversationId: randomUUID() })),
    });
    await meetingEngine.runToCompletion(id).finally(() => clock.mockRestore());
    const said = (await readMeetingEvents(id)).flatMap((event) => {
      if (event.type === 'participant:error') return [`${event.roundId?.slice(-1)} ${event.participantId}: ${event.error}`];
      return event.type === 'participant:spoke' ? [`${event.roundId?.slice(-1)} ${event.participantId}`] : [];
    });
    expect(said.sort()).toEqual(['1 ana', '1 ben: The limit is used up.', '2 ana', '3 ana', '3 ben']);
  });

  it.each([1, 2])('reports all-participant failure as an error with a %s-round limit', async limit => {
    runFlowMock.mockRejectedValue(new Error('Transport unavailable'));
    const meeting = await createMeeting(limit);
    await meetingEngine.runToCompletion(meeting.id);
    expect((await getMeeting(meeting.id))!.status).toBe('error');
    const events = await readMeetingEvents(meeting.id);
    expect(events.at(-1)?.type).toBe('meeting:error');
    expect(events.some(event => event.type === 'meeting:completed')).toBe(false);
  });

  it('publishes a participant failure before a slower peer finishes and only logs it once', async () => {
    const originalRun = runFlowMock.getMockImplementation()!;
    let releasePeer!: () => void;
    const peerGate = new Promise<void>(resolve => { releasePeer = resolve; });
    runFlowMock.mockImplementation(async input => {
      if (input.meetingParticipant!.participantId === 'alpha') throw new Error('Provider rejected tool schema');
      await peerGate;
      return originalRun(input);
    });
    const meeting = await createMeeting(1);
    let observeFailure!: () => void;
    const failure = new Promise<void>(resolve => { observeFailure = resolve; });
    const unsubscribe = meetingEventBus.subscribe(meeting.id, event => {
      if (event.type === 'participant:error') observeFailure();
    });
    const completion = meetingEngine.runToCompletion(meeting.id);
    try {
      await failure;
      const events = await readMeetingEvents(meeting.id);
      expect(events.some(event => event.type === 'participant:spoke')).toBe(false);
      expect(events.filter(event => event.type === 'participant:error')).toHaveLength(1);
    } finally {
      releasePeer();
      unsubscribe();
      await completion;
    }
    expect((await readMeetingEvents(meeting.id)).filter(event => event.type === 'participant:error')).toHaveLength(1);
    expect((await getMeeting(meeting.id))!.participants.find(participant => participant.id === 'alpha'))
      .toMatchObject({ status: 'error', error: 'Provider rejected tool schema' });
  });

  it('persists opening files into every participant conversation before the first turn', async () => {
    const meeting = await createMeeting(1);
    meeting.openingMedia = [{
      type: 'file',
      mimeType: 'text/markdown',
      name: 'opening.md',
      data: Buffer.from('# Opening evidence').toString('base64'),
    }];
    await saveMeeting(meeting);

    await meetingEngine.runToCompletion(meeting.id);

    expect(writeRunResourceMock).toHaveBeenCalledTimes(2);
    for (const [input] of runFlowMock.mock.calls) {
      const media = (input.messages as FlujoChatMessage[]).at(-1)?.media;
      expect(media).toEqual([expect.objectContaining({
        name: 'opening.md',
        resourceUri: `flujo://run/${input.conversationId}/opening-file`,
        data: undefined,
      })]);
    }
  });

  it('starts from existing chats: each participant goes on from a copy, and the chat stays as it is', async () => {
    const before = [{ role: 'user', content: 'What we found out so far', id: 'earlier', timestamp: 1 }] as FlujoChatMessage[];
    const chat = { conversationId: 'my-chat', flowId: 'flow-other', messages: structuredClone(before) } as unknown as SharedState;
    const chats = loadConversationStateMock.getMockImplementation()!;
    loadConversationStateMock.mockImplementation(async (id) => id === 'my-chat' ? chat : chats(id));
    const id = `meeting-${randomUUID()}`;
    meetingIds.push(id);

    const meeting = await meetingEngine.create({
      id,
      title: 'Go on together',
      openingPrompt: 'Decide.',
      participants: [
        { id: 'alpha', name: 'Alpha', flowId: 'flow-alpha', conversationId: 'my-chat' },
        { id: 'beta', name: 'Beta', flowId: 'flow-beta', conversationId: 'my-chat' },
      ],
      policy: { maxRounds: 2, concurrencyLimit: 2, allSilentBehavior: 'continue' },
    });
    await meetingEngine.runToCompletion(meeting.id);

    const own = meeting.participants.map((participant) => participant.conversationId);
    for (const participantChat of own) expect(await loadCopiedChat(participantChat)).toEqual([]);
    expect(new Set([...own, 'my-chat']).size).toBe(3);
    expect(runFlowMock).toHaveBeenCalledTimes(4);
    for (const [input] of runFlowMock.mock.calls) {
      expect(own).toContain(input.conversationId);
      expect((input.messages as FlujoChatMessage[]).filter((message) => message.id === 'earlier')).toEqual(before);
    }
    expect(chat.messages).toEqual(before);
  });

  it('copies the chat when the meeting is made, so later changes or deleting it do not matter', async () => {
    const chat = { conversationId: 'my-chat', flowId: 'flow-other', messages: [{ role: 'user', content: 'As it was', id: 'earlier', timestamp: 1 }] } as unknown as SharedState;
    let stored: SharedState | undefined = chat;
    const chats = loadConversationStateMock.getMockImplementation()!;
    loadConversationStateMock.mockImplementation(async (id) => id === 'my-chat' ? stored : chats(id));
    const id = `meeting-${randomUUID()}`;
    meetingIds.push(id);

    await meetingEngine.create({
      id,
      title: 'Go on later',
      openingPrompt: 'Decide.',
      participants: [
        { id: 'alpha', name: 'Alpha', flowId: 'flow-alpha', conversationId: 'my-chat' },
        { id: 'beta', name: 'Beta', flowId: 'flow-beta', conversationId: 'my-chat' },
      ],
      policy: { maxRounds: 1, concurrencyLimit: 2, allSilentBehavior: 'continue' },
    });
    chat.messages[0] = { id: 'earlier', role: 'user', content: 'Changed since', timestamp: 1 };
    stored = undefined;
    await new MeetingEngine().runToCompletion(id);

    expect(runFlowMock).toHaveBeenCalledTimes(2);
    for (const [input] of runFlowMock.mock.calls) {
      expect((input.messages as FlujoChatMessage[])[0]).toMatchObject({ id: 'earlier', content: 'As it was' });
    }
  });

  it('continues a completed meeting in the same participant conversations', async () => {
    const meeting = await createMeeting(1);
    const conversationIds = meeting.participants.map((participant) => participant.conversationId);
    await meetingEngine.runToCompletion(meeting.id);

    await meetingEngine.resume(meeting.id, 'Challenge the renderer decision.');
    const continued = await meetingEngine.runToCompletion(meeting.id);
    const events = await readMeetingEvents(meeting.id);

    expect(continued.id).toBe(meeting.id);
    expect(continued.participants.map((participant) => participant.conversationId)).toEqual(conversationIds);
    expect(runFlowMock).toHaveBeenCalledTimes(4);
    expect(events.filter((event) => event.type === 'meeting:completed')).toHaveLength(2);
    expect(events.some((event) =>
      event.type === 'meeting:resumed'
      && event.direction === 'Challenge the renderer decision.')).toBe(true);
    const continuedInputs = runFlowMock.mock.calls.slice(2).map(([input]) => input);
    for (const input of continuedInputs) {
      const latest = (input.messages as FlujoChatMessage[]).at(-1);
      expect(String(latest?.content)).toContain('Challenge the renderer decision.');
      expect(input.conversationId).toBe(conversationIds.find((id) => id === input.conversationId));
    }
  });

  it('fans a human meeting message into every active participant chat inbox', async () => {
    const meeting = await createMeeting(1);
    meeting.status = 'running';
    await saveMeeting(meeting);

    const event = await meetingEngine.messageParticipants(
      meeting.id,
      'Compare the two launch dates.',
    );

    expect(event).toMatchObject({
      type: 'moderator:intervention',
      content: 'Compare the two launch dates.',
    });
    for (const participant of meeting.participants) {
      expect(peekSteeringMessages(participant.conversationId)).toEqual([
        expect.objectContaining({
          role: 'user',
          content: 'Compare the two launch dates.',
          injected: true,
          id: `${event.eventId}:participant:${participant.id}`,
        }),
      ]);
      clearSteeringInbox(participant.conversationId);
    }
  });

  it('rebuilds an undrained meeting message as a normal user turn without embedding it in meeting context', async () => {
    const meeting = await createMeeting(1);
    meeting.status = 'running';
    await saveMeeting(meeting);
    const event = await meetingEngine.messageParticipants(
      meeting.id,
      'Use the production measurements.',
    );

    // Simulate the API and meeting runtime living in different processes: the
    // durable event remains, while this process has no live inbox delivery.
    for (const participant of meeting.participants) {
      clearSteeringInbox(participant.conversationId);
    }
    meeting.status = 'draft';
    await saveMeeting(meeting);

    await meetingEngine.runToCompletion(meeting.id);

    expect(runFlowMock).toHaveBeenCalledTimes(2);
    for (const [input] of runFlowMock.mock.calls) {
      const participantId = input.meetingParticipant!.participantId;
      const userMessages = (input.messages as FlujoChatMessage[])
        .filter((message) => message.role === 'user');
      const humanMessages = userMessages.filter((message) =>
        message.content === 'Use the production measurements.');
      expect(humanMessages).toEqual([
        expect.objectContaining({
          id: `${event.eventId}:participant:${participantId}`,
          injected: true,
        }),
      ]);
      expect(String(userMessages[0].content)).not.toContain('Use the production measurements.');
      expect(String(userMessages[0].content)).not.toContain('Human steering instruction');
      expect(userMessages.at(-1)?.content).toBe('Use the production measurements.');
    }
  });

  it('aggregates matching finish proposals into an accepted majority motion', async () => {
    installFlowRuntime(() => [{ type: 'propose-motion', kind: 'finish', reason: 'Decision reached.' }]);
    const meeting = await createMeeting(4);
    const completed = await meetingEngine.runToCompletion(meeting.id);
    const events = await readMeetingEvents(meeting.id);

    expect(completed.roundNumber).toBe(1);
    expect(completed.motions).toHaveLength(1);
    expect(completed.motions[0]).toMatchObject({ kind: 'finish', status: 'accepted' });
    expect(completed.motions[0].votes.map((vote) => vote.participantId).sort()).toEqual(['alpha', 'beta']);
    expect(events.some((event) => event.type === 'motion:resolved' && event.outcome === 'accepted')).toBe(true);
  });

  it('reserves concurrent starts so only one barrier is launched', async () => {
    const meeting = await createMeeting(1);
    await Promise.all([meetingEngine.start(meeting.id), meetingEngine.start(meeting.id)]);
    await meetingEngine.runToCompletion(meeting.id);

    expect(runFlowMock).toHaveBeenCalledTimes(2);
  });

  it('serializes Flow-only starts across isolated process runtimes', async () => {
    const meeting = await createMeeting(1);
    let signalAdmitted!: () => void;
    let releaseAdmission!: () => void;
    const admitted = new Promise<void>((resolve) => { signalAdmitted = resolve; });
    const admissionGate = new Promise<void>((resolve) => { releaseAdmission = resolve; });
    const firstEngine = new MeetingEngine({
      isolateProcessRuntime: true,
      failpoints: {
        afterAdmissionBeforeRunningPersist: async () => {
          signalAdmitted();
          await admissionGate;
        },
      },
    });
    const secondEngine = new MeetingEngine({ isolateProcessRuntime: true });

    const firstStart = firstEngine.start(meeting.id);
    await admitted;
    const admittedRecord = await getMeeting(meeting.id);
    expect(admittedRecord).toMatchObject({
      status: 'draft',
      personaReservationGeneration: 1,
      personaReservationIntent: { generation: 1, state: 'reserving' },
    });

    const secondStart = await secondEngine.start(meeting.id);
    expect(secondStart.status).toBe('draft');
    expect(runFlowMock).not.toHaveBeenCalled();

    releaseAdmission();
    await firstStart;
    const completed = await firstEngine.runToCompletion(meeting.id);
    expect(completed.status).toBe('completed');
    expect(completed.personaReservationGeneration).toBe(1);
    expect(completed.personaReservationIntent).toBeUndefined();
    expect(runFlowMock).toHaveBeenCalledTimes(2);
  });

  it('never renews an already-expired meeting start intent', async () => {
    const meeting = await createMeeting(1);
    let signalAdmitted!: () => void;
    let releaseAdmission!: () => void;
    const admitted = new Promise<void>((resolve) => { signalAdmitted = resolve; });
    const admissionGate = new Promise<void>((resolve) => { releaseAdmission = resolve; });
    const engine = new MeetingEngine({
      isolateProcessRuntime: true,
      startIntentHeartbeatMs: 5,
      failpoints: {
        afterAdmissionBeforeRunningPersist: async () => {
          signalAdmitted();
          await admissionGate;
        },
      },
    });

    const startPromise = engine.start(meeting.id);
    await admitted;
    const admittedRecord = await getMeeting(meeting.id);
    const originalExpiry = admittedRecord!.personaReservationIntent!.expiresAt;
    expect(originalExpiry - admittedRecord!.personaReservationIntent!.createdAt)
      .toBe(MEETING_START_INTENT_TTL_MS);
    const abortSpy = jest.spyOn(AbortController.prototype, 'abort');
    const heartbeatGaveUp = () => abortSpy.mock.calls.some(([reason]) =>
      reason instanceof Error && reason.message.includes('start intent was lost'));
    const expiry = async () => (await getMeeting(meeting.id))?.personaReservationIntent?.expiresAt;
    const nowSpy = jest.spyOn(Date, 'now').mockReturnValue(originalExpiry + 1);
    try {
      await waitUntil(async () => heartbeatGaveUp() || await expiry() !== originalExpiry, {
        waitingFor: 'the start-intent heartbeat to give up the expired intent (or wrongly renew it)',
      });
      expect(await expiry()).toBe(originalExpiry);
      releaseAdmission();
      await expect(startPromise).rejects.toThrow('start intent was lost');
    } finally {
      nowSpy.mockRestore();
      abortSpy.mockRestore();
      releaseAdmission();
      await startPromise.catch(() => undefined);
    }
    expect(runFlowMock).not.toHaveBeenCalled();
  });

  it('goes on starting when one renewal of the start intent cannot be saved', async () => {
    const meeting = await createMeeting(1);
    const expiry = async () => (await getMeeting(meeting.id))!.personaReservationIntent!.expiresAt;
    const engine = new MeetingEngine({
      isolateProcessRuntime: true,
      startIntentHeartbeatMs: 5,
      failpoints: {
        afterAdmissionBeforeRunningPersist: async () => {
          let failed = false;
          (saveMeeting as jest.Mock).mockImplementationOnce(async () => {
            failed = true;
            throw Object.assign(new Error('no space left on device'), { code: 'ENOSPC' });
          });
          await waitUntil(() => failed, { waitingFor: 'a renewal that cannot be saved' });
          const heldUntil = await expiry();
          await waitUntil(async () => await expiry() > heldUntil, { waitingFor: 'the next renewal' });
        },
      },
    });

    await engine.start(meeting.id);
    expect((await engine.runToCompletion(meeting.id)).status).toBe('completed');
  });

  it('keeps cancellation terminal while in-flight participant calls unwind', async () => {
    const meeting = await createMeeting(2);
    const baseRun = runFlowMock.getMockImplementation()!;
    let startedCount = 0;
    let resolveStarted!: () => void;
    let releaseTurns!: () => void;
    const allStarted = new Promise<void>((resolve) => { resolveStarted = resolve; });
    const turnGate = new Promise<void>((resolve) => { releaseTurns = resolve; });
    runFlowMock.mockImplementation(async (input) => {
      startedCount += 1;
      if (startedCount === 2) resolveStarted();
      await turnGate;
      return baseRun(input);
    });

    await meetingEngine.start(meeting.id);
    await allStarted;
    const cancelled = await meetingEngine.cancel(meeting.id, 'Stop now.');
    expect(cancelled.status).toBe('cancelled');
    releaseTurns();

    await waitUntil(() => !meetingEngine.isRunning(meeting.id), {
      waitingFor: 'the cancelled meeting run to unwind',
    });
    expect((await getMeeting(meeting.id))?.status).toBe('cancelled');
    const events = await readMeetingEvents(meeting.id);
    expect(events.at(-1)?.type).toBe('meeting:cancelled');
  });

  it('recovers a fully committed atomic round when its projection save was interrupted', async () => {
    const meeting = await createMeeting(2);
    const roundId = `${meeting.id}-round-1`;
    meeting.status = 'running';
    meeting.phase = 'discussion';
    meeting.roundNumber = 1;
    meeting.activeRound = {
      id: roundId,
      number: 1,
      phase: 'discussion',
      status: 'running',
      snapshotSeq: meeting.lastEventSeq,
      eligibleParticipantIds: ['alpha', 'beta'],
      participantTurnIds: {
        alpha: `${roundId}:alpha`,
        beta: `${roundId}:beta`,
      },
      startedAt: Date.now(),
    };
    for (const participant of meeting.participants) participant.status = 'running';
    await saveMeeting(meeting);
    await meetingEventBus.emitBatch(meeting.id, `${roundId}:commit`, [
      {
        type: 'participant:error',
        audience: 'public',
        roundId,
        participantId: 'alpha',
        participantName: 'Alpha',
        error: 'It answered when the person let the round go on.',
        eventId: `${roundId}:alpha:error:1`,
      },
      {
        type: 'participant:spoke',
        audience: 'public',
        roundId,
        participantId: 'alpha',
        participantName: 'Alpha',
        turnId: `${roundId}:alpha`,
        content: 'Recovered contribution.',
        eventId: `${roundId}:alpha:spoke`,
      },
      {
        type: 'round:completed',
        audience: 'public',
        roundId,
        roundNumber: 1,
        participantTurnIds: { ...meeting.activeRound.participantTurnIds },
        eventId: `${roundId}:completed`,
      },
    ]);

    await saveItem(StorageKey.SPEECH_SETTINGS, { goOnAfterRestart: false });
    const recovered = await meetingEngine.reconcileInterrupted(meeting.id);
    expect(recovered).toMatchObject({
      status: 'paused',
      activeRound: { id: roundId, status: 'completed' },
    });
    expect(recovered?.participants.map((participant) => participant.status))
      .toEqual(['idle', 'idle']);
  });

  it('finishes a round after a restart when everybody already answered before its commit', async () => {
    const meeting = await createMeeting(1);
    const roundId = `${meeting.id}-round-1`;
    const participantTurnIds = {
      alpha: `${roundId}:alpha`,
      beta: `${roundId}:beta`,
    };
    meeting.status = 'running';
    meeting.phase = 'closing';
    meeting.startedAt = Date.now();
    await saveMeeting(meeting);
    await meetingEventBus.emitBatch(meeting.id, `${roundId}:start`, [
      {
        type: 'round:started',
        audience: 'public',
        roundId,
        round: {
          id: roundId,
          number: 1,
          phase: 'closing',
          status: 'running',
          snapshotSeq: meeting.lastEventSeq,
          eligibleParticipantIds: ['alpha', 'beta'],
          participantTurnIds,
          startedAt: Date.now(),
        },
        eventId: `${roundId}:started`,
      },
      ...meeting.participants.map((participant) => ({
        type: 'participant:spoke' as const,
        audience: 'public' as const,
        roundId,
        participantId: participant.id,
        participantName: participant.name,
        turnId: participantTurnIds[participant.id as keyof typeof participantTurnIds],
        content: `${participant.name} finished before the restart.`,
        eventId: `${roundId}:${participant.id}:spoke`,
      })),
    ]);

    await meetingEngine.reconcileInterrupted(meeting.id);
    await waitUntil(() => !meetingEngine.isRunning(meeting.id), {
      waitingFor: 'the recovered meeting to finish its answered round',
    });

    expect(await getMeeting(meeting.id)).toMatchObject({
      status: 'completed',
      activeRound: { id: roundId, status: 'completed' },
    });
    expect(runFlowMock).not.toHaveBeenCalled();
    const events = await readMeetingEvents(meeting.id);
    expect(events.filter((event) => event.type === 'round:completed')).toHaveLength(1);
    expect(events.filter((event) => event.type === 'meeting:error')).toHaveLength(0);
    await bringToRoom(meeting.id);
  });

  it('asks nobody by itself when FLUJO ended right after a round began and work is not to go on after a restart', async () => {
    await saveItem(StorageKey.SPEECH_SETTINGS, { goOnAfterRestart: false });
    const meeting = await createMeeting(1);
    const roundId = `${meeting.id}-round-1`;
    const participantTurnIds = {
      alpha: `${roundId}:alpha`,
      beta: `${roundId}:beta`,
    };
    meeting.status = 'running';
    meeting.phase = 'discussion';
    meeting.startedAt = Date.now();
    await saveMeeting(meeting);
    await meetingEventBus.emitBatch(meeting.id, `${roundId}:start`, [
      {
        type: 'round:started',
        audience: 'public',
        roundId,
        round: {
          id: roundId,
          number: 1,
          phase: 'discussion',
          status: 'running',
          snapshotSeq: meeting.lastEventSeq,
          eligibleParticipantIds: ['alpha', 'beta'],
          participantTurnIds,
          startedAt: Date.now(),
        },
        eventId: `${roundId}:started`,
      },
      ...meeting.participants.map((participant) => ({
        type: 'participant:started' as const,
        audience: 'public' as const,
        roundId,
        participantId: participant.id,
        participantName: participant.name,
        turnId: participantTurnIds[participant.id as keyof typeof participantTurnIds],
        eventId: `${roundId}:${participant.id}:started`,
      })),
    ]);

    await expect(meetingEngine.start(meeting.id)).rejects.toThrow('FLUJO was restarted during this round, so not everybody could answer.');

    expect(runFlowMock).not.toHaveBeenCalled();
    expect(await getMeeting(meeting.id)).toMatchObject({
      status: 'error',
      roundNumber: 1,
      activeRound: { id: roundId, status: 'error' },
      error: translate('en', 'chat.meeting.why.roundCutOff'),
      errorCode: 'round-cut-off',
    });
    const events = await readMeetingEvents(meeting.id);
    expect(events.filter((event) => event.type === 'round:started')).toHaveLength(1);
    expect(events.filter((event) => event.type === 'round:completed')).toHaveLength(0);
    expect(events.at(-1)?.type).toBe('meeting:error');

    // Explicit continuation starts a new round; the interrupted one is neither
    // replayed nor fabricated as completed, and cannot poison future resumes.
    await meetingEngine.resume(meeting.id, 'Continue after the acknowledged interruption.');
    const continued = await meetingEngine.runToCompletion(meeting.id);
    expect(continued.status).toBe('completed');
    expect(continued.roundNumber).toBe(2);
    expect(runFlowMock).toHaveBeenCalledTimes(2);
    expect(runFlowMock.mock.calls.every(([input]) => input.meetingTurn?.roundId.endsWith('round-2'))).toBe(true);
    expect((await readMeetingEvents(meeting.id)).some(event => event.type === 'round:completed' && event.roundId === roundId)).toBe(false);
  });

  it('projects a committed round before cancellation becomes terminal', async () => {
    const meeting = await createMeeting(2);
    const roundId = `${meeting.id}-round-1`;
    meeting.status = 'running';
    meeting.phase = 'discussion';
    meeting.roundNumber = 1;
    meeting.activeRound = {
      id: roundId,
      number: 1,
      phase: 'discussion',
      status: 'running',
      snapshotSeq: meeting.lastEventSeq,
      eligibleParticipantIds: ['alpha', 'beta'],
      participantTurnIds: {
        alpha: `${roundId}:alpha`,
        beta: `${roundId}:beta`,
      },
      startedAt: Date.now(),
    };
    for (const participant of meeting.participants) participant.status = 'running';
    await saveMeeting(meeting);
    await meetingEventBus.emitBatch(meeting.id, `${roundId}:commit`, [{
      type: 'round:completed',
      audience: 'public',
      roundId,
      roundNumber: 1,
      participantTurnIds: { ...meeting.activeRound.participantTurnIds },
      eventId: `${roundId}:completed`,
    }]);

    const cancelled = await meetingEngine.cancel(meeting.id, 'Cancel after recovery.');

    expect(cancelled).toMatchObject({
      status: 'cancelled',
      activeRound: { id: roundId, status: 'completed' },
    });
    expect(cancelled.participants.map((participant) => participant.status))
      .toEqual(['idle', 'idle']);
  });

  it('repairs a terminal batch that outran its projection without emitting a conflicting terminal event', async () => {
    const meeting = await createMeeting(1);
    meeting.status = 'paused';
    meeting.phase = 'discussion';
    await saveMeeting(meeting);
    await meetingEventBus.emitBatch(meeting.id, `${meeting.id}:complete`, [{
      type: 'meeting:completed',
      audience: 'public',
      reason: 'Finished durably.',
      eventId: `${meeting.id}:completed`,
    }]);

    const recovered = await meetingEngine.reconcileInterrupted(meeting.id);
    expect(recovered?.status).toBe('completed');
    const events = await readMeetingEvents(meeting.id);
    expect(events.at(-1)?.type).toBe('meeting:completed');
    expect(events.filter((event) =>
      event.type === 'meeting:completed'
      || event.type === 'meeting:cancelled'
      || event.type === 'meeting:error')).toHaveLength(1);
  });

  it('does not emit an error when failure handling finds a durable terminal batch', async () => {
    const meeting = await createMeeting(1);
    meeting.status = 'running';
    meeting.phase = 'closing';
    await saveMeeting(meeting);
    await meetingEventBus.emitBatch(meeting.id, `${meeting.id}:complete`, [{
      type: 'meeting:completed',
      audience: 'public',
      reason: 'Terminal append won the crash race.',
      eventId: `${meeting.id}:completed`,
    }]);

    const recovered = await (
      meetingEngine as unknown as {
        failMeeting: (meetingId: string, error: unknown) => Promise<Awaited<typeof meeting>>;
      }
    ).failMeeting(meeting.id, new Error('projection save failed'));

    expect(recovered.status).toBe('completed');
    const events = await readMeetingEvents(meeting.id);
    expect(events.filter((event) =>
      event.type === 'meeting:completed'
      || event.type === 'meeting:cancelled'
      || event.type === 'meeting:error')).toHaveLength(1);
    expect(events.at(-1)?.type).toBe('meeting:completed');
  });

  it('keeps moderator bookends outside the discussion-round budget', async () => {
    const id = `meeting-${randomUUID()}`;
    meetingIds.push(id);
    const meeting = await meetingEngine.create({
      id,
      title: 'Moderated council',
      openingPrompt: 'Frame, discuss, and synthesize the architecture decision.',
      participants: [
        { id: 'alpha', name: 'Alpha', flowId: 'flow-alpha', conversationId: randomUUID(), role: 'moderator' },
        { id: 'beta', name: 'Beta', flowId: 'flow-beta', conversationId: randomUUID() },
      ],
      moderatorParticipantId: 'alpha',
      policy: { moderatorMode: 'bookends', maxRounds: 1, concurrencyLimit: 2 },
    });

    await meetingEngine.runToCompletion(meeting.id);
    const turns = runFlowMock.mock.calls.map(([input]) => ({
      participant: input.meetingParticipant?.participantId,
      roundId: input.meetingTurn?.roundId,
    }));
    expect(turns.map((turn) => turn.participant)).toEqual(['alpha', 'beta', 'alpha']);
    expect(turns[0].roundId).toContain('round-1');
    expect(turns[1].roundId).toContain('round-2');
    expect(turns[2].roundId).toContain('round-3');
  });
});
