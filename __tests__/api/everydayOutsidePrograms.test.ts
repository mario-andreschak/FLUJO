/** @jest-environment node */
/**
 * Everyday combinations for outside programs that use FLUJO as their AI, their agent or their app:
 * real client libraries against the real FLUJO server, routes, runs, files and restarts, with a played AI.
 */
import { randomUUID } from 'node:crypto';
import { promises as fs, readFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import OpenAI from 'openai';
import Anthropic from '@anthropic-ai/sdk';
import * as a2a from '@a2a-js/sdk';
import * as a2aClient from '@a2a-js/sdk/client';
import { Client as McpClient } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type { Flow } from '@/shared/types/flow';
import type { MCPServerConfig } from '@/shared/types/mcp/mcp';
import { StorageKey } from '@/shared/types/storage';
import { createChatStore, messagesAtTheEnd } from '@/frontend/chat/store';
import { filesOf, mediaOf, textOf } from '@/frontend/chat/talk/messageContent';
import { StandInDevice } from '../frontend/chat/standInServer';
import { startAnthropicStandIn } from '../../scripts/anthropic-stand-in.mjs';
import { RealChatServer } from '../helpers/realChatServer';
import { waitUntil } from '../helpers/waitFor';

const ONE_PIXEL_PNG_B64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
const SAMPLE_PDF_B64 = readFileSync(path.join(__dirname, '..', 'fixtures', 'chat-attachments', 'sample.pdf')).toString('base64');

const ECHO_APP_SOURCE = `
import { createInterface } from 'node:readline';
const send = msg => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...msg }) + '\\n');
createInterface({ input: process.stdin }).on('line', line => {
  const { id, method, params } = JSON.parse(line);
  if (method === 'initialize') {
    send({ id, result: { protocolVersion: params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'echoapp', version: '1.0.0' } } });
  } else if (method === 'tools/list') {
    send({ id, result: { tools: [{ name: 'ping_echo', description: 'Echo a word back', inputSchema: { type: 'object', properties: { word: { type: 'string' } }, required: ['word'] } }] } });
  } else if (method === 'tools/call' && params.name === 'ping_echo') {
    send({ id, result: { content: [{ type: 'text', text: 'echo:' + String(params.arguments?.word ?? '') }] } });
  } else if (method === 'ping') {
    send({ id, result: {} });
  } else if (id !== undefined) {
    send({ id, error: { code: -32601, message: 'Method not found' } });
  }
}).on('close', () => process.exit(0));
`;

let flujo: RealChatServer;
let wireProvider: Server;
const wireRequests: Array<Record<string, unknown>> = [];
let nextWireReply: { status?: number; body?: unknown; times?: number } | undefined;

async function registerWatchedModel() {
  const { loadItem, saveItem } = flujo.part<typeof import('@/utils/storage/backend')>('utils/storage/backend');
  const port = (wireProvider.address() as AddressInfo).port;
  const models = await loadItem<Array<Record<string, unknown>>>(StorageKey.MODELS, []);
  if (models.some(m => m.id === 'watched')) return;
  await saveItem(StorageKey.MODELS, [
    ...models,
    {
      ...models[0],
      id: 'watched',
      name: 'watched',
      displayName: 'Watched',
      baseUrl: `http://127.0.0.1:${port}/v1`,
    },
    {
      ...models[0],
      id: 'slashed-id',
      name: 'openai/gpt-4o-mini',
      displayName: 'openai/gpt-4o-mini',
    },
    {
      ...models[0],
      id: 'policy-fast',
      name: 'policy/fast',
      displayName: 'policy/fast',
      fallbackPolicy: { modelIds: ['watched', 'played'] },
    },
  ]);
}

async function registerAgents() {
  const { flowService } = flujo.part<typeof import('@/backend/services/flow')>('backend/services/flow');
  const mkNode = (id: string, type: string, properties: Record<string, unknown> = {}) =>
    ({ id, type, position: { x: 0, y: 0 }, data: { label: id, type, properties } });
  if (!(await flowService.getFlow('human-flow'))) {
    await flowService.saveFlow({
      id: 'human-flow',
      name: 'HumanFlow',
      nodes: [
        mkNode('start', 'start'),
        mkNode('human', 'human', { title: 'Approve deploy', prompt: 'Proceed with deploy?' }),
        mkNode('proc', 'process', { boundModel: 'played', promptTemplate: 'Deploy approved.' }),
      ],
      edges: [
        { id: 'e1', source: 'start', target: 'human', data: { edgeType: 'standard' } },
        { id: 'e2', source: 'human', target: 'proc', data: { edgeType: 'standard' } },
      ],
    } as unknown as Flow);
  }
  if (!(await flowService.getFlow('preamble-question-flow'))) {
    await flowService.saveFlow({
      id: 'preamble-question-flow',
      name: 'PreambleQuestionFlow',
      nodes: [
        mkNode('start', 'start'),
        mkNode('ask', 'process', { boundModel: 'watched', allowQuestion: true, promptTemplate: 'Summarize before asking.' }),
      ],
      edges: [
        { id: 'e1', source: 'start', target: 'ask', data: { edgeType: 'standard' } },
      ],
    } as unknown as Flow);
  }
  for (const [id, name] of [['outside-chat-flow', 'OutsideChatFlow'], ['outside-resp-flow', 'OutsideRespFlow'], ['outside-msg-flow', 'OutsideMsgFlow']] as const) {
    if (!(await flowService.getFlow(id))) {
      await flowService.saveFlow({
        id,
        name,
        nodes: [
          mkNode('start', 'start'),
          mkNode('proc', 'process', { boundModel: 'played', promptTemplate: 'Answer concisely.' }),
        ],
        edges: [{ id: 'e1', source: 'start', target: 'proc', data: { edgeType: 'standard' } }],
      } as unknown as Flow);
    }
  }
  if (!(await flowService.getFlow('multi-step-flow'))) {
    await flowService.saveFlow({
      id: 'multi-step-flow',
      name: 'MultiStepFlow',
      nodes: [
        mkNode('start', 'start'),
        mkNode('step1', 'process', { boundModel: 'played', promptTemplate: 'StepOneMarker: gather inputs.' }),
        mkNode('step2', 'process', { boundModel: 'played', promptTemplate: 'StepTwoMarker: synthesize final answer.' }),
      ],
      edges: [
        { id: 'e1', source: 'start', target: 'step1', data: { edgeType: 'standard' } },
        { id: 'e2', source: 'step1', target: 'step2', data: { edgeType: 'standard' } },
      ],
    } as unknown as Flow);
  }
  const appFolder = flujo.inDb('..', 'mcp-servers', 'echoapp');
  await fs.mkdir(appFolder, { recursive: true });
  const appScript = path.join(appFolder, 'server.mjs');
  await fs.writeFile(appScript, ECHO_APP_SOURCE, 'utf8');
  await flujo.withApps(async apps => {
    const existing = await apps.loadServerConfigs();
    const names = new Set(Array.isArray(existing) ? existing.map(s => s.name) : []);
    if (!names.has('echoapp')) {
      await apps.updateServerConfig('echoapp', {
        name: 'echoapp',
        transport: 'stdio',
        command: process.execPath,
        args: [appScript],
        rootPath: appFolder,
        disabled: false,
        exposeAsMcpServer: true,
      } as unknown as MCPServerConfig, { add: true });
    }
    if (!names.has('privateapp')) {
      await apps.updateServerConfig('privateapp', {
        name: 'privateapp',
        transport: 'stdio',
        command: process.execPath,
        args: [appScript],
        rootPath: appFolder,
        disabled: false,
        exposeAsMcpServer: false,
      } as unknown as MCPServerConfig, { add: true });
    }
  });
}

const openAiClient = (headers?: Record<string, string>) =>
  new OpenAI({
    baseURL: `${flujo.address}/v1`,
    apiKey: 'flujo',
    maxRetries: 0,
    ...(headers ? { defaultHeaders: headers } : {}),
  });

const anthropicClient = (headers?: Record<string, string>) =>
  new Anthropic({
    baseURL: flujo.address,
    apiKey: 'flujo',
    maxRetries: 0,
    ...(headers ? { defaultHeaders: headers } : {}),
  });

beforeAll(async () => {
  wireProvider = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(Buffer.from(chunk as Buffer));
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown>;
    wireRequests.push(body);
    const custom = nextWireReply;
    if (custom?.times && custom.times > 1) custom.times -= 1;
    else nextWireReply = undefined;
    if (custom?.status && custom.status >= 400) {
      res.writeHead(custom.status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(custom.body ?? { error: { message: 'Upstream failure', type: 'server_error', code: 'upstream_down' } }));
      return;
    }
    const payload = custom?.body ?? {
      id: 'chatcmpl-watched',
      object: 'chat.completion',
      created: 1,
      model: 'watched',
      choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: '{"city":"Vienna","ok":true}<<STOP>>trailing' } }],
      usage: { prompt_tokens: 11, completion_tokens: 7, total_tokens: 18 },
    };
    if (body.stream === true) {
      const choice = (payload as { choices: Array<{ finish_reason: string; message: Record<string, unknown> }> }).choices[0]!;
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.write(`data: ${JSON.stringify({ id: 'chatcmpl-watched', object: 'chat.completion.chunk', created: 1, model: 'watched', choices: [{ index: 0, delta: choice.message, finish_reason: null }] })}\n\n`);
      res.write(`data: ${JSON.stringify({ id: 'chatcmpl-watched', object: 'chat.completion.chunk', created: 1, model: 'watched', choices: [{ index: 0, delta: {}, finish_reason: choice.finish_reason }], usage: (payload as { usage?: unknown }).usage })}\n\n`);
      res.end('data: [DONE]\n\n');
      return;
    }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(payload));
  });
  await new Promise<void>(resolve => wireProvider.listen(0, '127.0.0.1', resolve));
  flujo = await RealChatServer.start();
  await registerWatchedModel();
  await registerAgents();
});

afterAll(async () => {
  await flujo.close();
  wireProvider.closeAllConnections();
  await new Promise<void>(resolve => wireProvider.close(() => resolve()));
});

describe('clear errors of the right kind across outside client libraries', () => {
  it.each([
    {
      name: 'unknown workspace on /v1/models list',
      ask: () => openAiClient({ 'x-flujo-workspace': 'missing-workspace' }).models.list(),
      kind: 'openai' as const,
      status: 404,
      code: 'UNKNOWN_WORKSPACE',
      type: 'invalid_request_error',
    },
    {
      name: 'unknown workspace on /v1/models/{id} retrieve',
      ask: () => openAiClient({ 'x-flujo-workspace': 'missing-workspace' }).models.retrieve('model-played'),
      kind: 'openai' as const,
      status: 404,
      code: 'UNKNOWN_WORKSPACE',
      type: 'invalid_request_error',
    },
    {
      name: 'invalid workspace name on /v1/chat/completions',
      ask: () => openAiClient({ 'x-flujo-workspace': '../bad' }).chat.completions.create({
        model: 'model-played',
        messages: [{ role: 'user', content: 'hello' }],
      }),
      kind: 'openai' as const,
      status: 400,
      code: 'invalid_request',
      type: 'invalid_request_error',
    },
    {
      name: 'unknown workspace on /v1/chat/completions',
      ask: () => openAiClient({ 'x-flujo-workspace': 'missing-workspace' }).chat.completions.create({
        model: 'flow-Agent',
        messages: [{ role: 'user', content: 'hello' }],
      }),
      kind: 'openai' as const,
      status: 404,
      code: 'UNKNOWN_WORKSPACE',
      type: 'invalid_request_error',
    },
    {
      name: 'unknown workspace on /v1/responses',
      ask: () => openAiClient({ 'x-flujo-workspace': 'missing-workspace' }).responses.create({
        model: 'model-played',
        input: 'hello',
      }),
      kind: 'openai' as const,
      status: 404,
      code: 'UNKNOWN_WORKSPACE',
      type: 'invalid_request_error',
    },
    {
      name: 'unknown workspace on /v1/messages',
      ask: () => anthropicClient({ 'x-flujo-workspace': 'missing-workspace' }).messages.create({
        model: 'model-played',
        max_tokens: 64,
        messages: [{ role: 'user', content: 'hello' }],
      }),
      kind: 'anthropic' as const,
      status: 404,
      code: undefined,
      type: 'not_found_error',
    },
    {
      name: 'missing flow with stream: true on /v1/responses',
      ask: async () => {
        const stream = await openAiClient().responses.create({
          model: 'flow-DoesNotExist',
          stream: true,
          input: 'hello',
        });
        for await (const _event of stream) { /* unreachable */ }
      },
      kind: 'openai' as const,
      status: 400,
      code: 'flow_not_found',
      type: 'invalid_request_error',
    },
    {
      name: 'missing flow with stream: true on /v1/messages',
      ask: async () => {
        const stream = await anthropicClient().messages.create({
          model: 'flow-DoesNotExist',
          max_tokens: 64,
          stream: true,
          messages: [{ role: 'user', content: 'hello' }],
        });
        for await (const _event of stream) { /* unreachable */ }
      },
      kind: 'anthropic' as const,
      status: 400,
      code: undefined,
      type: 'invalid_request_error',
    },
    {
      name: 'unknown workspace on /v1/models list from versioned messages client',
      ask: () => anthropicClient({ 'x-flujo-workspace': 'missing-workspace' }).models.list(),
      kind: 'anthropic' as const,
      status: 404,
      code: undefined,
      type: 'not_found_error',
    },
    {
      name: 'unknown model on /v1/models/{id} retrieve from versioned messages client',
      ask: () => anthropicClient().models.retrieve('model-DoesNotExist'),
      kind: 'anthropic' as const,
      status: 404,
      code: undefined,
      type: 'not_found_error',
    },
  ])('returns a structured protocol error for $name', async ({ ask, kind, status, code, type }) => {
    let caught: unknown;
    try {
      await ask();
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeDefined();
    if (kind === 'openai') {
      expect(caught).toBeInstanceOf(OpenAI.APIError);
      const apiErr = caught as InstanceType<typeof OpenAI.APIError>;
      expect(apiErr.status).toBe(status);
      expect(typeof apiErr.error).toBe('object');
      expect(apiErr.type).toBe(type);
      expect(apiErr.code).toBe(code);
      expect(apiErr.message).toEqual(expect.any(String));
    } else {
      expect(caught).toBeInstanceOf(Anthropic.APIError);
      const apiErr = caught as InstanceType<typeof Anthropic.APIError>;
      expect(apiErr.status).toBe(status);
      expect((apiErr.error as { error?: { type?: string } })?.error?.type).toBe(type);
    }
  });

  it.each([
    { id: 'policy/fast', pathSegments: ['models', 'policy', 'fast'] },
    { id: 'model-openai/gpt-4o-mini', pathSegments: ['models', 'model-openai', 'gpt-4o-mini'] },
  ])('retrieves slashed model id $id via SDKs and unencoded multi-segment /v1/models path', async ({ id, pathSegments }) => {
    expect(await openAiClient().models.retrieve(id)).toMatchObject({ id, object: 'model' });
    expect(await anthropicClient().models.retrieve(id)).toMatchObject({ id });
    const catchAll = flujo.part<typeof import('@/app/v1/[[...path]]/route')>('app/v1/[[...path]]/route');
    const unencoded = await catchAll.GET(
      new Request(`http://localhost/v1/${pathSegments.join('/')}`),
      { params: Promise.resolve({ path: pathSegments }) },
    );
    expect(unencoded.status).toBe(200);
    expect(await unencoded.json()).toEqual({ id, object: 'model' });
    const headRes = await catchAll.HEAD(
      new Request(`http://localhost/v1/${pathSegments.join('/')}`, { method: 'HEAD' }),
      { params: Promise.resolve({ path: pathSegments }) },
    );
    expect(headRes.status).toBe(200);
  });
});

describe('chat completions structured output, tool_choice, max_completion_tokens and stop sequences', () => {
  const sampleTool: OpenAI.ChatCompletionFunctionTool = {
    type: 'function',
    function: {
      name: 'lookup_city',
      description: 'Look up a city',
      parameters: { type: 'object', properties: { city: { type: 'string' } }, required: ['city'] },
    },
  };

  it.each([
    {
      name: 'json_schema response_format + max_completion_tokens + stop (non-stream)',
      run: async () => {
        const res = await openAiClient().chat.completions.create({
          model: 'model-Watched',
          messages: [{ role: 'user', content: 'Give Vienna JSON' }],
          max_completion_tokens: 77,
          stop: ['<<STOP>>'],
          response_format: {
            type: 'json_schema',
            json_schema: {
              name: 'city_reply',
              strict: true,
              schema: { type: 'object', properties: { city: { type: 'string' }, ok: { type: 'boolean' } }, required: ['city', 'ok'] },
            },
          },
        });
        expect(res.choices[0]?.message.content).toBe('{"city":"Vienna","ok":true}');
        expect(JSON.parse(res.choices[0]!.message.content!)).toEqual({ city: 'Vienna', ok: true });
        const sent = wireRequests.at(-1)!;
        expect(sent.max_tokens).toBe(77);
        expect(JSON.stringify(sent.messages)).toContain('JSON Schema');
      },
    },
    {
      name: 'stop sequence cuts streamed direct-model and flow completions cleanly',
      run: async () => {
        const directStream = openAiClient().chat.completions.stream({
          model: 'model-Watched',
          messages: [{ role: 'user', content: 'Stream with stop' }],
          stop: '<<STOP>>',
        });
        const directFinal = await directStream.finalChatCompletion();
        expect(directFinal.choices[0]?.message.content).toBe('{"city":"Vienna","ok":true}');

        flujo.ai.thinks = true;
        try {
          const sawMediaChunks: unknown[] = [];
          const flowRawStream = await openAiClient().chat.completions.create({
            model: 'flow-Agent',
            stream: true,
            messages: [{ role: 'user', content: 'flow-stop-stream-check' }],
            stop: ['<<CUT>>'],
          });
          let flowText = '';
          await Promise.all([
            (async () => {
              for await (const chunk of flowRawStream) {
                const delta = chunk.choices[0]?.delta as { content?: string; media?: unknown } | undefined;
                if (delta?.content) flowText += delta.content;
                if (delta?.media) sawMediaChunks.push(delta.media);
              }
            })(),
            flujo.ai.goOn('flow-stop-stream-check', {
              text: 'Kept part<<CUT>>Dropped part',
              images: [`data:image/png;base64,${ONE_PIXEL_PNG_B64}`],
            }),
          ]);
          expect(flowText).toBe('Kept part');
          expect(sawMediaChunks).toEqual([]);
        } finally {
          flujo.ai.thinks = false;
        }
      },
    },
    {
      name: 'tool_choice none omits tools, while named tool_choice instructs the model and rejects unknown tools',
      run: async () => {
        await openAiClient().chat.completions.create({
          model: 'model-Watched',
          messages: [{ role: 'user', content: 'Do not call tools' }],
          tools: [sampleTool],
          tool_choice: 'none',
        });
        expect(wireRequests.at(-1)?.tools).toBeUndefined();

        await openAiClient().chat.completions.create({
          model: 'model-Watched',
          messages: [{ role: 'user', content: 'Must call lookup_city' }],
          tools: [sampleTool],
          tool_choice: { type: 'function', function: { name: 'lookup_city' } },
        });
        expect(JSON.stringify(wireRequests.at(-1)?.messages)).toContain('lookup_city');

        await expect(openAiClient().chat.completions.create({
          model: 'model-Watched',
          messages: [{ role: 'user', content: 'Demand missing tool' }],
          tools: [sampleTool],
          tool_choice: { type: 'function', function: { name: 'not_offered' } },
        })).rejects.toMatchObject({ status: 400, param: 'tool_choice' });

        await expect(openAiClient().chat.completions.create({
          model: 'model-Watched',
          messages: [{ role: 'user', content: 'Demand missing allowed_tools' }],
          tools: [sampleTool],
          tool_choice: {
            type: 'allowed_tools',
            allowed_tools: { mode: 'required', tools: [{ type: 'function', function: { name: 'not_offered' } }] },
          },
        })).rejects.toMatchObject({ status: 400, param: 'tool_choice' });
      },
    },
  ])('$name', async ({ run }) => {
    await run();
  });
});

describe('breaking off in the middle stops the background run', () => {
  it.each([
    {
      name: 'aborting a streamed /v1/chat/completions flow run',
      marker: 'abort-stream-chat-flow',
      start: async (signal: AbortSignal, marker: string) => {
        const stream = await openAiClient().chat.completions.create({
          model: 'flow-Agent',
          stream: true,
          messages: [{ role: 'user', content: marker }],
        }, { signal });
        for await (const _chunk of stream) { /* aborted mid-stream */ }
      },
    },
    {
      name: 'aborting a non-streamed /v1/chat/completions flow run',
      marker: 'abort-once-chat-flow',
      start: async (signal: AbortSignal, marker: string) => {
        await openAiClient().chat.completions.create({
          model: 'flow-Agent',
          messages: [{ role: 'user', content: marker }],
        }, { signal });
      },
    },
    {
      name: 'aborting a streamed /v1/responses flow run',
      marker: 'abort-stream-resp-flow',
      start: async (signal: AbortSignal, marker: string) => {
        const stream = await openAiClient().responses.create({
          model: 'flow-Agent',
          stream: true,
          input: marker,
        }, { signal });
        for await (const _event of stream) { /* aborted mid-stream */ }
      },
    },
    {
      name: 'aborting a non-streamed /v1/responses flow run',
      marker: 'abort-once-resp-flow',
      start: async (signal: AbortSignal, marker: string) => {
        await openAiClient().responses.create({
          model: 'flow-Agent',
          input: marker,
        }, { signal });
      },
    },
    {
      name: 'aborting a streamed /v1/messages flow run',
      marker: 'abort-stream-msg-flow',
      start: async (signal: AbortSignal, marker: string) => {
        const stream = await anthropicClient().messages.create({
          model: 'flow-Agent',
          max_tokens: 128,
          stream: true,
          messages: [{ role: 'user', content: marker }],
        }, { signal });
        for await (const _event of stream) { /* aborted mid-stream */ }
      },
    },
    {
      name: 'aborting an MCP /mcp-flows tool call over StreamableHTTPClientTransport',
      marker: 'abort-mcp-flows-http',
      start: async (signal: AbortSignal, marker: string) => {
        const client = new McpClient({ name: 'outside-http-mcp', version: '1.0.0' });
        const transport = new StreamableHTTPClientTransport(new URL(`${flujo.address}/mcp-flows`));
        await client.connect(transport);
        try {
          await client.callTool({ name: 'agent', arguments: { input: marker } }, undefined, { signal });
        } finally {
          await client.close().catch(() => undefined);
        }
      },
    },
    {
      name: 'aborting an execute_flow call through standalone mcp-servers/flujo over StdioClientTransport',
      marker: 'abort-mcp-flujo-stdio',
      start: async (signal: AbortSignal, marker: string) => {
        const client = new McpClient({ name: 'outside-stdio-mcp', version: '1.0.0' });
        const transport = new StdioClientTransport({
          command: process.execPath,
          args: [path.resolve(__dirname, '../../mcp-servers/flujo/dist/index.js')],
          env: { ...(process.env as Record<string, string>), FLUJO_BASE_URL: flujo.address },
          stderr: 'pipe',
        });
        await client.connect(transport);
        try {
          await client.callTool({ name: 'execute_flow', arguments: { flow: 'Agent', input: marker } }, undefined, { signal });
        } finally {
          await client.close().catch(() => undefined);
        }
      },
    },
  ])('$name', async ({ marker, start }) => {
    flujo.ai.thinks = true;
    const ac = new AbortController();
    try {
      const pending = start(ac.signal, marker).catch(() => undefined);
      await waitUntil(() => flujo.ai.isThinkingAbout(marker), { waitingFor: `AI to start ${marker}` });
      await flujo.ai.begin(marker, 'First words...');
      ac.abort();
      await pending;
      await waitUntil(() => flujo.ai.thinkersAbout(marker) === 0, { waitingFor: `AI run ${marker} to stop` });
      await flujo.rest();
    } finally {
      flujo.ai.finishAll();
    }
  });
});

describe('agents that ask a question or wait for a yes when called by outside programs', () => {
  it.each([
    {
      name: 'Human step via /v1/chat/completions (once & stream) reports waiting text without internal tool_calls',
      run: async () => {
        const once = await openAiClient().chat.completions.create({
          model: 'flow-HumanFlow',
          messages: [{ role: 'user', content: 'Deploy release 1' }],
        });
        expect(once.choices[0]?.finish_reason).toBe('stop');
        expect(once.choices[0]?.message.tool_calls).toBeUndefined();
        expect(once.choices[0]?.message.content).toContain('waiting for a person');

        const streamed = await openAiClient().chat.completions.stream({
          model: 'flow-HumanFlow',
          messages: [{ role: 'user', content: 'Deploy release 2' }],
        }).finalChatCompletion();
        expect(streamed.choices[0]?.finish_reason).toBe('stop');
        expect(streamed.choices[0]?.message.tool_calls).toBeUndefined();
        expect(streamed.choices[0]?.message.content).toContain('waiting for a person');

        const preambleQuestionReply = () => ({
          body: {
            id: 'chatcmpl-prep',
            object: 'chat.completion',
            created: 1,
            model: 'watched',
            choices: [{
              index: 0,
              finish_reason: 'tool_calls',
              message: {
                role: 'assistant',
                content: 'PREAMBLE_BEFORE_WAIT.',
                tool_calls: [{
                  index: 0,
                  id: 'call_prep_q1',
                  type: 'function',
                  function: {
                    name: 'question',
                    arguments: JSON.stringify({ questions: [{ prompt: 'Proceed with deploy?', options: ['Yes', 'No'] }] }),
                  },
                }],
              },
            }],
          },
        });
        nextWireReply = preambleQuestionReply();
        const onceWithPreamble = await openAiClient().chat.completions.create({
          model: 'flow-PreambleQuestionFlow',
          messages: [{ role: 'user', content: 'Deploy with preamble once' }],
        });
        expect(onceWithPreamble.choices[0]?.message.content).toMatch(/^PREAMBLE_BEFORE_WAIT\.\n\nThe flow is waiting for a person/);

        nextWireReply = preambleQuestionReply();
        const streamedWithExplicitConv = await openAiClient().chat.completions.stream({
          model: 'flow-PreambleQuestionFlow',
          messages: [{ role: 'user', content: 'Deploy with preamble stream' }],
          metadata: { conversationId: `outside-conv-${randomUUID()}` },
        }).finalChatCompletion();
        expect(streamedWithExplicitConv.choices[0]?.message.content).toMatch(/^PREAMBLE_BEFORE_WAIT\.\n\nThe flow is waiting for a person/);
      },
    },
    {
      name: 'Human step via /v1/responses and /v1/messages (once & stream) reports waiting text instead of empty answer',
      run: async () => {
        const rOnce = await openAiClient().responses.create({ model: 'flow-HumanFlow', input: 'Deploy via responses' });
        expect(rOnce.status).toBe('completed');
        expect(rOnce.output_text).toContain('waiting for a person');

        const rStream = await openAiClient().responses.stream({ model: 'flow-HumanFlow', input: 'Deploy via responses stream' }).finalResponse();
        expect(rStream.output_text).toContain('waiting for a person');

        const mOnce = await anthropicClient().messages.create({
          model: 'flow-HumanFlow',
          max_tokens: 200,
          messages: [{ role: 'user', content: 'Deploy via messages' }],
        });
        expect(mOnce.stop_reason).toBe('end_turn');
        expect(JSON.stringify(mOnce.content)).toContain('waiting for a person');

        const mStream = await anthropicClient().messages.stream({
          model: 'flow-HumanFlow',
          max_tokens: 200,
          messages: [{ role: 'user', content: 'Deploy via messages stream' }],
        }).finalMessage();
        expect(JSON.stringify(mStream.content)).toContain('waiting for a person');
      },
    },
    {
      name: 'Agent asking a question via /v1/responses and /v1/a2a parks at once, survives restart, and finishes when answered in FLUJO',
      run: async () => {
        flujo.ai.thinks = true;
        let respText = '';
        try {
          const [resp] = await Promise.all([
            openAiClient().responses.create({ model: 'flow-Agent', input: 'outside-question-resp' }),
            flujo.ai.goOn('outside-question-resp', [
              { name: 'question', args: { questions: [{ prompt: 'Target cluster?', options: ['eu-west', 'us-east'] }] } },
            ]),
          ]);
          respText = resp.output_text;

          const client = await new a2aClient.ClientFactory().createFromUrl(flujo.address);
          const req = a2a.SendMessageRequest.fromJSON({
            message: { messageId: randomUUID(), role: 'ROLE_USER', parts: [{ text: 'outside-question-a2a' }] },
            metadata: { skillId: 'agent' },
          });
          const [a2aRaw] = await Promise.all([
            client.sendMessage(req),
            flujo.ai.goOn('outside-question-a2a', [
              { name: 'question', args: { questions: [{ prompt: 'Approve rollout?', options: ['Yes', 'No'] }] } },
            ]),
          ]);
          const a2aTask = a2a.Task.toJSON(a2aRaw as a2a.Task) as { status?: { state?: string; message?: unknown } };
          expect(a2aTask.status?.state).toBe('TASK_STATE_FAILED');
          expect(JSON.stringify(a2aTask.status)).toContain('needs a person in FLUJO');
        } finally {
          flujo.ai.thinks = false;
        }
        expect(respText).toContain('waiting for a person');
        const convMatch = /conversation ([A-Za-z0-9_-]+)/.exec(respText);
        expect(convMatch?.[1]).toBeTruthy();
        const convId = convMatch![1]!;

        await flujo.restart();
        await registerWatchedModel();
        await registerAgents();

        const matter = (await flujo.api().needsYou()).matters.find(m => m.chat === convId && m.kind === 'question');
        expect(matter).toBeDefined();
        await flujo.api().answerMatter(matter!.id, { action: 'answer', answers: [['eu-west']] });
        await waitUntil(async () => JSON.stringify((await flujo.api().openChat(convId, {})).messages).includes('Done.'),
          { waitingFor: 'the agent to finish its work with the answer' });
        await flujo.rest();
      },
    },
  ])('$name', async ({ run }) => {
    await run();
  });
});

describe('outside-program conversations are marked as outside programs in FLUJO and stay out of person-led error inbox', () => {
  it.each([
    {
      name: '/v1/chat/completions outside call appears under Outside programs filter and lights up agent use',
      flowId: 'outside-chat-flow',
      marker: 'outside-source-chat-marker',
      call: () => openAiClient().chat.completions.create({
        model: 'flow-OutsideChatFlow',
        messages: [{ role: 'user', content: 'outside-source-chat-marker' }],
      }),
    },
    {
      name: '/v1/responses outside call appears under Outside programs filter and lights up agent use',
      flowId: 'outside-resp-flow',
      marker: 'outside-source-resp-marker',
      call: () => openAiClient().responses.create({
        model: 'flow-OutsideRespFlow',
        input: 'outside-source-resp-marker',
      }),
    },
    {
      name: '/v1/messages outside call appears under Outside programs filter and lights up agent use',
      flowId: 'outside-msg-flow',
      marker: 'outside-source-msg-marker',
      call: () => anthropicClient().messages.create({
        model: 'flow-OutsideMsgFlow',
        max_tokens: 64,
        messages: [{ role: 'user', content: 'outside-source-msg-marker' }],
      }),
    },
  ])('$name', async ({ flowId, call }) => {
    await call();
    await flujo.rest();
    const listed = await flujo.api().list({ source: 'api' });
    const allListed = [...listed.groups.needsYou, ...listed.groups.working, ...listed.groups.automations, ...listed.rows];
    expect(allListed.some(item => item.flowId === flowId && item.source === 'api')).toBe(true);

    const useRes = await fetch(`${flujo.address}/api/flow/${encodeURIComponent(flowId)}/use`);
    expect(useRes.status).toBe(200);
    const useBody = await useRes.json() as { hasOutsidePrograms?: boolean };
    expect(useBody.hasOutsidePrograms).toBe(true);

    const beforeIds = new Set((await flujo.api().needsYou()).matters.map(m => m.id));
    flujo.ai.refusesWith = 'This account has no money.';
    await expect(call()).rejects.toThrow();
    await flujo.rest();
    const endedMatters = (await flujo.api().needsYou()).matters.filter(m => !beforeIds.has(m.id) && m.id.endsWith('~ended'));
    expect(endedMatters).toEqual([]);
  });
});

describe('model and agent discovery, flow readiness, A2A cards and workspace direct-model switch', () => {
  it.each([
    {
      name: 'OpenAI and Anthropic SDKs list flows, models and policies without leaking provider secrets',
      run: async () => {
        const oaPage = await openAiClient().models.list();
        const oaIds = oaPage.data.map(m => m.id);
        expect(oaIds).toEqual(expect.arrayContaining([
          'flow-Agent', 'flow-MultiStepFlow', 'model-played', 'model-Watched', 'model-openai/gpt-4o-mini', 'policy/fast',
        ]));
        for (const item of oaPage.data) {
          expect(Object.keys(item).sort()).toEqual(['id', 'object']);
        }

        const anthIds: string[] = [];
        for await (const item of anthropicClient().models.list()) {
          anthIds.push(item.id);
        }
        expect(anthIds).toEqual(expect.arrayContaining(['flow-Agent', 'model-played', 'policy/fast']));
      },
    },
    {
      name: 'Flow readiness endpoint and A2A agent cards report runnable agents and missing flows accurately',
      run: async () => {
        const ready = await fetch(`${flujo.address}/v1/flows/agent/readiness`);
        expect(ready.status).toBe(200);
        expect(await ready.json()).toEqual({ state: 'ready', issues: [] });

        const missing = await fetch(`${flujo.address}/v1/flows/no-such-flow/readiness`);
        expect(missing.status).toBe(200);
        expect(await missing.json()).toMatchObject({ state: 'missing' });

        for (const cardPath of ['/.well-known/agent-card.json', '/v1/a2a/card']) {
          const cardRes = await fetch(`${flujo.address}${cardPath}`);
          expect(cardRes.status).toBe(200);
          const card = await cardRes.json() as { skills?: Array<{ id: string }> };
          expect(card.skills?.map(s => s.id)).toContain('agent');
        }
      },
    },
    {
      name: 'Switching off direct model calls hides models from /v1/models and returns 403 while agents keep working',
      run: async () => {
        const { loadItem, saveItem } = flujo.part<typeof import('@/utils/storage/backend')>('utils/storage/backend');
        const prev = await loadItem<Record<string, unknown> | undefined>(StorageKey.SPEECH_SETTINGS, undefined);
        await saveItem(StorageKey.SPEECH_SETTINGS, { ...(prev ?? {}), modelAccess: { directModelCalls: false, quickChat: true } });
        try {
          const listed = await openAiClient().models.list();
          expect(listed.data.some(m => m.id.startsWith('model-') || m.id.startsWith('policy/'))).toBe(false);
          expect(listed.data.some(m => m.id === 'flow-Agent')).toBe(true);

          await expect(openAiClient().chat.completions.create({
            model: 'model-played',
            messages: [{ role: 'user', content: 'blocked' }],
          })).rejects.toMatchObject({ status: 403, code: 'direct_model_calls_disabled' });

          await expect(openAiClient().responses.create({
            model: 'model-played',
            input: 'blocked',
          })).rejects.toMatchObject({ status: 403, code: 'direct_model_calls_disabled' });

          await expect(anthropicClient().messages.create({
            model: 'model-played',
            max_tokens: 32,
            messages: [{ role: 'user', content: 'blocked' }],
          })).rejects.toMatchObject({ status: 403 });

          const flowOk = await openAiClient().responses.create({ model: 'flow-Agent', input: 'agent still allowed' });
          expect(flowOk.output_text).toBe('Done.');
        } finally {
          await saveItem(StorageKey.SPEECH_SETTINGS, prev ?? {});
        }
      },
    },
  ])('$name', async ({ run }) => {
    await run();
  });
});

describe('asking once and in a stream, system text, fallback policies, token limits, count_tokens and unusual allowed fields', () => {
  it.each([
    {
      name: 'once and stream across Chat Completions, Responses, Messages and A2A with system and developer instructions',
      run: async () => {
        const chatOnce = await openAiClient().chat.completions.create({
          model: 'model-played',
          messages: [
            { role: 'developer', content: 'DEV_RULE_771' },
            { role: 'user', content: 'USER_PROMPT_771' },
          ],
        });
        expect(chatOnce.choices[0]?.message.content).toBe('Done.');
        expect(chatOnce.usage).toBeUndefined();
        expect(flujo.ai.told.some(t => t.includes('DEV_RULE_771') && t.includes('USER_PROMPT_771'))).toBe(true);

        const watchedOnce = await openAiClient().chat.completions.create({
          model: 'model-Watched',
          stop: ['<<STOP>>'],
          messages: [{ role: 'user', content: 'Usage check' }],
        });
        expect(watchedOnce.usage).toMatchObject({ prompt_tokens: 11, completion_tokens: 7, total_tokens: 18 });

        const respStream = await openAiClient().responses.stream({
          model: 'model-Watched',
          instructions: 'SYS_RESP_882',
          input: 'USER_RESP_882',
        }).finalResponse();
        expect(respStream.output_text).toContain('Vienna');
        expect(respStream.usage?.total_tokens).toBe(18);
        expect(JSON.stringify(wireRequests.at(-1)?.messages)).toContain('SYS_RESP_882');

        const msgStream = await anthropicClient().messages.stream({
          model: 'model-Watched',
          max_tokens: 128,
          stop_sequences: ['<<STOP>>'],
          system: [{ type: 'text', text: 'SYS_MSG_993' }],
          messages: [{ role: 'user', content: 'USER_MSG_993' }],
        }).finalMessage();
        expect(msgStream.content[0]).toMatchObject({ type: 'text', text: '{"city":"Vienna","ok":true}' });
        expect(msgStream.usage.input_tokens).toBe(11);
        expect(JSON.stringify(wireRequests.at(-1)?.messages)).toContain('SYS_MSG_993');

        const a2aCli = await new a2aClient.ClientFactory().createFromUrl(flujo.address);
        const a2aEvents: unknown[] = [];
        for await (const ev of a2aCli.sendMessageStream(a2a.SendMessageRequest.fromJSON({
          message: { messageId: randomUUID(), role: 'ROLE_USER', parts: [{ text: 'USER_A2A_STREAM_44' }] },
          metadata: { skillId: 'agent' },
        }))) {
          a2aEvents.push(ev);
        }
        expect(JSON.stringify(a2aEvents)).toContain('Done.');
        expect(flujo.ai.told.some(t => t.includes('USER_A2A_STREAM_44'))).toBe(true);
      },
    },
    {
      name: 'fallback policy model succeeds via backup member when primary AI fails',
      run: async () => {
        nextWireReply = { status: 503, times: 99, body: { error: { message: 'Primary watched down', type: 'server_error', code: 'unavailable' } } };
        try {
          const res = await openAiClient().responses.create({
            model: 'policy/fast',
            input: 'Use policy fallback 503',
          });
          expect(res.output_text).toBe('Done.');
          expect(flujo.ai.told.some(t => t.includes('Use policy fallback 503'))).toBe(true);
        } finally {
          nextWireReply = undefined;
        }
      },
    },
    {
      name: 'unusual allowed fields and hosted tools succeed and report x-flujo-ignored-settings and x-flujo-ignored-tools',
      run: async () => {
        const respRaw = await openAiClient().responses.create({
          model: 'model-played',
          input: 'Codex style request',
          reasoning: { effort: 'high' },
          store: true,
          service_tier: 'auto',
          top_p: 0.9,
          parallel_tool_calls: true,
          tools: [{ type: 'web_search_preview' }],
        } as unknown as OpenAI.Responses.ResponseCreateParamsNonStreaming).withResponse();
        expect(respRaw.data.output_text).toBe('Done.');
        expect(respRaw.response.headers.get('x-flujo-ignored-settings')).toContain('reasoning');
        expect(respRaw.response.headers.get('x-flujo-ignored-tools')).toContain('web_search_preview');

        const msgRaw = await anthropicClient().messages.create({
          model: 'model-played',
          max_tokens: 2048,
          thinking: { type: 'enabled', budget_tokens: 1024 },
          top_p: 0.9,
          top_k: 20,
          service_tier: 'auto',
          tools: [{ type: 'web_search_20250305', name: 'web_search' }],
          messages: [{ role: 'user', content: 'Claude Code style request' }],
        } as unknown as Anthropic.MessageCreateParamsNonStreaming).withResponse();
        expect(msgRaw.data.content[0]).toMatchObject({ type: 'text', text: 'Done.' });
        expect(msgRaw.response.headers.get('x-flujo-ignored-settings')).toContain('thinking');
        expect(msgRaw.response.headers.get('x-flujo-ignored-tools')).toContain('web_search_20250305');
      },
    },
    {
      name: 'JSON schema formats, stop_sequences, length truncation reasons and count_tokens work across Responses and Messages',
      run: async () => {
        const respJson = await openAiClient().responses.create({
          model: 'model-Watched',
          input: 'Return Vienna JSON via Responses',
          text: {
            format: {
              type: 'json_schema',
              name: 'city_schema',
              schema: { type: 'object', properties: { city: { type: 'string' }, ok: { type: 'boolean' } }, required: ['city', 'ok'] },
            },
          },
        });
        expect(respJson.output_text).toContain('"Vienna"');
        expect(JSON.stringify(wireRequests.at(-1)?.messages)).toContain('JSON Schema');

        const msgStopped = await anthropicClient().messages.create({
          model: 'model-Watched',
          max_tokens: 64,
          stop_sequences: ['<<STOP>>'],
          output_config: {
            format: {
              type: 'json_schema',
              schema: { type: 'object', properties: { city: { type: 'string' }, ok: { type: 'boolean' } }, required: ['city', 'ok'] },
            },
          },
          messages: [{ role: 'user', content: 'Return Vienna JSON via Messages' }],
        } as unknown as Anthropic.MessageCreateParamsNonStreaming);
        expect(msgStopped.stop_reason).toBe('stop_sequence');
        expect(msgStopped.content[0]).toMatchObject({ type: 'text', text: '{"city":"Vienna","ok":true}' });
        expect(JSON.stringify(wireRequests.at(-1)?.messages)).toContain('JSON Schema');

        nextWireReply = {
          body: {
            id: 'chatcmpl-len', object: 'chat.completion', created: 1, model: 'watched',
            choices: [{ index: 0, finish_reason: 'length', message: { role: 'assistant', content: 'Cut short' } }],
            usage: { prompt_tokens: 5, completion_tokens: 10, total_tokens: 15 },
          },
        };
        const respLen = await openAiClient().responses.create({ model: 'model-Watched', input: 'Hit token cap', max_output_tokens: 10 });
        expect(respLen.status).toBe('incomplete');
        expect(respLen.incomplete_details?.reason).toBe('max_output_tokens');

        nextWireReply = {
          body: {
            id: 'chatcmpl-len2', object: 'chat.completion', created: 1, model: 'watched',
            choices: [{ index: 0, finish_reason: 'length', message: { role: 'assistant', content: 'Cut short 2' } }],
            usage: { prompt_tokens: 5, completion_tokens: 10, total_tokens: 15 },
          },
        };
        const msgLen = await anthropicClient().messages.create({
          model: 'model-Watched', max_tokens: 10, messages: [{ role: 'user', content: 'Hit token cap' }],
        });
        expect(msgLen.stop_reason).toBe('max_tokens');

        const counted = await anthropicClient().messages.countTokens({
          model: 'model-played',
          system: 'Count system prompt tokens too',
          messages: [{ role: 'user', content: 'Count these everyday input tokens accurately.' }],
        });
        expect(counted.input_tokens).toBeGreaterThan(5);
      },
    },
  ])('$name', async ({ run }) => {
    await run();
  });
});

describe('sending pictures and files across outside client libraries and preserving them across restart', () => {
  it.each([
    {
      name: 'Chat Completions sends image_url + PDF file to an agent and keeps the talk across restart',
      run: async () => {
        const res = await openAiClient().chat.completions.create({
          model: 'flow-Agent',
          messages: [{
            role: 'user',
            content: [
              { type: 'text', text: 'CHAT_FILE_WORDS_101' },
              { type: 'image_url', image_url: { url: `data:image/png;base64,${ONE_PIXEL_PNG_B64}` } },
              { type: 'file', file: { filename: 'report.pdf', file_data: `data:application/pdf;base64,${SAMPLE_PDF_B64}` } },
            ],
          }],
        }).withResponse();
        expect(res.data.choices[0]?.message.content).toBe('Done.');
        expect(flujo.ai.told.some(t => t.includes('CHAT_FILE_WORDS_101') && t.includes('image_url'))).toBe(true);
        const convId = res.response.headers.get('x-flujo-conversation-id');
        expect(convId).toBeTruthy();
        await flujo.rest();
        await flujo.restart();
        await registerWatchedModel();
        await registerAgents();
        const opened = await flujo.api().openChat(convId!, {});
        expect(JSON.stringify(opened.messages)).toContain('CHAT_FILE_WORDS_101');
      },
    },
    {
      name: 'Responses API sends input_image + PDF input_file and refuses unsupported file_id clearly',
      run: async () => {
        const res = await openAiClient().responses.create({
          model: 'flow-Agent',
          input: [{
            role: 'user',
            content: [
              { type: 'input_text', text: 'RESP_FILE_WORDS_202' },
              { type: 'input_image', image_url: `data:image/png;base64,${ONE_PIXEL_PNG_B64}`, detail: 'auto' },
              { type: 'input_file', filename: 'spec.pdf', file_data: `data:application/pdf;base64,${SAMPLE_PDF_B64}` },
            ],
          }],
        });
        expect(res.output_text).toBe('Done.');
        expect(flujo.ai.told.some(t => t.includes('RESP_FILE_WORDS_202') && t.includes('image_url'))).toBe(true);

        await expect(openAiClient().responses.create({
          model: 'model-played',
          input: [{ role: 'user', content: [{ type: 'input_file', file_id: 'file-abc123' }] }],
        })).rejects.toMatchObject({ status: 400 });
      },
    },
    {
      name: 'Anthropic Messages sends base64 image + PDF document + plain-text document',
      run: async () => {
        const res = await anthropicClient().messages.create({
          model: 'flow-Agent',
          max_tokens: 128,
          messages: [{
            role: 'user',
            content: [
              { type: 'text', text: 'MSG_FILE_WORDS_303' },
              { type: 'image', source: { type: 'base64', media_type: 'image/png', data: ONE_PIXEL_PNG_B64 } },
              { type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: SAMPLE_PDF_B64 } },
              { type: 'document', source: { type: 'text', media_type: 'text/plain', data: 'PLAIN_DOC_CONTENT_303' } },
            ],
          }],
        });
        expect(res.content[0]).toMatchObject({ type: 'text', text: 'Done.' });
        expect(flujo.ai.told.some(t => t.includes('MSG_FILE_WORDS_303') && t.includes('PLAIN_DOC_CONTENT_303'))).toBe(true);
      },
    },
    {
      name: 'Responses and Messages turns with a web-address-only picture can be corrected on the page and keep the picture',
      run: async () => {
        const respImageUrl = 'https://images.example.test/gallery/sunrise-42';
        const msgImageUrl = 'https://images.example.test/gallery/harbor-99';

        await openAiClient().responses.create({
          model: 'flow-Agent',
          input: [{
            role: 'user',
            content: [
              { type: 'input_text', text: 'RESP_URL_IMG_BEFORE_701' },
              { type: 'input_image', image_url: respImageUrl },
            ],
          }],
        });

        await anthropicClient().messages.create({
          model: 'flow-Agent',
          max_tokens: 128,
          messages: [{
            role: 'user',
            content: [
              { type: 'text', text: 'MSG_URL_IMG_BEFORE_702' },
              { type: 'image', source: { type: 'url', url: msgImageUrl } },
            ],
          }],
        });

        const listed = await flujo.api().list({ limit: 50 });
        const respConvId = listed.rows.find(c => c.title.includes('RESP_URL_IMG_BEFORE_701'))?.id;
        const msgConvId = listed.rows.find(c => c.title.includes('MSG_URL_IMG_BEFORE_702'))?.id;
        expect(respConvId).toBeTruthy();
        expect(msgConvId).toBeTruthy();

        const device = new StandInDevice();
        const store = createChatStore(flujo.api(), device.storage());
        for (const [convId, imageUrl, afterFirst, afterSecond] of [
          [respConvId!, respImageUrl, 'RESP_URL_IMG_AFTER_701', 'RESP_URL_IMG_AGAIN_701'],
          [msgConvId!, msgImageUrl, 'MSG_URL_IMG_AFTER_702', 'MSG_URL_IMG_AGAIN_702'],
        ] as const) {
          const opened = await flujo.api().openChat(convId, {});
          const userMsg = opened.messages.find(m => m.role === 'user')!;
          expect(mediaOf(userMsg)).toEqual([{ type: 'image', url: imageUrl }]);

          const versionOne = await store.sendCorrected(convId, userMsg.id, {
            text: afterFirst,
            mentions: {},
            files: filesOf(userMsg),
            skills: userMsg.skills,
          });
          await flujo.rest();

          await waitUntil(async () => {
            const failed = messagesAtTheEnd(store.getState().chats.get(versionOne)).find(m => m.state === 'failed');
            if (failed) throw new Error(failed.why ?? failed.problem?.detail ?? failed.problem?.key ?? 'send failed');
            const snap = await flujo.api().openChat(versionOne, {});
            return snap.messages.some(m => m.role === 'user' && textOf(m) === afterFirst)
              && snap.messages.some(m => m.role === 'assistant');
          }, { waitingFor: `corrected message ${afterFirst} to be answered` });

          const snapOne = await flujo.api().openChat(versionOne, {});
          const correctedOne = snapOne.messages.find(m => m.role === 'user' && textOf(m) === afterFirst)!;
          expect(mediaOf(correctedOne)).toEqual([{ type: 'image', url: imageUrl }]);
          expect(correctedOne.media?.[0]?.resourceUri).toBeUndefined();
          expect(flujo.ai.told.some(t => t.includes(afterFirst) && t.includes(imageUrl))).toBe(true);

          const versionTwo = await store.sendCorrected(versionOne, correctedOne.id, {
            text: afterSecond,
            mentions: {},
            files: filesOf(correctedOne),
            skills: correctedOne.skills,
          });
          await flujo.rest();

          await waitUntil(async () => {
            const failed = messagesAtTheEnd(store.getState().chats.get(versionTwo)).find(m => m.state === 'failed');
            if (failed) throw new Error(failed.why ?? failed.problem?.detail ?? failed.problem?.key ?? 'send failed');
            const snap = await flujo.api().openChat(versionTwo, {});
            return snap.messages.some(m => m.role === 'user' && textOf(m) === afterSecond)
              && snap.messages.some(m => m.role === 'assistant');
          }, { waitingFor: `second corrected message ${afterSecond} to be answered` });

          const snapTwo = await flujo.api().openChat(versionTwo, {});
          const correctedTwo = snapTwo.messages.find(m => m.role === 'user' && textOf(m) === afterSecond)!;
          expect(mediaOf(correctedTwo)).toEqual([{ type: 'image', url: imageUrl }]);
          expect(flujo.ai.told.some(t => t.includes(afterSecond) && t.includes(imageUrl))).toBe(true);
        }
      },
    },
    {
      name: 'A2A sends inline image/PDF bytes and refuses unsupported archive MIME types with -32005',
      run: async () => {
        const cli = await new a2aClient.ClientFactory().createFromUrl(flujo.address);
        const raw = await cli.sendMessage(a2a.SendMessageRequest.fromJSON({
          message: {
            messageId: randomUUID(),
            role: 'ROLE_USER',
            parts: [
              { text: 'A2A_FILE_WORDS_404' },
              { raw: ONE_PIXEL_PNG_B64, mediaType: 'image/png', filename: 'dot.png' },
            ],
          },
          metadata: { skillId: 'agent' },
        }));
        const task = a2a.Task.toJSON(raw as a2a.Task) as { id: string; contextId: string; status?: { state?: string } };
        expect(task.status?.state).toBe('TASK_STATE_COMPLETED');
        expect(flujo.ai.told.some(t => t.includes('A2A_FILE_WORDS_404'))).toBe(true);

        const badRes = await fetch(`${flujo.address}/v1/a2a`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            jsonrpc: '2.0',
            id: 'bad-mime',
            method: 'SendMessage',
            params: {
              message: {
                messageId: randomUUID(),
                role: 'ROLE_USER',
                parts: [{ raw: Buffer.from('tar').toString('base64'), mediaType: 'application/x-tar', filename: 'x.tar' }],
              },
            },
          }),
        });
        const badBody = await badRes.json() as { error?: { code?: number } };
        expect(badBody.error?.code).toBe(-32005);
      },
    },
  ])('$name', async ({ run }) => {
    await run();
  });
});

describe('multi-turn continuity and parallel client tools (one failed) across direct models, multi-step agents and restarts', () => {
  it.each([
    {
      name: 'Responses previous_response_id runs parallel client tools (one failed) across a FLUJO restart, cancels waiting responses, and rejects finished ids',
      run: async () => {
        const tools: OpenAI.Responses.Tool[] = [
          { type: 'function', name: 'read_alpha', description: 'Read alpha', parameters: { type: 'object', properties: { k: { type: 'string' } }, required: ['k'] }, strict: false },
          { type: 'function', name: 'read_beta', description: 'Read beta', parameters: { type: 'object', properties: { k: { type: 'string' } }, required: ['k'] }, strict: false },
        ];
        flujo.ai.thinks = true;
        let first!: OpenAI.Responses.Response;
        try {
          [first] = await Promise.all([
            openAiClient().responses.create({ model: 'model-played', input: 'resp-prev-parallel-1', tools }),
            flujo.ai.goOn('resp-prev-parallel-1', [
              { name: 'read_alpha', args: { k: 'one' } },
              { name: 'read_beta', args: { k: 'two' } },
            ]),
          ]);
        } finally {
          flujo.ai.thinks = false;
        }
        const calls = first.output.filter((item): item is OpenAI.Responses.ResponseFunctionToolCall => item.type === 'function_call');
        expect(calls.map(c => c.name)).toEqual(['read_alpha', 'read_beta']);

        const waitingDir = path.join(flujo.inDb('..'), 'waiting-responses');
        await waitUntil(async () => {
          const files = await fs.readdir(waitingDir).catch(() => []);
          return files.some(f => f.endsWith('.jsonl.gz'));
        }, { waitingFor: 'waiting response to flush to disk before restart' });

        await flujo.restart();
        await registerWatchedModel();
        await registerAgents();

        const second = await openAiClient().responses.create({
          model: 'model-played',
          tools,
          previous_response_id: first.id,
          input: [
            { type: 'function_call_output', call_id: calls[0]!.call_id, output: 'ALPHA_OK_42' },
            { type: 'function_call_output', call_id: calls[1]!.call_id, output: 'ERROR_BETA_TIMEOUT' },
          ],
        });
        expect(second.output_text).toBe('Done.');
        expect(flujo.ai.told.some(t => t.includes('ALPHA_OK_42') && t.includes('ERROR_BETA_TIMEOUT'))).toBe(true);

        await expect(openAiClient().responses.create({
          model: 'model-played',
          previous_response_id: second.id,
          input: 'Try finished id',
        })).rejects.toMatchObject({ status: 400, code: 'previous_response_not_found' });

        flujo.ai.thinks = true;
        let toCancel!: OpenAI.Responses.Response;
        try {
          [toCancel] = await Promise.all([
            openAiClient().responses.create({ model: 'flow-Agent', input: 'resp-to-cancel-9', tools }),
            flujo.ai.goOn('resp-to-cancel-9', [{ name: 'read_alpha', args: { k: 'cancel' } }]),
          ]);
        } finally {
          flujo.ai.thinks = false;
        }
        const cancelled = await openAiClient().responses.cancel(toCancel.id);
        expect(cancelled.status).toBe('cancelled');
      },
    },
    {
      name: 'Multi-step flow runs parallel client tools (one failed) + internal handoff across Chat Completions and Anthropic Messages without leaking internal steps',
      run: async () => {
        const chatTools: OpenAI.ChatCompletionFunctionTool[] = [
          { type: 'function', function: { name: 'fetch_left', parameters: { type: 'object', properties: { id: { type: 'string' } } } } },
          { type: 'function', function: { name: 'fetch_right', parameters: { type: 'object', properties: { id: { type: 'string' } } } } },
        ];
        flujo.ai.thinks = true;
        try {
          const [turn1] = await Promise.all([
            openAiClient().chat.completions.create({
              model: 'flow-MultiStepFlow',
              tools: chatTools,
              messages: [{ role: 'user', content: 'multistep-chat-tools-1' }],
            }),
            flujo.ai.goOn('multistep-chat-tools-1', [
              { name: 'fetch_left', args: { id: 'L1' } },
              { name: 'fetch_right', args: { id: 'R1' } },
            ]),
          ]);
          expect(turn1.choices[0]?.finish_reason).toBe('tool_calls');
          const tcs = turn1.choices[0]!.message.tool_calls!;
          expect(tcs).toHaveLength(2);

          const turn2Promise = openAiClient().chat.completions.create({
            model: 'flow-MultiStepFlow',
            tools: chatTools,
            messages: [
              { role: 'user', content: 'multistep-chat-tools-1' },
              turn1.choices[0]!.message,
              { role: 'tool', tool_call_id: tcs[0]!.id, content: 'LEFT_VALUE_OK' },
              { role: 'tool', tool_call_id: tcs[1]!.id, content: 'Error: RIGHT_FAILED' },
            ],
          });
          await flujo.ai.goOn('LEFT_VALUE_OK', [{ name: 'handoff_to_step2', args: {} }]);
          await flujo.ai.goOn('StepTwoMarker', 'SYNTHESIZED_CHAT_ANSWER');
          const turn2 = await turn2Promise;
          expect(turn2.choices[0]?.finish_reason).toBe('stop');
          expect(turn2.choices[0]?.message.tool_calls).toBeUndefined();
          expect(turn2.choices[0]?.message.content).toBe('SYNTHESIZED_CHAT_ANSWER');

          const anthTools: Anthropic.Tool[] = [
            { name: 'check_one', input_schema: { type: 'object', properties: { q: { type: 'string' } } } },
            { name: 'check_two', input_schema: { type: 'object', properties: { q: { type: 'string' } } } },
          ];
          const [mTurn1] = await Promise.all([
            anthropicClient().messages.create({
              model: 'flow-MultiStepFlow',
              max_tokens: 256,
              tools: anthTools,
              messages: [{ role: 'user', content: 'multistep-anth-tools-1' }],
            }),
            flujo.ai.goOn('multistep-anth-tools-1', [
              { name: 'check_one', args: { q: '1' } },
              { name: 'check_two', args: { q: '2' } },
            ]),
          ]);
          expect(mTurn1.stop_reason).toBe('tool_use');
          const uses = mTurn1.content.filter((b): b is Anthropic.ToolUseBlock => b.type === 'tool_use');
          expect(uses).toHaveLength(2);

          const mTurn2Promise = anthropicClient().messages.create({
            model: 'flow-MultiStepFlow',
            max_tokens: 256,
            tools: anthTools,
            messages: [
              { role: 'user', content: 'multistep-anth-tools-1' },
              { role: 'assistant', content: mTurn1.content },
              {
                role: 'user',
                content: [
                  { type: 'tool_result', tool_use_id: uses[0]!.id, content: 'ONE_SUCCEEDED' },
                  { type: 'tool_result', tool_use_id: uses[1]!.id, is_error: true, content: 'TWO_CRASHED' },
                ],
              },
            ],
          });
          await flujo.ai.goOn('ONE_SUCCEEDED', [{ name: 'handoff_to_step2', args: {} }]);
          await flujo.ai.goOn('StepTwoMarker', 'SYNTHESIZED_ANTH_ANSWER');
          const mTurn2 = await mTurn2Promise;
          expect(mTurn2.stop_reason).toBe('end_turn');
          expect(mTurn2.content).toEqual([{ type: 'text', text: 'SYNTHESIZED_ANTH_ANSWER' }]);
        } finally {
          flujo.ai.thinks = false;
        }
      },
    },
    {
      name: 'Built-in client tools (Responses shell & Anthropic bash_20250124) round-trip cleanly',
      run: async () => {
        flujo.ai.thinks = true;
        try {
          const [r1] = await Promise.all([
            openAiClient().responses.create({
              model: 'model-played',
              input: 'builtin-shell-resp',
              tools: [{ type: 'local_shell' }] as unknown as OpenAI.Responses.Tool[],
            }),
            flujo.ai.goOn('builtin-shell-resp', [{ name: 'local_shell', args: { command: ['echo', 'hi'] } }]),
          ]);
          expect(JSON.stringify(r1.output)).toContain('local_shell_call');

          const [m1] = await Promise.all([
            anthropicClient().messages.create({
              model: 'model-played',
              max_tokens: 128,
              tools: [{ type: 'bash_20250124', name: 'bash' }] as unknown as Anthropic.Tool[],
              messages: [{ role: 'user', content: 'builtin-bash-anth' }],
            }),
            flujo.ai.goOn('builtin-bash-anth', [{ name: 'bash', args: { command: 'pwd' } }]),
          ]);
          expect(m1.stop_reason).toBe('tool_use');
          expect(m1.content.find(b => b.type === 'tool_use')).toMatchObject({ name: 'bash', input: { command: 'pwd' } });
        } finally {
          flujo.ai.thinks = false;
        }
      },
    },
    {
      name: 'Resending full talk history and A2A contextId continue the same conversation in FLUJO',
      run: async () => {
        const first = await openAiClient().chat.completions.create({
          model: 'flow-Agent',
          messages: [{ role: 'user', content: 'CONTINUITY_TURN_ONE_555' }],
        }).withResponse();
        const convId = first.response.headers.get('x-flujo-conversation-id');
        expect(convId).toBeTruthy();

        const second = await openAiClient().chat.completions.create({
          model: 'flow-Agent',
          messages: [
            { role: 'user', content: 'CONTINUITY_TURN_ONE_555' },
            { role: 'assistant', content: first.data.choices[0]!.message.content },
            { role: 'user', content: 'CONTINUITY_TURN_TWO_555' },
          ],
        }).withResponse();
        expect(second.response.headers.get('x-flujo-conversation-id')).toBe(convId);

        const cli = await new a2aClient.ClientFactory().createFromUrl(flujo.address);
        const ctxId = randomUUID();
        const a1 = a2a.Task.toJSON(await cli.sendMessage(a2a.SendMessageRequest.fromJSON({
          message: { messageId: randomUUID(), contextId: ctxId, role: 'ROLE_USER', parts: [{ text: 'A2A_CTX_ONE' }] },
          metadata: { skillId: 'agent' },
        })) as a2a.Task) as { contextId: string };
        const a2 = a2a.Task.toJSON(await cli.sendMessage(a2a.SendMessageRequest.fromJSON({
          message: { messageId: randomUUID(), contextId: ctxId, role: 'ROLE_USER', parts: [{ text: 'A2A_CTX_TWO' }] },
          metadata: { skillId: 'agent' },
        })) as a2a.Task) as { contextId: string };
        expect(a1.contextId).toBe(ctxId);
        expect(a2.contextId).toBe(ctxId);
        expect(flujo.ai.told.some(t => t.includes('A2A_CTX_ONE') && t.includes('A2A_CTX_TWO'))).toBe(true);
      },
    },
  ])('$name', async ({ run }) => {
    await run();
  });
});

describe('long-running non-blocking work, twenty concurrent requests at once, upstream failures and wrong-field errors', () => {
  it.each([
    {
      name: 'Non-blocking A2A returnImmediately inspects working task and cancels it cleanly',
      run: async () => {
        flujo.ai.thinks = true;
        try {
          const cli = await new a2aClient.ClientFactory().createFromUrl(flujo.address);
          const startedRaw = await cli.sendMessage(a2a.SendMessageRequest.fromJSON({
            message: { messageId: randomUUID(), role: 'ROLE_USER', parts: [{ text: 'LONG_NONBLOCKING_A2A' }] },
            configuration: { returnImmediately: true },
            metadata: { skillId: 'agent' },
          }));
          const started = a2a.Task.toJSON(startedRaw as a2a.Task) as { id: string; status?: { state?: string } };
          expect(['TASK_STATE_SUBMITTED', 'TASK_STATE_WORKING']).toContain(started.status?.state);
          await waitUntil(() => flujo.ai.isThinkingAbout('LONG_NONBLOCKING_A2A'), { waitingFor: 'non-blocking A2A run to start' });

          const inspected = a2a.Task.toJSON(await cli.getTask(a2a.GetTaskRequest.fromJSON({ id: started.id })) as a2a.Task) as { status?: { state?: string } };
          expect(['TASK_STATE_SUBMITTED', 'TASK_STATE_WORKING']).toContain(inspected.status?.state);

          const cancelled = a2a.Task.toJSON(await cli.cancelTask(a2a.CancelTaskRequest.fromJSON({ id: started.id })) as a2a.Task) as { status?: { state?: string } };
          expect(cancelled.status?.state).toBe('TASK_STATE_CANCELED');
          await waitUntil(() => flujo.ai.thinkersAbout('LONG_NONBLOCKING_A2A') === 0, { waitingFor: 'cancelled A2A run to stop' });
        } finally {
          flujo.ai.finishAll();
        }
      },
    },
    {
      name: 'Twenty concurrent requests across Chat Completions, Responses, Messages and A2A all finish cleanly',
      run: async () => {
        const cli = await new a2aClient.ClientFactory().createFromUrl(flujo.address);
        const jobs = Array.from({ length: 20 }, (_, i) => {
          const tag = `BURST20_ITEM_${i}`;
          if (i % 4 === 0) {
            return openAiClient().chat.completions.create({
              model: i % 8 === 0 ? 'model-played' : 'flow-Agent',
              messages: [{ role: 'user', content: tag }],
            }).then(r => r.choices[0]?.message.content);
          }
          if (i % 4 === 1) {
            return openAiClient().responses.create({
              model: i % 8 === 1 ? 'model-played' : 'flow-Agent',
              input: tag,
            }).then(r => r.output_text);
          }
          if (i % 4 === 2) {
            return anthropicClient().messages.create({
              model: i % 8 === 2 ? 'model-played' : 'flow-Agent',
              max_tokens: 64,
              messages: [{ role: 'user', content: tag }],
            }).then(r => (r.content[0] as { text?: string })?.text);
          }
          return cli.sendMessage(a2a.SendMessageRequest.fromJSON({
            message: { messageId: randomUUID(), role: 'ROLE_USER', parts: [{ text: tag }] },
            metadata: { skillId: 'agent' },
          })).then(r => JSON.stringify(a2a.Task.toJSON(r as a2a.Task)));
        });
        const settled = await Promise.all(jobs);
        expect(settled).toHaveLength(20);
        for (const out of settled) {
          expect(out).toContain('Done.');
        }
        await flujo.rest();
      },
    },
    {
      name: 'Wrong fields and upstream provider 429/502 errors surface clear protocol errors',
      run: async () => {
        await expect(openAiClient().responses.create({
          model: 'model-played',
          input: 'no background',
          background: true,
        } as unknown as OpenAI.Responses.ResponseCreateParamsNonStreaming)).rejects.toMatchObject({ status: 400 });

        await expect(openAiClient().chat.completions.create({
          model: 'model-played',
          messages: [{ role: 'user', content: 'invalid stop type' }],
          stop: [123 as unknown as string],
        })).rejects.toMatchObject({ status: 400, param: 'stop' });

        nextWireReply = { status: 429, times: 99, body: { error: { message: 'Quota exceeded upstream', type: 'rate_limit_error', code: 'rate_limit_exceeded' } } };
        try {
          await expect(openAiClient().chat.completions.create({
            model: 'model-Watched',
            messages: [{ role: 'user', content: 'trigger 429' }],
          })).rejects.toMatchObject({ status: 429 });
        } finally {
          nextWireReply = undefined;
        }

        nextWireReply = { status: 503, times: 99, body: { error: { message: 'Upstream overloaded', type: 'server_error', code: 'overloaded' } } };
        try {
          await expect(anthropicClient().messages.create({
            model: 'model-Watched',
            max_tokens: 32,
            messages: [{ role: 'user', content: 'trigger 503' }],
          })).rejects.toBeInstanceOf(Anthropic.APIError);
        } finally {
          nextWireReply = undefined;
        }
      },
    },
  ])('$name', async ({ run }) => {
    await run();
  });
});

describe('starting, looking at, stopping and listing work through FLUJO MCP servers, meetings and tasks', () => {
  it.each([
    {
      name: 'Standalone mcp-servers/flujo over StdioClientTransport lists, discovers, runs flows, calls apps, manages KV & automations, and reads chats',
      run: async () => {
        const client = new McpClient({ name: 'outside-flujo-stdio', version: '1.0.0' });
        const transport = new StdioClientTransport({
          command: process.execPath,
          args: [path.resolve(__dirname, '../../mcp-servers/flujo/dist/index.js')],
          env: { ...(process.env as Record<string, string>), FLUJO_BASE_URL: flujo.address },
          stderr: 'pipe',
        });
        await client.connect(transport);
        try {
          const tools = await client.listTools();
          expect(tools.tools.map(t => t.name)).toEqual(expect.arrayContaining([
            'discover_capabilities', 'list_flows', 'read_flow', 'explain_flow', 'execute_flow',
            'list_models', 'list_mcp_servers', 'call_mcp_tool', 'list_conversations', 'read_conversation',
            'kv_set', 'kv_get', 'create_planned_execution', 'list_planned_executions', 'delete_planned_execution',
          ]));

          const discoveredFlow = await client.callTool({ name: 'discover_capabilities', arguments: { query: 'MultiStepFlow' } });
          expect(JSON.stringify(discoveredFlow.content)).toContain('MultiStepFlow');

          const discoveredTool = await client.callTool({ name: 'discover_capabilities', arguments: { query: 'ping_echo', server: 'echoapp' } });
          expect(JSON.stringify(discoveredTool)).toContain('ping_echo');

          const echoed = await client.callTool({
            name: 'call_mcp_tool',
            arguments: { server: 'echoapp', tool: 'ping_echo', args: { word: 'from-flujo-mcp' } },
          });
          expect(JSON.stringify(echoed.content)).toContain('echo:from-flujo-mcp');

          const explained = await client.callTool({ name: 'explain_flow', arguments: { flow: 'MultiStepFlow' } });
          expect(JSON.stringify(explained.content)).toContain('step1');

          const createdAuto = await client.callTool({
            name: 'create_planned_execution',
            arguments: {
              name: 'Daily Outside Digest',
              flow: 'Agent',
              input: 'Summarize today',
              enabled: false,
              trigger: { type: 'webhook' },
            },
          });
          expect(createdAuto.isError).toBeFalsy();
          const autoId = (JSON.parse(((createdAuto.content as Array<{ text: string }>)[0]!).text) as { id?: string; execution?: { id?: string } });
          const execId = autoId.id ?? autoId.execution?.id;
          expect(execId).toBeTruthy();
          const listedAuto = await client.callTool({ name: 'list_planned_executions', arguments: { query: 'Daily Outside Digest' } });
          expect(JSON.stringify(listedAuto.content)).toContain('Daily Outside Digest');
          const ranAuto = await client.callTool({ name: 'run_planned_execution', arguments: { execution: execId } });
          expect(ranAuto.isError).toBeFalsy();
          await flujo.rest();
          const deletedAuto = await client.callTool({ name: 'delete_planned_execution', arguments: { execution: execId } });
          expect(deletedAuto.isError).toBeFalsy();

          const ranFlow = await client.callTool({
            name: 'execute_flow',
            arguments: { flow: 'Agent', input: 'MCP_EXECUTE_FLOW_CHECK' },
          });
          expect(JSON.stringify(ranFlow.content)).toContain('Done.');

          const ranWaiting = await client.callTool({
            name: 'execute_flow',
            arguments: { flow: 'HumanFlow', input: 'MCP_EXECUTE_HUMAN_CHECK' },
          });
          expect(JSON.stringify(ranWaiting.content)).toContain('waiting for a person');

          await client.callTool({ name: 'kv_set', arguments: { scope: 'outside-suite', name: 'cursor_page', value: 'page-3' } });
          const kvGot = await client.callTool({ name: 'kv_get', arguments: { scope: 'outside-suite', name: 'cursor_page' } });
          expect(JSON.stringify(kvGot.content)).toContain('page-3');

          const convs = await client.callTool({ name: 'list_conversations', arguments: { limit: 5 } });
          const parsedConvs = JSON.parse(((convs.content as Array<{ text: string }>)[0]!).text) as Array<{ id: string }>;
          expect(parsedConvs.length).toBeGreaterThan(0);
          const readConv = await client.callTool({ name: 'read_conversation', arguments: { conversation: parsedConvs[0]!.id } });
          expect(readConv.isError).toBeFalsy();
        } finally {
          await client.close().catch(() => undefined);
        }
      },
    },
    {
      name: '/mcp-flows and /mcp-proxy over StreamableHTTPClientTransport expose agents and opted-in MCP servers while hiding private ones',
      run: async () => {
        const flowsClient = new McpClient({ name: 'outside-flows-http', version: '1.0.0' });
        await flowsClient.connect(new StreamableHTTPClientTransport(new URL(`${flujo.address}/mcp-flows`)));
        try {
          const listed = await flowsClient.listTools();
          expect(listed.tools.map(t => t.name)).toEqual(expect.arrayContaining(['agent', 'humanflow', 'create_flow']));
          const out = await flowsClient.callTool({ name: 'agent', arguments: { input: 'HTTP_MCP_FLOW_CALL' } });
          expect(JSON.stringify(out.content)).toContain('Done.');
          const waitingOut = await flowsClient.callTool({ name: 'humanflow', arguments: { input: 'HTTP_MCP_HUMAN_CALL' } });
          expect(JSON.stringify(waitingOut.content)).toContain('waiting for a person');
        } finally {
          await flowsClient.close().catch(() => undefined);
        }

        const proxyClient = new McpClient({ name: 'outside-proxy-http', version: '1.0.0' });
        await proxyClient.connect(new StreamableHTTPClientTransport(new URL(`${flujo.address}/mcp-proxy/echoapp`)));
        try {
          const proxyTools = await proxyClient.listTools();
          expect(proxyTools.tools.map(t => t.name)).toEqual(['ping_echo']);
          const res = await proxyClient.callTool({ name: 'ping_echo', arguments: { word: 'proxied' } });
          expect(JSON.stringify(res.content)).toContain('echo:proxied');
        } finally {
          await proxyClient.close().catch(() => undefined);
        }

        const hiddenRes = await fetch(`${flujo.address}/mcp-proxy/privateapp`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'x', version: '1' } } }),
        });
        expect(hiddenRes.status).toBe(404);
      },
    },
    {
      name: '/v1/meetings and /v1/tasks create, list, start, inspect and cancel background work',
      run: async () => {
        const createdRes = await fetch(`${flujo.address}/v1/meetings`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            title: 'Outside API Review',
            openingPrompt: 'MEETING_OUTSIDE_PROMPT_77',
            participants: [
              { name: 'Architect', flowId: 'agent' },
              { name: 'Reviewer', modelId: 'played' },
            ],
            policy: { maxRounds: 1 },
          }),
        });
        expect(createdRes.status).toBe(201);
        const created = await createdRes.json() as { id: string };
        expect(created.id).toBeTruthy();

        const listRes = await fetch(`${flujo.address}/v1/meetings`);
        expect(listRes.status).toBe(200);
        const meetings = await listRes.json() as Array<{ id: string }>;
        expect(meetings.some(m => m.id === created.id)).toBe(true);

        flujo.ai.thinks = true;
        try {
          const startPromise = fetch(`${flujo.address}/v1/meetings/${encodeURIComponent(created.id)}/start`, { method: 'POST' });
          await waitUntil(() => flujo.ai.isThinkingAbout('MEETING_OUTSIDE_PROMPT_77'), { waitingFor: 'meeting participant to start thinking' });
          const cancelRes = await fetch(`${flujo.address}/v1/meetings/${encodeURIComponent(created.id)}/cancel`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ reason: 'Stopped by outside caller' }),
          });
          expect(cancelRes.status).toBe(200);
          const cancelBody = await cancelRes.json() as { meeting?: { status?: string } };
          expect(cancelBody.meeting?.status).toBe('cancelled');
          await startPromise.catch(() => undefined);
          await waitUntil(() => flujo.ai.thinkersAbout('MEETING_OUTSIDE_PROMPT_77') === 0, { waitingFor: 'cancelled meeting run to stop' });
        } finally {
          flujo.ai.finishAll();
        }

        const getMissingTask = await fetch(`${flujo.address}/v1/tasks/nonexistent-task-id`);
        expect(getMissingTask.status).toBe(404);
        const delMissingTask = await fetch(`${flujo.address}/v1/tasks/nonexistent-task-id`, { method: 'DELETE' });
        expect(delMissingTask.status).toBe(404);
      },
    },
  ])('$name', async ({ run }) => {
    await run();
  });
});

describe('JSON format and thinking depth from coding programs across stand-in wire services', () => {
  const STRICT_CITY_SCHEMA: Record<string, unknown> = {
    type: 'object',
    properties: {
      city: { type: 'string' },
      ok: { type: 'boolean' },
    },
    required: ['city', 'ok'],
    additionalProperties: false,
  };

  const LOOSE_CITY_SCHEMA: Record<string, unknown> = {
    type: 'object',
    properties: {
      city: { type: 'string' },
      ok: { type: 'boolean' },
    },
    required: ['city', 'ok'],
  };

  const KEYWORD_CITY_SCHEMA: Record<string, unknown> = {
    type: 'object',
    properties: {
      city: { type: 'string', minLength: 2 },
      ok: { type: 'boolean' },
    },
    required: ['city', 'ok'],
    additionalProperties: false,
  };

  const CHAT_TOOL: OpenAI.ChatCompletionFunctionTool = {
    type: 'function',
    function: {
      name: 'lookup_city',
      description: 'Look up a city',
      parameters: {
        type: 'object',
        properties: { city: { type: 'string' } },
        required: ['city'],
      },
    },
  };

  const RESPONSES_TOOL: OpenAI.Responses.FunctionTool = {
    type: 'function',
    name: 'lookup_city',
    description: 'Look up a city',
    strict: false,
    parameters: {
      type: 'object',
      properties: { city: { type: 'string' } },
      required: ['city'],
    },
  };

  const MESSAGES_TOOL: Anthropic.Tool = {
    name: 'lookup_city',
    description: 'Look up a city',
    input_schema: {
      type: 'object',
      properties: { city: { type: 'string' } },
      required: ['city'],
    },
  };

  const CITY_ANSWER = '{"city":"Vienna","ok":true}';

  const ANTHROPIC_UNKNOWN_SCHEMA_KEYWORDS = new Set([
    'minLength',
    'maxLength',
    'minimum',
    'maximum',
    'exclusiveMinimum',
    'exclusiveMaximum',
    'multipleOf',
    'uniqueItems',
    'patternProperties',
    'minProperties',
    'maxProperties',
  ]);

  function findSchemaKeyword(value: unknown, keyword: string): boolean {
    if (!value || typeof value !== 'object') return false;
    if (Array.isArray(value)) return value.some(item => findSchemaKeyword(item, keyword));
    const rec = value as Record<string, unknown>;
    if (keyword in rec) return true;
    return Object.values(rec).some(child => findSchemaKeyword(child, keyword));
  }

  function anthropicSchemaViolation(value: unknown): string | undefined {
    if (!value || typeof value !== 'object') return undefined;
    if (Array.isArray(value)) {
      for (const item of value) {
        const found = anthropicSchemaViolation(item);
        if (found) return found;
      }
      return undefined;
    }
    const rec = value as Record<string, unknown>;
    for (const key of Object.keys(rec)) {
      if (ANTHROPIC_UNKNOWN_SCHEMA_KEYWORDS.has(key)) {
        return `output_config.format.schema: keyword '${key}' is not supported.`;
      }
    }
    if ((rec.type === 'object' || rec.properties !== undefined) && rec.additionalProperties !== false) {
      return "output_config.format.schema: 'additionalProperties' must be set to false on every object.";
    }
    for (const child of Object.values(rec)) {
      const found = anthropicSchemaViolation(child);
      if (found) return found;
    }
    return undefined;
  }

  function writeOpenAiChatAnswer(res: import('node:http').ServerResponse, body: Record<string, unknown>, modelName: string): void {
    const usage = { prompt_tokens: 12, completion_tokens: 8, total_tokens: 20 };
    if (body.stream === true) {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.write(`data: ${JSON.stringify({ id: 'chatcmpl-standin', object: 'chat.completion.chunk', created: 1, model: modelName, choices: [{ index: 0, delta: { role: 'assistant', content: '{"city":' }, finish_reason: null }] })}\n\n`);
      res.write(`data: ${JSON.stringify({ id: 'chatcmpl-standin', object: 'chat.completion.chunk', created: 1, model: modelName, choices: [{ index: 0, delta: { content: '"Vienna","ok":true}' }, finish_reason: null }] })}\n\n`);
      res.write(`data: ${JSON.stringify({ id: 'chatcmpl-standin', object: 'chat.completion.chunk', created: 1, model: modelName, choices: [{ index: 0, delta: {}, finish_reason: 'stop' }], usage })}\n\n`);
      res.end('data: [DONE]\n\n');
      return;
    }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({
      id: 'chatcmpl-standin',
      object: 'chat.completion',
      created: 1,
      model: modelName,
      choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: CITY_ANSWER } }],
      usage,
    }));
  }

  function writeOpenAiResponsesAnswer(res: import('node:http').ServerResponse, body: Record<string, unknown>, modelName: string): void {
    const envelope = {
      id: 'resp_standin',
      object: 'response',
      created_at: 1,
      model: modelName,
      status: 'completed',
      output: [{
        id: 'msg_standin',
        type: 'message',
        role: 'assistant',
        status: 'completed',
        content: [{ type: 'output_text', text: CITY_ANSWER, annotations: [] }],
      }],
      usage: { input_tokens: 12, output_tokens: 8, total_tokens: 20 },
    };
    if (body.stream === true) {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.write(`event: response.output_text.delta\ndata: ${JSON.stringify({ type: 'response.output_text.delta', delta: '{"city":' })}\n\n`);
      res.write(`event: response.output_text.delta\ndata: ${JSON.stringify({ type: 'response.output_text.delta', delta: '"Vienna","ok":true}' })}\n\n`);
      res.write(`event: response.completed\ndata: ${JSON.stringify({ type: 'response.completed', response: envelope })}\n\n`);
      res.end();
      return;
    }
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(envelope));
  }

  function writeOpenAi400(res: import('node:http').ServerResponse, message: string, param: string): void {
    res.writeHead(400, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({
      error: {
        message,
        type: 'invalid_request_error',
        code: 'unsupported_parameter',
        param,
      },
    }));
  }

  let neitherServer: Server;
  let levelsServer: Server;
  let schemasServer: Server;
  let anthropicStandIn: Awaited<ReturnType<typeof startAnthropicStandIn>>;

  const neitherReceived: Array<{ status: number; body: Record<string, unknown> }> = [];
  const levelsReceived: Array<{ status: number; body: Record<string, unknown> }> = [];
  const schemasReceived: Array<{ status: number; body: Record<string, unknown> }> = [];
  let schemasDown503 = false;

  beforeAll(async () => {
    neitherServer = createServer(async (req, res) => {
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(Buffer.from(chunk as Buffer));
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown>;
      for (const forbidden of ['response_format', 'reasoning_effort', 'reasoning', 'thinking', 'output_config', 'chat_template_kwargs', 'text']) {
        if (body[forbidden] !== undefined) {
          neitherReceived.push({ status: 400, body });
          writeOpenAi400(res, `Unrecognized request argument supplied: ${forbidden}`, forbidden);
          return;
        }
      }
      neitherReceived.push({ status: 200, body });
      writeOpenAiChatAnswer(res, body, String(body.model ?? 'plain-chat'));
    });

    levelsServer = createServer(async (req, res) => {
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(Buffer.from(chunk as Buffer));
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown>;
      for (const forbidden of ['response_format', 'thinking', 'output_config', 'reasoning_effort']) {
        if (body[forbidden] !== undefined) {
          levelsReceived.push({ status: 400, body });
          writeOpenAi400(res, `Unsupported parameter: '${forbidden}' is not supported with this model.`, forbidden);
          return;
        }
      }
      const textField = body.text as { format?: { type?: string } } | undefined;
      if (textField?.format && textField.format.type !== 'text') {
        levelsReceived.push({ status: 400, body });
        writeOpenAi400(res, "Unsupported parameter: 'text.format' is not supported with this model.", 'text.format');
        return;
      }
      if (body.reasoning !== undefined) {
        const reasoning = body.reasoning as Record<string, unknown>;
        if ('max_tokens' in reasoning) {
          levelsReceived.push({ status: 400, body });
          writeOpenAi400(res, "Unsupported parameter: 'reasoning.max_tokens' is not supported.", 'reasoning.max_tokens');
          return;
        }
        const effort = reasoning.effort;
        if (effort !== undefined && (typeof effort !== 'string' || !['low', 'medium', 'high'].includes(effort))) {
          levelsReceived.push({ status: 400, body });
          writeOpenAi400(res, `Unsupported value: 'reasoning.effort' does not support '${String(effort)}' with this model.`, 'reasoning.effort');
          return;
        }
      }
      levelsReceived.push({ status: 200, body });
      writeOpenAiResponsesAnswer(res, body, String(body.model ?? 'gpt-5-mini'));
    });

    schemasServer = createServer(async (req, res) => {
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(Buffer.from(chunk as Buffer));
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown>;
      if (schemasDown503) {
        schemasReceived.push({ status: 503, body });
        res.writeHead(503, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: { message: 'Schemas server unavailable', type: 'server_error', code: 'unavailable' } }));
        return;
      }
      for (const forbidden of ['reasoning_effort', 'reasoning', 'thinking', 'output_config', 'chat_template_kwargs']) {
        if (body[forbidden] !== undefined) {
          schemasReceived.push({ status: 400, body });
          writeOpenAi400(res, `Unrecognized request argument supplied: ${forbidden}`, forbidden);
          return;
        }
      }
      const rf = body.response_format as { type?: string; json_schema?: { schema?: unknown } } | undefined;
      if (rf?.type === 'json_object' && !/\bjson\b/i.test(JSON.stringify(body.messages))) {
        schemasReceived.push({ status: 400, body });
        writeOpenAi400(res, "Invalid parameter: 'messages' must contain the word 'json' in some form, to use 'response_format' of type 'json_object'.", 'messages');
        return;
      }
      if (rf?.type === 'json_schema' && findSchemaKeyword(rf.json_schema?.schema, 'minLength')) {
        schemasReceived.push({ status: 400, body });
        writeOpenAi400(res, "Invalid schema for response_format: keyword 'minLength' is not supported.", 'response_format');
        return;
      }
      schemasReceived.push({ status: 200, body });
      writeOpenAiChatAnswer(res, body, String(body.model ?? 'structured-only'));
    });

    await Promise.all([
      new Promise<void>(resolve => neitherServer.listen(0, '127.0.0.1', resolve)),
      new Promise<void>(resolve => levelsServer.listen(0, '127.0.0.1', resolve)),
      new Promise<void>(resolve => schemasServer.listen(0, '127.0.0.1', resolve)),
    ]);

    anthropicStandIn = await startAnthropicStandIn({
      reply: ({ body }) => {
        const reqBody = body as {
          model?: string;
          max_tokens?: number;
          thinking?: { type?: string; budget_tokens?: number };
          output_config?: { effort?: string; format?: { type?: string; schema?: unknown } };
        };
        const modelName = String(reqBody.model ?? '');
        const isAdaptiveModel = /sonnet-5-5|opus-5-5/.test(modelName);
        if (isAdaptiveModel) {
          if (reqBody.thinking?.type === 'enabled') {
            return {
              error: {
                status: 400,
                type: 'invalid_request_error',
                message: "thinking.type: 'enabled' with budget_tokens is not supported by this model; use adaptive thinking with output_config.effort.",
              },
            };
          }
          if (reqBody.output_config?.effort !== undefined
            && !['low', 'medium', 'high', 'xhigh', 'max'].includes(reqBody.output_config.effort)) {
            return {
              error: {
                status: 400,
                type: 'invalid_request_error',
                message: `output_config.effort: Unsupported effort '${reqBody.output_config.effort}'.`,
              },
            };
          }
        } else {
          if (reqBody.thinking?.type === 'adaptive') {
            return {
              error: {
                status: 400,
                type: 'invalid_request_error',
                message: `thinking.type: 'adaptive' is not supported by ${modelName}.`,
              },
            };
          }
          if (reqBody.output_config?.effort !== undefined) {
            return {
              error: {
                status: 400,
                type: 'invalid_request_error',
                message: `output_config.effort: Effort is not supported by ${modelName}.`,
              },
            };
          }
          if (reqBody.thinking?.type === 'enabled') {
            const budget = reqBody.thinking.budget_tokens ?? 0;
            const cap = reqBody.max_tokens ?? 0;
            if (budget < 1024 || budget >= cap) {
              return {
                error: {
                  status: 400,
                  type: 'invalid_request_error',
                  message: 'thinking.budget_tokens: must be at least 1024 and less than max_tokens.',
                },
              };
            }
          }
        }
        if (reqBody.output_config?.format !== undefined) {
          if (reqBody.output_config.format.type !== 'json_schema') {
            return {
              error: {
                status: 400,
                type: 'invalid_request_error',
                message: "output_config.format.type: Input should be 'json_schema'.",
              },
            };
          }
          const schemaProblem = anthropicSchemaViolation(reqBody.output_config.format.schema);
          if (schemaProblem) {
            return {
              error: {
                status: 400,
                type: 'invalid_request_error',
                message: schemaProblem,
              },
            };
          }
        }
        const msgs = Array.isArray((body as { messages?: unknown[] }).messages)
          ? (body as { messages: Array<{ role?: string; content?: unknown }> }).messages
          : [];
        const rawText = JSON.stringify(msgs);
        const hasToolResult = rawText.includes('"tool_result"');
        if (rawText.includes('CALL_LOOKUP_CITY_FIRST') && !hasToolResult) {
          return {
            blocks: [{
              type: 'tool_use',
              id: 'toolu_city_1',
              name: 'lookup_city',
              input: { city: 'Vienna' },
            }],
          };
        }
        return { blocks: [{ type: 'text', text: CITY_ANSWER }] };
      },
    });

    const { loadItem, saveItem } = flujo.part<typeof import('@/utils/storage/backend')>('utils/storage/backend');
    const { encryptApiKey } = flujo.part<typeof import('@/backend/services/model/encryption')>('backend/services/model/encryption');
    const key = await encryptApiKey('sk-wire-standin');
    const neitherPort = (neitherServer.address() as AddressInfo).port;
    const levelsPort = (levelsServer.address() as AddressInfo).port;
    const schemasPort = (schemasServer.address() as AddressInfo).port;
    const existing = await loadItem<Array<Record<string, unknown>>>(StorageKey.MODELS, []);
    await saveItem(StorageKey.MODELS, [
      ...existing,
      {
        id: 'neither-wire',
        name: 'plain-chat',
        displayName: 'NeitherWire',
        provider: 'openai',
        adapter: 'openai',
        ApiKey: key,
        baseUrl: `http://127.0.0.1:${neitherPort}/v1`,
        promptTemplate: '',
        supportsTools: true,
      },
      {
        id: 'refusing-neither-wire',
        name: 'gpt-5-refusing',
        displayName: 'RefusingNeitherWire',
        provider: 'openai',
        adapter: 'openai',
        ApiKey: key,
        baseUrl: `http://127.0.0.1:${neitherPort}/v1`,
        promptTemplate: '',
        supportsTools: true,
        supportedParameters: ['reasoning', 'structured_outputs', 'tools'],
      },
      {
        id: 'levels-wire',
        name: 'gpt-5-mini',
        displayName: 'LevelsWire',
        provider: 'openai',
        adapter: 'openai-responses',
        ApiKey: key,
        baseUrl: `http://127.0.0.1:${levelsPort}/v1`,
        promptTemplate: '',
        supportsTools: true,
      },
      {
        id: 'schemas-wire',
        name: 'structured-only',
        displayName: 'SchemasWire',
        provider: 'openai',
        adapter: 'openai',
        ApiKey: key,
        baseUrl: `http://127.0.0.1:${schemasPort}/v1`,
        promptTemplate: '',
        supportsTools: true,
        supportedParameters: ['structured_outputs', 'tools'],
      },
      {
        id: 'anthropic-adaptive-wire',
        name: 'claude-sonnet-5-5',
        displayName: 'AnthropicAdaptiveWire',
        provider: 'anthropic',
        adapter: 'anthropic',
        ApiKey: key,
        baseUrl: anthropicStandIn.baseUrl,
        promptTemplate: '',
        supportsTools: true,
      },
      {
        id: 'anthropic-budget-wire',
        name: 'claude-haiku-4-5',
        displayName: 'AnthropicBudgetWire',
        provider: 'anthropic',
        adapter: 'anthropic',
        ApiKey: key,
        baseUrl: anthropicStandIn.baseUrl,
        promptTemplate: '',
        supportsTools: true,
      },
      {
        id: 'custom-options-wire',
        name: 'local-custom-thinker',
        displayName: 'CustomOptionsWire',
        provider: 'ollama',
        adapter: 'openai-responses',
        reasoningEffortOptions: ['low', 'high'],
        ApiKey: key,
        baseUrl: `http://127.0.0.1:${levelsPort}/v1`,
        promptTemplate: '',
        supportsTools: true,
      },
      {
        id: 'policy-format-thinking',
        name: 'policy/format-thinking',
        displayName: 'policy/format-thinking',
        ApiKey: '',
        promptTemplate: '',
        fallbackPolicy: { modelIds: ['schemas-wire', 'neither-wire'] },
      },
    ]);
  });

  afterAll(async () => {
    await anthropicStandIn?.close();
    for (const srv of [neitherServer, levelsServer, schemasServer]) {
      if (!srv) continue;
      srv.closeAllConnections();
      await new Promise<void>(resolve => srv.close(() => resolve()));
    }
  });

  type CodingRequestKind = 'adaptive-effort' | 'enabled-budget' | 'responses-xhigh' | 'chat-xhigh';

  async function askCodingProgram(opts: {
    model: string;
    kind: CodingRequestKind;
    stream: boolean;
    withTools: boolean;
    schema?: Record<string, unknown> | 'json_object';
  }): Promise<{ parsed: Record<string, unknown>; ignoredSettings: string }> {
    const schema = opts.schema ?? STRICT_CITY_SCHEMA;
    if (opts.kind === 'adaptive-effort' || opts.kind === 'enabled-budget') {
      const thinking = opts.kind === 'adaptive-effort'
        ? { type: 'adaptive' as const }
        : { type: 'enabled' as const, budget_tokens: 4096 };
      const outputConfig: Record<string, unknown> = {
        ...(opts.kind === 'adaptive-effort' ? { effort: 'high' } : {}),
        ...(schema !== 'json_object' ? { format: { type: 'json_schema', schema } } : {}),
      };
      if (opts.stream) {
        const raw = await anthropicClient().messages.create({
          model: opts.model,
          max_tokens: 16000,
          stream: true,
          thinking,
          ...(Object.keys(outputConfig).length > 0 ? { output_config: outputConfig } : {}),
          ...(opts.withTools ? { tools: [MESSAGES_TOOL] } : {}),
          messages: [{ role: 'user', content: 'Return Vienna JSON' }],
        } as unknown as Anthropic.MessageCreateParamsStreaming).withResponse();
        let text = '';
        for await (const event of raw.data) {
          if (event.type === 'content_block_delta' && event.delta.type === 'text_delta') {
            text += event.delta.text;
          }
        }
        return {
          parsed: JSON.parse(text) as Record<string, unknown>,
          ignoredSettings: raw.response.headers.get('x-flujo-ignored-settings') ?? '',
        };
      }
      const raw = await anthropicClient().messages.create({
        model: opts.model,
        max_tokens: 16000,
        thinking,
        ...(Object.keys(outputConfig).length > 0 ? { output_config: outputConfig } : {}),
        ...(opts.withTools ? { tools: [MESSAGES_TOOL] } : {}),
        messages: [{ role: 'user', content: 'Return Vienna JSON' }],
      } as unknown as Anthropic.MessageCreateParamsNonStreaming).withResponse();
      const firstBlock = raw.data.content[0];
      const text = firstBlock?.type === 'text' ? firstBlock.text : '';
      return {
        parsed: JSON.parse(text) as Record<string, unknown>,
        ignoredSettings: raw.response.headers.get('x-flujo-ignored-settings') ?? '',
      };
    }

    if (opts.kind === 'responses-xhigh') {
      const format = schema === 'json_object'
        ? { type: 'json_object' as const }
        : { type: 'json_schema' as const, name: 'city_reply', strict: true, schema };
      if (opts.stream) {
        const raw = await openAiClient().responses.create({
          model: opts.model,
          stream: true,
          input: 'Return Vienna JSON',
          reasoning: { effort: 'xhigh' },
          text: { format },
          ...(opts.withTools ? { tools: [RESPONSES_TOOL] } : {}),
        } as unknown as OpenAI.Responses.ResponseCreateParamsStreaming).withResponse();
        let text = '';
        for await (const event of raw.data) {
          if (event.type === 'response.output_text.delta') text += event.delta;
        }
        return {
          parsed: JSON.parse(text) as Record<string, unknown>,
          ignoredSettings: raw.response.headers.get('x-flujo-ignored-settings') ?? '',
        };
      }
      const raw = await openAiClient().responses.create({
        model: opts.model,
        input: 'Return Vienna JSON',
        reasoning: { effort: 'xhigh' },
        text: { format },
        ...(opts.withTools ? { tools: [RESPONSES_TOOL] } : {}),
      } as unknown as OpenAI.Responses.ResponseCreateParamsNonStreaming).withResponse();
      return {
        parsed: JSON.parse(raw.data.output_text) as Record<string, unknown>,
        ignoredSettings: raw.response.headers.get('x-flujo-ignored-settings') ?? '',
      };
    }

    const responseFormat = schema === 'json_object'
      ? { type: 'json_object' as const }
      : { type: 'json_schema' as const, json_schema: { name: 'city_reply', strict: true, schema } };
    if (opts.stream) {
      const raw = await openAiClient().chat.completions.create({
        model: opts.model,
        stream: true,
        messages: [{ role: 'user', content: 'Return Vienna JSON' }],
        reasoning_effort: 'xhigh',
        response_format: responseFormat,
        ...(opts.withTools ? { tools: [CHAT_TOOL] } : {}),
      } as unknown as OpenAI.Chat.ChatCompletionCreateParamsStreaming).withResponse();
      let text = '';
      for await (const chunk of raw.data) {
        text += chunk.choices[0]?.delta?.content ?? '';
      }
      return {
        parsed: JSON.parse(text) as Record<string, unknown>,
        ignoredSettings: raw.response.headers.get('x-flujo-ignored-settings') ?? '',
      };
    }
    const raw = await openAiClient().chat.completions.create({
      model: opts.model,
      messages: [{ role: 'user', content: 'Return Vienna JSON' }],
      reasoning_effort: 'xhigh',
      response_format: responseFormat,
      ...(opts.withTools ? { tools: [CHAT_TOOL] } : {}),
    } as unknown as OpenAI.Chat.ChatCompletionCreateParamsNonStreaming).withResponse();
    return {
      parsed: JSON.parse(raw.data.choices[0]?.message?.content ?? '') as Record<string, unknown>,
      ignoredSettings: raw.response.headers.get('x-flujo-ignored-settings') ?? '',
    };
  }

  const CODING_REQUEST_KINDS: readonly CodingRequestKind[] = [
    'adaptive-effort',
    'enabled-budget',
    'responses-xhigh',
    'chat-xhigh',
  ];

  it.each([
    {
      name: 'service that knows neither answers every coding-program request using JSON words and omitted thinking, and recovers and remembers when a misdeclared model refuses 400',
      run: async () => {
        for (const kind of CODING_REQUEST_KINDS) {
          for (const stream of [false, true]) {
            for (const withTools of [false, true]) {
              const before = neitherReceived.length;
              const reply = await askCodingProgram({ model: 'model-NeitherWire', kind, stream, withTools });
              expect(reply.parsed).toEqual({ city: 'Vienna', ok: true });
              const calls = neitherReceived.slice(before);
              expect(calls).toHaveLength(1);
              expect(calls[0]!.status).toBe(200);
              expect(calls[0]!.body.response_format).toBeUndefined();
              expect(calls[0]!.body.reasoning_effort).toBeUndefined();
              expect(JSON.stringify(calls[0]!.body.messages)).toContain('JSON Schema');
              if (withTools) expect((calls[0]!.body.tools as unknown[])?.length).toBe(1);
              if (kind === 'adaptive-effort') {
                expect(reply.ignoredSettings).toContain('thinking');
                expect(reply.ignoredSettings).toContain('output_config.effort');
              } else if (kind === 'enabled-budget') {
                expect(reply.ignoredSettings).toContain('thinking');
              } else if (kind === 'responses-xhigh') {
                expect(reply.ignoredSettings).toContain('reasoning.effort');
              } else {
                expect(reply.ignoredSettings).toContain('reasoning_effort');
              }
            }
          }
        }

        const firstStart = neitherReceived.length;
        const recovered = await askCodingProgram({
          model: 'model-RefusingNeitherWire',
          kind: 'chat-xhigh',
          stream: true,
          withTools: true,
        });
        expect(recovered.parsed).toEqual({ city: 'Vienna', ok: true });
        const firstCalls = neitherReceived.slice(firstStart);
        expect(firstCalls.map(c => c.status)).toEqual([400, 400, 200]);
        expect(JSON.stringify(firstCalls.at(-1)!.body.messages)).toContain('JSON Schema');

        const secondStart = neitherReceived.length;
        const remembered = await askCodingProgram({
          model: 'model-RefusingNeitherWire',
          kind: 'responses-xhigh',
          stream: false,
          withTools: false,
          schema: 'json_object',
        });
        expect(remembered.parsed).toEqual({ city: 'Vienna', ok: true });
        expect(remembered.ignoredSettings).toContain('reasoning.effort');
        const secondCalls = neitherReceived.slice(secondStart);
        expect(secondCalls.every(c => c.body.reasoning_effort === undefined)).toBe(true);
        expect(secondCalls.at(-1)!.status).toBe(200);
      },
    },
    {
      name: 'service that knows effort levels receives nearest supported level and JSON words across all coding-program requests, streamed and unstreamed, with and without tools',
      run: async () => {
        for (const kind of CODING_REQUEST_KINDS) {
          for (const stream of [false, true]) {
            for (const withTools of [false, true]) {
              const before = levelsReceived.length;
              const reply = await askCodingProgram({ model: 'model-LevelsWire', kind, stream, withTools });
              expect(reply.parsed).toEqual({ city: 'Vienna', ok: true });
              expect(reply.ignoredSettings).toBe('');
              const okCalls = levelsReceived.slice(before).filter(c => c.status === 200);
              expect(okCalls).toHaveLength(1);
              const sent = okCalls[0]!.body;
              const expectedEffort = kind === 'enabled-budget' ? 'medium' : 'high';
              expect(sent.reasoning).toEqual({ effort: expectedEffort });
              expect(sent.text).toBeUndefined();
              expect(JSON.stringify(sent.input)).toContain('JSON Schema');
              if (withTools) expect((sent.tools as unknown[])?.length).toBe(1);
            }
          }
        }
      },
    },
    {
      name: 'service that knows schemas receives native response_format without prompt words, omits thinking, and falls back to words when a schema keyword is refused',
      run: async () => {
        for (const kind of CODING_REQUEST_KINDS) {
          for (const stream of [false, true]) {
            for (const withTools of [false, true]) {
              const before = schemasReceived.length;
              const reply = await askCodingProgram({ model: 'model-SchemasWire', kind, stream, withTools });
              expect(reply.parsed).toEqual({ city: 'Vienna', ok: true });
              expect(reply.ignoredSettings).not.toBe('');
              const calls = schemasReceived.slice(before);
              expect(calls).toHaveLength(1);
              expect(calls[0]!.status).toBe(200);
              expect(calls[0]!.body.reasoning_effort).toBeUndefined();
              expect(calls[0]!.body.response_format).toMatchObject({
                type: 'json_schema',
                json_schema: { schema: STRICT_CITY_SCHEMA },
              });
              expect(JSON.stringify(calls[0]!.body.messages)).not.toContain('JSON Schema');
              if (withTools) expect((calls[0]!.body.tools as unknown[])?.length).toBe(1);
            }
          }
        }

        const jsonObjStart = schemasReceived.length;
        const jsonObjReply = await askCodingProgram({
          model: 'model-SchemasWire',
          kind: 'responses-xhigh',
          stream: false,
          withTools: false,
          schema: 'json_object',
        });
        expect(jsonObjReply.parsed).toEqual({ city: 'Vienna', ok: true });
        expect(schemasReceived.slice(jsonObjStart)[0]?.body.response_format).toEqual({ type: 'json_object' });

        const noJsonWordStart = schemasReceived.length;
        const noJsonWordReply = await openAiClient().chat.completions.create({
          model: 'model-SchemasWire',
          messages: [{ role: 'user', content: 'Capital of Austria?' }],
          response_format: { type: 'json_object' },
        });
        expect(JSON.parse(noJsonWordReply.choices[0]?.message?.content ?? '')).toEqual({ city: 'Vienna', ok: true });
        const noJsonWordCalls = schemasReceived.slice(noJsonWordStart);
        expect(noJsonWordCalls.map(c => c.status)).toEqual([200]);
        expect(noJsonWordCalls[0]?.body.response_format).toEqual({ type: 'json_object' });
        expect(JSON.stringify(noJsonWordCalls[0]?.body.messages)).toContain('JSON');

        const refusedSchemaStart = schemasReceived.length;
        const fallbackReply = await askCodingProgram({
          model: 'model-SchemasWire',
          kind: 'chat-xhigh',
          stream: true,
          withTools: true,
          schema: KEYWORD_CITY_SCHEMA,
        });
        expect(fallbackReply.parsed).toEqual({ city: 'Vienna', ok: true });
        const fallbackCalls = schemasReceived.slice(refusedSchemaStart);
        expect(fallbackCalls.map(c => c.status)).toEqual([400, 200]);
        expect(fallbackCalls[1]!.body.response_format).toBeUndefined();
        expect(JSON.stringify(fallbackCalls[1]!.body.messages)).toContain('minLength');
      },
    },
    {
      name: 'service like Anthropic enforces adaptive vs budget thinking and strict object schemas, while json_object and refused schemas answer via prompt words',
      run: async () => {
        for (const kind of CODING_REQUEST_KINDS) {
          for (const stream of [false, true]) {
            for (const withTools of [false, true]) {
              const before = anthropicStandIn.requests.length;
              const reply = await askCodingProgram({
                model: 'model-AnthropicAdaptiveWire',
                kind,
                stream,
                withTools,
                schema: STRICT_CITY_SCHEMA,
              });
              expect(reply.parsed).toEqual({ city: 'Vienna', ok: true });
              expect(reply.ignoredSettings).toBe('');
              const calls = anthropicStandIn.requests.slice(before).filter(r => r.path === '/v1/messages');
              expect(calls).toHaveLength(1);
              expect(calls[0]!.status).toBe(200);
              const sent = calls[0]!.body as {
                thinking?: Record<string, unknown>;
                output_config?: { effort?: string; format?: Record<string, unknown> };
                system?: unknown;
                tools?: unknown[];
              };
              if (kind === 'adaptive-effort') {
                expect(sent.thinking).toEqual({ type: 'adaptive' });
                expect(sent.output_config?.effort).toBe('high');
              } else if (kind === 'enabled-budget') {
                expect(sent.thinking).toEqual({ type: 'adaptive' });
                expect(sent.output_config?.effort).toBe('medium');
              } else {
                expect(sent.output_config?.effort).toBe('xhigh');
              }
              expect(sent.output_config?.format).toEqual({ type: 'json_schema', schema: STRICT_CITY_SCHEMA });
              expect(JSON.stringify(sent.system ?? '')).not.toContain('JSON Schema');
              if (withTools) expect(sent.tools?.length).toBe(1);
            }
          }
        }

        for (const kind of CODING_REQUEST_KINDS) {
          for (const stream of [false, true]) {
            for (const withTools of [false, true]) {
              const before = anthropicStandIn.requests.length;
              const reply = await askCodingProgram({
                model: 'model-AnthropicBudgetWire',
                kind,
                stream,
                withTools,
                schema: STRICT_CITY_SCHEMA,
              });
              expect(reply.parsed).toEqual({ city: 'Vienna', ok: true });
              const calls = anthropicStandIn.requests.slice(before).filter(r => r.path === '/v1/messages');
              expect(calls).toHaveLength(1);
              expect(calls[0]!.status).toBe(200);
              const sent = calls[0]!.body as {
                thinking?: Record<string, unknown>;
                output_config?: { effort?: string; format?: Record<string, unknown> };
              };
              expect(sent.output_config?.effort).toBeUndefined();
              if (kind === 'enabled-budget') {
                expect(sent.thinking).toEqual({ type: 'enabled', budget_tokens: 4096 });
                expect(reply.ignoredSettings).toBe('');
              } else {
                expect(sent.thinking).toBeUndefined();
                expect(reply.ignoredSettings).not.toBe('');
              }
              expect(sent.output_config?.format).toEqual({ type: 'json_schema', schema: STRICT_CITY_SCHEMA });
            }
          }
        }

        for (const badSchema of [LOOSE_CITY_SCHEMA, KEYWORD_CITY_SCHEMA]) {
          for (const stream of [false, true]) {
            const before = anthropicStandIn.requests.length;
            const reply = await askCodingProgram({
              model: 'model-AnthropicAdaptiveWire',
              kind: 'adaptive-effort',
              stream,
              withTools: true,
              schema: badSchema,
            });
            expect(reply.parsed).toEqual({ city: 'Vienna', ok: true });
            const calls = anthropicStandIn.requests.slice(before).filter(r => r.path === '/v1/messages');
            expect(calls.map(c => c.status)).toEqual([400, 200]);
            const retryBody = calls[1]!.body as { output_config?: { effort?: string; format?: unknown }; system?: unknown };
            expect(retryBody.output_config?.format).toBeUndefined();
            expect(retryBody.output_config?.effort).toBe('high');
            expect(JSON.stringify(retryBody.system ?? '')).toContain('JSON Schema');
          }
        }

        const jsonObjectStart = anthropicStandIn.requests.length;
        const jsonObjectReply = await askCodingProgram({
          model: 'model-AnthropicAdaptiveWire',
          kind: 'responses-xhigh',
          stream: false,
          withTools: false,
          schema: 'json_object',
        });
        expect(jsonObjectReply.parsed).toEqual({ city: 'Vienna', ok: true });
        const jsonObjectCalls = anthropicStandIn.requests.slice(jsonObjectStart).filter(r => r.path === '/v1/messages');
        expect(jsonObjectCalls).toHaveLength(1);
        expect((jsonObjectCalls[0]!.body as { output_config?: { format?: unknown } }).output_config?.format).toBeUndefined();
        expect(JSON.stringify((jsonObjectCalls[0]!.body as { system?: unknown }).system ?? '')).toContain('JSON object');

        const smallBudgetStart = anthropicStandIn.requests.length;
        const smallBudgetReply = await anthropicClient().messages.create({
          model: 'model-AnthropicBudgetWire',
          max_tokens: 4096,
          thinking: { type: 'enabled', budget_tokens: 500 },
          messages: [{ role: 'user', content: 'Return Vienna JSON' }],
        } as unknown as Anthropic.MessageCreateParamsNonStreaming);
        const smallBudgetText = smallBudgetReply.content[0]?.type === 'text' ? smallBudgetReply.content[0].text : '';
        expect(JSON.parse(smallBudgetText)).toEqual({ city: 'Vienna', ok: true });
        const smallBudgetCalls = anthropicStandIn.requests.slice(smallBudgetStart).filter(r => r.path === '/v1/messages');
        expect(smallBudgetCalls.map(c => c.status)).toEqual([200]);
        expect((smallBudgetCalls[0]!.body as { thinking?: unknown }).thinking).toEqual({ type: 'enabled', budget_tokens: 1024 });
      },
    },
    {
      name: 'agents keep their own step settings and unreadable or partial format and thinking settings never break requests that answered before',
      run: async () => {
        const chatFlow = await openAiClient().chat.completions.create({
          model: 'flow-OutsideChatFlow',
          messages: [{ role: 'user', content: 'Flow ignores caller thinking' }],
          reasoning_effort: 'xhigh',
          response_format: { type: 'json_object' },
        }).withResponse();
        expect(chatFlow.data.choices[0]?.message?.content).toBe('Done.');
        expect(chatFlow.response.headers.get('x-flujo-ignored-settings')).toContain('reasoning_effort');
        expect(chatFlow.response.headers.get('x-flujo-ignored-settings')).toContain('response_format');

        const respFlow = await openAiClient().responses.create({
          model: 'flow-OutsideRespFlow',
          input: 'Flow ignores Responses reasoning',
          reasoning: { effort: 'xhigh' },
          text: { format: { type: 'json_object' } },
        }).withResponse();
        expect(respFlow.data.output_text).toBe('Done.');
        expect(respFlow.response.headers.get('x-flujo-ignored-settings')).toContain('reasoning');
        expect(respFlow.response.headers.get('x-flujo-ignored-settings')).toContain('text.format');

        const msgFlow = await anthropicClient().messages.create({
          model: 'flow-OutsideMsgFlow',
          max_tokens: 1024,
          thinking: { type: 'adaptive' },
          output_config: { effort: 'high', format: { type: 'json_schema', schema: STRICT_CITY_SCHEMA } },
          messages: [{ role: 'user', content: 'Flow ignores Messages thinking' }],
        } as unknown as Anthropic.MessageCreateParamsNonStreaming).withResponse();
        expect(msgFlow.data.content[0]).toMatchObject({ type: 'text', text: 'Done.' });
        expect(msgFlow.response.headers.get('x-flujo-ignored-settings')).toContain('thinking');
        expect(msgFlow.response.headers.get('x-flujo-ignored-settings')).toContain('output_config.effort');
        expect(msgFlow.response.headers.get('x-flujo-ignored-settings')).toContain('output_config.format');

        const msgMalformedThinking = await anthropicClient().messages.create({
          model: 'model-NeitherWire',
          max_tokens: 256,
          thinking: 'yes',
          output_config: { format: { type: 'json_object' } },
          messages: [{ role: 'user', content: 'Malformed Anthropic thinking still answers' }],
        } as unknown as Anthropic.MessageCreateParamsNonStreaming).withResponse();
        expect(msgMalformedThinking.response.status).toBe(200);
        expect(msgMalformedThinking.response.headers.get('x-flujo-ignored-settings')).toContain('thinking');

        const respMalformedReasoning = await openAiClient().responses.create({
          model: 'model-NeitherWire',
          input: 'Malformed Responses reasoning still answers',
          reasoning: 'hard',
        } as unknown as OpenAI.Responses.ResponseCreateParamsNonStreaming).withResponse();
        expect(respMalformedReasoning.response.status).toBe(200);
        expect(respMalformedReasoning.response.headers.get('x-flujo-ignored-settings')).toContain('reasoning');

        const chatMalformedEffortAndNamelessSchema = await openAiClient().chat.completions.create({
          model: 'model-SchemasWire',
          messages: [{ role: 'user', content: 'Empty Chat reasoning_effort and nameless json_schema still answer' }],
          reasoning_effort: '' as OpenAI.ReasoningEffort,
          response_format: { type: 'json_schema', json_schema: { schema: STRICT_CITY_SCHEMA } } as unknown as OpenAI.ResponseFormatJSONSchema,
        }).withResponse();
        expect(chatMalformedEffortAndNamelessSchema.response.status).toBe(200);
        expect(chatMalformedEffortAndNamelessSchema.response.headers.get('x-flujo-ignored-settings')).toContain('reasoning_effort');

        const chatWithUnknownThinking = await openAiClient().chat.completions.create({
          model: 'model-NeitherWire',
          messages: [{ role: 'user', content: 'Extra thinking string on chat completions still works' }],
          thinking: 'yes',
        } as unknown as OpenAI.Chat.ChatCompletionCreateParamsNonStreaming).withResponse();
        expect(chatWithUnknownThinking.response.status).toBe(200);
        expect(chatWithUnknownThinking.response.headers.get('x-flujo-ignored-settings')).toContain('thinking');

        const respWithUnknownThinking = await openAiClient().responses.create({
          model: 'model-NeitherWire',
          input: 'Extra thinking string on responses still works',
          thinking: 'yes',
        } as unknown as OpenAI.Responses.ResponseCreateParamsNonStreaming).withResponse();
        expect(respWithUnknownThinking.response.status).toBe(200);
        expect(respWithUnknownThinking.response.headers.get('x-flujo-ignored-settings')).toContain('thinking');
      },
    },
    {
      name: 'custom reasoningEffortOptions, multi-turn client tool call + result with thinking and schema, and fallback policies adapt per member',
      run: async () => {
        for (const [asked, expected] of [['minimal', 'low'], ['medium', 'high'], ['xhigh', 'high']] as const) {
          const before = levelsReceived.length;
          const res = await openAiClient().responses.create({
            model: 'model-CustomOptionsWire',
            input: `Custom effort ${asked}`,
            reasoning: { effort: asked as OpenAI.ReasoningEffort },
            text: { format: { type: 'json_schema', name: 'city_reply', strict: true, schema: STRICT_CITY_SCHEMA } },
          });
          expect(JSON.parse(res.output_text)).toEqual({ city: 'Vienna', ok: true });
          const sent = levelsReceived.slice(before).find(c => c.status === 200)?.body;
          expect(sent?.reasoning).toEqual({ effort: expected });
        }

        const turn1 = await anthropicClient().messages.create({
          model: 'model-AnthropicAdaptiveWire',
          max_tokens: 16000,
          thinking: { type: 'adaptive' },
          output_config: { effort: 'high', format: { type: 'json_schema', schema: STRICT_CITY_SCHEMA } },
          tools: [MESSAGES_TOOL],
          messages: [{ role: 'user', content: 'CALL_LOOKUP_CITY_FIRST then answer in JSON' }],
        } as unknown as Anthropic.MessageCreateParamsNonStreaming);
        expect(turn1.stop_reason).toBe('tool_use');
        const toolUse = turn1.content.find(b => b.type === 'tool_use');
        expect(toolUse).toMatchObject({ type: 'tool_use', name: 'lookup_city', input: { city: 'Vienna' } });

        const turn2 = await anthropicClient().messages.create({
          model: 'model-AnthropicAdaptiveWire',
          max_tokens: 16000,
          thinking: { type: 'adaptive' },
          output_config: { effort: 'high', format: { type: 'json_schema', schema: STRICT_CITY_SCHEMA } },
          tools: [MESSAGES_TOOL],
          messages: [
            { role: 'user', content: 'CALL_LOOKUP_CITY_FIRST then answer in JSON' },
            { role: 'assistant', content: turn1.content },
            { role: 'user', content: [{ type: 'tool_result', tool_use_id: toolUse!.id, content: 'Vienna is sunny' }] },
          ],
        } as unknown as Anthropic.MessageCreateParamsNonStreaming);
        const turn2Text = turn2.content[0]?.type === 'text' ? turn2.content[0].text : '';
        expect(JSON.parse(turn2Text)).toEqual({ city: 'Vienna', ok: true });

        schemasDown503 = true;
        try {
          const policyReply = await askCodingProgram({
            model: 'policy/format-thinking',
            kind: 'responses-xhigh',
            stream: true,
            withTools: false,
            schema: STRICT_CITY_SCHEMA,
          });
          expect(policyReply.parsed).toEqual({ city: 'Vienna', ok: true });
          expect(policyReply.ignoredSettings).toContain('reasoning.effort');
        } finally {
          schemasDown503 = false;
        }
      },
    },
  ])('$name', async ({ run }) => {
    await run();
  });
});
