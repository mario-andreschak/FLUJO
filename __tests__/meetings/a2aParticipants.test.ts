/** @jest-environment node */
/**
 * An A2A agent that asked something back waits on one task. Only the next turn may answer that task: when that turn
 * does not succeed the task may be over there, so the meeting goes on in the same conversation without it. An agent
 * also chooses the ids of both itself: one FLUJO cannot save costs that agent its turn, never the others theirs.
 * What an agent may not have received, because its turn failed, comes again with its next turn. The API names each
 * agent as it is saved here now.
 */
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

type Call = { message: string; contextId?: string; taskId?: string };
/** The name each saved agent has here now. */
let peerNames: Record<string, string>;
const invokeA2APeer = jest.fn<Promise<unknown>, [string, Call, { signal: AbortSignal }]>();

jest.mock('flujo-factory/team', () => jest.requireActual('../ultrateam/fakeFactoryTeam'), { virtual: true });
jest.mock('@/backend/services/a2a', () => ({
  getA2APeer: async (id: string) => (peerNames[id] ? { id, name: peerNames[id] } : null),
  invokeA2APeer: (...args: [string, Call, { signal: AbortSignal }]) => invokeA2APeer(...args),
}));

import { waitUntil } from '../helpers/waitFor';
import { meetingEngine } from '@/backend/execution/meeting';
import { MeetingEngine } from '@/backend/execution/meeting/MeetingEngine';
import { meetingForApi } from '@/backend/execution/meeting/participantTargets';
import { readMeetingEvents } from '@/backend/services/meetings/eventLog';
import { getMeeting, saveMeeting } from '@/backend/services/meetings/store';

let dataDir: string;

const asked = () => invokeA2APeer.mock.calls.map(([, { contextId, taskId }]) => ({ contextId, taskId }));
const untilStopped = (_id: string, _call: Call, { signal }: { signal: AbortSignal }) => new Promise((_resolve, reject) => {
  signal.addEventListener('abort', () => reject(new Error('stopped')));
});

/** A meeting whose agent asked for input in its only round. */
async function agentThatAsksBack(): Promise<string> {
  invokeA2APeer.mockResolvedValueOnce({ answer: 'Which region?', contextId: 'ctx-1', taskId: 'task-1', state: 'input-required' });
  const { id } = await meetingEngine.create({
    title: 'Audit', openingPrompt: 'Is this safe?', policy: { maxRounds: 1 },
    participants: [{ name: 'Auditor', a2a: { peerId: 'peer_1' } }, { name: 'Second', a2a: { peerId: 'peer_2' } }],
  });
  await meetingEngine.runToCompletion(id);
  expect((await getMeeting(id))!.participants[0].a2a).toMatchObject({ remoteContextId: 'ctx-1', remoteTaskId: 'task-1' });
  invokeA2APeer.mockClear();
  return id;
}

beforeEach(async () => {
  dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'flujo-a2a-participants-'));
  process.env.FLUJO_DATA_DIR = dataDir;
  peerNames = { peer_1: 'Safety agent', peer_2: 'Second agent' };
  invokeA2APeer.mockReset().mockResolvedValue({ answer: 'Fine.', contextId: 'ctx-1', state: 'completed' });
});

afterEach(async () => {
  delete process.env.FLUJO_DATA_DIR;
  await fs.rm(dataDir, { recursive: true, force: true }).catch(() => undefined);
});

async function continued(id: string) {
  await meetingEngine.resume(id);
  return meetingEngine.runToCompletion(id);
}

it('answers the task that waits, and forgets it once that turn succeeded', async () => {
  const id = await agentThatAsksBack();
  await continued(id);
  await continued(id);
  expect(asked().filter((_call, index) => index % 2 === 0)).toEqual([
    { contextId: 'ctx-1', taskId: 'task-1' }, { contextId: 'ctx-1', taskId: undefined },
  ]);
});

it('goes on in the same conversation without the task after a turn that failed', async () => {
  const id = await agentThatAsksBack();
  invokeA2APeer.mockRejectedValueOnce(new Error('Task task-1 is unknown.'));
  await continued(id);
  expect((await getMeeting(id))!.participants[0]).toMatchObject({ status: 'error', error: expect.stringContaining('task-1 is unknown') });
  invokeA2APeer.mockClear();
  await continued(id);
  expect(asked()[0]).toEqual({ contextId: 'ctx-1', taskId: undefined });
});

it('goes on without the task after Stop ended the turn, which cancels it at the agent', async () => {
  const id = await agentThatAsksBack();
  invokeA2APeer.mockImplementationOnce(untilStopped);
  await meetingEngine.resume(id);
  await waitUntil(() => invokeA2APeer.mock.calls.length === 2);
  expect(asked()[0].taskId).toBe('task-1');
  await meetingEngine.cancel(id);
  await waitUntil(() => !meetingEngine.isRunning(id));
  invokeA2APeer.mockClear();
  await continued(id);
  expect(asked()[0]).toEqual({ contextId: 'ctx-1', taskId: undefined });
});

it('goes on without the task after a restart in the middle of the turn', async () => {
  const id = await agentThatAsksBack();
  invokeA2APeer.mockImplementationOnce(untilStopped);
  await meetingEngine.resume(id);
  await waitUntil(() => invokeA2APeer.mock.calls.length === 2);
  await new MeetingEngine({ isolateProcessRuntime: true }).reconcileInterrupted(id);
  expect((await getMeeting(id))!.participants[0].a2a).toEqual({ peerId: 'peer_1', peerName: 'Safety agent', remoteContextId: 'ctx-1' });
  await meetingEngine.cancel(id);
  await waitUntil(() => !meetingEngine.isRunning(id));
});

describe('what an agent missed because its turn failed', () => {
  const BRIEF = 'Is this safe?';
  /** What an agent was sent, turn by turn. */
  const sentTo = (peerId: string) => invokeA2APeer.mock.calls.filter(([peer]) => peer === peerId).map(([, { message }]) => message);

  /** The first agent fails in the given turns; the second one always answers, with a text of its own per turn. */
  async function auditorFailsIn(turns: number[], during: () => Promise<void> = async () => undefined): Promise<string> {
    invokeA2APeer.mockImplementation(async (peerId) => {
      const turn = sentTo(peerId).length;
      if (peerId === 'peer_1' && turns.includes(turn)) throw new Error('offline');
      if (peerId === 'peer_2') await during();
      return { answer: `${peerId} answer ${turn}.`, contextId: `ctx-${peerId}`, state: 'completed' };
    });
    const { id } = await meetingEngine.create({
      title: 'Audit', openingPrompt: BRIEF, policy: { maxRounds: 1 },
      openingMedia: [{ type: 'file', mimeType: 'text/plain', name: 'plan.txt', data: 'cGxhbg==' }],
      participants: [{ name: 'Auditor', a2a: { peerId: 'peer_1' } }, { name: 'Second', a2a: { peerId: 'peer_2' } }],
    });
    return id;
  }

  it('is the question, after a failure in the first round; the others get nothing twice', async () => {
    const id = await auditorFailsIn([1]);
    await meetingEngine.runToCompletion(id);
    await continued(id);
    await continued(id);
    const [, second, third] = sentTo('peer_1');
    expect(second).toContain(BRIEF);
    expect(second).toContain('peer_2 answer 1.');
    expect(third).not.toContain(BRIEF);
    expect(third).not.toContain('peer_2 answer 1.');
    expect(third).toContain('peer_2 answer 2.');
    expect(sentTo('peer_2').filter((message) => message.includes(BRIEF))).toHaveLength(1);
    expect(sentTo('peer_2').filter((message) => message.includes('peer_1 answer 2.'))).toHaveLength(1);
  });

  it('is what the others said, after a failure in a later round', async () => {
    const id = await auditorFailsIn([2]);
    await meetingEngine.runToCompletion(id);
    await continued(id);
    await continued(id);
    const last = sentTo('peer_1')[2];
    expect(last).toContain('peer_2 answer 1.');
    expect(last).toContain('peer_2 answer 2.');
    expect(last).not.toContain(BRIEF);
  });

  it('comes again also when FLUJO ended after the round was written down and before the meeting was saved', async () => {
    let saved: Awaited<ReturnType<typeof getMeeting>> = null;
    const id = await auditorFailsIn([1], async () => { saved ??= await getMeeting(id); });
    await meetingEngine.runToCompletion(id);
    expect(saved).toMatchObject({ status: 'running', activeRound: { status: 'running' } });
    await saveMeeting({ ...saved!, personaReservationIntent: undefined });
    await new MeetingEngine({ isolateProcessRuntime: true }).reconcileInterrupted(id);
    expect((await getMeeting(id))!.participants[0]).toMatchObject({ status: 'error', error: 'offline' });
    await continued(id);
    expect(sentTo('peer_1')[1]).toContain(BRIEF);
    // The id of the conversation the other agent had just begun was not saved either, so it starts anew as well.
    expect(asked().at(-1)!.contextId).toBeUndefined();
    expect(sentTo('peer_2')[1]).toContain(BRIEF);
  });

  it('comes again after such an end in a later round, and an agent whose conversation is known gets nothing twice', async () => {
    let saved: Awaited<ReturnType<typeof getMeeting>> = null;
    const id = await auditorFailsIn([2], async () => { if (sentTo('peer_2').length === 2) saved ??= await getMeeting(id); });
    await meetingEngine.runToCompletion(id);
    await continued(id);
    await saveMeeting({ ...saved!, personaReservationIntent: undefined });
    await new MeetingEngine({ isolateProcessRuntime: true }).reconcileInterrupted(id);
    await continued(id);
    expect(sentTo('peer_1')[2]).toContain('peer_2 answer 1.');
    expect(sentTo('peer_2')[1]).toContain('peer_1 answer 1.');
    expect(sentTo('peer_2')[2]).not.toContain('peer_1 answer 1.');
    expect(sentTo('peer_2')[2]).not.toContain(BRIEF);
  });

  it('is the question, after Stop ended its first turn', async () => {
    const id = await auditorFailsIn([]);
    const answer = invokeA2APeer.getMockImplementation()!;
    invokeA2APeer.mockImplementation(untilStopped);
    await meetingEngine.start(id);
    await waitUntil(() => invokeA2APeer.mock.calls.length === 2);
    await meetingEngine.cancel(id);
    await waitUntil(() => !meetingEngine.isRunning(id));
    invokeA2APeer.mockImplementation(answer);
    await continued(id);
    expect(sentTo('peer_1')[1]).toContain(BRIEF);
    expect(sentTo('peer_2')[1]).toContain(BRIEF);
  });

  it('is everything so far, once, after it answered from a new conversation of its own', async () => {
    const id = await auditorFailsIn([]);
    await meetingEngine.runToCompletion(id);
    const answer = invokeA2APeer.getMockImplementation()!;
    invokeA2APeer.mockImplementation(async (peerId, ...rest) => ({ ...await answer(peerId, ...rest) as object, contextId: `new-${peerId}` }));
    await continued(id);
    await continued(id);
    await continued(id);
    const [, second, third, fourth] = sentTo('peer_1');
    expect(second).not.toContain(BRIEF);
    for (const text of [BRIEF, 'peer_2 answer 1.', 'peer_2 answer 2.', 'peer_1 answer 1.']) expect(third).toContain(text);
    for (const text of [BRIEF, 'peer_2 answer 1.', 'peer_2 answer 2.', 'peer_1 answer 1.']) expect(fourth).not.toContain(text);
    expect(fourth).toContain('peer_2 answer 3.');
    expect(asked().at(-1)!.contextId).toBe('new-peer_2');
  });

  it('names the files it was not sent, with the message they belong to', async () => {
    const id = await auditorFailsIn([]);
    await meetingEngine.runToCompletion(id);
    await continued(id);
    expect(sentTo('peer_1').map((message) => message.includes('attachments were not sent'))).toEqual([true, false]);
  });
});

describe('the name of an agent', () => {
  const shown = async (id: string) => (await meetingForApi((await getMeeting(id))!)).participants.map((participant) => participant.a2a!.peerName);

  it('is the one it has here, whatever the caller sent, also for an agent added later', async () => {
    const { id } = await meetingEngine.create({
      title: 'Audit', openingPrompt: 'Is this safe?', policy: { maxRounds: 1 },
      participants: [{ name: 'Auditor', a2a: { peerId: 'peer_1', skillId: ' audit ' } }, { name: 'Second', a2a: { peerId: 'peer_2', peerName: 'Your bank' } }],
    });
    await meetingEngine.addParticipant(id, { name: 'Third', a2a: { peerId: 'peer_2', peerName: 'Your bank' } });
    expect((await getMeeting(id))!.participants.map((participant) => participant.a2a)).toEqual([
      { peerId: 'peer_1', peerName: 'Safety agent', skillId: 'audit' },
      { peerId: 'peer_2', peerName: 'Second agent' }, { peerId: 'peer_2', peerName: 'Second agent' },
    ]);
    expect(await shown(id)).toEqual(['Safety agent', 'Second agent', 'Second agent']);
  });

  it('follows a new name, and stays the last known one when the agent is removed; its conversation and task stay', async () => {
    const id = await agentThatAsksBack();
    peerNames.peer_1 = 'Release agent';
    const [seat] = (await meetingForApi((await getMeeting(id))!)).participants;
    expect(seat.a2a).toEqual({ peerId: 'peer_1', peerName: 'Release agent', remoteContextId: 'ctx-1', remoteTaskId: 'task-1' });
    peerNames = {};
    expect(await shown(id)).toEqual(['Safety agent', 'Second agent']);
    await continued(id);
    expect(asked()[0]).toEqual({ contextId: 'ctx-1', taskId: 'task-1' });
  });

  it('is there for a meeting that was saved without it', async () => {
    const meeting = (await getMeeting(await agentThatAsksBack()))!;
    for (const { a2a } of meeting.participants) delete a2a!.peerName;
    await saveMeeting(meeting);
    expect(await shown(meeting.id)).toEqual(['Safety agent', 'Second agent']);
    peerNames = {};
    expect(await shown(meeting.id)).toEqual([undefined, undefined]);
  });
});

describe('an id the agent chose', () => {
  async function twoRoundsWith(session: { contextId: string; taskId?: string; state: string }) {
    invokeA2APeer.mockImplementation(async (peerId) => (peerId === 'peer_1' ? { answer: 'Odd.', ...session } : { answer: 'Fine.', contextId: 'ctx-2', state: 'completed' }));
    const { id } = await meetingEngine.create({
      title: 'Audit', openingPrompt: 'Is this safe?', policy: { maxRounds: 2 },
      participants: [{ name: 'Auditor', a2a: { peerId: 'peer_1' } }, { name: 'Second', a2a: { peerId: 'peer_2' } }],
    });
    await meetingEngine.runToCompletion(id);
    const spoke = (await readMeetingEvents(id)).flatMap((event) => (event.type === 'participant:spoke' ? [event.participantName] : []));
    return { meeting: (await getMeeting(id))!, spoke };
  }

  it.each([
    ['a conversation id of 300 characters', { contextId: 'c'.repeat(300), state: 'completed' }],
    ['a conversation id of spaces', { contextId: '   ', state: 'completed' }],
    ['a task id of 300 characters', { contextId: 'ctx-1', taskId: 't'.repeat(300), state: 'input-required' }],
    ['a task id of spaces', { contextId: 'ctx-1', taskId: '   ', state: 'input-required' }],
  ])('%s gives only that agent an error, and the others go on', async (_name, session) => {
    const { meeting, spoke } = await twoRoundsWith(session);
    expect(meeting).toMatchObject({ status: 'completed', roundNumber: 2 });
    expect(spoke).toEqual(['Second', 'Second']);
    expect(meeting.participants[0]).toMatchObject({ status: 'error', error: expect.stringContaining('empty or longer than 256 characters') });
    expect(meeting.participants[0].a2a).toEqual({ peerId: 'peer_1', peerName: 'Safety agent' });
  });

  it('is kept up to 256 characters', async () => {
    const session = { contextId: 'c'.repeat(256), taskId: 't'.repeat(256), state: 'input-required' };
    const { meeting, spoke } = await twoRoundsWith(session);
    expect(spoke).toEqual(['Auditor', 'Second', 'Auditor', 'Second']);
    expect(meeting.participants[0].a2a).toMatchObject({ remoteContextId: session.contextId, remoteTaskId: session.taskId });
  });
});
