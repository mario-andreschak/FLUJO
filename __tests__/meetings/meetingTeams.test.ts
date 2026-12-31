/** @jest-environment node */
/**
 * Teams and answers of a meeting survive what a meeting goes through: a team the meeting voted for starts once and
 * shows when it cannot, its answer arrives once in the meeting and in the chat it came from, Stop and Continue reach
 * it, and each answer of a second opinion shows as soon as it is there. A new engine stands for a restarted FLUJO.
 */
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { FlowRunInput, FlowRunResult } from '@/backend/execution/flow/runFlow';
import type { SharedState } from '@/backend/execution/flow/types';
import type { FlujoChatMessage } from '@/shared/types/chat';
import type { MeetingEvent, MeetingPolicy, MeetingToolAction } from '@/shared/types/meeting';
import type { StorageKey } from '@/shared/types/storage';

const runFlow = jest.fn<Promise<FlowRunResult>, [FlowRunInput]>();
const teamTurn = jest.fn();

jest.mock('flujo-factory/team', () => jest.requireActual('../ultrateam/fakeFactoryTeam'), { virtual: true });
jest.mock('@/backend/execution/flow/runFlow', () => ({ runFlow: (input: FlowRunInput) => runFlow(input) }));
jest.mock('@/backend/execution/flow/helperAgents/startHelper', () => ({
  startHelper: (turn: { signal?: AbortSignal }) => new Promise((resolve) => {
    teamTurn(turn);
    turn.signal?.addEventListener('abort', () => resolve({ status: 'cancelled' }));
  }),
}));

import { board } from '../ultrateam/fakeFactoryTeam';
import { waitUntil } from '../helpers/waitFor';
import { FlowExecutor } from '@/backend/execution/flow/FlowExecutor';
import { loadConversationState } from '@/backend/execution/flow/loadConversationState';
import { persistConversationState } from '@/backend/execution/flow/persistConversationState';
import { meetingEngine } from '@/backend/execution/meeting';
import { MeetingEngine } from '@/backend/execution/meeting/MeetingEngine';
import { flowService } from '@/backend/services/flow';
import { readMeetingEvents } from '@/backend/services/meetings/eventLog';
import { meetingEventBus } from '@/backend/services/meetings/MeetingEventBus';
import { deleteMeeting, getMeeting, listMeetings, saveMeeting } from '@/backend/services/meetings/store';
import { modelService } from '@/backend/services/model';
import { placeInFolder, setFolderOfChat } from '@/backend/services/projects/chatFolder';
import { addProject, folderOfWork } from '@/backend/services/projects/projectStore';
import { sweepUltrateams } from '@/backend/services/ultrateam/teamRunner';
import { listMeetingUltrateams, loadUltrateam, mutateUltrateam } from '@/backend/services/ultrateam/teamStore';
import { resumeUltrateam, startUltrateam, startUltrateamTeam, stopUltrateam } from '@/backend/services/ultrateam';
import { executeUltrateamTool } from '@/backend/services/ultrateam/teamTools';
import { messageUltrateamLead, setUltrateamMember } from '@/backend/services/ultrateam/teamMembers';
import { saveUltrateamSettings } from '@/backend/services/ultrateam/teamSettings';
import { currentStarter, runForAutomationStarter } from '@/backend/services/accounts/context';
import { mutateAccounts, resetAccountsStoreCache } from '@/backend/services/accounts/store';
import { runForLinkedMachine } from '@/backend/services/fleet/fleetCaller';
import { saveCollectionItem } from '@/utils/storage/backend';
import { runWithWorkspace } from '@/utils/workspace';
import { accountsFixture, ids } from '../accounts/fixtures';

const CHAT = 'chat-origin';
const TEAM = {
  goal: 'Write the runbook',
  members: [{ name: 'planner', role: 'lead' as const }, { name: 'builder', role: 'builder' as const }, { name: 'reviewer', role: 'reviewer' as const }],
};

let dataDir: string;
let meetingIds: string[];
let turnOf: (input: FlowRunInput) => Promise<{ text?: string; actions?: MeetingToolAction[] }>;

const restarted = () => new MeetingEngine({ isolateProcessRuntime: true });

async function eventsOf<T extends MeetingEvent['type']>(meetingId: string, type: T): Promise<Array<Extract<MeetingEvent, { type: T }>>> {
  return (await readMeetingEvents(meetingId)).filter((event): event is Extract<MeetingEvent, { type: T }> => event.type === type);
}

const chatMessages = async () => (await loadConversationState(CHAT))!.messages.filter((message) => message.agentMessage && message.agentMessage.kind !== 'asked');

async function saveChat(messages: FlujoChatMessage[]): Promise<void> {
  const state: SharedState = {
    trackingInfo: { executionId: 'e', startTime: 1, nodeExecutionTracker: [] }, createdAt: 1, updatedAt: 1,
    conversationId: CHAT, title: 'Transport', flowId: 'flow-one', status: 'completed', messages,
  };
  FlowExecutor.conversationStates.delete(CHAT);
  await persistConversationState(`conversations/${CHAT}` as StorageKey, state);
}

async function meeting(maxRounds = 1, policy: Partial<MeetingPolicy> = {}) {
  const created = await meetingEngine.create({
    title: 'Rollout', openingPrompt: 'How?', policy: { maxRounds, ...policy },
    participants: [{ id: 'one', name: 'One', flowId: 'flow-one' }, { id: 'two', name: 'Two', flowId: 'flow-two' }],
  });
  meetingIds.push(created.id);
  return created;
}

async function consult(ultrateam?: typeof TEAM) {
  const created = await meetingEngine.createConsult({
    conversationId: CHAT, ask: 'What did we miss?', autoStart: false, ultrateam,
    participants: [{ id: 'one', name: 'One', flowId: 'flow-one' }, { id: 'two', name: 'Two', flowId: 'flow-two' }],
  });
  meetingIds.push(created.id);
  return created;
}

/** One proposes a team in the first round and Two votes for it in the second. */
async function meetingThatWantsATeam(ultracode?: 'off' | 'on') {
  turnOf = async (input) => {
    const { participantId, meetingId } = input.meetingParticipant!;
    const firstRound = input.meetingTurn!.roundId.endsWith('-round-1');
    if (participantId === 'one' && firstRound) return { text: 'A team should do it.', actions: [{ type: 'propose-motion', kind: 'commission-team', proposal: TEAM.goal }] };
    if (participantId === 'two' && !firstRound) return { text: 'Yes.', actions: [{ type: 'cast-vote', motionId: `${meetingId}-motion-1`, choice: 'yes' }] };
    return { text: 'Going on.' };
  };
  const { id } = await meeting(3, ultracode ? { ultracode } : {});
  return id;
}

/** The planner has work as soon as the team's members run. */
function workForThePlanner(): void {
  board.waits.set('planner', [{ reason: 'work', actions: [{ action: 'claim', taskId: 'goal' }] }]);
}

function acceptWork(): void {
  for (const listener of board.listeners) {
    listener({ events: [{ topic: 'review', type: 'candidate_accepted', taskId: 'goal', agentId: 'planner', details: {}, at: '' }] });
  }
}

beforeEach(async () => {
  dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'flujo-meeting-teams-'));
  process.env.FLUJO_DATA_DIR = dataDir;
  board.reset();
  teamTurn.mockReset();
  runFlow.mockReset();
  meetingIds = [];
  turnOf = async (input) => ({ text: `${input.meetingParticipant!.participantName} says yes.` });
  for (const id of ['flow-one', 'flow-two']) {
    await flowService.saveFlow({
      id, name: id, edges: [],
      nodes: [{ id: `${id}-start`, type: 'start', position: { x: 0, y: 0 }, data: { type: 'start', label: 'Start', properties: {} } }],
    });
  }
  await modelService.addModel({ id: 'model-1', name: 'fast', displayName: 'Fast', provider: 'openai', adapter: 'openai', baseUrl: 'http://127.0.0.1:1/v1', ApiKey: 'k' });
  await saveChat([{ id: 'u-1', role: 'user', content: 'SSE or polling?', timestamp: 1 }]);
  let count = 0;
  runFlow.mockImplementation(async (input) => {
    const turn = await turnOf(input);
    const answer: FlujoChatMessage = { id: `a-${count += 1}`, role: 'assistant', content: turn.text ?? '', timestamp: 2 };
    const messages = [...(input.messages ?? []), answer] as FlujoChatMessage[];
    const sharedState = { messages, meetingTurn: { ...input.meetingTurn, actions: turn.actions ?? [] } } as unknown as SharedState;
    return { status: 'completed', conversationId: input.conversationId!, runId: 'run', outputText: turn.text ?? '', messages, sharedState } as FlowRunResult;
  });
});

afterEach(async () => {
  for (const id of meetingIds) for (const team of await listMeetingUltrateams(id)) await stopUltrateam(team.teamId);
  delete process.env.FLUJO_DATA_DIR;
  await fs.rm(dataDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }).catch(() => undefined);
});

describe('a team the meeting voted for', () => {
  it('starts once, is listed in the meeting, and a restart before that was saved finds the same team', async () => {
    const done = await meetingEngine.runToCompletion(await meetingThatWantsATeam('on'));
    expect(done).toMatchObject({ status: 'completed', roundNumber: 3 });
    const [team] = await listMeetingUltrateams(done.id);
    expect(done.motions[0]).toMatchObject({ kind: 'commission-team', status: 'accepted', teamId: team.teamId });
    expect(done.teamIds).toEqual([team.teamId]);

    const { teamId: _teamId, ...unsaved } = done.motions[0];
    await saveMeeting({ ...done, motions: [unsaved], teamIds: undefined });
    const recovered = await restarted().reconcileInterrupted(done.id);
    expect(recovered).toMatchObject({ teamIds: [team.teamId], motions: [{ teamId: team.teamId }] });
    expect(board.created).toHaveLength(1);
    expect(await eventsOf(done.id, 'breakout:started')).toHaveLength(1);
  });

  it('works in the folder of the meeting, or in the one that was asked for', async () => {
    const [ofMeeting, asked] = ['website', 'docs'].map((name) => path.join(dataDir, name));
    for (const folder of [ofMeeting, asked]) {
      await fs.mkdir(folder);
      await addProject(folder);
    }
    const { id } = await meeting(1, { ultracode: 'on' });
    const { conversationId } = await startUltrateamTeam({ ...TEAM, meetingId: id });
    expect(await folderOfWork(conversationId)).toBeUndefined();
    await setFolderOfChat(id, await placeInFolder(ofMeeting));
    await startUltrateamTeam({ ...TEAM, meetingId: id });
    expect(await folderOfWork(conversationId)).toBe(ofMeeting);
    await startUltrateamTeam({ ...TEAM, meetingId: id, folder: asked });
    expect(await folderOfWork(conversationId)).toBe(asked);
  });

  it('works for a question of a chat in the folder of that chat', async () => {
    const folder = path.join(dataDir, 'website');
    await fs.mkdir(folder);
    await addProject(folder);
    await setFolderOfChat(CHAT, await placeInFolder(folder));
    const { id } = await consult();
    await meetingEngine.commissionTeam(id, TEAM);
    const [team] = await listMeetingUltrateams(id);
    expect(await folderOfWork(team.conversationId)).toBe(folder);
  });

  it('starts after a restart when FLUJO ended before it could', async () => {
    const { id } = await meeting(1, { ultracode: 'on' });
    const done = await meetingEngine.runToCompletion(id);
    await saveMeeting({
      ...done,
      motions: [{ id: 'motion-1', kind: 'commission-team', proposal: TEAM.goal, proposedByParticipantId: 'one', roundId: 'round-1', status: 'accepted', votes: [], createdAt: 1 }],
    });
    await restarted().reconcileInterrupted(id);
    await restarted().reconcileInterrupted(id);
    expect(board.created).toHaveLength(1);
    expect((await getMeeting(id))!.motions[0].teamId).toBe((await listMeetingUltrateams(id))[0].teamId);
  });

  it('shows in the meeting why it did not start, and the meeting goes on', async () => {
    await modelService.deleteModel('model-1');
    const done = await meetingEngine.runToCompletion(await meetingThatWantsATeam('on'));
    expect(done.status).toBe('completed');
    expect(done.motions[0].teamError).toMatch(/no AI that can use tools/);
    const notes = await eventsOf(done.id, 'breakout:completed');
    expect(notes).toHaveLength(1);
    expect(notes[0]).toMatchObject({ childKind: 'ultrateam', summary: expect.stringMatching(/did not start: .*no AI that can use tools/) });
    expect(notes[0].teamId).toBeUndefined();
  });

  it.each([undefined, 'off' as const])('does not start when the person did not switch that on for the meeting (%s), and says so', async (ultracode) => {
    const done = await meetingEngine.runToCompletion(await meetingThatWantsATeam(ultracode));
    expect(done).toMatchObject({ status: 'completed', motions: [{ status: 'accepted', teamError: expect.stringContaining('did not switch that on') }] });
    expect(board.created).toEqual([]);
    expect(await listMeetingUltrateams(done.id)).toEqual([]);
    expect(await eventsOf(done.id, 'breakout:completed')).toHaveLength(1);
  });
});

describe('a team that is starting while its meeting is stopped', () => {
  async function isPaused(meetingId: string): Promise<string> {
    const [team, ...others] = await listMeetingUltrateams(meetingId);
    expect(others).toEqual([]);
    expect(team).toMatchObject({ status: 'paused', pausedBy: 'chat-stopped' });
    expect(teamTurn.mock.calls.filter(([turn]) => !turn.signal.aborted)).toEqual([]);
    expect(board.paused).toBe(true);
    return team.teamId;
  }

  it.each(['factory_assign', 'factory_workflow'])('is paused when the person asked for it (stopped during %s), and goes on with Continue', async (step) => {
    workForThePlanner();
    const { id } = await consult();
    board.during.set(step, () => { board.during.clear(); return meetingEngine.cancel(id); });
    await meetingEngine.commissionTeam(id, TEAM);
    const teamId = await isPaused(id);
    await meetingEngine.resume(id);
    await meetingEngine.runToCompletion(id);
    expect((await loadUltrateam(teamId))!.status).toBe('working');
  });

  it('is paused when the meeting voted for it', async () => {
    workForThePlanner();
    const id = await meetingThatWantsATeam('on');
    board.during.set('factory_assign', () => { board.during.clear(); return meetingEngine.cancel(id); });
    await meetingEngine.start(id);
    await waitUntil(() => !meetingEngine.isRunning(id));
    const teamId = await isPaused(id);
    expect((await getMeeting(id))!.motions[0].teamId).toBe(teamId);
  });

  it('is paused when a participant starts it in its turn', async () => {
    workForThePlanner();
    const { id, participants: [{ conversationId }] } = await meeting(1);
    turnOf = async (input) => {
      if (input.meetingParticipant!.participantId !== 'one') return {};
      FlowExecutor.conversationStates.set(conversationId, { conversationId, status: 'running', messages: [], meetingParticipant: input.meetingParticipant } as unknown as SharedState);
      board.during.set('factory_assign', () => { board.during.clear(); return meetingEngine.cancel(id); });
      await executeUltrateamTool('team_start', TEAM, conversationId);
      FlowExecutor.conversationStates.delete(conversationId);
      return {};
    };
    await meetingEngine.start(id);
    await waitUntil(() => !meetingEngine.isRunning(id));
    await isPaused(id);
  });

  it('leaves no outside member at work', async () => {
    const { id } = await consult();
    board.during.set('factory_workflow', () => { board.during.clear(); return meetingEngine.cancel(id); });
    const outside = { program: 'codex' as const, folder: path.join(dataDir, 'outside') };
    await startUltrateam(`meeting-${id}`, { goal: TEAM.goal, members: [TEAM.members[0], { ...TEAM.members[1], outside }, TEAM.members[2]] }, { sink: { kind: 'meeting', meetingId: id } });
    await isPaused(id);
    const workerCalls = board.supervisorCalls.map(([name]) => name).filter((name) => /_worker$/.test(name));
    expect(workerCalls).toContain('factory_start_worker');
    expect(workerCalls.at(-1)).toBe('factory_stop_worker');
  });

  it('works when the person starts it on purpose for a meeting that was stopped before', async () => {
    const { id } = await consult();
    await meetingEngine.cancel(id);
    await meetingEngine.commissionTeam(id, TEAM);
    expect((await listMeetingUltrateams(id))[0].status).toBe('working');
  });
});

it('a team that started while its meeting could not be read is reported as started, and the meeting lists it once it can', async () => {
  const { id } = await consult();
  const saved = (await getMeeting(id))!;
  board.during.set('factory_assign', async () => { board.during.clear(); await saveCollectionItem('meetings', id, { id }); });
  const { teamId } = await meetingEngine.commissionTeam(id, TEAM);
  expect((await loadUltrateam(teamId))!.status).toBe('working');
  await saveMeeting(saved);
  acceptWork();
  await waitUntil(async () => (await getMeeting(id))!.teamIds?.includes(teamId) ?? false);
  await waitUntil(async () => (await chatMessages()).length === 1);
});

it('a team a participant starts in its turn is listed at once, and its questions reach that participant only', async () => {
  const { id, participants } = await meeting(2);
  const { conversationId } = participants[0];
  const heard: Record<string, string> = {};
  turnOf = async (input) => {
    const { participantId } = input.meetingParticipant!;
    const secondRound = input.meetingTurn!.roundId.endsWith('-round-2');
    if (secondRound) heard[participantId] = JSON.stringify(input.messages);
    if (participantId === 'one' && !secondRound) {
      FlowExecutor.conversationStates.set(conversationId, { conversationId, status: 'running', messages: [], meetingParticipant: input.meetingParticipant } as unknown as SharedState);
      const started = await executeUltrateamTool('team_start', TEAM, conversationId);
      FlowExecutor.conversationStates.delete(conversationId);
      expect(started).toMatchObject({ success: true });
      expect(await eventsOf(id, 'breakout:started')).toHaveLength(1);
      for (const listener of board.listeners) {
        listener({ events: [{ topic: 'message', type: 'message_sent', messageId: 'm1', from: 'builder', to: 'root', audience: 'direct', text: 'Which region?', kind: 'question', at: '' }] });
      }
      await waitUntil(async () => (await eventsOf(id, 'private-message')).length === 1);
    }
    return { text: 'Going on.' };
  };
  await meetingEngine.runToCompletion(id);
  const [team] = await listMeetingUltrateams(id);
  expect((await getMeeting(id))!.teamIds).toEqual([team.teamId]);
  expect((await eventsOf(id, 'private-message'))[0]).toMatchObject({ fromTeamId: team.teamId, audience: ['one'] });
  expect(heard.one).toMatch(/Message from your Ultrateam.*Which region\?.*team_message/);
  expect(heard.two).not.toContain('Which region?');
});

describe('a team at work for a second opinion', () => {
  it('brings its answer once into the meeting and once into the chat, also when a restart repeats the delivery', async () => {
    const { id } = await consult(TEAM);
    const [team] = await listMeetingUltrateams(id);
    acceptWork();
    await waitUntil(async () => (await chatMessages()).length === 1);
    await waitUntil(async () => !(await loadUltrateam(team.teamId))!.outbox?.length);
    const [answer] = await chatMessages();
    expect(answer).toMatchObject({ content: expect.stringContaining('# Guide'), agentMessage: { kind: 'completion', senderConversationId: team.members[0].childConversationId } });

    await mutateUltrateam(team.teamId, (record) => ({
      ...record,
      outbox: [{ id: `ultrateam-result-${team.teamId}`, kind: 'completion', senderConversationId: team.members[0].childConversationId, senderName: 'planner', content: '# Guide' }],
    }));
    const { mirroredSeq: _mirroredSeq, ...unsaved } = (await getMeeting(id))!;
    await saveMeeting(unsaved);
    await sweepUltrateams();
    await restarted().reconcileInterrupted(id);
    expect((await loadUltrateam(team.teamId))!.outbox ?? []).toEqual([]);
    expect(await eventsOf(id, 'breakout:completed')).toHaveLength(1);
    expect(await chatMessages()).toHaveLength(1);
  });

  it('leaves no meeting behind when it cannot start', async () => {
    await modelService.deleteModel('model-1');
    await expect(consult(TEAM)).rejects.toThrow(/no AI that can use tools/);
    expect(await listMeetings()).toEqual([]);
  });

  it('is paused by Stop, goes on with Continue, and ends when its meeting is gone', async () => {
    const { id } = await consult(TEAM);
    const [{ teamId }] = await listMeetingUltrateams(id);
    await meetingEngine.cancel(id);
    expect(await loadUltrateam(teamId)).toMatchObject({ status: 'paused', pausedBy: 'chat-stopped' });
    await sweepUltrateams();
    expect((await loadUltrateam(teamId))!.status).toBe('paused');
    await meetingEngine.resume(id);
    await meetingEngine.runToCompletion(id);
    expect((await loadUltrateam(teamId))!.status).toBe('working');
    await deleteMeeting(id);
    await sweepUltrateams();
    expect((await loadUltrateam(teamId))!.status).toBe('stopped');
  });
});

describe('where several people work', () => {
  const as = runForAutomationStarter;
  const boardMessage = (text: string) => {
    for (const listener of board.listeners) {
      listener({ events: [{ topic: 'message', type: 'message_sent', messageId: 'm1', from: 'builder', to: 'root', audience: 'direct', text, kind: 'question', at: '' }] });
    }
  };
  const linked = 'm_abcdefghijklmnopqrstuvwxyz';

  it.each([
    ['of the same person', 'ben', undefined, true],
    ['of somebody else', 'cleo', undefined, false],
    ['a linked machine started', 'ben', linked, false],
  ])('a team %s speaks in a meeting that is under way: %s %s %s', async (_whose, person, machine, isHeardAtOnce) => {
    const heard: string[] = [];
    let letAnswer = () => {};
    const isWritten = new Promise<void>((resolve) => { letAnswer = resolve; });
    turnOf = async (input) => {
      heard.push(JSON.stringify(input.messages));
      if (input.meetingTurn!.roundId.endsWith('-round-1')) await isWritten;
      return { text: 'Going on.' };
    };
    const { id } = await as('ben', () => meeting(2));
    const team = await as(person, () => runForLinkedMachine(machine, () => startUltrateam(`meeting-${id}`, TEAM, { sink: { kind: 'meeting', meetingId: id } })));
    await as('ben', () => meetingEngine.start(id));
    await waitUntil(() => heard.length === 2);
    boardMessage('Which region?');
    await waitUntil(async () => (isHeardAtOnce ? await eventsOf(id, 'moderator:intervention') : (await loadUltrateam(team.teamId))!.outbox ?? []).length === 1);
    letAnswer();
    await meetingEngine.runToCompletion(id);
    await waitUntil(() => !meetingEngine.isRunning(id));
    expect(heard.slice(2).map((words) => words.includes('Which region?'))).toEqual([isHeardAtOnce, isHeardAtOnce]);
    await sweepUltrateams();
    expect(await eventsOf(id, 'moderator:intervention')).toMatchObject([{ content: expect.stringContaining('Which region?'), fromTeam: expect.anything() }]);
    expect((await loadUltrateam(team.teamId))!.outbox ?? []).toEqual([]);
  });

  it('a team works for whoever had the last say in it', async () => {
    const people: Array<string | undefined> = [];
    teamTurn.mockImplementation(() => people.push(currentStarter()));
    const { id } = await as('ben', () => meeting());
    workForThePlanner();
    const { teamId } = await as('ben', () => startUltrateam(`meeting-${id}`, TEAM, { sink: { kind: 'meeting', meetingId: id } }));
    await waitUntil(() => people.length === 1);
    await as('ben', () => messageUltrateamLead(teamId, 'Please hurry.'));
    expect(teamTurn.mock.calls[0][0].signal.aborted).toBe(false);

    await expect(as('cleo', () => messageUltrateamLead(teamId, ' '))).rejects.toMatchObject({ code: 'team-says-something' });
    await expect(as('cleo', () => setUltrateamMember(teamId, { name: 'nobody', effort: 'high' }))).rejects.toMatchObject({ code: 'team-member-gone' });
    expect((await loadUltrateam(teamId))!.startedBy).toBe('ben');
    expect(teamTurn.mock.calls[0][0].signal.aborted).toBe(false);

    workForThePlanner();
    await as('cleo', () => messageUltrateamLead(teamId, 'Look into the cellar.'));
    await waitUntil(() => people.length === 2);
    expect(people).toEqual(['ben', 'cleo']);
    expect(teamTurn.mock.calls.map(([{ signal }]) => signal.aborted)).toEqual([true, false]);
    expect((await loadUltrateam(teamId))!).toMatchObject({ startedBy: 'cleo', status: 'working' });

    await as('ben', () => resumeUltrateam(teamId));
    expect((await loadUltrateam(teamId))!.startedBy).toBe('cleo');
    await runForLinkedMachine(linked, () => as('cleo', () => messageUltrateamLead(teamId, 'And the roof.')));
    expect((await loadUltrateam(teamId))!).toMatchObject({ startedBy: 'cleo', startedByMachine: linked });
  });

  describe('and only some may use the computer', () => {
    const withProgram = { goal: TEAM.goal, members: [TEAM.members[0], { ...TEAM.members[1], outside: { program: 'codex' } }, TEAM.members[2]] };
    const programCalls = () => board.supervisorCalls.map(([name]) => name).filter((name) => /_worker$/.test(name));
    const inTeam = <T,>(person: string, work: () => Promise<T>) => runWithWorkspace('sales-ws', () => as(person, work));
    beforeEach(async () => {
      resetAccountsStoreCache();
      await mutateAccounts(() => accountsFixture());
      await runWithWorkspace('sales-ws', () => saveUltrateamSettings({ outsideAllowed: true, outsideFolder: path.join(dataDir, 'outside') }));
    });
    afterEach(() => resetAccountsStoreCache());

    it('starts no team with a program that has full access for somebody who may not', async () => {
      expect(await inTeam(ids.anna, () => executeUltrateamTool('team_start', withProgram, CHAT)))
        .toMatchObject({ success: false, error: expect.stringContaining('only people who may use that computer have them in a team') });
      expect(programCalls()).toEqual([]);
    });

    it('ends such a program once the team works for somebody who may not', async () => {
      const started = await inTeam(ids.ben, () => executeUltrateamTool('team_start', withProgram, CHAT));
      expect(started).toMatchObject({ success: true });
      const { teamId } = (started as { data: { teamId: string } }).data;
      expect(programCalls()).toEqual(['factory_start_worker']);
      await inTeam(ids.anna, () => messageUltrateamLead(teamId, 'Look into the cellar.'));
      expect(programCalls()).toEqual(['factory_start_worker', 'factory_stop_worker']);
      await runWithWorkspace('sales-ws', async () => {
        expect((await loadUltrateam(teamId))!.members[1].lastError).toContain('only people who may use that computer');
        await stopUltrateam(teamId);
      });
    });
  });
});

describe('a team whose meeting is stopped right after it was continued', () => {
  async function continuedMeeting(): Promise<{ id: string; teamId: string }> {
    const { id } = await consult(TEAM);
    const [{ teamId }] = await listMeetingUltrateams(id);
    await meetingEngine.cancel(id);
    return { id, teamId };
  }

  it('goes on in the next sweep when Continue could not resume it yet', async () => {
    const { id, teamId } = await continuedMeeting();
    await meetingEngine.resume(id);
    await meetingEngine.runToCompletion(id);
    await mutateUltrateam(teamId, (team) => ({
      ...team,
      status: 'paused',
      pausedBy: 'chat-stopped',
    }));

    await sweepUltrateams();

    expect((await loadUltrateam(teamId))!.status).toBe('working');
    expect(board.paused).toBe(false);
  });

  it('stays paused when Stop comes before the team was resumed', async () => {
    const { id, teamId } = await continuedMeeting();
    const start = meetingEngine.start.bind(meetingEngine);
    const spy = jest.spyOn(meetingEngine, 'start').mockImplementationOnce(async (meetingId) => {
      const started = await start(meetingId);
      await meetingEngine.cancel(meetingId);
      return started;
    });
    await meetingEngine.resume(id);
    spy.mockRestore();
    expect((await getMeeting(id))!.status).toBe('cancelled');
    expect(await loadUltrateam(teamId)).toMatchObject({ status: 'paused', pausedBy: 'chat-stopped' });
  });

  it('is paused again, with its board, when Stop comes while its members start', async () => {
    const { id, teamId } = await continuedMeeting();
    let endTurn!: () => void;
    const slow = new Promise<void>((resolve) => { endTurn = resolve; });
    turnOf = async () => { await slow; return { text: 'Too late.' }; };
    board.during.set('factory_resume', () => { board.during.clear(); return meetingEngine.cancel(id); });
    await meetingEngine.resume(id);
    endTurn();
    expect((await getMeeting(id))!.status).toBe('cancelled');
    expect(await loadUltrateam(teamId)).toMatchObject({ status: 'paused', pausedBy: 'chat-stopped' });
    expect(board.paused).toBe(true);
  });

  it('goes on when the person resumes it on its card, although the meeting stays stopped', async () => {
    const { id, teamId } = await continuedMeeting();
    await resumeUltrateam(teamId);
    await sweepUltrateams();
    expect((await getMeeting(id))!.status).toBe('cancelled');
    expect((await loadUltrateam(teamId))!.status).toBe('working');
    expect(board.paused).toBe(false);
  });
});

it('a team that Stop could not pause is paused by the next sweep, and one started after Stop goes on', async () => {
  const { id } = await consult(TEAM);
  const [{ teamId }] = await listMeetingUltrateams(id);
  await meetingEngine.cancel(id);
  // As a crash between stopping the meeting and pausing its teams leaves it.
  await mutateUltrateam(teamId, (team) => ({ ...team, status: 'working', pausedBy: undefined }));
  const { teamId: onPurpose } = await meetingEngine.commissionTeam(id, TEAM);
  await sweepUltrateams();
  expect(await loadUltrateam(teamId)).toMatchObject({ status: 'paused', pausedBy: 'chat-stopped' });
  expect((await loadUltrateam(onPurpose))!.status).toBe('working');
});

describe('the answers of a second opinion', () => {
  it('show in the chat as soon as each is there, however slow the others are', async () => {
    let finish!: () => void;
    const slow = new Promise<void>((resolve) => { finish = resolve; });
    turnOf = async (input) => {
      if (input.meetingParticipant!.participantId === 'two') await slow;
      return { text: `${input.meetingParticipant!.participantName} is done.` };
    };
    const { id } = await consult();
    await meetingEngine.start(id);
    await waitUntil(async () => (await chatMessages()).length === 1);
    expect((await getMeeting(id))!.status).toBe('running');
    finish();
    await meetingEngine.runToCompletion(id);
    expect((await chatMessages()).map((message) => message.agentMessage!.senderName)).toEqual(['One', 'Two']);
    expect(await eventsOf(id, 'participant:spoke')).toHaveLength(2);
  });

  it('reach the chat after a restart that came before they were saved there, once each', async () => {
    const { id } = await consult();
    const done = await meetingEngine.runToCompletion(id);
    await saveChat([{ id: 'u-1', role: 'user', content: 'SSE or polling?', timestamp: 1 }]);
    const { mirroredSeq: _mirroredSeq, ...unsaved } = done;
    await saveMeeting(unsaved);
    expect(await chatMessages()).toEqual([]);
    await restarted().reconcileInterrupted(id);
    await restarted().reconcileInterrupted(id);
    expect(await chatMessages()).toHaveLength(2);
  });
});

it('a meeting continued while its stopped round still ends asks again who did not answer, and stays running', async () => {
  let endTurn!: () => void;
  const slow = new Promise<void>((resolve) => { endTurn = resolve; });
  turnOf = async () => { await slow; return { text: 'Too late.' }; };
  const { id } = await meeting();
  await meetingEngine.start(id);
  await waitUntil(() => runFlow.mock.calls.length === 2);
  await meetingEngine.cancel(id);
  const continued = meetingEngine.resume(id);
  await waitUntil(async () => (await eventsOf(id, 'meeting:resumed')).length === 1);
  turnOf = async (input) => ({ text: `${input.meetingParticipant!.participantName} goes on.` });
  endTurn();
  await continued;
  expect(await meetingEngine.runToCompletion(id)).toMatchObject({ status: 'completed', roundNumber: 1 });
  expect((await eventsOf(id, 'participant:spoke')).map((event) => event.content)).toEqual(['One goes on.', 'Two goes on.']);
  expect(await eventsOf(id, 'meeting:cancelled')).toHaveLength(1);
});

it('a meeting continued while its finished run still cleans up runs its new rounds', async () => {
  const { id } = await meeting();
  // The run ends under the meeting's lock, so this Continue is the next to get it, before the run's clean-up does.
  let continued: Promise<unknown> | undefined;
  const unsubscribe = meetingEventBus.subscribe(id, (event) => {
    if (event.type === 'meeting:completed') continued ??= meetingEngine.resume(id);
  });
  await meetingEngine.start(id);
  await waitUntil(() => continued !== undefined);
  unsubscribe();
  await continued;
  await waitUntil(() => !meetingEngine.isRunning(id));
  expect(await getMeeting(id)).toMatchObject({ status: 'completed', roundNumber: 2 });
  expect(await eventsOf(id, 'meeting:resumed')).toHaveLength(1);
});

describe('a run whose clean-up fails because the disk cannot be read', () => {
  /** Every read of this meeting fails until the returned function is called. */
  function breakReadsOf(meetingId: string): () => void {
    const readFile = fs.readFile.bind(fs) as (...args: unknown[]) => Promise<unknown>;
    const spy = jest.spyOn(fs, 'readFile').mockImplementation((async (...args: unknown[]) => {
      if (String(args[0]).includes(meetingId)) throw Object.assign(new Error('EIO: i/o error'), { code: 'EIO' });
      return readFile(...args);
    }) as unknown as typeof fs.readFile);
    return () => spy.mockRestore();
  }

  it('lets a stopped meeting continue', async () => {
    let endTurn!: () => void;
    const slow = new Promise<void>((resolve) => { endTurn = resolve; });
    turnOf = async () => { await slow; return { text: 'Too late.' }; };
    const { id } = await meeting();
    await meetingEngine.start(id);
    await waitUntil(() => runFlow.mock.calls.length === 2);
    await meetingEngine.cancel(id);
    const repairDisk = breakReadsOf(id);
    try {
      endTurn();
      await waitUntil(() => !meetingEngine.isRunning(id));
    } finally {
      repairDisk();
    }
    turnOf = async (input) => ({ text: `${input.meetingParticipant!.participantName} goes on.` });
    await meetingEngine.resume(id);
    expect(await meetingEngine.runToCompletion(id)).toMatchObject({ status: 'completed', roundNumber: 1 });
    expect((await eventsOf(id, 'participant:spoke')).map((event) => event.content)).toEqual(['One goes on.', 'Two goes on.']);
  });

  it('lets a meeting continue that was stopped while it was starting, and reports why the start ended', async () => {
    const { id } = await meeting();
    let repairDisk = () => {};
    let starts = 0;
    const engine = new MeetingEngine({
      isolateProcessRuntime: true,
      failpoints: {
        afterAdmissionBeforeRunningPersist: async () => {
          if ((starts += 1) > 1) return;
          await engine.cancel(id);
          repairDisk = breakReadsOf(id);
          throw new Error('Stopped while starting.');
        },
      },
    });
    try {
      await expect(engine.start(id)).rejects.toThrow('Stopped while starting.');
      expect(engine.isRunning(id)).toBe(false);
    } finally {
      repairDisk();
    }
    await engine.resume(id);
    expect(await engine.runToCompletion(id)).toMatchObject({ status: 'completed' });
    expect(await eventsOf(id, 'participant:spoke')).toHaveLength(2);
  });

  it('never waits twice for the same ended run', async () => {
    const { id } = await meeting();
    let waits = 0;
    const ended = {
      cancelRequested: true,
      // Throws instead of answering again and again: a start that keeps waiting would freeze the test, too.
      get promise() {
        if ((waits += 1) > 1) throw new Error('Waited again for a run that had ended.');
        return Promise.reject(new Error('EIO: i/o error'));
      },
    };
    const runs = (globalThis as unknown as { __flujo_meeting_runtimes: Map<string, unknown> }).__flujo_meeting_runtimes;
    const before = new Set(runs.keys());
    const probe = meetingEngine.start(id);
    const key = [...runs.keys()].find((candidate) => !before.has(candidate))!;
    await probe;
    await meetingEngine.runToCompletion(id);
    await waitUntil(() => !meetingEngine.isRunning(id));
    runs.set(key, ended);
    await meetingEngine.resume(id);
    expect(await meetingEngine.runToCompletion(id)).toMatchObject({ status: 'completed' });
    expect(waits).toBe(1);
  });
});

it('a participant whose flow was gone in the first round gets the question once the flow is back', async () => {
  const flow = (await flowService.getFlow('flow-one'))!;
  const { id } = await meeting();
  await flowService.deleteFlow('flow-one');
  await meetingEngine.runToCompletion(id);
  expect((await eventsOf(id, 'participant:error')).map((event) => event.participantId)).toEqual(['one']);
  await flowService.saveFlow(flow);
  await meetingEngine.resume(id);
  await meetingEngine.runToCompletion(id);
  const turn = runFlow.mock.calls.map(([input]) => input).find((input) => input.meetingParticipant!.participantId === 'one')!;
  expect(JSON.stringify(turn.messages)).toContain('Opening brief:');
});

it.each([['addRounds', { addRounds: 2 }], ['maxRounds', { maxRounds: 2 }]])('continuing with %s runs that many more rounds', async (_name, options) => {
  const { id } = await meeting(4);
  expect((await meetingEngine.runToCompletion(id)).roundNumber).toBe(4);
  await meetingEngine.resume(id, undefined, options);
  expect((await meetingEngine.runToCompletion(id)).roundNumber).toBe(6);
});
