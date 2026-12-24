import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import type { FlowRunInput, FlowRunResult } from '@/backend/execution/flow/runFlow';
import type { SharedState } from '@/backend/execution/flow/types';
import type { FlujoChatMessage } from '@/shared/types/chat';
import type { StorageKey } from '@/shared/types/storage';
import { makeLocalRequest } from '../utils/localRequest';

const runFlowMock = jest.fn<Promise<FlowRunResult>, [FlowRunInput]>();
const invokeA2APeerMock = jest.fn();
const getA2APeerMock = jest.fn();
const getLinkMock = jest.fn();

jest.mock('flujo-factory/team', () => jest.requireActual('../ultrateam/fakeFactoryTeam'), { virtual: true });

jest.mock('@/backend/execution/flow/runFlow', () => ({
  runFlow: (input: FlowRunInput) => runFlowMock(input),
}));

jest.mock('@/backend/services/fleet/links', () => ({
  getLink: (...args: unknown[]) => getLinkMock(...args),
  linkName: (link: { card: { name: string } }) => link.card.name,
}));

jest.mock('@/backend/services/a2a', () => {
  const actual = jest.requireActual('@/backend/services/a2a');
  return {
    ...actual,
    invokeA2APeer: (...args: unknown[]) => invokeA2APeerMock(...args),
    getA2APeer: (...args: unknown[]) => getA2APeerMock(...args),
  };
});

const BUILD_BOX = 'm_remote12345678901234567890';

describe('Unified Talk Second-Opinion Consults, Multi-Machine/A2A Meetings, and Meeting Ultrateams', () => {
  let tmpDir: string;
  const seenControlsModes: Array<{ participantName: string; controlsMode?: string }> = [];

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'flujo-unified-meeting-'));
    process.env.FLUJO_DATA_DIR = tmpDir;
    seenControlsModes.length = 0;
    runFlowMock.mockReset();
    invokeA2APeerMock.mockReset();
    getA2APeerMock.mockReset();
    getLinkMock.mockReset();

    const { flowService } = await import('@/backend/services/flow');
    const { modelService } = await import('@/backend/services/model');
    for (const [id, name] of [
      ['flow-host', 'Host Agent'],
      ['flow-critic', 'Critic Agent'],
      ['flow-sec', 'Security Agent'],
    ] as const) {
      await flowService.saveFlow({
        id,
        name,
        nodes: [
          { id: `${id}-start`, type: 'start', position: { x: 0, y: 0 }, data: { type: 'start', label: 'Start', properties: {} } },
          { id: `${id}-finish`, type: 'finish', position: { x: 200, y: 0 }, data: { type: 'finish', label: 'Finish', properties: {} } },
        ],
        edges: [{ id: `${id}-edge`, source: `${id}-start`, target: `${id}-finish` }],
      });
    }

    await modelService.addModel({
      id: 'model-local-fast',
      name: 'fast-v1',
      displayName: 'Local Fast Model',
      provider: 'openai',
      adapter: 'openai',
      baseUrl: 'http://127.0.0.1:11434/v1',
      ApiKey: 'test-key',
    });

    getLinkMock.mockImplementation(async (machineId: string) => ({
      machineId,
      card: { name: 'Remote Build Box', machineId },
      scopesHeld: ['read', 'models', 'chat'],
    }));

    getA2APeerMock.mockImplementation(async (peerId: string) => ({
      id: peerId,
      name: 'External A2A Auditor',
      url: 'http://127.0.0.1:9999',
      cardUrl: 'http://127.0.0.1:9999/.well-known/agent-card.json',
      endpointUrl: 'http://127.0.0.1:9999/v1/a2a',
      hasAuthToken: false,
      card: {
        name: 'External A2A Auditor',
        description: 'Audits designs',
        url: 'http://127.0.0.1:9999/v1/a2a',
        version: '1.0.0',
        capabilities: {},
        defaultInputModes: ['text'],
        defaultOutputModes: ['text'],
        skills: [{ id: 'audit', name: 'Audit', description: 'Audit', tags: [] }],
      },
      createdAt: Date.now(),
      updatedAt: Date.now(),
      lastCheckedAt: Date.now(),
    }));

    const { persistConversationState } = await import('@/backend/execution/flow/persistConversationState');
    const { loadConversationState } = await import('@/backend/execution/flow/loadConversationState');
    const { appendRawForState } = await import('@/backend/execution/flow/conversationLog');

    runFlowMock.mockImplementation(async (input) => {
      if (input.meetingParticipant) {
        seenControlsModes.push({
          participantName: input.meetingParticipant.participantName,
          controlsMode: input.meetingParticipant.controlsMode,
        });
      }
      const prev = input.conversationId ? await loadConversationState(input.conversationId) : undefined;
      const incoming: FlujoChatMessage[] = (input.messages ?? prev?.messages ?? []).map((m) => ({
        id: m.id ?? `msg-${randomUUID()}`,
        role: m.role === 'assistant' ? 'assistant' : m.role === 'system' ? 'system' : 'user',
        content: typeof m.content === 'string' ? m.content : '',
        timestamp: m.timestamp ?? Date.now(),
      }));
      const latestContext = [...incoming].reverse().find((m) => m.role === 'user');
      const text = typeof latestContext?.content === 'string' ? latestContext.content : '';
      const speaker = input.meetingParticipant?.participantName ?? 'Assistant';
      const replyText = `${speaker} opinion (len=${text.length}): consider caching and idempotency.`;
      const now = Date.now();
      const asst: FlujoChatMessage = {
        id: `asst-${randomUUID()}`,
        role: 'assistant',
        content: replyText,
        timestamp: now,
      };
      const all: FlujoChatMessage[] = [...incoming, asst];
      const usage = {
        promptTokens: 10,
        completionTokens: 5,
        totalTokens: 15,
        costUsd: 0,
        byNode: {},
      };
      const nextState: SharedState = {
        title: prev?.title ?? input.title ?? 'Meeting Turn',
        trackingInfo: prev?.trackingInfo ?? { executionId: randomUUID(), startTime: now, nodeExecutionTracker: [] },
        createdAt: prev?.createdAt ?? now,
        updatedAt: now,
        messages: all,
        conversationId: input.conversationId,
        flowId: input.flowId ?? input.flowDefinition?.id ?? 'flow-host',
        ...(input.flowDefinition ? { flowSnapshot: input.flowDefinition } : {}),
        status: 'completed',
        usage,
        ...(input.meetingParticipant ? { meetingParticipant: input.meetingParticipant } : {}),
      };
      if (input.conversationId) {
        await persistConversationState(`conversations/${input.conversationId}` as StorageKey, nextState);
        await appendRawForState(nextState, [{ type: 'message', message: asst }]);
      }
      return {
        status: 'completed',
        conversationId: input.conversationId ?? 'conv',
        runId: `run-${randomUUID()}`,
        outputText: replyText,
        messages: all,
        usage,
        sharedState: nextState,
      };
    });
  });

  afterEach(async () => {
    delete process.env.FLUJO_DATA_DIR;
    await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => undefined);
  });

  it('runs a 1-guest Talk second-opinion consult without brief/motions, mirrors passively to Talk, runs Round 2, adds a seat, and promotes to a full meeting', async () => {
    const { persistConversationState } = await import('@/backend/execution/flow/persistConversationState');
    const { appendRawForState } = await import('@/backend/execution/flow/conversationLog');
    const { loadConversationState } = await import('@/backend/execution/flow/loadConversationState');
    const consultRoute = await import('@/app/v1/meetings/consult/route');
    const resumeRoute = await import('@/app/v1/meetings/[meetingId]/resume/route');
    const participantsRoute = await import('@/app/v1/meetings/[meetingId]/participants/route');
    const promoteRoute = await import('@/app/v1/meetings/[meetingId]/promote/route');
    const meetingsListRoute = await import('@/app/v1/meetings/route');
    const { readMeetingEvents } = await import('@/backend/services/meetings/eventLog');
    const { meetingEngine } = await import('@/backend/execution/meeting');

    const talkConvId = 'talk-conv-1';
    const now = Date.now();
    const initialMessages: FlujoChatMessage[] = [
      { id: 'u-1', role: 'user', content: 'Should we use polling or SSE for live updates?', timestamp: now - 2000 },
      { id: 'a-1', role: 'assistant', content: 'SSE is lightweight for server-to-client push.', timestamp: now - 1000 },
    ];
    const talkState: SharedState = {
      trackingInfo: { executionId: randomUUID(), startTime: now - 2000, nodeExecutionTracker: [] },
      createdAt: now - 2000,
      updatedAt: now - 1000,
      conversationId: talkConvId,
      title: 'Live updates transport',
      flowId: 'flow-host',
      status: 'completed',
      messages: initialMessages,
    };
    await persistConversationState(`conversations/${talkConvId}` as StorageKey, talkState);
    await appendRawForState(
      talkState,
      initialMessages.map((message) => ({ type: 'message', message })),
    );

    // 1. Start a 1-guest second-opinion consult from Talk
    const consultRes = await consultRoute.POST(
      makeLocalRequest({
        url: 'http://localhost:4200/v1/meetings/consult',
        body: {
          conversationId: talkConvId,
          ask: 'What about mobile reconnects?',
          participants: [{ name: 'Critic', flowId: 'flow-critic' }],
        },
      }) as never,
    );
    expect(consultRes.status).toBe(201);
    const { meeting: startedConsult } = await consultRes.json();
    expect(startedConsult.mode).toBe('consult');
    expect(startedConsult.policy.controlsMode).toBe('none');
    const round1Meeting = await meetingEngine.runToCompletion(startedConsult.id);
    expect(round1Meeting.status).toBe('completed');
    expect(round1Meeting.roundNumber).toBe(1);
    expect(seenControlsModes).toEqual([{ participantName: 'Critic', controlsMode: 'none' }]);

    // Listed by originConversationId filter
    const filteredListRes = await meetingsListRoute.GET(
      makeLocalRequest({ url: `http://localhost:4200/v1/meetings?originConversationId=${talkConvId}` }) as never,
    );
    const filteredSummaries = await filteredListRes.json();
    expect(filteredSummaries).toHaveLength(1);
    expect(filteredSummaries[0].id).toBe(round1Meeting.id);

    // Passive injection into Talk transcript without triggering a new host turn
    const updatedTalk = await loadConversationState(talkConvId);
    expect(updatedTalk?.messages).toHaveLength(3);
    const injected = updatedTalk!.messages[2];
    expect(injected.agentMessage?.senderName).toBe('Critic');
    expect(String(injected.content)).toContain('[Second opinion from Critic]');

    // 2. Dynamically add a second seat (bare local Model!) -> emits participant:joined
    const addSeatRes = await participantsRoute.POST(
      makeLocalRequest({
        url: `http://localhost:4200/v1/meetings/${round1Meeting.id}/participants`,
        body: { name: 'Fast Model', modelId: 'model-local-fast' },
      }) as never,
      { params: Promise.resolve({ meetingId: round1Meeting.id }) },
    );
    expect(addSeatRes.status).toBe(201);
    const { meeting: withTwoSeats } = await addSeatRes.json();
    expect(withTwoSeats.participants).toHaveLength(2);

    // 3. Run Round 2 in Talk (meeting-chat continuation!)
    const round2Res = await resumeRoute.POST(
      makeLocalRequest({
        url: `http://localhost:4200/v1/meetings/${round1Meeting.id}/resume`,
        body: { direction: 'Compare SSE Last-Event-ID vs WebSocket heartbeats.' },
      }) as never,
      { params: Promise.resolve({ meetingId: round1Meeting.id }) },
    );
    expect(round2Res.status).toBe(200);
    await round2Res.json();
    const afterRound2 = await meetingEngine.runToCompletion(round1Meeting.id);
    expect(afterRound2.status).toBe('completed');
    expect(afterRound2.roundNumber).toBe(2);

    const events = await readMeetingEvents(round1Meeting.id);
    expect(events.some((e) => e.type === 'participant:joined' && e.participantName === 'Fast Model')).toBe(true);
    expect(events.filter((e) => e.type === 'participant:spoke')).toHaveLength(3);

    // 4. Promote consult to a full formal Meeting
    const promoteRes = await promoteRoute.POST(
      makeLocalRequest({
        url: `http://localhost:4200/v1/meetings/${round1Meeting.id}/promote`,
        body: { maxRounds: 5, includeHost: true },
      }) as never,
      { params: Promise.resolve({ meetingId: round1Meeting.id }) },
    );
    expect(promoteRes.status).toBe(200);
    const { meeting: promoted } = await promoteRes.json();
    expect(promoted.mode).toBe('meeting');
    expect(promoted.policy.controlsMode).toBe('full');
    expect(promoted.policy.maxRounds).toBe(5);
    expect(promoted.participants.some((p: { name: string }) => p.name === 'Talk Host')).toBe(true);
  });

  it('coordinates local Flows, bare Models, Fleet remote machine agents, A2A agents, and Ultrateam sink reports in one meeting', async () => {
    const { meetingEngine } = await import('@/backend/execution/meeting');
    const { deliverTeamMessageToChat } = await import('@/backend/services/ultrateam/chatDelivery');
    const { readMeetingEvents } = await import('@/backend/services/meetings/eventLog');
    const { getMeeting } = await import('@/backend/services/meetings/store');

    const { modelService } = await import('@/backend/services/model');
    await modelService.addModel({
      id: `fleet:${BUILD_BOX}:0123456789ab`,
      name: 'flow-builder',
      displayName: 'builder · Remote Build Box',
      provider: 'fleet',
      adapter: 'fleet',
      baseUrl: `http://127.0.0.1:4200/api/fleet/machines/${BUILD_BOX}/v1`,
      fleet: { machineId: BUILD_BOX, offered: 'builder', callAs: 'flow-builder', kind: 'agent' },
      ApiKey: 'relay-key',
    });

    invokeA2APeerMock
      .mockResolvedValueOnce({
        answer: 'External A2A Auditor round 1: sign all payloads.',
        contextId: 'a2a-ext-ctx-1',
        state: 'completed',
      })
      .mockResolvedValueOnce({
        answer: 'External A2A Auditor round 2: verified GPU worker plan.',
        contextId: 'a2a-ext-ctx-1',
        state: 'completed',
      });

    const created = await meetingEngine.create({
      title: 'Cross-Machine & A2A Architecture Review',
      openingPrompt: 'Coordinate deployment across local, Fleet, and external A2A agents.',
      participants: [
        { name: 'Local Security', flowId: 'flow-sec' },
        { name: 'Local Model', modelId: 'model-local-fast' },
        {
          name: 'Remote Build Agent',
          modelId: 'builder · Remote Build Box',
        },
        {
          name: 'External Auditor',
          a2a: {
            peerId: 'peer_auditor',
            peerName: 'External A2A Auditor',
            skillId: 'audit',
          },
        },
      ],
      policy: { maxRounds: 2, concurrencyLimit: 4 },
    });

    await meetingEngine.start(created.id);
    const completed = await meetingEngine.runToCompletion(created.id);
    expect(completed.status).toBe('completed');
    expect(completed.roundNumber).toBe(2);

    expect(completed.participants.find((seat) => seat.name === 'Remote Build Agent')).toMatchObject({
      modelId: `fleet:${BUILD_BOX}:0123456789ab`,
      fleet: { machineId: BUILD_BOX, machineName: 'Remote Build Box', target: 'flow-builder', targetKind: 'agent' },
    });
    // The remote context of round 1 is passed into round 2.
    expect(invokeA2APeerMock).toHaveBeenNthCalledWith(
      2,
      'peer_auditor',
      expect.objectContaining({ contextId: 'a2a-ext-ctx-1' }),
      expect.anything(),
    );

    // Deliver an Ultrateam completion directly to the meeting sink
    const fakeTeamRecord = {
      teamId: 'team-test01-abcdef12',
      conversationId: `meeting-${created.id}`,
      sink: { kind: 'meeting' as const, meetingId: created.id },
      title: 'Verification Team',
      goal: 'Verify cross-machine deployment checklist',
      status: 'finished' as const,
      members: [],
      createdAt: Date.now(),
      updatedAt: Date.now(),
    };
    await deliverTeamMessageToChat(fakeTeamRecord, {
      id: 'team-msg-final',
      kind: 'completion',
      senderConversationId: 'team-lead-conv',
      senderName: 'lead',
      content: 'All 4 deployment checks passed across Fleet and A2A.',
    });

    const updatedMeeting = await getMeeting(created.id);
    expect(updatedMeeting?.teamIds).toContain('team-test01-abcdef12');
    const allEvents = await readMeetingEvents(created.id);
    const teamReport = allEvents.find(
      (e) => e.type === 'breakout:completed' && e.childKind === 'ultrateam',
    );
    expect(teamReport).toBeDefined();
    expect(teamReport && 'summary' in teamReport ? teamReport.summary : '').toContain(
      'All 4 deployment checks passed across Fleet and A2A.',
    );

    // Also verify meetingEngine.commissionTeam creates a real backing parent conversation
    // so local Ultrateam helpers resolve their parent conversation state without failing.
    const { stopUltrateam } = await import('@/backend/services/ultrateam');
    const { loadConversationState } = await import('@/backend/execution/flow/loadConversationState');
    const commissioned = await meetingEngine.commissionTeam(created.id, {
      goal: 'Produce rollout runbook',
      title: 'Runbook Ultrateam',
      members: [
        { name: 'planner', role: 'lead' },
        { name: 'builder', role: 'builder' },
        { name: 'reviewer', role: 'reviewer' },
      ],
    });
    try {
      const backingChat = await loadConversationState(`meeting-${created.id}`);
      expect(backingChat?.conversationId).toBe(`meeting-${created.id}`);
      expect(backingChat?.flowSnapshot).toBeDefined();
    } finally {
      await stopUltrateam(commissioned.teamId).catch(() => undefined);
    }
  });
});
