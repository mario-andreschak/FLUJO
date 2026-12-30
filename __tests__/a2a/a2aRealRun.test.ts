/** @jest-environment node */
/**
 * A2A answer selection through the real runFlow. Only the AI provider is a local stand-in.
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

import type { A2ATask } from '@/shared/types/a2a';
import type { Flow } from '@/shared/types/flow';
import { flowService } from '@/backend/services/flow';
import { modelService } from '@/backend/services/model';
import { handleA2AJsonRpc } from '@/backend/services/a2a/server';

interface Reply {
  content?: string;
  calls?: Array<{ tool?: string; args?: Record<string, unknown> }>;
}

interface Asked {
  stream?: boolean;
  tools?: Array<{ function: { name: string } }>;
}

let dataDir: string;
let server: http.Server;
let baseUrl: string;
let answerWith: (offeredTools: string[]) => Reply;

function reply(body: Asked, response: http.ServerResponse): void {
  const base = { id: 'completion', created: 1, model: 'stand-in' };
  const tools = (body.tools ?? []).map((tool) => tool.function.name);
  const { content = null, calls = [] } = answerWith(tools);
  const toolCalls = calls.map(({ tool = 'handoff_to_finish', args }, index) => ({
    index,
    id: `call_${index}`,
    type: 'function',
    function: { name: tools.find((name) => name.includes(tool)), arguments: JSON.stringify(args ?? {}) },
  }));
  const written = { role: 'assistant', content, ...(toolCalls.length ? { tool_calls: toolCalls } : {}) };
  const finishReason = toolCalls.length ? 'tool_calls' : 'stop';
  if (!body.stream) {
    response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({
      ...base,
      object: 'chat.completion',
      choices: [{ index: 0, message: written, finish_reason: finishReason }],
    }));
    return;
  }
  response.writeHead(200, { 'content-type': 'text/event-stream' });
  for (const choice of [
    { index: 0, delta: written, finish_reason: null },
    { index: 0, delta: {}, finish_reason: finishReason },
  ]) {
    response.write(`data: ${JSON.stringify({ ...base, object: 'chat.completion.chunk', choices: [choice] })}\n\n`);
  }
  response.end('data: [DONE]\n\n');
}

async function saveFlow(): Promise<void> {
  const node = (id: string, type: string, label: string, properties = {}) => ({
    id,
    type,
    position: { x: 0, y: 0 },
    data: { type, label, properties },
  });
  const flow: Flow = {
    id: 'a2a-real-run',
    name: 'A2A real run',
    nodes: [
      node('real-start', 'start', 'Start'),
      node('real-worker', 'process', 'Worker', { boundModel: 'a2a-stand-in', enableTodoTool: true }),
      node('real-finish', 'finish', 'Finish'),
    ],
    edges: [
      {
        id: 'real-edge-1',
        source: 'real-start',
        target: 'real-worker',
        sourceHandle: 'start-bottom',
        targetHandle: 'process-top',
        type: 'custom',
        data: { edgeType: 'standard' },
      },
      {
        id: 'real-edge-2',
        source: 'real-worker',
        target: 'real-finish',
        sourceHandle: 'process-bottom',
        targetHandle: 'finish-top',
        type: 'custom',
        data: { edgeType: 'standard' },
      },
    ],
  } as Flow;
  expect((await flowService.saveFlow(flow)).success).toBe(true);
}

async function saveHumanApprovalFlow(): Promise<void> {
  const node = (id: string, type: string, label: string, properties = {}) => ({
    id,
    type,
    position: { x: 0, y: 0 },
    data: { type, label, properties },
  });
  const flow = {
    id: 'a2a-human-approval',
    name: 'A2A Human approval',
    nodes: [
      node('approval-start', 'start', 'Start'),
      node('approval-human', 'human', 'Check', { mode: 'approval', prompt: 'Is this right?' }),
      node('approval-finish', 'finish', 'Finish'),
    ],
    edges: [
      { id: 'approval-edge-1', source: 'approval-start', target: 'approval-human', data: { edgeType: 'standard' } },
      { id: 'approval-edge-2', source: 'approval-human', target: 'approval-finish', data: { edgeType: 'standard' } },
    ],
  } as Flow;
  expect((await flowService.saveFlow(flow)).success).toBe(true);
}

beforeAll(async () => {
  dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'flujo-a2a-real-run-'));
  process.env.FLUJO_DATA_DIR = dataDir;
  answerWith = () => ({ content: 'Blue-green.', calls: [{}] });
  server = http.createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on('data', (chunk: Buffer) => chunks.push(chunk));
    request.on('end', () => reply(JSON.parse(Buffer.concat(chunks).toString('utf8')) as Asked, response));
  });
  await new Promise<void>((resolve) => { server.listen(0, '127.0.0.1', resolve); });
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;
  expect((await modelService.addModel({
    id: 'a2a-stand-in',
    name: 'a2a-stand-in',
    displayName: 'A2A stand-in',
    provider: 'openai',
    adapter: 'openai',
    baseUrl,
    ApiKey: 'test-only',
  })).success).toBe(true);
  await saveFlow();
  await saveHumanApprovalFlow();
});

beforeEach(() => {
  answerWith = () => ({ content: 'Blue-green.', calls: [{}] });
});

afterAll(async () => {
  server.closeAllConnections();
  await new Promise<void>((resolve) => { server.close(() => resolve()); });
  delete process.env.FLUJO_DATA_DIR;
  await fs.rm(dataDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }).catch(() => undefined);
});

function request(
  suffix: string,
  method: 'message/send' | 'message/stream',
  skillId = 'a2a-real-run',
) {
  return {
    jsonrpc: '2.0' as const,
    id: `request-${suffix}`,
    method,
    params: {
      metadata: { skillId },
      message: {
        kind: 'message',
        messageId: `message-${suffix}`,
        role: 'user',
        taskId: `task-${suffix}`,
        parts: [{ kind: 'text', text: 'How should we deploy?' }],
      },
    },
  };
}

async function send(suffix: string, skillId?: string): Promise<A2ATask> {
  const outcome = await handleA2AJsonRpc(
    request(suffix, 'message/send', skillId),
    { origin: 'http://localhost:4200', callerId: `caller-${suffix}` },
  );
  expect(outcome.kind).toBe('json');
  if (outcome.kind !== 'json' || !('result' in outcome.body)) throw new Error('A2A request did not return a Task.');
  return outcome.body.result as A2ATask;
}

it('returns text written beside the handoff to Finish', async () => {
  answerWith = () => ({ content: 'Blue-green.', calls: [{}] });
  const task = await send('beside-handoff');
  expect(task.status.state).toBe('completed');
  expect(task.status.message?.parts).toEqual([{ kind: 'text', text: 'Blue-green.' }]);
});

it('returns an answer written only in the handoff arguments', async () => {
  answerWith = () => ({ calls: [{ args: { answer: 'Blue-green.' } }] });
  const task = await send('handoff-argument');
  expect(task.status.state).toBe('completed');
  expect(task.status.message?.parts).toEqual([{ kind: 'text', text: 'Blue-green.' }]);
});

it('returns text written beside an ordinary tool call and the handoff', async () => {
  answerWith = () => ({
    content: 'Blue-green.',
    calls: [
      { tool: 'todo', args: { items: [{ content: 'Deploy blue-green', status: 'done' }] } },
      { tool: 'handoff_to_finish' },
    ],
  });
  const task = await send('mixed-tools');
  expect(task.status.state).toBe('completed');
  expect(task.status.message?.parts).toEqual([{ kind: 'text', text: 'Blue-green.' }]);
});

it('streams the handoff answer in both its artifact and final event', async () => {
  answerWith = () => ({
    content: 'Blue-green.',
    calls: [
      { tool: 'todo', args: { items: [{ content: 'Deploy blue-green', status: 'done' }] } },
      { tool: 'handoff_to_finish' },
    ],
  });
  const outcome = await handleA2AJsonRpc(
    request('stream-mixed-tools', 'message/stream'),
    { origin: 'http://localhost:4200', callerId: 'caller-stream-mixed-tools' },
  );
  expect(outcome.kind).toBe('sse');
  if (outcome.kind !== 'sse') throw new Error('A2A stream request did not return SSE.');
  const events = (await new Response(outcome.stream).text())
    .split(/\n\n/)
    .filter((frame) => frame.startsWith('data: '))
    .map((frame) => JSON.parse(frame.slice('data: '.length)).result as Record<string, unknown>);
  expect(events).toContainEqual(expect.objectContaining({
    kind: 'artifact-update',
    artifact: expect.objectContaining({ parts: [{ kind: 'text', text: 'Blue-green.' }] }),
  }));
  expect(events).toContainEqual(expect.objectContaining({
    kind: 'status-update',
    final: true,
    status: expect.objectContaining({
      state: 'completed',
      message: expect.objectContaining({ parts: [{ kind: 'text', text: 'Blue-green.' }] }),
    }),
  }));
});

it('tells the caller when a real Human step needs a person in FLUJO', async () => {
  const task = await send('human-approval', 'a2a-human-approval');
  expect(task.status.state).toBe('failed');
  expect(task.status.message?.parts).toEqual([{
    kind: 'text',
    text: 'This task stopped because it needs a person in FLUJO, to allow a tool or to answer a question. Ask the person at that computer, then send the message again.',
  }]);
  expect(task.status.message?.parts).not.toEqual(expect.arrayContaining([
    expect.objectContaining({ text: expect.stringContaining('Is this right?') }),
  ]));
});

it('fails when the real run produced no answer', async () => {
  answerWith = (tools) => tools.some((name) => name.includes('handoff_to_finish'))
    ? { calls: [{}] }
    : {};
  const task = await send('no-answer');
  expect(task.status.state).toBe('failed');
  expect(task.artifacts).toBeUndefined();
  expect(task.status.message?.parts).not.toEqual([{ kind: 'text', text: 'Blue-green.' }]);
});
