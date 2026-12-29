/** @jest-environment node */
/**
 * Everyday combinations for outside programs that use FLUJO as their AI, their agent or their app:
 * real client libraries against the real FLUJO server, routes, runs, files and restarts, with a played AI.
 */
import { randomUUID } from 'node:crypto';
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
import { StorageKey } from '@/shared/types/storage';
import { RealChatServer } from '../helpers/realChatServer';
import { waitUntil } from '../helpers/waitFor';

jest.setTimeout(120_000);

let flujo: RealChatServer;
let wireProvider: Server;
const wireRequests: Array<Record<string, unknown>> = [];
let nextWireReply: { status?: number; body?: unknown } | undefined;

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
      fallbackPolicy: { modelIds: ['played', 'watched'] },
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
    nextWireReply = undefined;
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
  flujo.ai.finishAll();
  const matters = (await flujo.api().needsYou().catch(() => ({ matters: [] }))).matters;
  for (const m of matters) {
    if (m.chat) await flujo.api().stopChat(m.chat).catch(() => undefined);
  }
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
          const flowStream = openAiClient().chat.completions.stream({
            model: 'flow-Agent',
            messages: [{ role: 'user', content: 'flow-stop-stream-check' }],
            stop: ['<<CUT>>'],
          });
          const [flowFinal] = await Promise.all([
            flowStream.finalChatCompletion(),
            flujo.ai.goOn('flow-stop-stream-check', 'Kept part<<CUT>>Dropped part'),
          ]);
          expect(flowFinal.choices[0]?.message.content).toBe('Kept part');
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
        await flujo.rest();

        const opened = await flujo.api().openChat(convId, {});
        expect(JSON.stringify(opened.messages)).toContain('Done.');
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




