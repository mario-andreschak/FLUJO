/**
 * Changing values go in new messages (#1701): the time a message arrived rides on
 * that message, so request N still starts with request N-1 byte for byte, across
 * two different clock times, and the provider's prompt cache keeps working.
 *
 * Everything real runs except the model, which is a loopback provider recording what
 * it was sent.
 */
import { promises as fs } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import type { Flow, FlowNode } from '@/shared/types/flow';
import type { Model } from '@/shared/types/model';
import { StorageKey } from '@/shared/types/storage';

let mockModels: Model[] = [];
// Naming the chat asks the model once more, in the background (chatNames.test.ts); here only the turns count.
jest.mock('@/backend/execution/flow/chatName', () => ({
  ...jest.requireActual('@/backend/execution/flow/chatName'), nameChatByItsAi: () => undefined,
}));
jest.mock('@/backend/services/mcp', () => {
  const known: Record<string, unknown> = {
    callTool: async () => ({ success: true, data: { content: [{ type: 'text', text: 'still running' }] } }),
    loadServerConfigs: async () => [{ name: 'srv' }],
    setNodeRoots: () => undefined,
    getClient: () => ({}),
    getClientGeneration: () => 0,
    getToolSchemaHash: () => undefined,
  };
  return { mcpService: new Proxy(known, { get: (target, name: string) => target[name] ?? (async () => ({})) }) };
});
jest.mock('@/backend/services/model', () => ({
  modelService: {
    getModel: async (id: string) => mockModels.find((model) => model.id === id) ?? null,
    loadModels: async () => mockModels,
    resolveAndDecryptApiKey: async () => 'loopback-fixture-key',
  },
}));
jest.mock('@/backend/execution/flow/validateFlowForRun', () => ({
  validateFlowForRun: async () => ({ isRunnable: true, issues: [] }),
  validateFlowObjectForRun: async () => ({ isRunnable: true, issues: [] }),
}));

import { runFlow } from '@/backend/execution/flow/runFlow';
import { clockLine } from '@/utils/shared/ownLines';
import { tellWorkingFolder } from '@/backend/execution/flow/workingFolder';
import { ToolHandler } from '@/backend/execution/flow/handlers/ToolHandler';
import { encodeToolName } from '@/backend/execution/flow/handlers/toolNamespace';
import { offerCallerTools } from '@/backend/execution/flow/callerToolOffers';
import { addProject, bindChatProject, removeProject, setActiveProject } from '@/backend/services/projects/projectStore';
import { saveItem } from '@/utils/storage/backend';

jest.setTimeout(60_000);

type Sent = { model: string; messages: Array<{ role: string; content: unknown }> };
const CHECK = encodeToolName('srv', 'check_status');

function node(id: string, type: string, properties: Record<string, unknown> = {}): FlowNode {
  return { id, type, position: { x: 0, y: 0 }, data: { label: id, type, properties } } as FlowNode;
}

describe('the conversation sent to the model only grows at its end', () => {
  let server: Server;
  let dataDir: string;
  let previousDataDir: string | undefined;
  const requests: Sent[] = [];
  let replies = 0;

  beforeAll(async () => {
    server = createServer((request, response) => {
      const chunks: Buffer[] = [];
      request.on('data', (chunk) => chunks.push(Buffer.from(chunk)));
      request.on('end', () => {
        const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        requests.push(body);
        replies++;
        const usage = { prompt_tokens: 3, completion_tokens: 2, total_tokens: 5 };
        const finishReason = JSON.stringify(body.messages.at(-1)?.content).includes('Limit this answer') ? 'length' : 'stop';
        const toolRounds = body.messages.filter((message: { role: string }) => message.role === 'tool').length;
        if (body.model === 'looping' && toolRounds < 3) {
          const call = { index: 0, id: `call_${toolRounds}`, type: 'function', function: { name: CHECK, arguments: '{}' } };
          response.writeHead(200, { 'Content-Type': 'text/event-stream' });
          const chunk = (choices: unknown[], extra = {}) => `data: ${JSON.stringify({ id: `c${replies}`, object: 'chat.completion.chunk', created: 1, model: 'looping', choices, ...extra })}\n\n`;
          response.write(chunk([{ index: 0, delta: { role: 'assistant', tool_calls: [call] }, finish_reason: null }]));
          response.write(chunk([{ index: 0, delta: {}, finish_reason: 'tool_calls' }]));
          response.write(chunk([], { usage }));
          response.end('data: [DONE]\n\n');
          return;
        }
        if (body.stream) {
          response.writeHead(200, { 'Content-Type': 'text/event-stream' });
          const chunk = (choices: unknown[], extra = {}) => `data: ${JSON.stringify({ id: `c${replies}`, object: 'chat.completion.chunk', created: 1, model: 'steady', choices, ...extra })}\n\n`;
          response.write(chunk([{ index: 0, delta: { role: 'assistant', content: `Answer ${replies}` }, finish_reason: null }]));
          response.write(chunk([{ index: 0, delta: {}, finish_reason: finishReason }]));
          response.write(chunk([], { usage }));
          response.end('data: [DONE]\n\n');
          return;
        }
        response.writeHead(200, { 'Content-Type': 'application/json' });
        response.end(JSON.stringify({
          id: `c${replies}`, object: 'chat.completion', created: 1, model: 'steady',
          choices: [{ index: 0, finish_reason: finishReason, logprobs: null, message: { role: 'assistant', content: `Answer ${replies}`, refusal: null } }],
          usage,
        }));
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    mockModels = ['steady', 'looping'].map((id) => ({ id, name: id, provider: 'openai', adapter: 'openai', ApiKey: 'loopback-fixture-key',
      baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1` } as Model));
    previousDataDir = process.env.FLUJO_DATA_DIR;
    dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'flujo-append-only-'));
    process.env.FLUJO_DATA_DIR = dataDir;
    await fs.mkdir(path.join(dataDir, 'workspaces', 'default-workspace', 'db'), { recursive: true });
    await saveItem(StorageKey.MODELS, mockModels);
  });

  afterAll(async () => {
    jest.restoreAllMocks();
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    if (previousDataDir === undefined) delete process.env.FLUJO_DATA_DIR;
    else process.env.FLUJO_DATA_DIR = previousDataDir;
    await fs.rm(dataDir, { recursive: true, force: true, maxRetries: 5 }).catch(() => undefined);
  });

  it('keeps request N-1 as the start of request N, each new message with the time it arrived', async () => {
    const flow = {
      id: 'clocked', name: 'clocked',
      nodes: [node('start', 'start', { promptTemplate: 'You help.' }), node('step', 'process', { boundModel: 'steady', promptTemplate: 'Answer briefly.' })],
      edges: [{ id: 'e', source: 'start', target: 'step', data: { edgeType: 'standard' } }],
    } as unknown as Flow;
    const first = new Date('2026-12-11T09:15:00Z');
    const second = new Date('2026-12-11T17:42:00Z');
    const now = jest.spyOn(Date, 'now').mockReturnValue(first.getTime());

    const turn1 = await runFlow({ flowDefinition: flow, mode: 'conversation', source: 'chat', userTurn: true,
      messages: [{ id: 'u1', role: 'user', content: 'What is on my list?' }] });
    expect(turn1.status).toBe('completed');

    now.mockReturnValue(second.getTime());
    // The chat client sends the whole history back, without FLUJO's time lines.
    const history = turn1.messages.map((message) => {
      const copy = { ...message } as Record<string, unknown>;
      delete copy.clock;
      return copy;
    });
    const turn2 = await runFlow({ flowDefinition: flow, mode: 'conversation', source: 'chat', userTurn: true, conversationId: turn1.conversationId,
      messages: [...history, { id: 'u2', role: 'user', content: 'And tomorrow?' }] as never });
    expect(turn2.status).toBe('completed');
    now.mockRestore();

    const [request1, request2] = requests;
    expect(request2.messages.slice(0, request1.messages.length)).toEqual(request1.messages);
    expect(request1.messages.at(-1)).toEqual({ role: 'user', content: `What is on my list?\n\n${clockLine(first)}` });
    expect(request2.messages.at(-1)).toEqual({ role: 'user', content: `And tomorrow?\n\n${clockLine(second)}` });
    // The frozen system prompt carries no time at all.
    expect(JSON.stringify(request2.messages.filter((message) => message.role === 'system'))).not.toContain('[FLUJO] Sent');
  });

  it('reports an output limit only for the turn that reached it', async () => {
    const flow = {
      id: 'turn-limit', name: 'turn-limit',
      nodes: [node('start', 'start'), node('step', 'process', { boundModel: 'steady', promptTemplate: 'Answer briefly.' })],
      edges: [{ id: 'e', source: 'start', target: 'step', data: { edgeType: 'standard' } }],
    } as unknown as Flow;
    const first = await runFlow({ flowDefinition: flow, mode: 'conversation', source: 'chat', userTurn: true,
      messages: [{ id: 'limit-u1', role: 'user', content: 'Limit this answer' }] });
    expect(first.outputLimitReached).toBe(true);

    const second = await runFlow({ flowDefinition: flow, mode: 'conversation', source: 'chat', userTurn: true,
      conversationId: first.conversationId,
      messages: [...first.messages, { id: 'limit-u2', role: 'user', content: 'Answer completely now' }] as never });
    expect(second.messages).toEqual(expect.arrayContaining([expect.objectContaining({ id: expect.any(String), cutOff: 'length' })]));
    expect(second.outputLimitReached).toBe(false);
  });

  it('tells the AI once when another computer sent a message, and keeps that out of the chat and its name', async () => {
    const flow = {
      id: 'linked', name: 'linked',
      nodes: [node('start', 'start'), node('step', 'process', { boundModel: 'steady', promptTemplate: 'Answer briefly.' })],
      edges: [{ id: 'e', source: 'start', target: 'step', data: { edgeType: 'standard' } }],
    } as unknown as Flow;
    const there = clockLine(new Date('2026-12-25T18:55:00Z'));
    requests.length = 0;
    const run = await runFlow({ flowDefinition: flow, mode: 'conversation', source: 'chat', userTurn: true,
      messages: [{ role: 'user', content: `hello #1\n\n${there}` }] });
    expect(requests[0].messages.at(-1)).toEqual({ role: 'user', content: `hello #1\n\n${there}` });
    expect(run.messages[0]).toMatchObject({ content: 'hello #1', clock: there });
    expect(run.sharedState.title).toBe('hello #1');
  });

  describe('the folder the chat works in', () => {
    const flow = {
      id: 'foldered', name: 'foldered',
      nodes: [node('start', 'start'), node('step', 'process', { boundModel: 'steady', promptTemplate: 'Answer briefly.' })],
      edges: [{ id: 'e', source: 'start', target: 'step', data: { edgeType: 'standard' } }],
    } as unknown as Flow;
    const say = async (conversationId: string, content: string, extra: Partial<Parameters<typeof runFlow>[0]> = {}) => {
      requests.length = 0;
      const run = await runFlow({ flowDefinition: flow, mode: 'conversation', source: 'chat', conversationId, resumeAsNewTurn: true, userTurn: true,
        messages: [{ id: `${conversationId}-${content}`, role: 'user', content }], ...extra });
      expect(run.status).toBe('completed');
      return requests[0].messages;
    };
    const folderOf = (message: { content: unknown } | undefined) => /\[FLUJO\] Working folder: (.*)$/.exec(String(message?.content))?.[1];
    const project = async (name: string) => {
      const folder = path.join(dataDir, name);
      await fs.mkdir(folder, { recursive: true });
      return addProject(folder);
    };

    it('is told from the first message, again after it was changed, and in what the chat starts', async () => {
      const [first, second] = [await project('first'), await project('second')];
      await bindChatProject('foldered-chat', first);
      const turn1 = await say('foldered-chat', 'One');
      expect(folderOf(turn1.at(-1))).toBe(first);

      await bindChatProject('foldered-chat', second);
      const turn2 = await say('foldered-chat', 'Two');
      expect(turn2.slice(0, turn1.length)).toEqual(turn1);
      expect(folderOf(turn2.at(-1))).toBe(second);
      expect(JSON.stringify(turn2.filter((message) => message.role === 'system'))).not.toContain('Working folder');

      await setActiveProject(first);
      expect(folderOf((await say('foldered-child', 'Do a part', { parentRunId: 'foldered-chat' })).at(-1))).toBe(second);
      expect(folderOf((await say('fresh-chat', 'Hi')).at(-1))).toBeUndefined();

      await removeProject(second);
      const [correction] = await tellWorkingFolder([{ id: 'late', role: 'user', content: 'Wait', timestamp: 1 }], 'foldered-chat');
      expect(correction.workingFolder).toBe('');
      expect(folderOf((await say('foldered-chat', 'Three')).at(-1))).toBe('none');
    });

    it('is not told to an app that brings its own tools, unless the chat was put in a folder', async () => {
      const folder = await project('for-apps');
      const tool = { type: 'function' as const, function: { name: 'edit_file', parameters: { type: 'object', properties: {} } } };
      for (const [id, told] of [['app-chat', undefined], ['app-chat-in-folder', folder]] as const) {
        if (told) await bindChatProject(id, told);
        const withdraw = offerCallerTools(id, [tool], () => {});
        try { expect(folderOf((await say(id, 'Hi')).at(-1))).toBe(told); } finally { withdraw(); }
      }
    });
  });

  it('shows the real tool budget in its last tenth on that round\'s last tool result, and still only appends', async () => {
    jest.spyOn(ToolHandler, 'processMCPNodes').mockImplementation(async () => ({
      success: true,
      value: { availableTools: [{ name: CHECK, originalName: 'check_status', server: 'srv', description: 'Status of the job.', inputSchema: { type: 'object', properties: {} } }] },
    }));
    const flow = {
      id: 'budgeted', name: 'budgeted',
      nodes: [
        node('start', 'start'),
        node('step', 'process', { boundModel: 'looping', promptTemplate: 'Wait for the job.', maxTurns: 4 }),
        node('tools', 'mcp', { boundServer: 'srv', enabledTools: ['check_status'] }),
      ],
      edges: [
        { id: 'e', source: 'start', target: 'step', data: { edgeType: 'standard' } },
        { id: 't', source: 'step', target: 'tools', data: { edgeType: 'mcp' } },
      ],
    } as unknown as Flow;
    requests.length = 0;

    const run = await runFlow({ flowDefinition: flow, mode: 'conversation', source: 'schedule', prompt: 'Check the job until it is done.' });
    expect(run.status).toBe('completed');

    const looping = requests.filter((request) => request.model === 'looping');
    expect(looping).toHaveLength(4);
    for (let index = 1; index < looping.length; index++) {
      expect(looping[index].messages.slice(0, looping[index - 1].messages.length)).toEqual(looping[index - 1].messages);
    }
    const results = looping.at(-1)!.messages.filter((message) => message.role === 'tool').map((message) => String(message.content));
    // Budget 4: the last tenth is round 3, the last round that may still run tools.
    expect(results[0]).toContain('still running');
    expect(results[0]).not.toContain('[FLUJO]');
    expect(results[1]).not.toContain('[FLUJO]');
    expect(results[2]).toContain('still running');
    expect(results[2]).toMatch(/\n\n\[FLUJO\] Tool round 3 of 4, 0 min since this request\.$/);
  });
});
