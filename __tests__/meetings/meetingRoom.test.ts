/** @jest-environment node */
/**
 * A meeting is a chat: it begins with its first message, the person writes into it at any time, and what is said in it
 * stands in the talk.
 */
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import omit from 'lodash/omit';
import type { FlowRunInput, FlowRunResult } from '@/backend/execution/flow/runFlow';
import type { SharedState } from '@/backend/execution/flow/types';
import type { FlujoChatMessage } from '@/shared/types/chat';
import { matterOfEnd, type ChatSetup } from '@/shared/types/chatPage';
import type { MeetingEvent, MeetingPlan, MeetingToolAction } from '@/shared/types/meeting';

interface Turn { name: string; heard: string; said: number; level?: FlowRunInput['requireApproval']; person?: string }
interface Answer { text?: string; actions?: MeetingToolAction[] }

let turns: Turn[] = [];
let answer: (turn: Turn, signal?: AbortSignal) => Promise<Answer> | Answer;

jest.mock('flujo-factory/team', () => jest.requireActual('../ultrateam/fakeFactoryTeam'), { virtual: true });
jest.mock('@/backend/execution/flow/runFlow', () => ({
  runFlow: async (input: FlowRunInput) => {
    const { participantName: name } = input.meetingParticipant!;
    const asked = (input.messages ?? []) as FlujoChatMessage[];
    const { currentStarter } = jest.requireActual<typeof import('@/backend/services/accounts/context')>('@/backend/services/accounts/context');
    const turn = { name, person: currentStarter(), heard: JSON.stringify(asked.map(({ content }) => content)), said: turns.filter((earlier) => earlier.name === name).length, level: input.requireApproval };
    turns.push(turn);
    input.abortSignal?.throwIfAborted();
    const { text = '', actions = [] } = await answer(turn, input.abortSignal);
    const messages = [...asked, { id: `answer-${turns.length}-${name}`, role: 'assistant', content: text, timestamp: Date.now() }] as FlujoChatMessage[];
    const sharedState = { messages, meetingTurn: { ...input.meetingTurn, actions } } as unknown as SharedState;
    return { status: 'completed', conversationId: input.conversationId!, runId: 'run', outputText: text, messages, sharedState } as FlowRunResult;
  },
}));

import { NextRequest } from 'next/server';
import { GET as look } from '@/app/v1/meetings/[meetingId]/route';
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
import { runForAutomationStarter } from '@/backend/services/accounts/context';
import { chatRunOf } from '@/backend/execution/flow/chatWork';
import { withLoggedMessages } from '@/backend/execution/flow/conversationLog';
import { refreshConversationInIndex } from '@/backend/execution/flow/conversationIndex';
import { conversationStateFile } from '@/backend/execution/flow/conversationFiles';
import { copyConversation } from '@/backend/execution/flow/copyConversation';
import { executionEventBus } from '@/backend/execution/flow/engine/ExecutionEventBus';
import { loadConversationState } from '@/backend/execution/flow/loadConversationState';
import { persistConversationState } from '@/backend/execution/flow/persistConversationState';
import { isInModelContext, shownMessages } from '@/backend/execution/flow/shownMessages';
import { meetingEngine } from '@/backend/execution/meeting';
import { meetingEventBus } from '@/backend/services/meetings/MeetingEventBus';
import { levelOfMeeting } from '@/backend/execution/meeting/levelOfMeeting';
import { bringToRoom } from '@/backend/execution/meeting/room/meetingRoom';
import { flowService } from '@/backend/services/flow';
import { readMeetingEvents } from '@/backend/services/meetings/eventLog';
import { getMeeting, saveMeeting } from '@/backend/services/meetings/store';
import { answerMatter } from '@/backend/services/pendingInputs/openMatters';
import { goOnAfterRestart } from '@/backend/services/pendingInputs/goOnAfterRestart';
import { StorageKey } from '@/shared/types/storage';
import { saveItem } from '@/utils/storage/backend';
import { getWorkspaceDbDir } from '@/utils/workspace';
import { goneProcess } from '../helpers/goneProcess';
import { afterPowerLoss } from '../helpers/powerLoss';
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
const voicesOf = async (chat: string) => (await roomOf(chat)).messages
  .flatMap(({ content, agentMessage }) => (agentMessage ? [`${agentMessage.senderName}: ${content}`] : []));
const isAtRest = async (chat: string) => chatRunOf(chat) === undefined && ['completed', 'cancelled', 'error'].includes((await getMeeting(chat))?.status ?? '')
  && (await roomOf(chat)).status !== 'running' && !meetingEngine.isRunning(chat);
const isOver = (chat: string) => waitUntil(() => isAtRest(chat));
/** Whoever this is true for thinks until the test lets them answer, or until the meeting is stopped. */
const holdBack = (isHeld: (turn: Turn) => boolean) => {
  const letAnswer = new Map<string, () => void>();
  answer = (turn, signal) => {
    const words = { text: `${turn.name} ${turn.said + 1}` };
    return !isHeld(turn) ? words : new Promise((resolve, reject) => {
      signal!.throwIfAborted();
      signal!.addEventListener('abort', () => reject(new Error('stopped')));
      letAnswer.set(turn.name, () => resolve(words));
    });
  };
  return letAnswer;
};
const names = () => turns.map(({ name }) => name);
const stop = async (chat: string) => {
  await stopWork(chat, { run: chatRunOf(chat)!.id, messages: [] });
  await isOver(chat);
  turns = [];
  answer = ({ name }) => ({ text: `${name} is back` });
};
const goOn = async (chat: string, rounds?: number) => {
  await meetingEngine.resume(chat, undefined, { maxRounds: rounds });
  await isOver(chat);
};
const seatOf = async (chat: string, id: string) => (await getMeeting(chat))?.participants.find((seat) => seat.id === id);
const changePlan = (chat: string, change: (meeting: MeetingPlan) => Partial<MeetingPlan>) =>
  changeSetupOfChat(chat, (now) => ({ ...now, meeting: { ...now.meeting!, ...change(now.meeting!) } }));
const takeOut = (chat: string, id: string) => changePlan(chat, ({ participants }) => ({ participants: participants.filter((seat) => seat.id !== id) }));
const putIn = (chat: string, name: string) => changePlan(chat, ({ participants }) => ({ participants: [...participants, ...plan([name]).participants] }));
/** Does something at the last moment before the next round begins, or before the meeting ends. */
const rightBefore = (step: 'executeRound' | 'finalize', act: () => Promise<unknown>) => {
  const engine = meetingEngine as unknown as Record<typeof step, (...what: unknown[]) => Promise<unknown>>;
  const real = engine[step].bind(meetingEngine);
  jest.spyOn(engine, step).mockImplementationOnce(async (...what) => {
    await act();
    return real(...what);
  });
};
/** The chat of the meeting as a FLUJO left it that was killed while the meeting worked. */
const saveAsCutOff = async (chat: string) => {
  const file = path.join(getWorkspaceDbDir(), 'conversations', `${chat}.json`);
  const room = JSON.parse(await fs.readFile(file, 'utf8')) as SharedState;
  Object.assign(room, { status: 'running', recovery: { ...room.recovery, classification: 'running', terminalAt: undefined, ownerId: 'gone', owner: goneProcess(1) } });
  await fs.writeFile(file, JSON.stringify(room));
  getConversationStates().clear();
  await refreshConversationInIndex(chat);
};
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

  describe('that works for one person', () => {
    const sendAs = (person: string, chat: string, clientId: string, text: string, more: object = {}) =>
      sendMessage(chat, { clientId, text, when: 'now', ...more }, person);
    const heardBy = (person: string, words: string) => turns.some((turn) => turn.person === person && turn.heard.includes(words));
    let chat: string;
    let letAnswer: Map<string, () => void>;
    beforeEach(async () => {
      chat = newChat();
      letAnswer = holdBack(({ said }) => !said);
      await sendAs('ben', chat, 'first', 'Plan the party', { setup: setupWith(plan(['Ada', 'Ben'], { policy: { maxRounds: 2 } })) });
      await waitUntil(() => letAnswer.size === 2);
    });
    const letAllAnswer = () => letAnswer.forEach((go) => go());

    it('brings what somebody else writes into rounds of their own, and what the same person writes at once', async () => {
      await sendAs('cleo', chat, 'cleos', 'Look into the cellar');
      await sendAs('ben', chat, 'bens', 'It is a surprise');
      await waitUntil(() => outboxEntries(chat).length === 1);
      expect(outboxEntries(chat)).toMatchObject([{ clientId: 'cleos' }]);
      letAllAnswer();
      await waitUntil(() => heardBy('cleo', 'Look into the cellar'));
      await isOver(chat);
      expect(heardBy('ben', 'It is a surprise')).toBe(true);
      expect(heardBy('ben', 'Look into the cellar')).toBe(false);
    });

    it('takes a wish without words from everybody at once, and lets a topic of somebody else wait', async () => {
      const group = runForAutomationStarter('cleo', () =>
        meetingEngine.hear(chat, { group: { participantIds: ['ada', 'ben'], topic: 'The cellar', maxRounds: 1 } }));
      await runForAutomationStarter('cleo', () => meetingEngine.hear(chat, { motion: { kind: 'followup' } }));
      const said = async (type: MeetingEvent['type']) => (await readMeetingEvents(chat)).filter((event) => event.type === type).length;
      expect([await said('motion:opened'), await said('breakout:queued')]).toEqual([1, 0]);
      letAllAnswer();
      await group;
      await isOver(chat);
      expect(await said('breakout:queued')).toBe(1);
      expect(heardBy('cleo', 'The cellar')).toBe(true);
      expect(heardBy('ben', 'The cellar')).toBe(false);
    });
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
      signal!.throwIfAborted();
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
    await waitUntil(async () => (await getMeeting(chat))!.status === 'cancelled');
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

  it('lets everybody ask as it was chosen for the meeting, and from the next round on as it is chosen then', async () => {
    const chat = newChat();
    await send(chat, 'first', 'Which name fits best?', { setup: { ...setupWith(plan(['Ada', 'Ben'])), level: 'matters' } });
    await isOver(chat);
    expect(turns.map(({ level }) => level)).toEqual(['matters', 'matters']);
    expect((await setupOfChat(chat, await roomOf(chat))).level).toBe('matters');
    await changeSetupOfChat(chat, (now) => ({ ...now, level: 'ask' }));
    expect((await setupOfChat(chat, await roomOf(chat))).level).toBe('ask');
    turns = [];
    await send(chat, 'second', 'And now?');
    await waitUntil(() => turns.length === 2);
    await isOver(chat);
    expect(turns.map(({ level }) => level)).toEqual(['ask', 'ask']);
  });

  it.each(['the meeting', 'the chat it began in'])('asks before every tool while %s cannot be read', async (which) => {
    const [origin, id] = [newChat(), newChat()];
    await createChat(origin, { answerer: { kind: 'ai', id: '', name: '' }, apps: [], level: which === 'the meeting' ? 'never' : 'ask' }, 'Plan the summer party');
    if (which === 'the meeting') await createChat(id, { ...setupWith(plan(['Ada'])), level: 'ask' }, 'The menu');
    const meeting = { id, origin: { conversationId: origin } };
    expect(await levelOfMeeting(meeting)).toBe('ask');
    expect(await levelOfMeeting({ id: newChat() })).toBe('never');
    getConversationStates().clear();
    await fs.writeFile(conversationStateFile(which === 'the meeting' ? id : origin), '{"conversationId":"');
    expect(await levelOfMeeting(meeting)).toBe('ask');
  });

  it('gives a copy of its talk what counted for it, also when only the chat it began in says when it asks', async () => {
    const [origin, id] = [newChat(), newChat()];
    await createChat(origin, { answerer: { kind: 'ai', id: '', name: '' }, apps: [], level: 'matters' }, 'Plan the summer party');
    await meetingEngine.create({ id, title: 'The menu', openingPrompt: 'What do we eat?', origin: { conversationId: origin }, ...plan(['Ada', 'Ben']) });
    await meetingEngine.runToCompletion(id);
    await isOver(id);
    const room = await withLoggedMessages(await roomOf(id));
    const copy = await copyConversation(room, shownMessages(room));
    expect((await setupOfChat(copy, await roomOf(copy))).level).toBe('matters');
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
    const told = toApiMessages(copy.messages);
    expect(told.map(({ content }) => content))
      .toEqual(expect.arrayContaining(['Which name fits best?', '[Ada in the meeting]\nAda 1', '[Ben in the meeting]\nBen 1']));
    expect(new Set(told.flatMap(Object.keys))).toEqual(new Set(['role', 'content']));
  });

  it('keeps out of the copy for an AI what only some of the meeting heard, and still shows it to the person', async () => {
    const chat = newChat();
    answer = ({ name, said, heard }) => {
      if (heard.includes('talk among yourselves now')) return { text: `${name} whispers ${said}` };
      return said || name !== 'Ada' ? { text: `${name} speaks up` } : {
        text: 'Ada speaks up',
        actions: [
          { type: 'private-message', to: ['Ben'], content: 'Cleo must not know' },
          { type: 'request-breakout', participants: ['Ben'], topic: 'The price', maxRounds: 2 },
        ],
      };
    };
    await send(chat, 'first', 'Buy or rent?', { setup: setupWith(plan(['Ada', 'Ben', 'Cleo'])) });
    await isOver(chat);
    await meetingEventBus.emit(chat, { type: 'private-note', audience: [], content: 'Only for me', eventId: `${chat}:note` });
    await bringToRoom(chat);

    const room = await withLoggedMessages(await roomOf(chat));
    const copy = await withLoggedMessages((await loadConversationState(await copyConversation(room, shownMessages(room))))!);
    const shown = JSON.stringify(shownMessages(copy));
    const heard = JSON.stringify(toApiMessages(shownMessages(copy).filter(isInModelContext)));
    for (const secret of ['Cleo must not know', 'Ada whispers 1', 'Only for me']) {
      expect(shown).toContain(secret);
      expect(heard).not.toContain(secret);
    }
    for (const known of ['Ada speaks up', 'Ada whispers 2']) expect(heard).toContain(known);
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

  it('begins without somebody who was deleted meanwhile, and says so', async () => {
    const chat = newChat();
    const getFlow = jest.mocked(flowService.getFlow).getMockImplementation()!;
    jest.mocked(flowService.getFlow).mockImplementation(async (id: string) => (id === 'flow-Ben' ? null as never : getFlow(id)));
    const setup = setupWith(plan(['Ada', 'Ben', 'Cleo'], { moderatorParticipantId: 'ben', policy: { maxRounds: 1, moderatorMode: 'bookends' } }));
    await send(chat, 'first', 'Which name?', { setup });
    await isOver(chat);
    expect(names()).toEqual(['Ada', 'Cleo']);
    expect((await roomOf(chat)).messages.flatMap(({ meetingEvent }) => (meetingEvent?.type === 'participant:error' ? [meetingEvent] : [])))
      .toEqual([expect.objectContaining({ participantName: 'Ben', errorCode: 'gone' })]);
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

describe('a meeting that goes on after it was stopped', () => {
  const stopped = async (members: string[], isHeld: (turn: Turn) => boolean, maxRounds: number, asked: number) => {
    const chat = newChat();
    holdBack(isHeld);
    await send(chat, 'first', 'Which name?', { setup: setupWith(plan(members, { policy: { maxRounds } })) });
    await waitUntil(() => turns.length === asked);
    await waitUntil(async () => (await voicesOf(chat)).length === asked - turns.filter(isHeld).length);
    await stop(chat);
    return chat;
  };

  it('asks only whoever has not answered yet', async () => {
    const chat = await stopped(['Ada', 'Ben'], ({ name }) => name === 'Ben', 1, 2);
    await goOn(chat);
    expect(names()).toEqual(['Ben']);
    expect(await voicesOf(chat)).toEqual(['Ada: Ada 1', 'Ben: Ben is back']);
    expect(await getMeeting(chat)).toMatchObject({ status: 'completed', roundNumber: 1 });
  });

  it('brings the last round to its end without another one', async () => {
    const chat = await stopped(['Ada', 'Ben', 'Cleo'], ({ name, said }) => said === 1 && name !== 'Ada', 2, 6);
    await goOn(chat);
    expect(names().sort()).toEqual(['Ben', 'Cleo']);
    expect(await getMeeting(chat)).toMatchObject({ status: 'completed', roundNumber: 2 });
  });

  it('holds the rounds that are left after the one that was stopped', async () => {
    const chat = await stopped(['Ada', 'Ben'], ({ name }) => name === 'Ben', 3, 2);
    await goOn(chat);
    expect(names()).toEqual(['Ben', 'Ada', 'Ben', 'Ada', 'Ben']);
  });

  /** The power goes while Ben thinks about his first answer and Ada has given hers. */
  async function powerLossInRound(maxRounds: number, person?: string) {
    const chat = newChat();
    holdBack(({ name }) => name === 'Ben');
    await sendMessage(chat, { clientId: 'first', text: 'Which name?', when: 'now', setup: setupWith(plan(['Ada', 'Ben'], { policy: { maxRounds } })) }, person);
    await waitUntil(async () => (await linesOf(chat)).includes('Ada: Ada 1'));
    const restarted = await afterPowerLoss(chat, `${dataDir}-later`);
    turns = [];
    answer = ({ name }) => ({ text: `${name} is back` });
    return { chat, restarted };
  }

  it.each([
    ['in the middle of its work', 'ben', async () => (await powerLossInRound(2, 'ben')).chat],
    ['before it could start', 'ben', async () => {
      const id = newChat();
      await runForAutomationStarter('ben', () => meetingEngine.create({ id, title: 'Names', openingPrompt: 'Which name?', ...plan(['Ada', 'Ben']) }, { startsByItself: true }));
      return id;
    }],
    ['in the middle of work nobody signed in for', undefined, async () => (await powerLossInRound(2)).chat],
  ])('goes on for the same person when it was cut off %s and somebody else opens it', async (_when, person, cutOff) => {
    const chat = await cutOff();
    const opened = await runForAutomationStarter('cleo', () =>
      look(new NextRequest(`http://localhost:4200/v1/meetings/${chat}`), { params: Promise.resolve({ meetingId: chat }) }));
    expect(opened.status).toBe(200);
    const ended = await meetingEngine.runToCompletion(chat);
    expect([ended.status, ended.startedBy]).toEqual(['completed', person]);
    expect(new Set(turns.map((turn) => turn.person))).toEqual(new Set([person]));
  });

  it('goes on by itself after a restart of FLUJO, holds the rounds that are left and asks nobody twice', async () => {
    const { chat, restarted } = await powerLossInRound(2);
    await restarted.healMeetings();
    expect(await restarted.runToCompletion(chat)).toMatchObject({ status: 'completed', roundNumber: 2 });
    expect(names()).toEqual(['Ben', 'Ada', 'Ben']);
  });

  it.each([
    ['work is not to go on after a restart', async () => saveItem(StorageKey.SPEECH_SETTINGS, { goOnAfterRestart: false })],
    ['whoever has not answered yet may have changed something', async (chat: string) => {
      const { conversationId } = (await seatOf(chat, 'ben'))!;
      const call = { id: 'call-1', type: 'function', function: { name: 'write_file', arguments: '{}' } };
      await persistConversationState(`conversations/${conversationId}` as StorageKey, {
        conversationId, title: 'Ben', flowId: 'flow-Ben', status: 'running', createdAt: 1, updatedAt: 1,
        meetingParticipant: { protocolVersion: 1, meetingId: chat, participantId: 'ben', participantName: 'Ben', role: 'participant' },
        trackingInfo: { executionId: 'e', startTime: 1, nodeExecutionTracker: [] },
        messages: [{ id: 'began', role: 'assistant', content: null, tool_calls: [call], timestamp: 1 }] as FlujoChatMessage[],
      });
    }],
  ])('waits for the person after a restart when %s, and then asks only whoever has not answered yet', async (_why, happened) => {
    const { chat, restarted } = await powerLossInRound(1);
    await happened(chat);
    await restarted.healMeetings();
    expect(await getMeeting(chat)).toMatchObject({ status: 'error', errorCode: 'round-cut-off' });
    expect(names()).toEqual([]);
    await restarted.resume(chat);
    expect(await restarted.runToCompletion(chat)).toMatchObject({ status: 'completed', roundNumber: 1 });
    expect(names()).toEqual(['Ben']);
  });

  it('is left to its meeting when the work after a restart is looked for', async () => {
    const chat = newChat();
    await send(chat, 'first', 'Which name?', { setup: setupWith(plan(['Ada', 'Ben'])) });
    await isOver(chat);
    await saveAsCutOff(chat);

    await goOnAfterRestart({ full: true });
    expect(await roomOf(chat)).toMatchObject({ status: 'error', recovery: { classification: 'interrupted' } });
    await bringToRoom(chat);
    expect(await roomOf(chat)).toMatchObject({ status: 'completed' });
    expect(names()).toEqual(['Ada', 'Ben']);
  });

  describe('right after a restart, while the run from before still holds the meeting', () => {
    async function justRestarted(chat: string) {
      holdBack(({ name }) => name === 'Ben');
      await send(chat, 'first', 'Which name?', { setup: setupWith(plan(['Ada', 'Ben'])) });
      await waitUntil(async () => (await linesOf(chat)).includes('Ada: Ada 1'));
      const restarted = await afterPowerLoss(chat, `${dataDir}-later`);
      const cutOff = (await getMeeting(chat))!;
      await saveMeeting({ ...cutOff, personaReservationIntent: { ...cutOff.personaReservationIntent!, expiresAt: Date.now() + 500 } });
      turns = [];
      answer = ({ name }) => ({ text: `${name} is back` });
      return restarted;
    }

    it('is at work in the list all the time, also when somebody opens it, until the round has ended', async () => {
      const chat = newChat();
      const restarted = await justRestarted(chat);
      const inList = async () => {
        await goOnAfterRestart({ full: true });
        const { groups } = await chatsInList({}, false);
        return Object.entries(groups).flatMap(([group, rows]) => rows.some(({ id }) => id === chat) ? [group] : []);
      };
      await saveAsCutOff(chat);
      expect(await inList()).toEqual(['working']);
      await roomOf(chat);
      expect(await inList()).toEqual(['working']);
      await waitUntil(async () => ((await getMeeting(chat))!.personaReservationIntent?.expiresAt ?? 0) < Date.now());
      await restarted.healMeetings();
      await waitUntil(async () => (await roomOf(chat)).status !== 'running');
      expect(await inList()).not.toContain('working');
    });

    it('goes on by itself as soon as the meeting is free, also when FLUJO looked before that', async () => {
      const chat = newChat();
      const restarted = await justRestarted(chat);
      await restarted.healMeetings();
      expect(names()).toEqual([]);
      await waitUntil(async () => (await getMeeting(chat))!.status === 'completed', { waitingFor: 'the end of the round' });
      expect(names()).toEqual(['Ben']);
    });

    it('goes on as soon as the meeting is free', async () => {
      const chat = newChat();
      const restarted = await justRestarted(chat);
      await restarted.resume(chat);
      expect(await restarted.runToCompletion(chat)).toMatchObject({ status: 'completed', roundNumber: 1 });
      expect(names()).toEqual(['Ben']);
    });

    it('answers what the person writes', async () => {
      const chat = newChat();
      const restarted = await justRestarted(chat);
      await restarted.hear(chat, { message: { id: 'later', content: 'And a short one?' } });
      expect(await restarted.runToCompletion(chat)).toMatchObject({ status: 'completed' });
      expect(names().sort()).toEqual(['Ada', 'Ben', 'Ben']);
    });
  });

  it('says each time why somebody could not answer', async () => {
    const chat = newChat();
    let reason = 'no key';
    answer = ({ name }, signal) => {
      if (name === 'Ben') throw new Error(reason);
      return new Promise((_resolve, reject) => signal!.addEventListener('abort', () => reject(new Error('stopped'))));
    };
    await send(chat, 'first', 'Which name?', { setup: setupWith(plan(['Ada', 'Ben'])) });
    await waitUntil(async () => (await seatOf(chat, 'ben'))?.status === 'error');
    await stop(chat);
    reason = 'no money';
    answer = ({ name }) => {
      if (name === 'Ben') throw new Error(reason);
      return { text: 'Ada is back' };
    };
    await goOn(chat);
    expect((await roomOf(chat)).messages.flatMap(({ meetingEvent }) => (meetingEvent?.type === 'participant:error' ? [meetingEvent.error] : []))).toEqual(['no key', 'no money']);
  });

  it('says in the list why it could not finish, and nobody can start it as if it was a chat', async () => {
    const chat = newChat();
    answer = () => { throw new Error('no money'); };
    await send(chat, 'first', 'Which name?', { setup: setupWith(plan(['Ada', 'Ben'])) });
    await isOver(chat);
    const failed = { status: 'error', lastError: { code: 'all-failed' }, recovery: { classification: 'retryable_failure' } };
    expect(await roomOf(chat)).toMatchObject(failed);
    for (const action of ['retry', 'put-away']) expect(await answerMatter(matterOfEnd(chat), { action }, true)).toBeUndefined();
    expect(await roomOf(chat)).toMatchObject(failed);
  });

  it('rests, without an error, until the person lets it go on', async () => {
    const chat = newChat();
    await send(chat, 'first', 'Which name?', { setup: setupWith(plan(['Ada', 'Ben'])) });
    await isOver(chat);
    await saveMeeting({ ...(await getMeeting(chat))!, status: 'paused' });
    await bringToRoom(chat);
    expect(await roomOf(chat)).toMatchObject({ status: 'error', lastError: { code: 'rests' } });
  });

  it('goes on also when the person wants that in the moment it ends', async () => {
    const chat = newChat();
    const bringAnswers = meetingEngine.bringAnswersToChat.bind(meetingEngine);
    let again: Promise<unknown> | undefined;
    jest.spyOn(meetingEngine, 'bringAnswersToChat').mockImplementation(async (id) => {
      if (!again && !meetingEngine.isRunning(id)) {
        again = meetingEngine.resume(id);
        await waitUntil(async () => Boolean((await getMeeting(id))?.personaReservationIntent));
        for (let looks = 0; looks < 10; looks += 1) await getMeeting(id);
      }
      await bringAnswers(id);
    });
    await send(chat, 'first', 'Which name?', { setup: setupWith(plan(['Ada', 'Ben'])) });
    await waitUntil(() => turns.length === 4);
    await again;
    await isOver(chat);
    expect(await roomOf(chat)).toMatchObject({ status: 'completed' });
    expect(await voicesOf(chat)).toEqual(['Ada: Ada 1', 'Ben: Ben 1', 'Ada: Ada 2', 'Ben: Ben 2']);
  });

  it('finishes the same round when it is stopped and goes on twice', async () => {
    const chat = await stopped(['Ada', 'Ben'], ({ name }) => name === 'Ben', 1, 2);
    holdBack(() => true);
    await meetingEngine.resume(chat);
    await waitUntil(() => turns.length === 1);
    await stop(chat);
    await goOn(chat);
    expect(names()).toEqual(['Ben']);
    expect(await getMeeting(chat)).toMatchObject({ status: 'completed', roundNumber: 1 });
  });
});

describe('what the person changes and writes while a round goes on', () => {
  const begun = async (members: string[], isHeld: (turn: Turn) => boolean, maxRounds = 1) => {
    const chat = newChat();
    const letAnswer = holdBack(isHeld);
    await send(chat, 'first', 'Which name?', { setup: setupWith(plan(members, { policy: { maxRounds } })) });
    await waitUntil(() => turns.length === members.length);
    return { chat, letAnswer };
  };

  it('keeps the new name of somebody who is answering', async () => {
    const { chat, letAnswer } = await begun(['Ada', 'Ben'], ({ name }) => name === 'Ben');
    await changePlan(chat, ({ participants }) => ({ participants: participants.map((seat) => (seat.id === 'ben' ? { ...seat, name: 'Benjamin' } : seat)) }));
    letAnswer.get('Ben')!();
    await isOver(chat);
    expect((await seatOf(chat, 'ben'))!.name).toBe('Benjamin');
  });

  it('keeps somebody who was taken out and put back', async () => {
    const { chat, letAnswer } = await begun(['Ada', 'Ben'], ({ said }) => !said, 2);
    await takeOut(chat, 'ben');
    await putIn(chat, 'Ben');
    for (const answers of letAnswer.values()) answers();
    await isOver(chat);
    expect(await seatOf(chat, 'ben')).toMatchObject({ status: 'idle' });
    expect(names()).toEqual(['Ada', 'Ben', 'Ada', 'Ben']);
  });

  it.each(['this', 'an earlier'])('asks somebody again who could not answer in %s round and was taken out and put back', async (which) => {
    let hasKey = false;
    const letAda: Array<() => void> = [];
    answer = ({ name, said }) => {
      if (name === 'Ada') return new Promise((resolve) => { letAda.push(() => resolve({ text: `Ada ${said + 1}` })); });
      if (!hasKey) throw new Error('no key');
      return { text: 'Ben has a key now' };
    };
    const chat = newChat();
    await send(chat, 'first', 'Which name?', { setup: setupWith(plan(['Ada', 'Ben'], { policy: { maxRounds: 3 } })) });
    await waitUntil(async () => (await seatOf(chat, 'ben'))?.status === 'error');
    if (which === 'an earlier') {
      letAda[0]();
      await waitUntil(() => letAda.length === 2);
    }
    hasKey = true;
    await takeOut(chat, 'ben');
    await putIn(chat, 'Ben');
    letAda.at(-1)!();
    await waitUntil(async () => (await voicesOf(chat)).includes('Ben: Ben has a key now'));
    expect(await seatOf(chat, 'ben')).toMatchObject({ status: expect.not.stringMatching('error') });
    expect((await seatOf(chat, 'ben'))!.error).toBeUndefined();
    await meetingEngine.cancel(chat);
    for (const answers of letAda) answers();
    await isOver(chat);
  });

  it('does not ask somebody any more who was taken out right before the next round', async () => {
    const { chat, letAnswer } = await begun(['Ada', 'Ben'], ({ said }) => !said, 2);
    rightBefore('executeRound', () => takeOut(chat, 'ben'));
    for (const answers of letAnswer.values()) answers();
    await isOver(chat);
    expect(names()).toEqual(['Ada', 'Ben', 'Ada']);
    expect(await seatOf(chat, 'ben')).toMatchObject({ status: 'left' });
  });

  it('asks whoever comes instead of the only one who is left', async () => {
    const { chat, letAnswer } = await begun(['Ada', 'Ben'], ({ name, said }) => name !== 'Cleo' && !said, 2);
    rightBefore('executeRound', async () => {
      await putIn(chat, 'Cleo');
      await takeOut(chat, 'ada');
      await takeOut(chat, 'ben');
    });
    for (const answers of letAnswer.values()) answers();
    await isOver(chat);
    expect(names()).toEqual(['Ada', 'Ben', 'Cleo']);
  });

  it('ends when nobody is left right before the next round', async () => {
    const { chat, letAnswer } = await begun(['Ada', 'Ben'], ({ said }) => !said, 2);
    rightBefore('executeRound', async () => {
      await takeOut(chat, 'ada');
      await takeOut(chat, 'ben');
    });
    for (const answers of letAnswer.values()) answers();
    await isOver(chat);
    expect(names()).toEqual(['Ada', 'Ben']);
    expect(await getMeeting(chat)).toMatchObject({ status: 'completed', roundNumber: 1 });
  });

  it('brings the message to somebody who comes at the moment the meeting ends', async () => {
    const chat = newChat();
    await send(chat, 'first', 'Which name?', { setup: setupWith(plan(['Ada', 'Ben'])) });
    await isOver(chat);
    turns = [];
    rightBefore('finalize', () => putIn(chat, 'Cleo'));
    await send(chat, 'second', 'Is that short?');
    await waitUntil(() => turns.length > 0);
    await isOver(chat);
    expect(names()).toEqual(['Ada', 'Ben', 'Cleo']);
    expect(turns[2].heard).toContain('Is that short?');
  });

  it('brings a message in the last round to whoever it is for, also after their answer', async () => {
    const { chat, letAnswer } = await begun(['Ada', 'Ben'], ({ name }) => name === 'Ben');
    await waitUntil(async () => (await linesOf(chat)).includes('Ada: Ada 1'));
    await send(chat, 'second', 'Ada, why that one?', { to: { id: 'ada', name: 'Ada' } });
    await waitUntil(async () => (await linesOf(chat)).includes('Ada, why that one?'));
    letAnswer.get('Ben')!();
    await isOver(chat);
    expect(names()).toEqual(['Ada', 'Ben', 'Ada']);
    expect(turns[2].heard).toContain('Ada, why that one?');
  });

  it('brings a message in the last round to everybody', async () => {
    const { chat, letAnswer } = await begun(['Ada', 'Ben'], ({ name, said }) => name === 'Ben' && !said);
    await waitUntil(async () => (await linesOf(chat)).includes('Ada: Ada 1'));
    await send(chat, 'second', 'It has to be short');
    await waitUntil(async () => (await linesOf(chat)).includes('It has to be short'));
    letAnswer.get('Ben')!();
    await isOver(chat);
    expect(turns.slice(2).every(({ heard }) => heard.includes('It has to be short'))).toBe(true);
    expect(names().slice(2)).toEqual(['Ada', 'Ben']);
  });
});

describe('how long a meeting goes on', () => {
  it('holds the rounds the person asks for once, and keeps the number that is set', async () => {
    const chat = newChat();
    await send(chat, 'first', 'Which name?', { setup: setupWith(plan(['Ada', 'Ben'], { policy: { maxRounds: 3 } })) });
    await isOver(chat);
    turns = [];
    await goOn(chat, 1);
    expect(names()).toEqual(['Ada', 'Ben']);
    expect((await getMeeting(chat))!.policy.maxRounds).toBe(3);
  });

  it('lets as many work at once as the computer can when the person takes their number away', async () => {
    const chat = newChat();
    await send(chat, 'first', 'Which name?', { setup: setupWith(plan(['Ada', 'Ben'], { policy: { maxRounds: 1, concurrencyLimit: 2, finishThreshold: 'unanimous' } })) });
    await isOver(chat);
    await changePlan(chat, ({ policy }) => ({ policy: omit(policy, 'concurrencyLimit') }));
    const { policy } = (await getMeeting(chat))!;
    expect(policy).toMatchObject({ maxRounds: 1, finishThreshold: 'unanimous' });
    expect(policy).not.toHaveProperty('concurrencyLimit');
  });

  it('answers a message after the end in one round', async () => {
    const chat = newChat();
    await send(chat, 'first', 'Which name?', { setup: setupWith(plan(['Ada', 'Ben'], { policy: { maxRounds: 3 } })) });
    await isOver(chat);
    turns = [];
    await send(chat, 'second', 'Is that short?');
    await waitUntil(() => turns.length > 0);
    await isOver(chat);
    expect(names()).toEqual(['Ada', 'Ben']);
  });

  it('does not bring back who left by themselves when the person changes a setting', async () => {
    const chat = newChat();
    answer = ({ name }) => ({ text: `${name} speaks`, actions: name === 'Ben' ? [{ type: 'control', action: 'leave' }] : [] });
    const told = jest.spyOn(executionEventBus, 'change');
    await send(chat, 'first', 'Which name?', { setup: setupWith(plan(['Ada', 'Ben'])) });
    await isOver(chat);
    expect(told).toHaveBeenCalledWith(chat, expect.objectContaining({
      type: 'setup', setup: expect.objectContaining({ meeting: expect.objectContaining({ participants: [expect.objectContaining({ id: 'ada' })] }) }),
    }));
    await meetingEngine.changePlan(chat, plan(['Ada', 'Ben'], { policy: { maxRounds: 2 } }));
    expect(await seatOf(chat, 'ben')).toMatchObject({ status: 'left' });
    turns = [];
    await goOn(chat);
    expect(names()).toEqual(['Ada', 'Ada']);
  });

  it.each([
    ['somebody', 'one-failed', { errorStrategy: 'fail-fast' as const }],
    ['nobody', 'all-failed', {}],
  ])('says in words of its own that %s could not answer', async (_who, errorCode, policy) => {
    const chat = newChat();
    answer = ({ name }) => {
      if (name === 'Ben' || errorCode === 'all-failed') throw new Error('raw words of a provider');
      return { text: 'I can.' };
    };
    await send(chat, 'first', 'Which name?', { setup: setupWith(plan(['Ada', 'Ben'], { policy: { maxRounds: 1, ...policy } })) });
    await isOver(chat);
    expect(await getMeeting(chat)).toMatchObject({ status: 'error', errorCode });
  });
});
