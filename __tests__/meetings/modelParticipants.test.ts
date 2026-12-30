/** @jest-environment node */
/**
 * A saved model as a participant, through the real run and its saved conversation; only the AI is a local stand-in. A
 * guest whose first turn did not succeed gets the question with its next one, exactly once. An answer written in the
 * same message as the hand-off to Finish is what the guest says.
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
// Main's clean-up of a run's Bash sessions starts at the run's end without anyone waiting for it. No Bash server runs here.
jest.mock('@/backend/services/mcp/ownerScope', () => ({
  ...jest.requireActual('@/backend/services/mcp/ownerScope'),
  releaseRunOwnedBashSessions: async () => undefined,
}));

import type { FlujoChatMessage } from '@/shared/types/chat';
import type { Flow } from '@/shared/types/flow';
import type { StorageKey } from '@/shared/types/storage';
import { waitUntil } from '../helpers/waitFor';
import { isConversationExecutionLocked } from '@/backend/execution/flow/conversationExecutionLock';
import { loadConversationState } from '@/backend/execution/flow/loadConversationState';
import { persistConversationState } from '@/backend/execution/flow/persistConversationState';
import { meetingEngine } from '@/backend/execution/meeting';
import { MeetingEngine } from '@/backend/execution/meeting/MeetingEngine';
import { readMeetingEvents } from '@/backend/services/meetings/eventLog';
import { getMeeting } from '@/backend/services/meetings/store';
import { flowService } from '@/backend/services/flow';
import { modelService } from '@/backend/services/model';
import { folderOfChat } from '@/backend/services/projects/chatFolder';
import { addProject, bindChatProject } from '@/backend/services/projects/projectStore';

const QUESTION = 'How do we deploy?';

let dataDir: string;
let server: http.Server;
let baseUrl: string;
/** What the AI was sent, request by request. */
let sent: string[];
let mode: 'answer' | 'refuse' | 'hold';
/** What the AI writes and calls: a tool by a part of its name. */
interface Reply { content?: string; calls?: Array<{ tool: string; args?: Record<string, unknown> }> }
let answerWith: (offeredTools: string[]) => Reply;

const addModel = () => modelService.addModel({ id: 'model-1', name: 'stand-in', displayName: 'Stand-in', provider: 'openai', adapter: 'openai', baseUrl, ApiKey: 'k' });

interface Asked { stream?: boolean; messages: unknown; tools?: Array<{ function: { name: string } }> }

function reply(body: Asked, response: http.ServerResponse): void {
  const base = { id: 'c', created: 1, model: 'stand-in' };
  const tools = (body.tools ?? []).map((tool) => tool.function.name);
  const { content = null, calls = [] } = answerWith(tools);
  const toolCalls = calls.map(({ tool, args }, index) => ({
    index, id: `call_${sent.length}_${index}`, type: 'function', function: { name: tools.find((name) => name.includes(tool)), arguments: JSON.stringify(args ?? {}) },
  }));
  const written = { role: 'assistant', content, ...(toolCalls.length ? { tool_calls: toolCalls } : {}) };
  const reason = toolCalls.length ? 'tool_calls' : 'stop';
  if (!body.stream) {
    const choice = { index: 0, message: written, finish_reason: reason };
    response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ ...base, object: 'chat.completion', choices: [choice] }));
    return;
  }
  response.writeHead(200, { 'content-type': 'text/event-stream' });
  for (const choice of [{ index: 0, delta: written, finish_reason: null }, { index: 0, delta: {}, finish_reason: reason }]) {
    response.write(`data: ${JSON.stringify({ ...base, object: 'chat.completion.chunk', choices: [choice] })}\n\n`);
  }
  response.end('data: [DONE]\n\n');
}

beforeEach(async () => {
  dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'flujo-model-participants-'));
  process.env.FLUJO_DATA_DIR = dataDir;
  sent = [];
  mode = 'answer';
  answerWith = () => ({ content: 'Yes.' });
  server = http.createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on('data', (chunk: Buffer) => chunks.push(chunk));
    request.on('end', () => {
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as Asked;
      sent.push(JSON.stringify(body.messages));
      if (mode === 'answer') reply(body, response);
      if (mode === 'refuse') response.writeHead(400, { 'content-type': 'application/json' }).end(JSON.stringify({ error: { message: 'Not now.' } }));
    });
  });
  await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve); });
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;
  await addModel();
});

afterEach(async () => {
  server.closeAllConnections();
  await new Promise((resolve) => { server.close(resolve); });
  delete process.env.FLUJO_DATA_DIR;
  await fs.rm(dataDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }).catch(() => undefined);
});

it.each<[string, number, (id: string) => Promise<void>]>([
  ['the AI refused, after the question was saved', 2, async (id) => {
    mode = 'refuse';
    await meetingEngine.runToCompletion(id);
  }],
  ['its model was missing, before anything was saved', 2, async (id) => {
    await modelService.deleteModel('model-1');
    await meetingEngine.runToCompletion(id);
    await addModel();
  }],
  ['the person stopped the meeting', 0, async (id) => {
    mode = 'hold';
    await meetingEngine.start(id);
    await waitUntil(() => sent.length >= 2);
    await meetingEngine.cancel(id);
    await waitUntil(() => !meetingEngine.isRunning(id));
    for (const { conversationId } of (await getMeeting(id))!.participants) await waitUntil(() => !isConversationExecutionLocked(conversationId));
  }],
])('a guest gets the question exactly once with its next turn when %s', async (_name, failures, firstTurn) => {
  const { id } = await meetingEngine.create({
    title: 'Deploy', openingPrompt: QUESTION, policy: { maxRounds: 1 },
    participants: [{ name: 'One', modelId: 'model-1' }, { name: 'Two', modelId: 'model-1' }],
  });
  await firstTurn(id);
  expect((await readMeetingEvents(id)).filter((event) => event.type === 'participant:error')).toHaveLength(failures);

  mode = 'answer';
  sent = [];
  await meetingEngine.resume(id);
  expect((await meetingEngine.runToCompletion(id)).status).toBe('completed');
  expect((await readMeetingEvents(id)).filter((event) => event.type === 'participant:spoke')).toHaveLength(2);
  expect(sent.map((messages) => messages.split(QUESTION).length - 1)).toEqual([1, 1]);
});

it('guests work in the folder of the chat the meeting began in, and in none when nobody chose one', async () => {
  const [chosen, last] = ['chosen', 'last'].map((name) => path.join(dataDir, name));
  for (const folder of [chosen, last]) {
    await fs.mkdir(folder);
    await addProject(folder);
  }
  await bindChatProject('asking-chat', chosen);
  const ask = async (origin?: { conversationId: string }) => {
    sent = [];
    const { id } = await meetingEngine.create({ title: 'Deploy', openingPrompt: QUESTION, policy: { maxRounds: 1 }, origin,
      participants: [{ name: 'One', modelId: 'model-1' }, { name: 'Two', modelId: 'model-1' }] });
    await meetingEngine.runToCompletion(id);
    return { id, told: sent.map((messages) => /Working folder: ([^"\\]*)/.exec(messages)?.[1]) };
  };
  expect((await ask()).told).toEqual([undefined, undefined]);
  const { id, told } = await ask({ conversationId: 'asking-chat' });
  expect(told).toEqual([chosen, chosen]);
  expect(await folderOfChat(id)).toMatchObject({ path: chosen });
});

describe('a guest that hands off to Finish', () => {
  /** Start, the given steps in a row, Finish. */
  async function saveFlow(id: string, steps: string[]): Promise<void> {
    const node = (key: string, type: string, label: string, properties = {}) => ({ id: `${id}-${key}`, type, position: { x: 0, y: 0 }, data: { type, label, properties } });
    const nodes = [node('start', 'start', 'Start'), ...steps.map((step) => node(step, 'process', step, { boundModel: 'model-1' })), node('finish', 'finish', 'Finish')];
    const edges = nodes.slice(1).map((target, index) => ({
      id: `${id}-edge-${index}`, source: nodes[index].id, target: target.id, sourceHandle: `${nodes[index].type}-bottom`, targetHandle: `${target.type}-top`,
      type: 'custom', data: { edgeType: 'standard' },
    }));
    expect((await flowService.saveFlow({ id, name: id, nodes, edges } as Flow)).success).toBe(true);
  }

  /** What each guest said in one round; null for a guest that was silent. */
  async function oneRound(): Promise<Record<string, string | null>> {
    await saveFlow('one-step', ['Worker']);
    await saveFlow('two-steps', ['Planner', 'Writer']);
    const { id } = await meetingEngine.create({
      title: 'Deploy', openingPrompt: QUESTION, policy: { maxRounds: 1 },
      participants: [{ name: 'Model', modelId: 'model-1' }, { name: 'Flow', flowId: 'one-step' }, { name: 'Two steps', flowId: 'two-steps' }],
    });
    await meetingEngine.runToCompletion(id);
    return Object.fromEntries((await readMeetingEvents(id)).flatMap((event): Array<[string, string | null]> => {
      if (event.type === 'participant:error') throw new Error(event.error);
      if (event.type === 'participant:spoke') return [[event.participantName, event.content]];
      return event.type === 'participant:silent' ? [[event.participantName, null]] : [];
    }));
  }

  it('brings its answer as a second opinion into the chat it was asked from, once', async () => {
    const chat = 'chat-origin';
    await persistConversationState(`conversations/${chat}` as StorageKey, {
      trackingInfo: { executionId: 'e', startTime: 1, nodeExecutionTracker: [] }, createdAt: 1, updatedAt: 1,
      conversationId: chat, title: 'Transport', flowId: 'flow', status: 'completed',
      messages: [{ id: 'u-1', role: 'user', content: QUESTION, timestamp: 1 }] as FlujoChatMessage[],
    });
    answerWith = () => ({ content: 'Blue-green.', calls: [{ tool: 'handoff_to_finish' }] });
    const { id } = await meetingEngine.createConsult({ conversationId: chat, autoStart: false, participants: [{ name: 'Model', modelId: 'model-1' }] });
    await meetingEngine.runToCompletion(id);
    await new MeetingEngine({ isolateProcessRuntime: true }).reconcileInterrupted(id);
    const answers = (await loadConversationState(chat))!.messages.filter((message) => message.agentMessage?.kind === 'opinion');
    expect(answers.map((message) => message.content)).toEqual([expect.stringContaining('Blue-green.')]);
  });

  it.each<[string, Reply, string | null]>([
    ['says what it wrote in the same message', { content: 'Blue-green.', calls: [{ tool: 'handoff_to_finish' }] }, 'Blue-green.'],
    ['says what it wrote into the hand-off itself', { calls: [{ tool: 'handoff_to_finish', args: { answer: 'Blue-green.' } }] }, 'Blue-green.'],
    ['says what it wrote beside a private message and the hand-off', {
      content: 'Blue-green.', calls: [{ tool: 'meeting_send_private', args: { to: ['Model', 'Flow', 'Two steps'], content: 'Psst.' } }, { tool: 'handoff_to_finish' }],
    }, 'Blue-green.'],
    ['is silent when it wrote nothing, and an earlier step does not speak for it', { calls: [{ tool: 'handoff_to_finish' }] }, null],
    ['is silent when it asked for silence', { content: 'Blue-green.', calls: [{ tool: 'meeting_control', args: { action: 'silent' } }, { tool: 'handoff_to_finish' }] }, null],
  ])('%s', async (_name, last, said) => {
    // The first of two steps passes the work on with a word; only the step before Finish does what is tested.
    answerWith = (tools) => (tools.some((name) => name.startsWith('handoff_to_writer')) ? { content: 'I pass this on.', calls: [{ tool: 'handoff_to_writer' }] } : last);
    expect(await oneRound()).toEqual({ Model: said, Flow: said, 'Two steps': said });
  });
});
