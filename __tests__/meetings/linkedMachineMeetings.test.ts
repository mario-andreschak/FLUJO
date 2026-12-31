/** @jest-environment node */
/**
 * Work a linked machine started here never reaches this machine's other machines or outside agents through a meeting:
 * not by adding such a seat, not through one that is there, and not after a restart, a resume or a team start.
 */
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { FlowRunInput, FlowRunResult } from '@/backend/execution/flow/runFlow';
import type { SharedState } from '@/backend/execution/flow/types';
import type { FlujoChatMessage } from '@/shared/types/chat';
import type { MeetingRecord } from '@/shared/types/meeting';

const B = 'm_abcdefghijklmnopqrstuvwxyz';
const C = 'm_zyxwvutsrqponmlkjihgfedcba';
const THIRD = 'm_thirdmachine0123456789abcd';

const runFlow = jest.fn<Promise<FlowRunResult>, [FlowRunInput]>();
const invokeA2APeer = jest.fn();
const startUltrateam = jest.fn();

jest.mock('flujo-factory/team', () => jest.requireActual('../ultrateam/fakeFactoryTeam'), { virtual: true });
jest.mock('@/backend/execution/flow/runFlow', () => ({ runFlow: (input: FlowRunInput) => runFlow(input) }));
jest.mock('@/backend/services/fleet/links', () => ({
  getLink: async (machineId: string) => ({ machineId, card: { name: 'Third' }, scopesHeld: ['read', 'models'], scopesGranted: [], pairedAt: '' }),
  linkName: (link: { card: { name: string } }) => link.card.name,
  listLinks: async () => [],
}));
jest.mock('@/backend/services/a2a', () => ({
  getA2APeer: async (id: string) => ({ id, name: 'Auditor' }),
  invokeA2APeer: (...args: unknown[]) => invokeA2APeer(...args),
}));
jest.mock('@/backend/services/ultrateam', () => ({
  ...jest.requireActual('@/backend/services/ultrateam'),
  startUltrateamTeam: (...args: unknown[]) => startUltrateam(...args),
}));

import { meetingEngine } from '@/backend/execution/meeting';
import { MeetingEngine } from '@/backend/execution/meeting/MeetingEngine';
import { linkedMachineCaller, runForLinkedMachine } from '@/backend/services/fleet/fleetCaller';
import { fleetModelFor } from '@/backend/services/fleet/use';
import { flowService } from '@/backend/services/flow';
import { getMeeting, saveMeeting, sanitizeMeetingForApi } from '@/backend/services/meetings/store';
import { modelService } from '@/backend/services/model';
import { resolveTeamModel } from '@/backend/services/ultrateam/teamChat';

const FLEET_MODEL = `fleet:${THIRD}:0123456789ab`;
const refusal = { name: 'MeetingActionError', status: 403, message: expect.stringContaining('only the person on this machine reaches its other machines') };
const flowSeats = [{ name: 'One', flowId: 'flow-one' }, { name: 'Two', flowId: 'flow-two' }];

let dataDir: string;
let ranFor: Array<string | undefined>;

const meetingWith = (participants: Parameters<typeof meetingEngine.create>[0]['participants']) =>
  meetingEngine.create({ title: 'Plan', openingPrompt: 'What next?', participants, policy: { maxRounds: 1 } });

beforeEach(async () => {
  dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'flujo-linked-meetings-'));
  process.env.FLUJO_DATA_DIR = dataDir;
  jest.clearAllMocks();
  ranFor = [];
  for (const id of ['flow-one', 'flow-two']) {
    await flowService.saveFlow({
      id, name: id, edges: [],
      nodes: [{ id: `${id}-start`, type: 'start', position: { x: 0, y: 0 }, data: { type: 'start', label: 'Start', properties: {} } }],
    });
  }
  await modelService.addModel({
    id: FLEET_MODEL, name: 'flow-Builder', displayName: 'Builder · Third', provider: 'fleet', adapter: 'fleet', ApiKey: 'relay-key',
    fleet: { machineId: THIRD, offered: 'Builder', callAs: 'flow-Builder', kind: 'agent' },
  });
  runFlow.mockImplementation(async (input) => {
    ranFor.push(linkedMachineCaller());
    const answer: FlujoChatMessage = { id: `a-${ranFor.length}`, role: 'assistant', content: 'Fine.', timestamp: Date.now() };
    const messages = [...(input.messages ?? []), answer] as FlujoChatMessage[];
    return { status: 'completed', conversationId: input.conversationId!, runId: 'run', outputText: 'Fine.', messages, sharedState: { messages } as unknown as SharedState } as FlowRunResult;
  });
});

afterEach(async () => {
  delete process.env.FLUJO_DATA_DIR;
  await fs.rm(dataDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }).catch(() => undefined);
});

describe('a linked machine', () => {
  it.each([
    ['a pick from a machine', { name: 'Far', fleet: { machineId: THIRD, target: 'flow-Builder', targetKind: 'agent' as const } }],
    ['a saved Fleet model by its id', { name: 'Far', modelId: FLEET_MODEL }],
    ['a saved Fleet model by its name', { name: 'Far', modelId: 'builder · third' }],
    ['an outside agent', { name: 'Far', a2a: { peerId: 'peer_1' } }],
  ])('cannot give a seat to %s', async (_title, seat) => {
    await expect(runForLinkedMachine(B, () => meetingWith([flowSeats[0], seat]))).rejects.toMatchObject(refusal);
    const own = await meetingWith(flowSeats);
    await expect(runForLinkedMachine(B, () => meetingEngine.addParticipant(own.id, seat))).rejects.toMatchObject(refusal);
    expect((await getMeeting(own.id))!.participants).toHaveLength(2);
  });

  it('is not given a Fleet model by the Fleet service either', async () => {
    await expect(runForLinkedMachine(B, () => fleetModelFor(THIRD, { kind: 'agent', id: 'flow-Builder' }))).rejects.toMatchObject({ problem: { code: 'SCOPE_DENIED' } });
  });

  it('gets no Fleet model for a team member, by name or as the only model here', async () => {
    expect((await resolveTeamModel(undefined))?.id).toBe(FLEET_MODEL);
    expect(await runForLinkedMachine(B, () => resolveTeamModel(undefined))).toBeNull();
    expect(await runForLinkedMachine(B, () => resolveTeamModel('Builder · Third'))).toBeNull();
  });

  it('cannot start or resume a meeting with seats on other machines', async () => {
    const mine = await meetingWith([flowSeats[0], { name: 'Far', modelId: FLEET_MODEL }]);
    await expect(runForLinkedMachine(B, () => meetingEngine.start(mine.id))).rejects.toMatchObject(refusal);
    await meetingEngine.runToCompletion(mine.id);
    ranFor.length = 0;
    await expect(runForLinkedMachine(B, () => meetingEngine.resume(mine.id))).rejects.toMatchObject(refusal);
    await expect(runForLinkedMachine(B, () => meetingEngine.promoteConsultToMeeting(mine.id))).rejects.toMatchObject(refusal);
    expect(ranFor).toEqual([]);
    expect((await getMeeting(mine.id))!.status).toBe('completed');
  });

  it('owns the meeting it started: it stays its work when the person continues it, and other linked machines cannot change it', async () => {
    const theirs = await runForLinkedMachine(B, () => meetingWith(flowSeats));
    expect(theirs.startedByMachine).toBe(B);
    expect(sanitizeMeetingForApi(theirs)).not.toHaveProperty('startedByMachine');
    await meetingEngine.runToCompletion(theirs.id);
    await meetingEngine.resume(theirs.id);
    await meetingEngine.runToCompletion(theirs.id);
    expect(ranFor).toEqual([B, B, B, B]);
    await expect(meetingEngine.addParticipant(theirs.id, { name: 'Far', modelId: FLEET_MODEL })).rejects.toMatchObject(refusal);
    await expect(runForLinkedMachine(C, () => meetingEngine.resume(theirs.id))).rejects.toMatchObject({ status: 403 });
  });

  it('may stop any meeting, also one with seats on other machines: that reaches nothing and only ends work', async () => {
    const mine = await meetingWith([flowSeats[0], { name: 'Far', modelId: FLEET_MODEL }]);
    expect((await runForLinkedMachine(B, () => meetingEngine.cancel(mine.id))).status).toBe('cancelled');
  });

  it('goes on with a meeting of the person after a restart when its call had set it going, whoever opens it', async () => {
    const mine = await meetingWith(flowSeats);
    const personaReservationIntent = { generation: 1, attemptId: 'gone', ownerId: 'gone', state: 'reserving' as const, createdAt: 1, updatedAt: 1, expiresAt: 2 };
    await saveMeeting({ ...mine, runsForMachine: B, personaReservationGeneration: 1, personaReservationIntent });
    const restarted = new MeetingEngine({ isolateProcessRuntime: true });
    await restarted.reconcileInterrupted(mine.id);
    await restarted.runToCompletion(mine.id);
    expect(ranFor).toEqual([B, B]);
  });

  it('runs a meeting the person started as its own work, also what a restart leaves over, until the person continues it', async () => {
    const mine = await meetingEngine.create({ title: 'Plan', openingPrompt: 'What next?', participants: flowSeats, policy: { maxRounds: 1, ultracode: 'on' } });
    await meetingEngine.runToCompletion(mine.id);
    ranFor.length = 0;
    await runForLinkedMachine(B, () => meetingEngine.resume(mine.id));
    await meetingEngine.runToCompletion(mine.id);
    expect(ranFor).toEqual([B, B]);

    const cutOff = (await getMeeting(mine.id))!;
    const accepted: MeetingRecord['motions'][number] = {
      id: 'motion-1', kind: 'commission-team', proposal: 'Write the plan', proposedByParticipantId: cutOff.participants[0].id,
      roundId: 'round-1', status: 'accepted', votes: [], createdAt: Date.now(),
    };
    await saveMeeting({ ...cutOff, motions: [accepted] });
    const teamsFor: Array<string | undefined> = [];
    startUltrateam.mockImplementation(async () => { teamsFor.push(linkedMachineCaller()); return { teamId: 'team-1', conversationId: 'c' }; });
    await new MeetingEngine({ isolateProcessRuntime: true }).reconcileInterrupted(mine.id);
    expect(teamsFor).toEqual([B]);

    ranFor.length = 0;
    await meetingEngine.resume(mine.id);
    await meetingEngine.runToCompletion(mine.id);
    expect(ranFor).toEqual([undefined, undefined]);
  });
});
