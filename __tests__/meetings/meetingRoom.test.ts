/** @jest-environment node */
/**
 * A meeting is a chat: it begins with its first message, the person writes into it at any time, and what is said in it
 * stands in the talk.
 */
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { FlowRunInput, FlowRunResult } from '@/backend/execution/flow/runFlow';
import type { SharedState } from '@/backend/execution/flow/types';
import type { FlujoChatMessage } from '@/shared/types/chat';
import type { ChatSetup } from '@/shared/types/chatPage';
import type { MeetingEvent, MeetingPlan, MeetingToolAction } from '@/shared/types/meeting';

interface Turn { name: string; heard: string; said: number }
interface Answer { text?: string; actions?: MeetingToolAction[] }

let turns: Turn[] = [];
let answer: (turn: Turn, signal?: AbortSignal) => Promise<Answer> | Answer;

jest.mock('flujo-factory/team', () => jest.requireActual('../ultrateam/fakeFactoryTeam'), { virtual: true });
jest.mock('@/backend/execution/flow/runFlow', () => ({
  runFlow: async (input: FlowRunInput) => {
    const { participantName: name } = input.meetingParticipant!;
    const asked = (input.messages ?? []) as FlujoChatMessage[];
    const turn = { name, heard: JSON.stringify(asked.map(({ content }) => content)), said: turns.filter((earlier) => earlier.name === name).length };
    turns.push(turn);
    const { text = '', actions = [] } = await answer(turn, input.abortSignal);
    const messages = [...asked, { id: `answer-${turns.length}-${name}`, role: 'assistant', content: text, timestamp: Date.now() }] as FlujoChatMessage[];
    const sharedState = { messages, meetingTurn: { ...input.meetingTurn, actions } } as unknown as SharedState;
    return { status: 'completed', conversationId: input.conversationId!, runId: 'run', outputText: text, messages, sharedState } as FlowRunResult;
  },
}));

import { deleteConversations } from '@/backend/execution/flow/deleteConversations';
import { chatsInList } from '@/backend/execution/flow/conversationList';
import { getConversationStates } from '@/backend/execution/flow/conversationStateRegistry';
import { deletedConversations, emptyConversationTrash } from '@/backend/execution/flow/conversationTrash';
import { outboxEntries } from '@/backend/execution/flow/chatOutbox';
import { sendMessage, stopWork } from '@/backend/execution/flow/chatMessages';
import { toApiMessages } from '@/backend/execution/flow/buildNodeContext';
import { changeSetupOfChat } from '@/backend/execution/flow/chatSetup/changeSetup';
import { createChat } from '@/backend/execution/flow/chatSetup/createChat';
import { setupOfChat } from '@/backend/execution/flow/chatSetup/setupOfChat';
import { chatRunOf } from '@/backend/execution/flow/chatWork';
import { withLoggedMessages } from '@/backend/execution/flow/conversationLog';
import { copyConversation } from '@/backend/execution/flow/copyConversation';
import { loadConversationState } from '@/backend/execution/flow/loadConversationState';
import { shownMessages } from '@/backend/execution/flow/shownMessages';
import { meetingEngine } from '@/backend/execution/meeting';
import { bringToRoom } from '@/backend/execution/meeting/room/meetingRoom';
import { flowService } from '@/backend/services/flow';
import { readMeetingEvents } from '@/backend/services/meetings/eventLog';
import { getMeeting } from '@/backend/services/meetings/store';
import { waitUntil } from '../helpers/waitFor';

const plan = (names: string[], more: Partial<MeetingPlan> = {}): MeetingPlan => ({
  participants: names.map((name) => ({ id: name.toLowerCase(), name, flowId: `flow-${name}` })),
  policy: { maxRounds: 1 },
  ...more,
});
const setupWith = (meeting: MeetingPlan): ChatSetup => ({ answerer: { kind: 'meeting', id: 'meeting', name: '' }, apps: [], level: 'never', meeting });

let dataDir: string;
let made = 0;
const newChat = () => `meeting-${process.pid}-${made += 1}`;
const send = (chat: string, clientId: string, text: string, more: object = {}) => sendMessage(chat, { clientId, text, when: 'now', ...more });
const roomOf = async (chat: string) => (await loadConversationState(chat))!;
const linesOf = async (chat: string) => (await roomOf(chat)).messages.map(({ content, agentMessage, meetingEvent }) =>
  agentMessage ? `${agentMessage.senderName}: ${content}` : meetingEvent ? `(${meetingEvent.type})` : content);
const isAtRest = async (chat: string) => chatRunOf(chat) === undefined && ['completed', 'cancelled', 'error'].includes((await getMeeting(chat))?.status ?? '')
  && (await roomOf(chat)).status !== 'running' && !meetingEngine.isRunning(chat);
const isOver = (chat: string) => waitUntil(() => isAtRest(chat));
const has = (chat: string, type: MeetingEvent['type']) => waitUntil(async () => (await readMeetingEvents(chat)).some((event) => event.type === type));

beforeEach(async () => {
  dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'flujo-room-'));
  process.env.FLUJO_DATA_DIR = dataDir;
  turns = [];
  answer = ({ name, said }) => ({ text: `${name} ${said + 1}` });
  jest.spyOn(flowService, 'getFlow').mockImplementation(async (id: string) => ({
    id, name: id, nodes: [{ id: `${id}-start`, type: 'start', data: { type: 'start' } }], edges: [],
  }) as never);
});

afterEach(() => jest.restoreAllMocks());

describe('the chat of a meeting', () => {
  it('begins with its first message and holds what everybody says', async () => {
    const chat = newChat();
    await send(chat, 'first', 'Which name fits best?', { setup: setupWith(plan(['Ada', 'Ben'])) });
    await isOver(chat);

    expect(await linesOf(chat)).toEqual(['Which name fits best?', '(round:started)', 'Ada: Ada 1', 'Ben: Ben 1', '(meeting:completed)']);
    const room = await roomOf(chat);
    expect(room).toMatchObject({ source: 'meeting', status: 'completed', title: 'Which name fits best?' });
    expect(room.messages[0].id).toBe('first');
    expect(outboxEntries(chat)).toEqual([]);
    expect(turns[0].heard).toContain('Which name fits best?');
  });

  it('takes the same first message twice and begins one meeting', async () => {
    const chat = newChat();
    const setup = setupWith(plan(['Ada', 'Ben']));
    await Promise.all([send(chat, 'first', 'Hello', { setup }), send(chat, 'first', 'Hello', { setup })]);
    await isOver(chat);
    await send(chat, 'first', 'Hello', { setup });
    expect((await linesOf(chat)).filter((line) => line === 'Hello')).toHaveLength(1);
    expect(turns).toHaveLength(2);
  });

  it('brings what the person writes meanwhile to everybody in the round after', async () => {
    const chat = newChat();
    let goOn!: () => void;
    const written = new Promise<void>((resolve) => { goOn = resolve; });
    answer = async ({ name, said }) => {
      if (!said) await written;
      return { text: `${name} ${said + 1}` };
    };
    await send(chat, 'first', 'Plan the party', { setup: setupWith(plan(['Ada', 'Ben'], { policy: { maxRounds: 2 } })) });
    await waitUntil(() => turns.length === 2);
    await send(chat, 'second', 'It is a surprise');
    await waitUntil(() => outboxEntries(chat).length === 0);
    expect(await linesOf(chat)).toContain('It is a surprise');
    goOn();
    await isOver(chat);
    expect(turns.slice(2).map(({ heard }) => heard.includes('It is a surprise'))).toEqual([true, true]);
    expect((await linesOf(chat)).filter((line) => line === 'It is a surprise')).toHaveLength(1);
  });

  it('goes on with the next message, and asks only the one it is for', async () => {
    const chat = newChat();
    await send(chat, 'first', 'Which name?', { setup: setupWith(plan(['Ada', 'Ben'], { policy: { maxRounds: 3 } })) });
    answer = ({ name, said }) => (said < 1 ? { text: `${name} ${said + 1}` } : { text: `${name} again` });
    await isOver(chat);
    turns = [];
    await send(chat, 'second', 'Ben, why?', { to: { id: 'ben', name: 'Ben' } });
    await waitUntil(() => turns.length > 0);
    await isOver(chat);
    expect(turns.map(({ name }) => name)).toEqual(['Ben']);
    const room = await roomOf(chat);
    expect(room.messages.find(({ id }) => id === 'second')).toMatchObject({ content: 'Ben, why?', meetingTo: { id: 'ben', name: 'Ben' } });

    turns = [];
    await send(chat, 'third', 'And everybody?');
    await waitUntil(() => turns.length >= 2);
    await isOver(chat);
    expect(turns.find(({ name }) => name === 'Ada')!.heard).toContain('Ben, why?');
  });

  it('goes on without somebody who cannot answer, and says so in one line', async () => {
    const chat = newChat();
    answer = ({ name, said }) => {
      if (name === 'Ben') throw new Error('The account of this AI is used up.');
      return { text: `${name} ${said + 1}` };
    };
    await send(chat, 'first', 'Which name?', { setup: setupWith(plan(['Ada', 'Ben', 'Cleo'])) });
    await isOver(chat);
    expect((await getMeeting(chat))!.status).toBe('completed');
    expect(await linesOf(chat)).toEqual(expect.arrayContaining(['Ada: Ada 1', '(participant:error)', 'Cleo: Cleo 1']));
  });

  it('stops at once, and goes on when the person writes again', async () => {
    const chat = newChat();
    answer = ({ name }, signal) => new Promise((resolve, reject) => {
      signal!.addEventListener('abort', () => reject(new Error('stopped')));
      if (turns.length > 2) resolve({ text: `${name} is back` });
    });
    await send(chat, 'first', 'Think for a while', { setup: setupWith(plan(['Ada', 'Ben'])) });
    await waitUntil(() => turns.length === 2);
    await stopWork(chat, { run: chatRunOf(chat)!.id, messages: [] });
    await isOver(chat);
    expect((await getMeeting(chat))!.status).toBe('cancelled');
    expect((await linesOf(chat)).at(-1)).toBe('(meeting:cancelled)');

    await send(chat, 'second', 'Go on please');
    await waitUntil(() => turns.length === 4);
    await isOver(chat);
    expect(await linesOf(chat)).toEqual(expect.arrayContaining(['Go on please', 'Ada: Ada is back', 'Ben: Ben is back']));
  });

  it('can be deleted while it goes on, and nothing of it is left when the trash is emptied', async () => {
    const chat = newChat();
    answer = (_turn, signal) => new Promise((_resolve, reject) => { signal!.addEventListener('abort', () => reject(new Error('stopped'))); });
    await send(chat, 'first', 'Think for a while', { setup: setupWith(plan(['Ada', 'Ben'])) });
    await waitUntil(() => turns.length === 2);
    expect([...(await deleteConversations([chat], 'with-owner-rules', 'helpers-too')).deleted]).toEqual([chat]);
    expect((await getMeeting(chat))!.status).toBe('cancelled');
    await bringToRoom(chat);
    expect((await deletedConversations()).has(chat)).toBe(true);
    expect((await chatsInList({}, true)).rows.map(({ id }) => id)).not.toContain(chat);

    await emptyConversationTrash(() => true);
    expect(await getMeeting(chat)).toBeNull();
    expect(await readMeetingEvents(chat)).toEqual([]);
  });

  it('changes who takes part while it goes on', async () => {
    const chat = newChat();
    let goOn!: () => void;
    const changed = new Promise<void>((resolve) => { goOn = resolve; });
    answer = async ({ name, said }) => {
      if (!said && name !== 'Cleo') await changed;
      return { text: `${name} ${said + 1}` };
    };
    await send(chat, 'first', 'Plan the party', { setup: setupWith(plan(['Ada', 'Ben'], { policy: { maxRounds: 2 } })) });
    await waitUntil(() => turns.length === 2);
    await changeSetupOfChat(chat, (now) => ({ ...now, meeting: { ...now.meeting!, ...plan(['Ada', 'Cleo'], { policy: { maxRounds: 3 } }) } }));
    goOn();
    await isOver(chat);
    expect(turns.slice(2).map(({ name }) => name)).toEqual(['Ada', 'Cleo', 'Ada', 'Cleo']);
    expect(await linesOf(chat)).toEqual(expect.arrayContaining(['(participant:joined)', '(participant:left)', 'Cleo: Cleo 2']));
    const { meeting } = await setupOfChat(chat, await roomOf(chat));
    expect(meeting).toMatchObject({ participants: [{ id: 'ada' }, { id: 'cleo' }], policy: { maxRounds: 3 } });
  });

  it('calls somebody by the name the person gives them, also in a meeting that goes on', async () => {
    const chat = newChat();
    await send(chat, 'first', 'Which name?', { setup: setupWith(plan(['Ada', 'Ben'])) });
    await isOver(chat);
    await changeSetupOfChat(chat, (now) => ({
      ...now, meeting: { ...now.meeting!, participants: now.meeting!.participants.map((one) => (one.id === 'ben' ? { ...one, name: 'Critic' } : one)) },
    }));
    turns = [];
    await send(chat, 'second', 'And now?');
    await waitUntil(() => turns.length === 2);
    await isOver(chat);
    expect((await linesOf(chat)).at(-2)).toBe('Critic: Critic 1');
    expect(await linesOf(chat)).toContain('Ben: Ben 1');
  });

  it('says in the list from which chat it began', async () => {
    const origin = newChat();
    await createChat(origin, { answerer: { kind: 'ai', id: '', name: '' }, apps: [], level: 'ask' }, 'Plan the summer party');
    const id = newChat();
    await meetingEngine.create({ id, title: 'The menu', openingPrompt: 'What do we eat?', origin: { conversationId: origin }, ...plan(['Ada', 'Ben']) });
    await meetingEngine.runToCompletion(id);
    await isOver(id);
    expect((await chatsInList({}, true)).rows.find((row) => row.id === id)).toMatchObject({ title: 'The menu', from: 'Plan the summer party' });
  });

  it('gives a copy of its talk to whoever the person chooses for it, who hears whose words they are', async () => {
    const chat = newChat();
    await send(chat, 'first', 'Which name fits best?', { setup: setupWith(plan(['Ada', 'Ben'])) });
    await isOver(chat);
    const room = await withLoggedMessages(await roomOf(chat));
    const copy = (await loadConversationState(await copyConversation(room, shownMessages(room))))!;

    expect(copy).toMatchObject({ source: 'chat', status: 'completed' });
    expect(copy.meetingRoom).toBeUndefined();
    expect((await setupOfChat(copy.conversationId!, copy)).answerer).toMatchObject({ id: '' });
    expect(toApiMessages(copy.messages).map(({ content }) => content))
      .toEqual(expect.arrayContaining(['Which name fits best?', '[Ada in the meeting]\nAda 1', '[Ben in the meeting]\nBen 1']));
  });

  it('gives a second one with the same name a name of its own', async () => {
    const chat = newChat();
    const [ada] = plan(['Ada']).participants;
    await send(chat, 'first', 'Hello', { setup: setupWith({ ...plan([]), participants: [ada, { ...ada, id: 'other' }] }) });
    await isOver(chat);
    expect((await getMeeting(chat))!.participants.map(({ name }) => name)).toEqual(['Ada', 'Ada (2)']);
  });

  it('lets a few talk among themselves, and tells everybody what came out of it', async () => {
    const chat = newChat();
    answer = ({ name, said, heard }) => name === 'Ada' && said === 0
      ? { text: 'Ben and I look at the price.', actions: [{ type: 'request-breakout', participants: ['Ben'], topic: 'The price', maxRounds: 1 }] }
      : { text: heard.includes('talk among yourselves now') ? `${name} on the price` : `${name} in public` };
    await send(chat, 'first', 'Buy or rent?', { setup: setupWith(plan(['Ada', 'Ben', 'Cleo'], { policy: { maxRounds: 2 } })) });
    await isOver(chat);
    const events = await readMeetingEvents(chat);
    const inGroup = events.filter((event) => event.type === 'participant:spoke' && event.audience !== 'public');
    expect(inGroup).toMatchObject([{ participantId: 'ada', audience: ['ada', 'ben'] }, { participantId: 'ben', audience: ['ada', 'ben'] }]);
    expect(events.find((event) => event.type === 'breakout:completed')).toMatchObject({ summary: 'Ada: Ada on the price\n\nBen: Ben on the price' });
    const cleo = turns.filter(({ name }) => name === 'Cleo');
    expect(cleo).toHaveLength(2);
    expect(cleo[1].heard).toContain('Ada on the price');
  });

  it('begins again after a first message that could not be delivered', async () => {
    const chat = newChat();
    jest.mocked(flowService.getFlow).mockResolvedValue(null as never);
    await send(chat, 'first', 'Hello', { setup: setupWith(plan(['Ada', 'Ben'])) });
    await waitUntil(() => outboxEntries(chat)[0]?.state === 'failed');
    expect((await roomOf(chat)).lastError?.message).toContain('was not found');
    expect(outboxEntries(chat)[0].why).toContain('was not found');

    jest.mocked(flowService.getFlow).mockImplementation(async (id: string) => ({
      id, name: id, nodes: [{ id: 'start', type: 'start', data: { type: 'start' } }], edges: [],
    }) as never);
    const { patchMessage } = await import('@/backend/execution/flow/chatMessages');
    await patchMessage(chat, 'first', {});
    expect(outboxEntries(chat)[0]?.why).toBeUndefined();
    await isOver(chat);
    expect(await linesOf(chat)).toEqual(expect.arrayContaining(['Hello', 'Ada: Ada 1', 'Ben: Ben 1']));
  });

  it('is there for a meeting that began without a chat, and stands once in the list', async () => {
    const id = newChat();
    await meetingEngine.create({ id, title: 'From before', openingPrompt: 'What now?', ...plan(['Ada', 'Ben']) });
    await meetingEngine.runToCompletion(id);
    await isOver(id);
    getConversationStates().delete(id);
    const rows = (await chatsInList({}, true)).rows.filter((row) => row.source === 'meeting');
    expect(rows).toEqual([expect.objectContaining({ id, title: 'From before', status: 'completed' })]);
    await has(id, 'meeting:completed');
  });
});
