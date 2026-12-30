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
import type { Model } from '@/shared/types/model';
import type { StorageKey } from '@/shared/types/storage';

const beforeSave = jest.fn<void, [string]>();
const mockRuns: FlowRunInput[] = [];

jest.mock('flujo-factory/team', () => jest.requireActual('../ultrateam/fakeFactoryTeam'), { virtual: true });
jest.mock('@/backend/execution/flow/runFlow', () => ({
  runFlow: async (input: FlowRunInput) => {
    mockRuns.push(input);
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
import { GET as listRoute, POST as createRoute } from '@/app/v1/meetings/route';
import { PATCH as changeRoute } from '@/app/v1/meetings/[meetingId]/route';
import { FlowExecutor } from '@/backend/execution/flow/FlowExecutor';
import { emptyConversationTrash, moveConversationToTrash } from '@/backend/execution/flow/conversationTrash';
import { withConversationExecutionLock } from '@/backend/execution/flow/conversationExecutionLock';
import { loadConversationState } from '@/backend/execution/flow/loadConversationState';
import { persistConversationState } from '@/backend/execution/flow/persistConversationState';
import { drainSteering } from '@/backend/execution/flow/runSteeringDrain';
import { clearSteeringInbox, peekSteeringMessages } from '@/backend/execution/flow/steeringInbox';
import { meetingEngine } from '@/backend/execution/meeting';
import { buildConsultPromptFromConversation, mirrorAnswersToOriginChat } from '@/backend/execution/meeting/chatConsult';
import { MeetingEngine } from '@/backend/execution/meeting/MeetingEngine';
import { bestOtherModel } from '@/backend/execution/meeting/anotherAI';
import { flowService } from '@/backend/services/flow';
import { modelService } from '@/backend/services/model';
import { savedLevel } from '@/backend/execution/flow/approvalSetting';
import { folderOfChat } from '@/backend/services/projects/chatFolder';
import { addProject, bindChatProject } from '@/backend/services/projects/projectStore';
import { meetingEventBus } from '@/backend/services/meetings/MeetingEventBus';
import { getMeeting, saveMeeting } from '@/backend/services/meetings/store';
import { runForAutomationStarter } from '@/backend/services/accounts/context';
import { waitUntil } from '../helpers/waitFor';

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
  return (await loadConversationState(CHAT))!.messages.filter((message) => message.agentMessage?.kind === 'opinion').map((message) => message.agentMessage!.senderName);
};
const queuedAnswers = () => peekSteeringMessages(CHAT).filter((message) => message.agentMessage!.kind === 'opinion').map((message) => message.agentMessage!.senderName);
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
  await fs.rm(path.join(dataDir, 'db', 'conversation-logs'), { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  await saveChat(messages, rest);
  await saveMeeting(due);
  return id;
}

beforeEach(async () => {
  dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'flujo-consult-chat-'));
  process.env.FLUJO_DATA_DIR = dataDir;
  beforeSave.mockReset();
  mockRuns.length = 0;
  await flowService.saveFlow({
    id: 'flow-one', name: 'flow-one', edges: [],
    nodes: [{ id: 'start', type: 'start', position: { x: 0, y: 0 }, data: { type: 'start', label: 'Start', properties: {} } }],
  });
});

afterEach(async () => {
  forget();
  delete process.env.FLUJO_DATA_DIR;
  await fs.rm(dataDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }).catch(() => undefined);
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

  it('is nothing that only some of a meeting heard', async () => {
    await saveChat([{ id: 'first' }, { id: 'whispered', notForAll: true }, { id: 'last' }]);
    const { openingPrompt } = await buildConsultPromptFromConversation(CHAT);
    expect(openingPrompt).toContain('last');
    expect(openingPrompt).not.toContain('whispered');
  });

  it('is as much as fits of a chat that is one long message', async () => {
    await saveChat([{ id: 'only', content: 'x'.repeat(1_000) }]);
    const { openingPrompt } = await buildConsultPromptFromConversation(CHAT, { maxCharacters: 400 });
    expect(/x+/.exec(openingPrompt.split('[User]')[1])![0].length).toBeGreaterThan(380);
  });

  it('is nothing at all when the chosen message is not in the chat', async () => {
    await saveChat([{ id: 'first' }]);
    await expect(meetingEngine.createConsult({ conversationId: CHAT, upToMessageId: 'elsewhere', participants: [{ name: 'One', flowId: 'flow-one' }] }))
      .rejects.toMatchObject({ status: 400, message: expect.stringContaining('upToMessageId') });
  });
});

describe('what the guests may do', () => {
  const askOne = async (more: Partial<SharedState> = {}) => {
    await saveChat([{ id: 'first' }], more);
    const { id } = await meetingEngine.createConsult({ conversationId: CHAT, autoStart: false, participants: [{ name: 'One', flowId: 'flow-one' }] });
    await meetingEngine.runToCompletion(id);
    return id;
  };

  it.each([
    ['nothing', {}, 'looks'], ['not to ask', { requireApproval: false }, 'looks'], ['to ask when it matters', savedLevel('matters', {}), 'looks'], ['to ask first', { requireApproval: true }, 'ask'],
  ] as const)('is to look, and to ask before more, in a chat that says %s', async (_says, more, level) => {
    await askOne(more);
    expect(mockRuns.map(({ requireApproval }) => requireApproval)).toEqual([level]);
  });

  it('is as much as the chat allows once the opinion became a meeting', async () => {
    const id = await askOne(savedLevel('matters', {}));
    mockRuns.length = 0;
    await meetingEngine.promoteConsultToMeeting(id, { autoResume: true, maxRounds: 2 });
    await meetingEngine.runToCompletion(id);
    expect(new Set(mockRuns.map(({ requireApproval }) => requireApproval))).toEqual(new Set(['matters']));
  });

  it('happens in the folder of the chat, also after that has another one', async () => {
    const [shop, garden] = await Promise.all(['shop', 'garden'].map(async name => {
      const folder = path.join(dataDir, name);
      await fs.mkdir(folder);
      await addProject(folder);
      return folder;
    }));
    await saveChat([{ id: 'first' }]);
    await bindChatProject(CHAT, shop, shop);
    const { id, participants: [{ conversationId }] } = await meetingEngine.createConsult({ conversationId: CHAT, autoStart: false, participants: [{ name: 'One', flowId: 'flow-one' }] });
    await meetingEngine.runToCompletion(id);
    expect((await folderOfChat(conversationId))?.path).toBe(shop);
    await bindChatProject(CHAT, garden, garden);
    await meetingEngine.resume(id, 'And now?');
    await waitUntil(async () => (await folderOfChat(conversationId))?.path === garden);
    await waitUntil(async () => (await getMeeting(id))?.status === 'completed');
  });
});

describe('what the chat says about it afterwards', () => {
  const guests = [{ name: 'One', flowId: 'flow-one' }, { name: 'Two', flowId: 'flow-one' }];
  const said = async () => {
    forget();
    return (await loadConversationState(CHAT))!.messages.slice(1).map(({ content, agentMessage }) => [agentMessage!.kind, agentMessage!.asked ?? agentMessage!.senderName, content]);
  };

  it('is the question, whom it went to, and the answers below it, once each, also when they are asked again', async () => {
    await saveChat([{ id: 'first' }]);
    const { id } = await meetingEngine.createConsult({ conversationId: CHAT, ask: 'Is 7 % right for tea?', autoStart: false, participants: guests });
    await meetingEngine.runToCompletion(id);
    const answers = guests.map(({ name }) => ['opinion', name, `[Second opinion from ${name}]\n${name} says yes.`]);
    const before = [['asked', ['One', 'Two'], '[The person asked One, Two for a second opinion]\nIs 7 % right for tea?'], ...answers];
    expect(await said()).toEqual(before);
    await mirrorAnswersToOriginChat(id);
    expect(await said()).toEqual(before);

    await meetingEngine.resume(id, 'And for coffee?');
    await waitUntil(async () => (await said()).length === 6);
    expect((await said()).slice(3)).toEqual([['asked', ['One', 'Two'], '[The person asked One, Two for a second opinion]\nAnd for coffee?'], ...answers]);
  });

  it('is not the question again after a restart, when the person took it out of the chat', async () => {
    await saveChat([{ id: 'first' }]);
    const { id } = await meetingEngine.createConsult({ conversationId: CHAT, ask: 'Is 7 % right for tea?', autoStart: false, participants: guests });
    await meetingEngine.runToCompletion(id);
    const answers = (await said()).slice(1);
    const chat = (await loadConversationState(CHAT))!;
    await persistConversationState(KEY, { ...chat, messages: chat.messages.filter(({ agentMessage }) => agentMessage?.kind !== 'asked') });
    forget();

    const { seq } = await meetingEventBus.emit(id, { type: 'meeting:started', audience: 'public', openingPrompt: 'The same', eventId: `${id}:started:again` });
    await saveMeeting({ ...(await getMeeting(id))!, lastEventSeq: seq });
    await mirrorAnswersToOriginChat(id);
    expect((await getMeeting(id))!.mirroredSeq).toBe(seq);
    expect(await said()).toEqual(answers);
  });

  it('is only whom they asked when they wrote no question', async () => {
    await saveChat([{ id: 'first' }]);
    const { id } = await meetingEngine.createConsult({ conversationId: CHAT, autoStart: false, participants: [guests[0]] });
    await meetingEngine.runToCompletion(id);
    expect((await said())[0]).toEqual(['asked', ['One'], '[The person asked One for a second opinion]\n']);
  });
});

describe('a long question', () => {
  const guests = [{ name: 'One', flowId: 'flow-one' }, { name: 'Two', flowId: 'flow-one' }];
  const ask = 'q'.repeat(60_000);

  async function send(route: typeof consultRoute, body: Record<string, unknown>) {
    const response = await route(new NextRequest('http://localhost:4200/v1/meetings', {
      method: 'POST', headers: { host: 'localhost:4200', 'content-type': 'application/json' }, body: JSON.stringify(body),
    }));
    return { status: response.status, body: await response.json() };
  }

  it('is whole in the opening prompt, and a full meeting, a next round and a follow-up work with it', async () => {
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

describe('another AI, when nobody is named', () => {
  const ai = (id: string, over: Partial<Model> = {}) => ({ id, name: id, provider: 'openai', adapter: 'openai', ApiKey: '', ...over }) as Model;
  const claude = ai('claude', { name: 'claude-opus-5-5', provider: 'anthropic', adapter: 'anthropic' });
  const mini = ai('mini', { name: 'gpt-6-mini', favorite: false });
  const gpt = ai('gpt', { name: 'gpt-6', contextWindow: 400_000 });
  const sonnet = ai('sonnet', { name: 'claude-sonnet-5', provider: 'anthropic', adapter: 'anthropic', contextWindow: 1_000_000 });
  const far = ai('far', { name: 'model-Big', provider: 'fleet', adapter: 'fleet', favorite: true });

  it.each<[string, Model[], string | undefined, string | undefined]>([
    ['one of another company before one that reads more', [claude, sonnet, gpt], 'claude', 'gpt'],
    ['a favourite before everything else here', [claude, gpt, { ...sonnet, favorite: true }], 'claude', 'sonnet'],
    ['no small one while there is another', [claude, mini, sonnet], 'claude', 'sonnet'],
    ['a small one rather than nobody', [claude, mini], 'claude', 'mini'],
    ['one here before a favourite on a machine that may be off', [claude, far, mini], 'claude', 'mini'],
    ['never the same model over another access', [claude, ai('again', { name: 'claude-opus-5-5' })], 'claude', undefined],
    ['never one that cannot use tools, unless it is another program', [claude, ai('text', { supportsTools: false })], 'claude', undefined],
    ['the first of a fallback list counts as the one that answers', [ai('list', { fallbackPolicy: { modelIds: ['gpt'] } } as never), gpt, claude], 'list', 'claude'],
    ['another company than the first of the list that was not deleted', [ai('list', { fallbackPolicy: { modelIds: ['gone', 'claude'] } } as never), gpt, sonnet, claude], 'list', 'gpt'],
    ['somebody, when nobody has answered yet', [gpt], undefined, 'gpt'],
    ['one that writes, not one that draws', [gpt, ai('image', { name: 'anthropic/draws', outputModalities: ['image'] }), ai('small', { name: 'claude-haiku' })], 'gpt', 'small'],
  ])('is %s', (_what, models, answering, expected) => {
    expect(bestOtherModel(models, answering)?.id).toBe(expected);
  });

  const addModel = (id: string, name: string, provider: 'openai' | 'anthropic') => modelService.addModel({
    id, name, displayName: `The ${id}`, provider, adapter: provider, baseUrl: 'http://127.0.0.1:9/v1', ApiKey: 'test-key',
  });
  const chatOfTheClaude = () => saveChat([{ id: 'first' }, { id: 'answer', role: 'assistant', processNodeId: 'think' }], { flowSnapshot: {
    id: 'flow-one', name: 'flow-one', edges: [],
    nodes: [{ id: 'think', type: 'process', position: { x: 0, y: 0 }, data: { type: 'process', label: 'Think', properties: { boundModel: 'claude' } } }],
  } });

  it('is the one that did not write the last answer in this chat', async () => {
    await addModel('claude', 'claude-opus-5-5', 'anthropic');
    await chatOfTheClaude();
    await expect(meetingEngine.createConsult({ conversationId: CHAT, autoStart: false })).rejects.toMatchObject({ status: 409, code: 'no_other_ai' });
    await addModel('gpt', 'gpt-6', 'openai');
    const { participants } = await meetingEngine.createConsult({ conversationId: CHAT, autoStart: false });
    expect(participants.map(({ name, modelId }) => ({ name, modelId }))).toEqual([{ name: 'The gpt', modelId: 'gpt' }]);
  });
});

it('a second opinion put away stays away until it is asked again, and reading the list writes nothing', async () => {
  await saveChat([{ id: 'first' }]);
  const { id } = await meetingEngine.createConsult({ conversationId: CHAT, autoStart: false, participants: [{ name: 'One', flowId: 'flow-one' }] });
  await meetingEngine.runToCompletion(id);
  const change = (body: unknown, meetingId = id) => changeRoute(
    new NextRequest(`http://localhost:4200/v1/meetings/${meetingId}`, { method: 'PATCH', headers: { host: 'localhost:4200', 'content-type': 'application/json' }, body: JSON.stringify(body) }),
    { params: Promise.resolve({ meetingId }) },
  );
  expect((await change({})).status).toBe(400);
  expect((await change({ putAway: true }, 'meeting_nobody')).status).toBe(404);
  expect((await change({ putAway: true })).status).toBe(200);
  const before = await getMeeting(id);
  const listed = await (await listRoute(new NextRequest(`http://localhost:4200/v1/meetings?originConversationId=${CHAT}`, { headers: { host: 'localhost:4200' } }))).json();
  expect(listed).toMatchObject([{ id, status: 'completed', origin: { putAway: true } }]);
  expect(await getMeeting(id)).toEqual(before);

  await meetingEngine.resume(id, 'And the cost?');
  await waitUntil(async () => (await getMeeting(id))!.status === 'completed');
  expect((await getMeeting(id))!.origin).not.toHaveProperty('putAway');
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

  it('wait while the chat works for somebody else than whoever asked', async () => {
    await saveChat([{ id: 'first' }]);
    const id = await runForAutomationStarter('ben', answersThatAreDue);
    FlowExecutor.conversationStates.set(CHAT, { ...(await loadConversationState(CHAT))!, status: 'running', startedBy: 'cleo' });
    await mirrorAnswersToOriginChat(id);
    expect([queuedAnswers(), await isDue(id)]).toEqual([[], true]);
    FlowExecutor.conversationStates.set(CHAT, { ...(await loadConversationState(CHAT))!, status: 'running', startedBy: 'ben' });
    await mirrorAnswersToOriginChat(id);
    expect(queuedAnswers()).toEqual(['One', 'Two']);
    forget();
    await mirrorAnswersToOriginChat(id);
    expect(await savedAnswers()).toEqual(['One', 'Two']);
  });

  it('wait for a chat that is in the trash, and are due no longer once it is gone for good', async () => {
    await saveChat([{ id: 'first' }]);
    const id = await answersThatAreDue();
    await moveConversationToTrash(CHAT, Date.now());
    forget();
    await mirrorAnswersToOriginChat(id);
    expect(await isDue(id)).toBe(true);
    await emptyConversationTrash(() => true);
    await mirrorAnswersToOriginChat(id);
    expect(await isDue(id)).toBe(false);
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
