/** @jest-environment node */
/**
 * What a second opinion takes from the chat it is asked in, and how its answers get back there: nothing after the
 * chosen message goes out, and an answer counts as delivered only once the chat has it saved.
 */
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { FlowRunInput, FlowRunResult } from '@/backend/execution/flow/runFlow';
import type { SharedState } from '@/backend/execution/flow/types';
import type { FlujoChatMessage } from '@/shared/types/chat';
import type { StorageKey } from '@/shared/types/storage';

const beforeSave = jest.fn<void, [string]>();

jest.mock('flujo-factory/team', () => jest.requireActual('../ultrateam/fakeFactoryTeam'), { virtual: true });
jest.mock('@/backend/execution/flow/runFlow', () => ({
  runFlow: async (input: FlowRunInput) => {
    const content = `${input.meetingParticipant!.participantName} says yes.`;
    const answer = { id: `answer-${input.conversationId}`, role: 'assistant', content, timestamp: 2 } as FlujoChatMessage;
    const messages = [...(input.messages ?? []), answer] as FlujoChatMessage[];
    return { status: 'completed', conversationId: input.conversationId!, runId: 'run', outputText: content, messages, sharedState: { messages } as unknown as SharedState } as FlowRunResult;
  },
}));
jest.mock('@/backend/execution/flow/persistConversationState', () => ({
  persistConversationState: async (key: string, state: unknown) => {
    beforeSave(key);
    return jest.requireActual('@/backend/execution/flow/persistConversationState').persistConversationState(key, state);
  },
}));

import { NextRequest } from 'next/server';
import { POST as consultRoute } from '@/app/v1/meetings/consult/route';
import { POST as createRoute } from '@/app/v1/meetings/route';
import { FlowExecutor } from '@/backend/execution/flow/FlowExecutor';
import { withConversationExecutionLock } from '@/backend/execution/flow/conversationExecutionLock';
import { loadConversationState } from '@/backend/execution/flow/loadConversationState';
import { persistConversationState } from '@/backend/execution/flow/persistConversationState';
import { drainSteering } from '@/backend/execution/flow/runSteeringDrain';
import { clearSteeringInbox, peekSteeringMessages } from '@/backend/execution/flow/steeringInbox';
import { meetingEngine } from '@/backend/execution/meeting';
import { buildConsultPromptFromConversation, mirrorAnswersToOriginChat } from '@/backend/execution/meeting/chatConsult';
import { MeetingEngine } from '@/backend/execution/meeting/MeetingEngine';
import { flowService } from '@/backend/services/flow';
import { getMeeting, saveMeeting } from '@/backend/services/meetings/store';

const CHAT = 'chat-origin';
const KEY = `conversations/${CHAT}` as StorageKey;

let dataDir: string;

/** FLUJO after a restart: nothing of the chat is in memory. */
function forget(): void {
  FlowExecutor.conversationStates.delete(CHAT);
  clearSteeringInbox(CHAT);
}

async function saveChat(messages: Array<Partial<FlujoChatMessage> & { id: string }>, more: Partial<SharedState> = {}): Promise<void> {
  await persistConversationState(KEY, {
    trackingInfo: { executionId: 'e', startTime: 1, nodeExecutionTracker: [] }, createdAt: 1, updatedAt: 1,
    conversationId: CHAT, title: 'Transport', flowId: 'flow-one', status: 'completed',
    messages: messages.map((message) => ({ role: 'user', content: message.id, timestamp: 1, ...message })) as FlujoChatMessage[], ...more,
  });
  forget();
}

const savedAnswers = async () => {
  forget();
  return (await loadConversationState(CHAT))!.messages.filter((message) => message.agentMessage).map((message) => message.agentMessage!.senderName);
};
const queuedAnswers = () => peekSteeringMessages(CHAT).map((message) => message.agentMessage!.senderName);
const isDue = async (id: string) => {
  const meeting = (await getMeeting(id))!;
  return (meeting.mirroredSeq ?? -1) < meeting.lastEventSeq;
};

/** A finished second opinion whose answers the chat does not have yet. */
async function answersThatAreDue(): Promise<string> {
  const { id } = await meetingEngine.createConsult({
    conversationId: CHAT, autoStart: false, participants: [{ name: 'One', flowId: 'flow-one' }, { name: 'Two', flowId: 'flow-one' }],
  });
  const chat = (await loadConversationState(CHAT))!;
  const { messages, ...rest } = structuredClone({ ...chat, executionTrace: undefined });
  const { mirroredSeq: _mirroredSeq, ...due } = await meetingEngine.runToCompletion(id);
  await fs.rm(path.join(dataDir, 'db', 'conversation-logs'), { recursive: true, force: true });
  await saveChat(messages, rest);
  await saveMeeting(due);
  return id;
}

beforeEach(async () => {
  dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'flujo-consult-chat-'));
  process.env.FLUJO_DATA_DIR = dataDir;
  beforeSave.mockReset();
  await flowService.saveFlow({
    id: 'flow-one', name: 'flow-one', edges: [],
    nodes: [{ id: 'start', type: 'start', position: { x: 0, y: 0 }, data: { type: 'start', label: 'Start', properties: {} } }],
  });
});

afterEach(async () => {
  forget();
  delete process.env.FLUJO_DATA_DIR;
  await fs.rm(dataDir, { recursive: true, force: true }).catch(() => undefined);
});

describe('what the guests get to read', () => {
  it.each([
    ['an ordinary message', {}],
    ['a message left out of the chat', { disabled: true }],
    ['a message of a step inside', { depth: 1 }],
    ['a notice of FLUJO', { flujoNotice: { kind: 'x' } as unknown as FlujoChatMessage['flujoNotice'] }],
  ])('ends at the chosen message when that is %s', async (_title, kind) => {
    await saveChat([{ id: 'first' }, { id: 'chosen', ...kind }, { id: 'later' }]);
    const { openingPrompt } = await buildConsultPromptFromConversation(CHAT, { upToMessageId: 'chosen' });
    expect(openingPrompt).toContain('first');
    expect(openingPrompt).not.toContain('later');
  });

  it('is nothing at all when the chosen message is not in the chat', async () => {
    await saveChat([{ id: 'first' }]);
    await expect(meetingEngine.createConsult({ conversationId: CHAT, upToMessageId: 'elsewhere', participants: [{ name: 'One', flowId: 'flow-one' }] }))
      .rejects.toMatchObject({ status: 400, message: expect.stringContaining('upToMessageId') });
  });
});

describe('the longest question and message id', () => {
  const guests = [{ name: 'One', flowId: 'flow-one' }, { name: 'Two', flowId: 'flow-one' }];
  const ask = 'q'.repeat(12_000);
  const messageId = 'm'.repeat(256);

  async function send(route: typeof consultRoute, body: Record<string, unknown>) {
    const response = await route(new NextRequest('http://localhost:4200/v1/meetings', {
      method: 'POST', headers: { host: 'localhost:4200', 'content-type': 'application/json' }, body: JSON.stringify(body),
    }));
    return { status: response.status, body: await response.json() };
  }

  it('a question of 12,000 characters is whole in the opening prompt, and a full meeting, a next round and a follow-up still work', async () => {
    await saveChat([{ id: 'first', content: 'c'.repeat(30_000) }]);
    const asked = await send(consultRoute, { conversationId: CHAT, ask, participants: guests });
    expect(asked).toMatchObject({ status: 201 });
    const { id } = asked.body.meeting;
    await meetingEngine.runToCompletion(id);
    await meetingEngine.promoteConsultToMeeting(id, { autoResume: true, direction: ask, maxRounds: 2 });
    await meetingEngine.runToCompletion(id);

    const saved = (await getMeeting(id))!;
    expect(saved).toMatchObject({ status: 'completed', mode: 'meeting', origin: { ask } });
    expect(saved.openingPrompt).toContain(ask);
    const next = await send(createRoute, {
      title: 'What follows', openingPrompt: `Original brief:
${saved.openingPrompt}`, parentMeetingId: id, participants: guests,
    });
    expect(next).toMatchObject({ status: 201, body: { parentMeetingId: id } });
  }, 60_000);

  it('a message id of 256 characters is accepted', async () => {
    await saveChat([{ id: messageId }]);
    const asked = await send(consultRoute, { conversationId: CHAT, upToMessageId: messageId, autoStart: false, participants: guests });
    expect(asked).toMatchObject({ status: 201 });
    expect((await getMeeting(asked.body.meeting.id))!.origin).toMatchObject({ upToMessageId: messageId });
  });

  it.each([['ask', `${ask}q`, 12_000], ['upToMessageId', `${messageId}m`, 256]])('one more in %s is refused in plain words, by the route and by the store', async (field, value, limit) => {
    await saveChat([{ id: messageId }]);
    expect(await send(consultRoute, { conversationId: CHAT, [field]: value, participants: guests }))
      .toEqual({ status: 400, body: { error: `${field} is a text of at most ${limit} characters.` } });
    await expect(meetingEngine.create({ title: 'T', openingPrompt: 'Q', participants: guests, origin: { conversationId: CHAT, [field]: value } }))
      .rejects.toThrow(`origin.${field} must be at most ${limit} characters`);
  });
});

it('a second opinion with an id that is taken answers 409 and leaves the first one as it is', async () => {
  await saveChat([{ id: 'first' }]);
  const ask = (question: string) => consultRoute(new NextRequest('http://localhost:4200/v1/meetings/consult', {
    method: 'POST', headers: { host: 'localhost:4200', 'content-type': 'application/json' },
    body: JSON.stringify({ id: 'mine', conversationId: CHAT, ask: question, autoStart: false, participants: [{ name: 'One', flowId: 'flow-one' }] }),
  }));
  expect((await ask('First?')).status).toBe(201);
  const again = await ask('Second?');
  expect(again.status).toBe(409);
  expect(await again.json()).toEqual({ error: 'Meeting already exists: mine' });
  expect((await getMeeting('mine'))!.origin!.ask).toBe('First?');
});

describe('the answers', () => {
  it('are still due when saving the chat failed, and the next try saves them once', async () => {
    await saveChat([{ id: 'first' }]);
    const id = await answersThatAreDue();
    beforeSave.mockImplementationOnce(() => { throw new Error('disk full'); });
    await expect(mirrorAnswersToOriginChat(id)).rejects.toThrow('disk full');
    expect((await loadConversationState(CHAT))!.messages.map((message) => message.id)).toEqual(['first']);
    await mirrorAnswersToOriginChat(id);
    expect(await savedAnswers()).toEqual(['One', 'Two']);
    expect(await isDue(id)).toBe(false);
  });

  it('do not hold up the meeting for a chat that stays busy, and arrive later', async () => {
    await saveChat([{ id: 'first' }]);
    const id = await answersThatAreDue();
    let done!: () => void;
    const busy = withConversationExecutionLock(CHAT, () => new Promise<void>((resolve) => { done = resolve; }));
    await mirrorAnswersToOriginChat(id, { busyChatWaitMs: 50 });
    expect(await isDue(id)).toBe(true);
    done();
    await busy;
    await mirrorAnswersToOriginChat(id);
    expect(await savedAnswers()).toEqual(['One', 'Two']);
  });

  it('wait for the next turn of a Persona, also over a restart, and arrive once', async () => {
    await saveChat([{ id: 'first' }], { personaTargetId: 'persona_jim' });
    const id = await answersThatAreDue();
    await mirrorAnswersToOriginChat(id);
    expect(queuedAnswers()).toEqual(['One', 'Two']);
    expect(await isDue(id)).toBe(true);

    forget();
    await new MeetingEngine({ isolateProcessRuntime: true }).reconcileInterrupted(id);
    expect(queuedAnswers()).toEqual(['One', 'Two']);

    const state = (await loadConversationState(CHAT))!;
    await drainSteering(state, CHAT, () => undefined);
    await persistConversationState(KEY, state);
    await new MeetingEngine({ isolateProcessRuntime: true }).reconcileInterrupted(id);
    expect(queuedAnswers()).toEqual([]);
    expect(await isDue(id)).toBe(false);
    expect(await savedAnswers()).toEqual(['One', 'Two']);
  });
});
