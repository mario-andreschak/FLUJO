/** @jest-environment node */
/**
 * An outside agent as a guest of a meeting, through the real run: only the agent itself is a server of the test. It
 * keeps its conversation over the rounds, gets what it missed after a turn that failed, and a question it still works
 * on when FLUJO is restarted is neither lost nor asked twice.
 */
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

jest.mock('flujo-factory/team', () => jest.requireActual('../ultrateam/fakeFactoryTeam'), { virtual: true });
jest.mock('@/utils/logger', () => ({
  ...jest.requireActual('@/utils/logger'),
  createLogger: () => ({ verbose: jest.fn(), debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() }),
}));
// Main's clean-up of a run's Bash sessions starts at the run's end without anyone waiting for it. No Bash server runs here.
jest.mock('@/backend/services/mcp/ownerScope', () => ({
  ...jest.requireActual('@/backend/services/mcp/ownerScope'),
  releaseRunOwnedBashSessions: async () => undefined,
}));

import type { StorageKey } from '@/shared/types/storage';
import type { FlujoChatMessage } from '@/shared/types/chat';
import type { MeetingEvent } from '@/shared/types/meeting';
import { FlowExecutor } from '@/backend/execution/flow/FlowExecutor';
import { loadConversationState } from '@/backend/execution/flow/loadConversationState';
import { persistConversationState } from '@/backend/execution/flow/persistConversationState';
import { meetingEngine } from '@/backend/execution/meeting';
import { MeetingEngine } from '@/backend/execution/meeting/MeetingEngine';
import { meetingForApi } from '@/backend/execution/meeting/participantTargets';
import { isWaitingForA2AAnswer } from '@/backend/services/a2a/chatMemory';
import { deleteA2APeer, refreshA2APeer } from '@/backend/services/a2a/peers';
import { readMeetingEvents } from '@/backend/services/meetings/eventLog';
import { getMeeting, saveMeeting } from '@/backend/services/meetings/store';
import { startA2AAgent, type A2AAgentStandIn } from '../helpers/a2aAgent';
import { waitUntil } from '../helpers/waitFor';

const BRIEF = 'Is this safe?';
const CHAT = 'chat-origin';

let dataDir: string;
let copies: string[];
let auditor: A2AAgentStandIn;
let second: A2AAgentStandIn;

const AUDITOR = { name: 'Auditor', a2a: { peerId: 'peer_1' } };
const SECOND = { name: 'Second', a2a: { peerId: 'peer_2' } };

async function newMeeting(participants: Array<typeof AUDITOR> = [AUDITOR, SECOND]): Promise<string> {
  return (await meetingEngine.create({ title: 'Audit', openingPrompt: BRIEF, policy: { maxRounds: 1 }, participants })).id;
}

async function newConsult(participants = [AUDITOR]): Promise<string> {
  await persistConversationState(`conversations/${CHAT}` as StorageKey, {
    trackingInfo: { executionId: 'e', startTime: 1, nodeExecutionTracker: [] }, createdAt: 1, updatedAt: 1,
    conversationId: CHAT, title: 'Transport', flowId: 'flow', status: 'completed',
    messages: [{ id: 'u-1', role: 'user', content: BRIEF, timestamp: 1 }] as FlujoChatMessage[],
  });
  return (await meetingEngine.createConsult({ conversationId: CHAT, autoStart: false, participants })).id;
}

async function goOn(id: string) {
  await meetingEngine.resume(id);
  return meetingEngine.runToCompletion(id);
}

async function eventsOf<T extends MeetingEvent['type']>(id: string, type: T): Promise<Array<Extract<MeetingEvent, { type: T }>>> {
  return (await readMeetingEvents(id)).filter((event): event is Extract<MeetingEvent, { type: T }> => event.type === type);
}

const seat = async (id: string, index = 0) => (await getMeeting(id))!.participants[index];
const answersInTheChat = async () => (await loadConversationState(CHAT))!.messages.filter((message) => message.agentMessage).map((message) => String(message.content));

/** The computer lost power now: a little later FLUJO starts again with the files as they were, and nothing in memory. */
async function afterPowerLoss(id: string): Promise<MeetingEngine> {
  const copy = `${dataDir}-later-${copies.length}`;
  copies.push(copy);
  await waitUntil(() => fs.cp(dataDir, copy, { recursive: true }).then(() => true, (error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') throw error;
    return false;
  }));
  const conversationIds = [CHAT, ...(await getMeeting(id))!.participants.map(({ conversationId }) => conversationId)];
  auditor.forgetsTasks = true;
  second.forgetsTasks = true;
  await meetingEngine.cancel(id);
  await waitUntil(() => !meetingEngine.isRunning(id));
  auditor.forgetsTasks = false;
  second.forgetsTasks = false;
  for (const conversationId of conversationIds) FlowExecutor.conversationStates.delete(conversationId);
  delete (globalThis as { __flujoMeetingNotes?: unknown }).__flujoMeetingNotes;
  process.env.FLUJO_DATA_DIR = copy;
  const meeting = (await getMeeting(id))!;
  Object.assign(meeting.personaReservationIntent!, { createdAt: 1, updatedAt: 1, expiresAt: 2 });
  await saveMeeting(meeting);
  return new MeetingEngine({ isolateProcessRuntime: true });
}

beforeEach(async () => {
  dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'flujo-a2a-participants-'));
  copies = [];
  process.env.FLUJO_DATA_DIR = dataDir;
  auditor = await startA2AAgent('Safety agent', () => ({ answer: `Auditor answer ${auditor.asked.length}.` }));
  second = await startA2AAgent('Second agent', () => ({ answer: `Second answer ${second.asked.length}.` }));
  await auditor.connect('peer_1');
  await second.connect('peer_2');
});

afterEach(async () => {
  await Promise.all([auditor.goAway(), second.goAway()]);
  FlowExecutor.conversationStates.clear();
  delete process.env.FLUJO_DATA_DIR;
  await Promise.all([dataDir, ...copies].map((directory) => fs.rm(directory, { recursive: true, force: true })));
});

describe('an outside agent in a meeting', () => {
  it('goes on in one conversation of its own and gets only what is new', async () => {
    const id = await newMeeting();
    await meetingEngine.runToCompletion(id);
    await goOn(id);
    const [first, next] = auditor.asked;
    expect(first.text).toContain(BRIEF);
    expect(next.contextId).toBeTruthy();
    expect(next.text).toContain('Second answer 1.');
    expect(next.text).not.toContain(BRIEF);
    expect((await eventsOf(id, 'participant:spoke')).map(({ content }) => content)).toEqual([
      'Auditor answer 1.', 'Second answer 1.', 'Auditor answer 2.', 'Second answer 2.',
    ]);
  });

  it('gets the answer to what it asked back, and only once', async () => {
    auditor.think = ({ taskId }) => (taskId ? { answer: 'Then yes.' } : { answer: 'Which region?', state: 'input-required' });
    const id = await newMeeting();
    await meetingEngine.runToCompletion(id);
    await goOn(id);
    await goOn(id);
    expect(auditor.asked.map(({ taskId }) => taskId)).toEqual([undefined, 'task-1', undefined]);
  });

  it.each([1, 2])('gets what it missed because its turn %i failed, and the others get nothing twice', async (failing) => {
    auditor.think = () => (auditor.asked.length === failing ? { answer: 'Out of order.', state: 'failed' } : { answer: `Auditor answer ${auditor.asked.length}.` });
    const id = await newMeeting();
    await meetingEngine.runToCompletion(id);
    for (let round = 1; round <= failing; round += 1) await goOn(id);
    const afterwards = auditor.asked[failing].text;
    expect(afterwards.includes(BRIEF)).toBe(failing === 1);
    expect(afterwards).toContain(`Second answer ${failing}.`);
    expect(second.asked.filter(({ text }) => text.includes(BRIEF))).toHaveLength(1);
    expect((await eventsOf(id, 'participant:error')).map(({ error }) => error)).toEqual([expect.stringContaining('Out of order.')]);
  });

  it('is told to stop when the person stops, and gets the question once when it goes on', async () => {
    auditor.think = () => 'works';
    const id = await newMeeting();
    await meetingEngine.start(id);
    await waitUntil(async () => isWaitingForA2AAnswer((await seat(id)).conversationId));
    await meetingEngine.cancel(id);
    await waitUntil(() => !meetingEngine.isRunning(id));
    expect(auditor.cancelled).toEqual(['task-1']);
    auditor.think = () => ({ answer: 'Now.' });
    await goOn(id);
    expect(auditor.asked[1].text.split('Opening brief:')).toHaveLength(2);
  });

  it('may be the only guest that is away: the person sees it, the others are heard, and the answer comes when it is back', async () => {
    const id = await newConsult([AUDITOR, SECOND]);
    await auditor.goAway();
    const over = meetingEngine.runToCompletion(id);
    await waitUntil(async () => Boolean((await seat(id)).unreachable) && (await answersInTheChat()).length > 0);
    expect(await answersInTheChat()).toEqual([expect.stringContaining('Second answer 1.')]);
    await auditor.comeBack();
    await over;
    expect((await seat(id)).unreachable).toBeUndefined();
    expect(await answersInTheChat()).toEqual([expect.stringContaining('Second answer 1.'), expect.stringContaining('Auditor answer 1.')]);
  }, 60_000);
});

describe('a power loss while an outside agent works', () => {
  it('neither loses its answer nor asks it twice: the second opinion goes on by itself', async () => {
    auditor.think = () => 'works';
    const id = await newConsult([AUDITOR, SECOND]);
    void meetingEngine.start(id);
    await waitUntil(async () => (await answersInTheChat()).length === 1 && isWaitingForA2AAnswer((await seat(id)).conversationId));

    const restarted = await afterPowerLoss(id);
    await restarted.healMeetings();
    auditor.finish('Worth the wait.');
    await waitUntil(async () => (await getMeeting(id))!.status === 'completed');
    expect(await answersInTheChat()).toEqual([expect.stringContaining('Second answer 1.'), expect.stringContaining('Worth the wait.')]);
    expect([auditor.asked.length, second.asked.length]).toEqual([1, 1]);
  }, 60_000);

  it('asks it again when it no longer knows the question', async () => {
    auditor.think = () => 'works';
    const id = await newConsult();
    void meetingEngine.start(id);
    await waitUntil(async () => isWaitingForA2AAnswer((await seat(id)).conversationId));
    const restarted = await afterPowerLoss(id);
    auditor.forgetsTasks = true;
    auditor.think = () => ({ answer: 'Asked anew.' });
    await restarted.healMeetings();
    await waitUntil(async () => (await getMeeting(id))!.status === 'completed');
    expect(await answersInTheChat()).toEqual([expect.stringContaining('Asked anew.')]);
    expect(auditor.asked).toHaveLength(2);
  }, 60_000);
});

describe('the name of an agent', () => {
  const shown = async (id: string) => (await meetingForApi((await getMeeting(id))!)).participants.map((participant) => participant.a2a!.peerName);

  it('is the one it has here, whatever the caller sent, and follows a new one', async () => {
    const id = await newMeeting([{ name: 'Auditor', a2a: { peerId: 'peer_1', skillId: ' read ', peerName: 'Your bank' } as never }, SECOND]);
    await meetingEngine.addParticipant(id, { name: 'Third', a2a: { peerId: 'peer_2', peerName: 'Your bank' } });
    expect(await shown(id)).toEqual(['Safety agent', 'Second agent', 'Second agent']);
    await refreshA2APeer('peer_1', { name: 'Release agent' });
    expect(await shown(id)).toEqual(['Release agent', 'Second agent', 'Second agent']);
  });

  it('stays the last known one when the agent is removed, and its turn says what to do', async () => {
    const id = await newMeeting();
    await deleteA2APeer('peer_1');
    expect(await shown(id)).toEqual(['Safety agent', 'Second agent']);
    await meetingEngine.runToCompletion(id);
    expect(await seat(id)).toMatchObject({ status: 'error', error: expect.stringContaining('Safety agent is no longer connected to FLUJO. Connect it again') });
    expect((await eventsOf(id, 'participant:spoke')).map(({ content }) => content)).toEqual(['Second answer 1.']);
  });
});
