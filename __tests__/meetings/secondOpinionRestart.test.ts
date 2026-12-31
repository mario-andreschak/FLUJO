/** @jest-environment node */
/**
 * FLUJO ends in the middle of a second opinion and starts again. It goes on by itself, whoever is asked: an answer that
 * was there is kept, a question is asked again only where nothing can happen twice, and the person is told about the
 * rest. The guests run through the real run and their saved conversations; only the AI is a stand-in, and a Persona's
 * run is one line.
 */
import { promises as fs } from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';

jest.mock('flujo-factory/team', () => jest.requireActual('../ultrateam/fakeFactoryTeam'), { virtual: true });
jest.mock('@/utils/logger', () => ({
  ...jest.requireActual('@/utils/logger'),
  createLogger: () => ({ verbose: jest.fn(), debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() }),
}));
jest.mock('@/backend/services/mcp/ownerScope', () => ({
  ...jest.requireActual('@/backend/services/mcp/ownerScope'),
  releaseRunOwnedBashSessions: async () => undefined,
}));
jest.mock('@/backend/execution/flow/runFlow', () => ({
  ...jest.requireActual('@/backend/execution/flow/runFlow'),
  runFlow: async (input: FlowRunInput) => {
    if (!input.personaAttribution) return jest.requireActual('@/backend/execution/flow/runFlow').runFlow(input);
    const messages = [...(input.messages ?? []), { id: 'jim', role: 'assistant', content: 'Jim says yes.', timestamp: 2 }];
    return { status: 'completed', conversationId: input.conversationId, runId: 'run', messages, sharedState: { messages } };
  },
}));

import type { FlowRunInput } from '@/backend/execution/flow/runFlow';
import type { SharedState } from '@/backend/execution/flow/types';
import type { FlujoChatMessage } from '@/shared/types/chat';
import type { CreateMeetingParticipantInput } from '@/shared/types/meeting';
import type { Flow } from '@/shared/types/flow';
import type { StorageKey } from '@/shared/types/storage';
import { FlowExecutor } from '@/backend/execution/flow/FlowExecutor';
import { loadConversationState } from '@/backend/execution/flow/loadConversationState';
import { persistConversationState } from '@/backend/execution/flow/persistConversationState';
import { meetingEngine } from '@/backend/execution/meeting';
import type { MeetingEngine } from '@/backend/execution/meeting/MeetingEngine';
import { claimNextPersonaActivity, completePersonaActivity, enqueuePersonaMailboxItem } from '@/backend/services/enduringAgents';
import { flowService } from '@/backend/services/flow';
import { getMeeting, listMeetings } from '@/backend/services/meetings/store';
import { modelService } from '@/backend/services/model';
import { translate } from '@/frontend/i18n/messages';
import { createPersonaFromRole } from '../enduringAgents/fixtures/personaFactory';
import { afterPowerLoss } from '../helpers/powerLoss';
import { waitUntil } from '../helpers/waitFor';

const CHAT = 'chat-origin';
const QUESTION = 'How do we deploy?';
/** The English text saved beside the code is what the page says in English. */
const CUT_OFF = { error: translate('en', 'chat.meeting.why.answerCutOff'), errorCode: 'answer-cut-off' };
const WAITS = { status: 'paused', error: translate('en', 'chat.meeting.why.waitingForGuests'), errorCode: 'waiting-for-guests' };
const MODEL: CreateMeetingParticipantInput = { name: 'Model', modelId: 'model-1' };
const AGENT: CreateMeetingParticipantInput = { name: 'Agent', flowId: 'agent' };

let folders: string[];
let server: http.Server;
/** What the AI was sent, request by request. */
let sent: string[];
let answers: boolean;

const newFolder = () => {
  folders.push(path.join(folders[0], '..', `${path.basename(folders[0])}-${folders.length}`));
  return folders[folders.length - 1];
};
const powerLoss = (id: string) => afterPowerLoss(id, newFolder());
const ask = async (participants: CreateMeetingParticipantInput[], autoStart = true) => (
  await meetingEngine.createConsult({ conversationId: CHAT, participants, autoStart })
).id;
const seatOf = async (id: string) => (await getMeeting(id))!.participants[0];
const isOver = async (id: string, restarted: MeetingEngine) => {
  await waitUntil(() => !restarted.isRunning(id));
  return (await getMeeting(id))!.status;
};
const answersInTheChat = async () => (await loadConversationState(CHAT))!.messages.filter((message) => message.agentMessage?.kind === 'opinion').map((message) => String(message.content));

/** Changes what the conversation of the guest held when the power went. */
async function savedBefore(id: string, change: (state: SharedState) => void): Promise<void> {
  const { conversationId } = await seatOf(id);
  const state = (await loadConversationState(conversationId))!;
  change(state);
  await persistConversationState(`conversations/${conversationId}` as StorageKey, state);
  FlowExecutor.conversationStates.clear();
}

/** The guest called a tool; `result` is missing when the power went before the tool was done. */
const calledTool = (readOnlyHint: boolean, result?: string) => (state: SharedState) => {
  state.toolNameMap = { files_do: { server: 'files', tool: 'do', annotations: { readOnlyHint } } };
  state.messages.push(
    { id: 'call', role: 'assistant', content: 'One moment.', timestamp: 2, tool_calls: [{ id: 'c1', type: 'function', function: { name: 'files_do', arguments: '{}' } }] } as FlujoChatMessage,
    ...(result ? [{ id: 'result', role: 'tool', tool_call_id: 'c1', content: result, timestamp: 3 } as FlujoChatMessage] : []),
  );
};

beforeEach(async () => {
  folders = [await fs.mkdtemp(path.join(os.tmpdir(), 'flujo-second-opinion-restart-'))];
  process.env.FLUJO_DATA_DIR = folders[0];
  sent = [];
  answers = false;
  server = http.createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on('data', (chunk: Buffer) => chunks.push(chunk));
    request.on('end', () => {
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as { stream?: boolean; messages: unknown };
      sent.push(JSON.stringify(body.messages));
      if (!answers) return;
      const base = { id: 'c', created: 1, model: 'stand-in' };
      const said = { role: 'assistant', content: 'Blue-green.' };
      if (!body.stream) {
        response.writeHead(200, { 'content-type': 'application/json' })
          .end(JSON.stringify({ ...base, object: 'chat.completion', choices: [{ index: 0, message: said, finish_reason: 'stop' }] }));
        return;
      }
      response.writeHead(200, { 'content-type': 'text/event-stream' });
      for (const choice of [{ index: 0, delta: said, finish_reason: null }, { index: 0, delta: {}, finish_reason: 'stop' }]) {
        response.write(`data: ${JSON.stringify({ ...base, object: 'chat.completion.chunk', choices: [choice] })}\n\n`);
      }
      response.end('data: [DONE]\n\n');
    });
  });
  await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve); });
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;
  await modelService.addModel({ id: 'model-1', name: 'stand-in', displayName: 'Stand-in', provider: 'openai', adapter: 'openai', baseUrl, ApiKey: 'k' });
  await flowService.saveFlow({
    id: 'agent', name: 'agent',
    nodes: ['start', 'process', 'finish'].map((type) => ({ id: type, type, position: { x: 0, y: 0 }, data: { type, label: type, properties: type === 'process' ? { boundModel: 'model-1' } : {} } })),
    edges: [['start', 'process'], ['process', 'finish']].map(([source, target]) => ({
      id: `${source}-${target}`, source, target, sourceHandle: `${source}-bottom`, targetHandle: `${target}-top`, type: 'custom', data: { edgeType: 'standard' },
    })),
  } as Flow);
  await persistConversationState(`conversations/${CHAT}` as StorageKey, {
    trackingInfo: { executionId: 'e', startTime: 1, nodeExecutionTracker: [] }, createdAt: 1, updatedAt: 1,
    conversationId: CHAT, title: 'Transport', flowId: 'flow', status: 'completed',
    messages: [{ id: 'u-1', role: 'user', content: QUESTION, timestamp: 1 }] as FlujoChatMessage[],
  });
});

afterEach(async () => {
  server.closeAllConnections();
  await new Promise((resolve) => { server.close(resolve); });
  FlowExecutor.conversationStates.clear();
  delete process.env.FLUJO_DATA_DIR;
  await Promise.all(folders.map((folder) => fs.rm(folder, { recursive: true, force: true, maxRetries: 5 })));
});

describe('a guest that was answering', () => {
  /** The power goes while the AI thinks about its answer. */
  async function cutOff(guest: CreateMeetingParticipantInput) {
    const id = await ask([guest]);
    await waitUntil(() => sent.length === 1);
    const restarted = await powerLoss(id);
    sent = [];
    answers = true;
    return { id, restarted };
  }

  it.each([['AI', MODEL], ['agent', AGENT]])('goes on when it is an %s: it reads the question once and its answer comes into the chat', async (_kind, guest) => {
    const { id, restarted } = await cutOff(guest);
    await restarted.healMeetings();
    expect(await isOver(id, restarted)).toBe('completed');
    expect(await answersInTheChat()).toEqual([expect.stringContaining('Blue-green.')]);
    expect(sent.map((messages) => messages.split(QUESTION).length - 1)).toEqual([1]);
  });

  it('is not asked again when its whole answer was saved', async () => {
    const { id, restarted } = await cutOff(MODEL);
    await savedBefore(id, (state) => {
      state.messages.push({ id: 'whole', role: 'assistant', content: 'Canary.', timestamp: 2 } as FlujoChatMessage);
      state.status = 'completed';
    });
    await restarted.healMeetings();
    expect(await isOver(id, restarted)).toBe('completed');
    expect(await answersInTheChat()).toEqual([expect.stringContaining('Canary.')]);
    expect(sent).toEqual([]);
  });

  it.each([
    ['an AI that was reading', MODEL, calledTool(true)],
    ['an AI whose tool had changed something and was done', MODEL, calledTool(false, 'Done.')],
    ['an agent that has only read', AGENT, calledTool(true, 'Text.')],
  ])('goes on when it is %s', async (_what, guest, before) => {
    const { id, restarted } = await cutOff(guest);
    await savedBefore(id, before);
    await restarted.healMeetings();
    expect(await isOver(id, restarted)).toBe('completed');
    expect(await answersInTheChat()).toEqual([expect.stringContaining('Blue-green.')]);
  });

  it.each([
    ['an AI whose tool was changing something', MODEL, calledTool(false)],
    ['an agent that had changed something', AGENT, calledTool(false, 'Done.')],
  ])('waits for the person when it is %s, and "Ask again" asks it', async (_what, guest, before) => {
    const { id, restarted } = await cutOff(guest);
    await savedBefore(id, before);
    await restarted.healMeetings();
    expect(await isOver(id, restarted)).toBe('error');
    expect(sent).toEqual([]);
    expect(await seatOf(id)).toMatchObject(CUT_OFF);
    await restarted.resume(id);
    await restarted.runToCompletion(id);
    expect(await answersInTheChat()).toEqual([expect.stringContaining('Blue-green.')]);
  });
});

describe('a guest that is asked again after the chat went on', () => {
  const LONG = 'x'.repeat(400_000);
  async function writes(...texts: string[]): Promise<void> {
    const chat = (await loadConversationState(CHAT))!;
    chat.messages.push(...texts.map((content) => ({ id: `u-${content.slice(0, 20)}`, role: 'user', content, timestamp: 5 }) as FlujoChatMessage));
    await persistConversationState(`conversations/${CHAT}` as StorageKey, chat);
  }
  const lastSent = () => sent[sent.length - 1];
  const timesSaid = (text: string) => lastSent().split(text).length - 1;

  it.each([['AI', MODEL], ['agent', AGENT]])('reads what was written since, once, when it is an %s', async (_kind, guest) => {
    const id = await ask([guest]);
    await waitUntil(() => sent.length === 1);
    await writes('We changed to canary.');
    await meetingEngine.cancel(id);
    await waitUntil(() => !meetingEngine.isRunning(id));
    await meetingEngine.resume(id);
    await waitUntil(() => sent.length === 2);
    expect([QUESTION, 'We changed to canary.', 'went on'].map(timesSaid)).toEqual([1, 1, 1]);

    await writes('And now it rains.');
    await meetingEngine.cancel(id);
    await waitUntil(() => !meetingEngine.isRunning(id));
    answers = true;
    await meetingEngine.resume(id);
    expect(await isOver(id, meetingEngine)).toBe('completed');
    expect([QUESTION, 'We changed to canary.', 'And now it rains.', 'went on'].map(timesSaid)).toEqual([1, 1, 1, 2]);
    expect(await answersInTheChat()).toEqual([expect.stringContaining('Blue-green.')]);
  });

  it('reads as much as its AI can hold, is told what is missing, and does not get its own answer as news', async () => {
    answers = true;
    const id = await ask([MODEL]);
    expect(await isOver(id, meetingEngine)).toBe('completed');
    await waitUntil(async () => (await answersInTheChat()).length === 1);
    await writes('First we rest.', LONG, 'Then we go.');
    await meetingEngine.resume(id);
    expect(await isOver(id, meetingEngine)).toBe('completed');
    expect(['First we rest.', 'Then we go.', LONG, '[1 messages in between are left out', '[Second opinion from'].map(timesSaid)).toEqual([1, 1, 0, 1, 0]);
  });

  it('is asked the same question when nothing was written since', async () => {
    const id = await ask([MODEL]);
    await waitUntil(() => sent.length === 1);
    await meetingEngine.cancel(id);
    await waitUntil(() => !meetingEngine.isRunning(id));
    answers = true;
    await meetingEngine.resume(id);
    expect(await isOver(id, meetingEngine)).toBe('completed');
    expect([QUESTION, 'went on'].map(timesSaid)).toEqual([1, 0]);
  });
});

describe('a guest that starts from another chat', () => {
  it.each([['AI', MODEL], ['agent', AGENT]])('has what was said there when it is an %s, also when it joins later, and the chat stays as it is', async (_kind, guest) => {
    answers = true;
    const id = await ask([{ ...guest, conversationId: CHAT }], false);
    await meetingEngine.addParticipant(id, { ...guest, name: 'Later', conversationId: CHAT });
    await meetingEngine.runToCompletion(id);
    const own = (await getMeeting(id))!.participants.map(({ conversationId }) => conversationId);
    expect(new Set([CHAT, ...own]).size).toBe(3);
    for (const chat of own) expect((await loadConversationState(chat))!.messages[0]).toMatchObject({ id: 'u-1', content: QUESTION });
    expect(sent).toHaveLength(2);
    expect((await loadConversationState(CHAT))!.messages.filter((message) => !message.agentMessage)).toHaveLength(1);
  });
});

describe('a second opinion nobody was asked for yet', () => {
  it('starts when the power went between saving and starting it, and one that is to wait for the person waits', async () => {
    answers = true;
    const start = jest.spyOn(meetingEngine, 'start').mockRejectedValueOnce(new Error('No power.'));
    await expect(ask([MODEL])).rejects.toThrow('No power.');
    start.mockRestore();
    const waits = await ask([MODEL], false);
    const restarted = await powerLoss(waits);
    await restarted.healMeetings();
    await waitUntil(async () => (await answersInTheChat()).length === 1);
    for (const { id } of await listMeetings()) await waitUntil(() => !restarted.isRunning(id));
    expect(sent).toHaveLength(1);
    expect(await getMeeting(waits)).toMatchObject({ status: 'draft' });
  });

  it('goes on waiting for a Persona that is busy, and asks it once it is free', async () => {
    const { persona } = await createPersonaFromRole({ name: 'Jim', idempotencyKey: 'jim', interruptionPolicy: 'queue' });
    const isBusy = await enqueuePersonaMailboxItem({
      personaId: persona.id, idempotencyKey: 'earlier', kind: 'assignment', source: { kind: 'assignment', sourceId: 'earlier' }, summary: 'Earlier work',
    });
    const id = await ask([{ name: 'Jim', personaId: persona.id }]);
    expect(await getMeeting(id)).toMatchObject(WAITS);

    const restarted = await powerLoss(id);
    await restarted.healMeetings();
    expect(await getMeeting(id)).toMatchObject(WAITS);
    expect(await answersInTheChat()).toEqual([]);

    const claim = (await claimNextPersonaActivity({ personaId: persona.id, ttlMs: 60_000 }))!;
    expect(claim.mailboxItem.id).toBe(isBusy.item.id);
    await completePersonaActivity({
      workspaceId: claim.lease.workspaceId, personaId: persona.id, activityId: claim.activity.id, leaseId: claim.lease.id,
      holderId: claim.lease.holderId, fencingToken: claim.lease.fencingToken, status: 'completed', outcomeRef: 'test:earlier',
    });
    expect(await isOver(id, restarted)).toBe('completed');
    expect(await answersInTheChat()).toEqual([expect.stringContaining('Jim says yes.')]);
    expect((await getMeeting(id))!.error).toBeUndefined();
  });
});
