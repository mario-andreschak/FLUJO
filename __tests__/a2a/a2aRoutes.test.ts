import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { NextRequest } from 'next/server';
import type { FlowRunInput, FlowRunResult } from '@/backend/execution/flow/runFlow';
import type { SharedState } from '@/backend/execution/flow/types';
import type { FlujoChatMessage } from '@/shared/types/chat';
import { waitUntil } from '../helpers/waitFor';
import { makeLocalRequest } from '../utils/localRequest';

jest.setTimeout(180_000);

const runFlowMock = jest.fn<Promise<FlowRunResult>, [FlowRunInput]>();
const loadConversationStateMock = jest.fn<Promise<SharedState | undefined>, [string]>();
const mockSaveCollectionItem = jest.fn();
const mockLoadCollectionItem = jest.fn();
const mockLoadItem = jest.fn();

function ownerWriteRequest(url: string, body: unknown, method = 'POST'): NextRequest {
  return new NextRequest(url, {
    method,
    headers: {
      host: new URL(url).host,
      'content-type': 'application/json',
      'x-flujo-owner-action': '1',
    },
    body: JSON.stringify(body),
  });
}

jest.mock('@/backend/execution/flow/runFlow', () => ({
  runFlow: (input: FlowRunInput) => runFlowMock(input),
}));

jest.mock('@/backend/execution/flow/loadConversationState', () => ({
  loadConversationState: (conversationId: string) => loadConversationStateMock(conversationId),
}));

jest.mock('@/utils/storage/backend', () => ({
  ...jest.requireActual('@/utils/storage/backend'),
  saveCollectionItem: (...args: unknown[]) => mockSaveCollectionItem(...args),
  loadCollectionItem: (...args: unknown[]) => mockLoadCollectionItem(...args),
  loadItem: (...args: unknown[]) => mockLoadItem(...args),
}));

describe('A2A server and connected outside agents', () => {
  let tmpDir: string;
  let peerServer: Server | null = null;
  let peerPort = 0;
  const states = new Map<string, SharedState>();
  const peerReceivedContexts: string[] = [];

  beforeEach(async () => {
    tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'flujo-a2a-test-'));
    process.env.FLUJO_DATA_DIR = tmpDir;
    process.env.FLUJO_PORT = '4200';
    states.clear();
    peerReceivedContexts.length = 0;
    runFlowMock.mockReset();
    loadConversationStateMock.mockReset();
    const actualStorage = jest.requireActual<typeof import('@/utils/storage/backend')>(
      '@/utils/storage/backend',
    );
    mockSaveCollectionItem.mockReset().mockImplementation(actualStorage.saveCollectionItem);
    mockLoadCollectionItem.mockReset().mockImplementation(actualStorage.loadCollectionItem);
    mockLoadItem.mockReset().mockImplementation(actualStorage.loadItem);

    const { flowService } = await import('@/backend/services/flow');
    await flowService.saveFlow({
      id: 'flow-architect',
      name: 'System Architect',
      nodes: [
        { id: 'start-1', type: 'start', position: { x: 0, y: 0 }, data: { type: 'start', label: 'Start', properties: {} } },
        { id: 'finish-1', type: 'finish', position: { x: 200, y: 0 }, data: { type: 'finish', label: 'Finish', properties: {} } },
      ],
      edges: [{ id: 'start-1->finish-1', source: 'start-1', target: 'finish-1' }],
    });

    loadConversationStateMock.mockImplementation(async (cid) => states.get(cid));
    runFlowMock.mockImplementation(async (input) => {
      const previous = input.conversationId ? states.get(input.conversationId)?.messages ?? [] : [];
      const incoming: FlujoChatMessage[] = (input.messages ?? []).map((m) => ({
        id: m.id ?? `msg-${randomUUID()}`,
        role: m.role === 'assistant' ? 'assistant' : m.role === 'system' ? 'system' : 'user',
        content: typeof m.content === 'string' ? m.content : '',
        timestamp: m.timestamp ?? Date.now(),
      }));
      const userCount = [...previous, ...incoming].filter((m) => m.role === 'user').length;
      const latestUser = [...incoming].reverse().find((m) => m.role === 'user');
      const reply = `Architect turn ${userCount}: ${String(latestUser?.content ?? '')}`;
      const now = Date.now();
      const assistantMsg: FlujoChatMessage = {
        id: `asst-${randomUUID()}`,
        role: 'assistant',
        content: reply,
        timestamp: now,
      };
      const allMessages: FlujoChatMessage[] = [
        ...(input.resumeAsNewTurn ? previous : []),
        ...incoming,
        assistantMsg,
      ];
      const usage = {
        promptTokens: 10,
        completionTokens: 5,
        totalTokens: 15,
        costUsd: 0,
        byNode: {},
      };
      const nextState: SharedState = {
        title: input.title ?? 'A2A Conversation',
        trackingInfo: { executionId: randomUUID(), startTime: now, nodeExecutionTracker: [] },
        createdAt: now,
        updatedAt: now,
        messages: allMessages,
        conversationId: input.conversationId,
        flowId: input.flowId ?? 'flow-architect',
        status: 'completed',
        usage,
      };
      if (input.conversationId) states.set(input.conversationId, nextState);
      return {
        status: 'completed',
        conversationId: input.conversationId ?? 'conv-1',
        runId: `run-${randomUUID()}`,
        outputText: reply,
        messages: allMessages,
        usage,
        sharedState: nextState,
      };
    });

    peerServer = createServer((req, res) => {
      const url = new URL(req.url ?? '/', `http://127.0.0.1:${peerPort}`);
      if (req.method === 'GET' && url.pathname === '/.well-known/agent-card.json') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(
          JSON.stringify({
            protocolVersion: '0.3.0',
            name: 'External Reviewer Agent',
            description: 'Reviews architecture proposals over A2A.',
            url: `http://127.0.0.1:${peerPort}/a2a`,
            preferredTransport: 'JSONRPC',
            version: '1.2.0',
            capabilities: { streaming: true, stateTransitionHistory: true },
            defaultInputModes: ['text'],
            defaultOutputModes: ['text'],
            skills: [{ id: 'security-review', name: 'Security Review', description: 'Checks threat models', tags: ['security'] }],
          }),
        );
        return;
      }
      if (req.method === 'POST' && url.pathname === '/a2a') {
        const chunks: Buffer[] = [];
        req.on('data', (chunk: Buffer) => chunks.push(chunk));
        req.on('end', () => {
          const rpc = JSON.parse(Buffer.concat(chunks).toString('utf8'));
          const msg = rpc.params?.message ?? {};
          const ctxId = msg.contextId ?? `ctx-${randomUUID()}`;
          peerReceivedContexts.push(ctxId);
          const text = msg.parts?.[0]?.text ?? '';
          const replyText = `External A2A review (#${peerReceivedContexts.length}): ${text}`;
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end(
            JSON.stringify({
              jsonrpc: '2.0',
              id: rpc.id,
              result: {
                kind: 'task',
                id: `ext-task-${peerReceivedContexts.length}`,
                contextId: ctxId,
                status: {
                  state: 'completed',
                  timestamp: new Date().toISOString(),
                  message: {
                    kind: 'message',
                    messageId: `ext-msg-${peerReceivedContexts.length}`,
                    role: 'agent',
                    parts: [{ kind: 'text', text: replyText }],
                  },
                },
                artifacts: [
                  {
                    artifactId: `ext-art-${peerReceivedContexts.length}`,
                    parts: [{ kind: 'text', text: replyText }],
                  },
                ],
              },
            }),
          );
        });
        return;
      }
      res.writeHead(404).end();
    });
    await new Promise<void>((resolve) => peerServer!.listen(0, '127.0.0.1', () => resolve()));
    peerPort = (peerServer.address() as AddressInfo).port;
  });

  afterEach(async () => {
    if (peerServer) {
      await new Promise<void>((resolve) => peerServer!.close(() => resolve()));
      peerServer = null;
    }
    delete process.env.FLUJO_DATA_DIR;
    delete process.env.FLUJO_PORT;
    await fs.rm(tmpDir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }).catch(() => undefined);
  });

  it('serves a standards-compliant A2A Agent Card at /.well-known/agent-card.json and /v1/a2a/card', async () => {
    const wellKnown = await import('@/app/.well-known/agent-card.json/route');
    const v1Card = await import('@/app/v1/a2a/card/route');

    const res = await wellKnown.GET(makeLocalRequest({ url: 'http://localhost:4200/.well-known/agent-card.json' }) as never);
    expect(res.status).toBe(200);
    const card = await res.json();
    expect(card.protocolVersion).toBe('0.3.0');
    expect(card.preferredTransport).toBe('JSONRPC');
    expect(card.url).toBe('http://localhost:4200/v1/a2a');
    expect(card.capabilities.streaming).toBe(true);
    expect(card.capabilities.stateTransitionHistory).toBe(false);
    expect(card.skills).toEqual(
      expect.arrayContaining([expect.objectContaining({ id: 'flow-architect', name: 'System Architect' })]),
    );

    const singleRes = await v1Card.GET(
      makeLocalRequest({ url: 'http://localhost:4200/v1/a2a/card?agent=flow-architect' }) as never,
    );
    const singleCard = await singleRes.json();
    expect(singleCard.name).toBe('System Architect');
    expect(singleCard.capabilities.stateTransitionHistory).toBe(false);
    expect(singleCard.url).toContain('agent=flow-architect');

    const missingRes = await v1Card.GET(
      makeLocalRequest({ url: 'http://localhost:4200/v1/a2a/card?agent=does-not-exist' }) as never,
    );
    expect(missingRes.status).toBe(404);
  });

  it('does not run an arbitrary saved flow when no A2A skill was selected', async () => {
    const a2aRoute = await import('@/app/v1/a2a/route');
    const response = await a2aRoute.POST(
      makeLocalRequest({
        url: 'http://localhost:4200/v1/a2a',
        body: {
          jsonrpc: '2.0',
          id: 'req-no-skill',
          method: 'message/send',
          params: {
            message: {
              kind: 'message',
              messageId: 'm-no-skill',
              role: 'user',
              taskId: 'task-no-skill',
              parts: [{ kind: 'text', text: 'Do not choose a private flow for me.' }],
            },
          },
        },
      }) as never,
    );
    const body = await response.json();

    expect(body.result.status.state).toBe('failed');
    expect(body.result.status.message.parts[0].text).toMatch(/default FLUJO agent/i);
    expect(runFlowMock).not.toHaveBeenCalled();
  });

  it('executes multi-turn A2A message/send, tasks/get, tasks/cancel, and message/stream SSE on /v1/a2a', async () => {
    const a2aRoute = await import('@/app/v1/a2a/route');
    const sharedContextId = 'ctx-multi-turn-1';

    const turn1Res = await a2aRoute.POST(
      makeLocalRequest({
        url: 'http://localhost:4200/v1/a2a',
        body: {
          jsonrpc: '2.0',
          id: 'req-1',
          method: 'message/send',
          params: {
            metadata: { skillId: 'flow-architect' },
            message: {
              kind: 'message',
              messageId: 'm-1',
              role: 'user',
              contextId: sharedContextId,
              taskId: 'task-turn-1',
              parts: [{ kind: 'text', text: 'Design an event bus.' }],
            },
          },
        },
      }) as never,
    );
    expect(turn1Res.status).toBe(200);
    const turn1Body = await turn1Res.json();
    expect(turn1Body.result).toMatchObject({
      kind: 'task',
      id: 'task-turn-1',
      contextId: sharedContextId,
      status: { state: 'completed' },
    });
    expect(turn1Body.result.artifacts[0].parts[0].text).toBe('Architect turn 1: Design an event bus.');
    expect(runFlowMock).toHaveBeenLastCalledWith(expect.objectContaining({ flujo: false }));

    const duplicateTurn1Res = await a2aRoute.POST(
      makeLocalRequest({
        url: 'http://localhost:4200/v1/a2a',
        body: {
          jsonrpc: '2.0',
          id: 'req-1-retry',
          method: 'message/send',
          params: {
            metadata: { skillId: 'flow-architect' },
            message: {
              kind: 'message',
              messageId: 'm-1',
              role: 'user',
              contextId: sharedContextId,
              taskId: 'task-turn-1',
              parts: [{ kind: 'text', text: 'Design an event bus.' }],
            },
          },
        },
      }) as never,
    );
    const duplicateTurn1Body = await duplicateTurn1Res.json();
    expect(duplicateTurn1Body.result.artifacts[0].parts[0].text).toBe('Architect turn 1: Design an event bus.');
    expect(runFlowMock).toHaveBeenCalledTimes(1);

    const conflictingTurnRes = await a2aRoute.POST(
      makeLocalRequest({
        url: 'http://localhost:4200/v1/a2a',
        body: {
          jsonrpc: '2.0',
          id: 'req-1-conflict',
          method: 'message/send',
          params: {
            metadata: { skillId: 'flow-architect' },
            message: {
              kind: 'message',
              messageId: 'm-1-conflict',
              role: 'user',
              contextId: sharedContextId,
              taskId: 'task-turn-1',
              parts: [{ kind: 'text', text: 'Do different work under the old task.' }],
            },
          },
        },
      }) as never,
    );
    const conflictingTurnBody = await conflictingTurnRes.json();
    expect(conflictingTurnBody.error).toMatchObject({ code: -32004 });
    expect(conflictingTurnBody.error.message).toMatch(/leave taskId out.*same contextId/i);
    expect(runFlowMock).toHaveBeenCalledTimes(1);

    const conflictingStreamRes = await a2aRoute.POST(
      makeLocalRequest({
        url: 'http://localhost:4200/v1/a2a',
        body: {
          jsonrpc: '2.0',
          id: 'req-1-stream-conflict',
          method: 'message/stream',
          params: {
            metadata: { skillId: 'flow-architect' },
            message: {
              kind: 'message',
              messageId: 'm-1-stream-conflict',
              role: 'user',
              contextId: sharedContextId,
              taskId: 'task-turn-1',
              parts: [{ kind: 'text', text: 'Do not restart a finished task.' }],
            },
          },
        },
      }) as never,
    );
    const conflictingStreamText = await conflictingStreamRes.text();
    expect(conflictingStreamText).toContain('\"code\":-32004');
    expect(conflictingStreamText).not.toContain('\"state\":\"working\"');

    const turn2Res = await a2aRoute.POST(
      makeLocalRequest({
        url: 'http://localhost:4200/v1/a2a',
        body: {
          jsonrpc: '2.0',
          id: 'req-2',
          method: 'message/send',
          params: {
            metadata: { skillId: 'flow-architect' },
            message: {
              kind: 'message',
              messageId: 'm-2',
              role: 'user',
              contextId: sharedContextId,
              taskId: 'task-turn-2',
              parts: [{ kind: 'text', text: 'Now add backpressure.' }],
            },
          },
        },
      }) as never,
    );
    const turn2Body = await turn2Res.json();
    expect(turn2Body.result.artifacts[0].parts[0].text).toBe('Architect turn 2: Now add backpressure.');

    const getRes = await a2aRoute.POST(
      makeLocalRequest({
        url: 'http://localhost:4200/v1/a2a',
        body: { jsonrpc: '2.0', id: 'req-get', method: 'tasks/get', params: { id: 'task-turn-1', historyLength: 1 } },
      }) as never,
    );
    const getBody = await getRes.json();
    expect(getBody.result.id).toBe('task-turn-1');
    expect(getBody.result.history).toHaveLength(1);

    const cancelTerminalRes = await a2aRoute.POST(
      makeLocalRequest({
        url: 'http://localhost:4200/v1/a2a',
        body: { jsonrpc: '2.0', id: 'req-cancel', method: 'tasks/cancel', params: { id: 'task-turn-1' } },
      }) as never,
    );
    const cancelBody = await cancelTerminalRes.json();
    expect(cancelBody.error.code).toBe(-32002);

    const streamRes = await a2aRoute.POST(
      makeLocalRequest({
        url: 'http://localhost:4200/v1/a2a',
        body: {
          jsonrpc: '2.0',
          id: 'req-stream',
          method: 'message/stream',
          params: {
            metadata: { skillId: 'flow-architect' },
            message: {
              kind: 'message',
              messageId: 'm-stream',
              role: 'user',
              parts: [{ kind: 'text', text: 'Stream an answer.' }],
            },
          },
        },
      }) as never,
    );
    expect(streamRes.headers.get('content-type')).toContain('text/event-stream');
    const streamText = await streamRes.text();
    expect(streamText).toContain('"kind":"status-update"');
    expect(streamText).toContain('"state":"working"');
    expect(streamText).toContain('"kind":"artifact-update"');
    expect(streamText).toContain('"state":"completed"');
    expect(streamText).toContain('"final":true');
  });

  it('goes on with a task when the reader of its stream leaves, and lets the caller come back to it', async () => {
    const { handleA2AJsonRpc } = await import('@/backend/services/a2a/server');
    const context = { origin: 'http://localhost:4200', callerId: 'comes-back' };
    const rpc = (method: string, params: Record<string, unknown>) => handleA2AJsonRpc({ jsonrpc: '2.0', id: method, method, params }, context);
    const answerNow = runFlowMock.getMockImplementation()!;
    let finish!: () => void;
    const allowed = new Promise<void>((resolve) => { finish = resolve; });
    let runSignal: AbortSignal | undefined;
    runFlowMock.mockImplementationOnce(async (input) => {
      runSignal = input.abortSignal;
      await allowed;
      return answerNow(input);
    });
    const begun = await rpc('message/stream', {
      metadata: { skillId: 'flow-architect' },
      message: { kind: 'message', messageId: 'm-leaves', role: 'user', taskId: 'task-leaves', parts: [{ kind: 'text', text: 'Work for long.' }] },
    });
    if (begun.kind !== 'sse') throw new Error('Expected a stream.');
    const reader = begun.stream.getReader();
    const decoder = new TextDecoder();
    expect(decoder.decode((await reader.read()).value)).toContain('"state":"working"');
    await reader.cancel('the connection broke');
    await waitUntil(() => Boolean(runSignal), { waitingFor: 'the run to start' });
    expect(runSignal?.aborted).toBe(false);

    const back = await rpc('tasks/resubscribe', { id: 'task-leaves' });
    if (back.kind !== 'sse') throw new Error('Expected a stream.');
    finish();
    const rest = await new Response(back.stream).text();
    expect(rest).toContain('Architect turn 1: Work for long.');
    expect(rest).toContain('"final":true');
    await expect(rpc('tasks/get', { id: 'task-leaves' })).resolves.toMatchObject({ body: { result: { status: { state: 'completed' } } } });
  });

  it('builds direct outside-app model calls without FLUJO tools', async () => {
    const { modelService } = await import('@/backend/services/model');
    const { resolveTargetForTurn } = await import('@/backend/services/a2a/localAgents');
    const saved = await modelService.addModel({
      id: 'outside-direct-model',
      name: 'outside-direct-model',
      displayName: 'Outside Direct Model',
      provider: 'openai',
      adapter: 'openai',
      baseUrl: 'http://127.0.0.1:1/v1',
      ApiKey: 'test-only',
    });
    expect(saved.success).toBe(true);

    const built = await resolveTargetForTurn('model:outside-direct-model', 'a2a-direct-conversation');
    if (!('flowDefinition' in built)) throw new Error('Expected a flow for the model.');
    expect(built.flowDefinition!.nodes.some((node) => node.type === 'mcp')).toBe(false);
    const process = built.flowDefinition!.nodes.find((node) => node.type === 'process');
    expect(process?.data?.properties).not.toMatchObject({ enableTodoTool: true });
    expect(process?.data?.properties).not.toHaveProperty('ultracode');
  });

  it('resolves exact model and flow ids before names or the model- shorthand', async () => {
    const { flowService } = await import('@/backend/services/flow');
    const { modelService } = await import('@/backend/services/model');
    const { handleA2AJsonRpc } = await import('@/backend/services/a2a/server');
    const { buildLocalAgentCard, resolveTargetForTurn } = await import('@/backend/services/a2a/localAgents');
    const node = (id: string, type: 'start' | 'finish') => ({
      id,
      type,
      position: { x: 0, y: 0 },
      data: { type, label: id, properties: {} },
    });
    const saveFlow = (id: string, name: string) => flowService.saveFlow({
      id,
      name,
      nodes: [node(`${id}-start`, 'start'), node(`${id}-finish`, 'finish')],
      edges: [{ id: `${id}-edge`, source: `${id}-start`, target: `${id}-finish` }],
    });
    expect((await saveFlow('flow-name-collision', 'model-collision')).success).toBe(true);
    expect((await saveFlow('model-collision', 'Exact flow')).success).toBe(true);
    expect((await modelService.addModel({
      id: 'model-name-collision',
      name: 'name-collision',
      displayName: 'B',
      provider: 'openai',
      adapter: 'openai',
      baseUrl: 'http://127.0.0.1:1/v1',
      ApiKey: 'test-only',
    })).success).toBe(true);
    expect((await modelService.addModel({
      id: 'b',
      name: 'exact-model',
      displayName: 'Exact model',
      provider: 'openai',
      adapter: 'openai',
      baseUrl: 'http://127.0.0.1:1/v1',
      ApiKey: 'test-only',
    })).success).toBe(true);
    expect((await modelService.addModel({
      id: 'collision',
      name: 'shorthand-collision',
      displayName: 'Shorthand collision',
      provider: 'openai',
      adapter: 'openai',
      baseUrl: 'http://127.0.0.1:1/v1',
      ApiKey: 'test-only',
    })).success).toBe(true);

    await expect(resolveTargetForTurn('model:b', 'exact-id-model-conversation'))
      .resolves.toMatchObject({ targetKey: 'model:b', title: 'A2A · Exact model' });
    await expect(buildLocalAgentCard('http://localhost:4200', { agentRef: 'model:b' }))
      .resolves.toMatchObject({ name: 'Exact model' });
    await expect(buildLocalAgentCard('http://localhost:4200', { agentRef: 'model-collision' }))
      .resolves.toMatchObject({ name: 'Exact flow' });

    const response = await handleA2AJsonRpc({
      jsonrpc: '2.0',
      id: 'exact-flow-request',
      method: 'message/send',
      params: {
        metadata: { skillId: 'model-collision' },
        message: {
          kind: 'message',
          messageId: 'exact-flow-message',
          role: 'user',
          taskId: 'exact-flow-task',
          parts: [{ kind: 'text', text: 'Use the exact flow id.' }],
        },
      },
    }, { origin: 'http://localhost:4200', callerId: 'exact-flow-caller' });
    expect(response.kind).toBe('json');
    expect(runFlowMock.mock.calls.at(-1)?.[0]).toMatchObject({ flowId: 'model-collision' });
    expect(runFlowMock.mock.calls.at(-1)?.[0].flowDefinition).toBeUndefined();
  });

  it('refuses a Fleet model for both an outside A2A caller and linked-machine-started work', async () => {
    const { modelService } = await import('@/backend/services/model');
    const { runForLinkedMachine } = await import('@/backend/services/fleet/fleetCaller');
    const a2aRoute = await import('@/app/v1/a2a/route');
    const fleetModelId = 'fleet:m_abcdefghijklmnopqrstuvwxyz:0123456789ab';
    const saved = await modelService.addModel({
      id: fleetModelId,
      name: 'remote-fleet-model',
      displayName: 'Remote Fleet Model',
      provider: 'fleet',
      adapter: 'fleet',
      baseUrl: 'http://127.0.0.1:4200/api/fleet/machines/m_abcdefghijklmnopqrstuvwxyz/v1',
      ApiKey: 'test-only',
      supportsTools: true,
    });
    expect(saved.success).toBe(true);

    const send = (suffix: string) => a2aRoute.POST(makeLocalRequest({
      url: 'http://localhost:4200/v1/a2a',
      body: {
        jsonrpc: '2.0',
        id: `req-fleet-${suffix}`,
        method: 'message/send',
        params: {
          metadata: { skillId: `model:${fleetModelId}` },
          message: {
            kind: 'message',
            messageId: `message-fleet-${suffix}`,
            role: 'user',
            taskId: `task-fleet-${suffix}`,
            parts: [{ kind: 'text', text: 'Use the linked model.' }],
          },
        },
      },
    }) as never);

    const outside = await send('outside');
    const linked = await runForLinkedMachine(
      'm_zyxwvutsrqponmlkjihgfedcba',
      () => send('linked'),
    );
    const [outsideBody, linkedBody] = await Promise.all([outside.json(), linked.json()]);
    expect(outsideBody.result.status.state).toBe('failed');
    expect(linkedBody.result.status.state).toBe('failed');
    expect(runFlowMock).not.toHaveBeenCalled();
  });

  it.each([
    ['awaiting_tool_approval', 'failed'],
    ['paused_debug', 'failed'],
    ['running', 'failed'],
    ['capped', 'failed'],
    ['completed', 'failed'],
  ] as const)('does not report an unfinished or empty %s run as completed', async (runStatus, taskState) => {
    const now = Date.now();
    const unfinishedAnswer: FlujoChatMessage = {
      id: `answer-${runStatus}`,
      role: 'assistant',
      content: 'This partial text must not make an unfinished run look completed.',
      timestamp: now,
    };
    const returnedMessages = runStatus === 'completed' ? [] : [unfinishedAnswer];
    runFlowMock.mockResolvedValueOnce({
      status: runStatus,
      conversationId: 'conv-unfinished',
      runId: 'run-unfinished',
      outputText: runStatus === 'completed' ? '' : unfinishedAnswer.content,
      messages: returnedMessages,
      usage: { promptTokens: 0, completionTokens: 0, totalTokens: 0, costUsd: 0, byNode: {} },
      sharedState: {
        title: 'unfinished',
        trackingInfo: { executionId: 'run-unfinished', startTime: now, nodeExecutionTracker: [] },
        createdAt: now,
        updatedAt: now,
        messages: returnedMessages,
        conversationId: 'conv-unfinished',
        flowId: 'flow-architect',
        status: runStatus,
        usage: { promptTokens: 0, completionTokens: 0, totalTokens: 0, costUsd: 0, byNode: {} },
      },
    } as FlowRunResult);
    const a2aRoute = await import('@/app/v1/a2a/route');
    const response = await a2aRoute.POST(
      makeLocalRequest({
        url: 'http://localhost:4200/v1/a2a',
        body: {
          jsonrpc: '2.0',
          id: `req-${runStatus}`,
          method: 'message/send',
          params: {
            metadata: { skillId: 'flow-architect' },
            message: {
              kind: 'message',
              messageId: `message-${runStatus}`,
              role: 'user',
              taskId: `task-${runStatus}`,
              parts: [{ kind: 'text', text: 'Do work.' }],
            },
          },
        },
      }) as never,
    );
    const body = await response.json();
    expect(body.result.status.state).toBe(taskState);
    expect(body.result.status.message.parts[0].text).not.toBe('');
    if (runStatus !== 'completed') {
      expect(body.result.status.message.parts[0].text).not.toBe(unfinishedAnswer.content);
    }
    if (runStatus === 'awaiting_tool_approval') {
      expect(runFlowMock.mock.calls.at(-1)?.[0].onApprovalRequired).toBe('pause');
    }
  });

  it('reports a structured approval-required error without exposing the tool name', async () => {
    const now = Date.now();
    runFlowMock.mockResolvedValueOnce({
      status: 'error',
      conversationId: 'conv-approval-error',
      runId: 'run-approval-error',
      outputText: '',
      messages: [],
      error: {
        message: 'Approval required for secret_tool',
        details: {
          message: 'Approval required for secret_tool',
          type: 'approval_required',
          name: 'secret_tool',
        },
        statusCode: 500,
      },
      usage: { promptTokens: 0, completionTokens: 0, totalTokens: 0, costUsd: 0, byNode: {} },
      sharedState: {
        title: 'approval error',
        trackingInfo: { executionId: 'run-approval-error', startTime: now, nodeExecutionTracker: [] },
        createdAt: now,
        updatedAt: now,
        messages: [],
        conversationId: 'conv-approval-error',
        flowId: 'flow-architect',
        status: 'error',
        usage: { promptTokens: 0, completionTokens: 0, totalTokens: 0, costUsd: 0, byNode: {} },
      },
    } as FlowRunResult);
    const a2aRoute = await import('@/app/v1/a2a/route');
    const response = await a2aRoute.POST(makeLocalRequest({
      url: 'http://localhost:4200/v1/a2a',
      body: {
        jsonrpc: '2.0',
        id: 'req-approval-error',
        method: 'message/send',
        params: {
          metadata: { skillId: 'flow-architect' },
          message: {
            kind: 'message',
            messageId: 'message-approval-error',
            role: 'user',
            taskId: 'task-approval-error',
            parts: [{ kind: 'text', text: 'Do protected work.' }],
          },
        },
      },
    }) as never);
    const body = await response.json();
    const text = body.result.status.message.parts[0].text;
    expect(body.result.status.state).toBe('failed');
    expect(text).toBe('This task stopped because it needs a person in FLUJO, to allow a tool or to answer a question. Ask the person at that computer, then send the message again.');
    expect(text).not.toContain('secret_tool');
  });

  it('appends different task ids in one context as separate conversation turns', async () => {
    const { handleA2AJsonRpc } = await import('@/backend/services/a2a/server');
    const callerId = 'same-context-caller';
    const send = (taskId: string, messageId: string, text: string) => handleA2AJsonRpc({
      jsonrpc: '2.0',
      id: taskId,
      method: 'message/send',
      params: {
        metadata: { skillId: 'flow-architect' },
        message: {
          kind: 'message',
          messageId,
          role: 'user',
          taskId,
          contextId: 'same-context',
          parts: [{ kind: 'text', text }],
        },
      },
    }, { origin: 'http://localhost:4200', callerId });

    const first = await send('same-context-task-1', 'same-context-message-1', 'First turn');
    const second = await send('same-context-task-2', 'same-context-message-2', 'Second turn');
    expect(first.kind).toBe('json');
    expect(second.kind).toBe('json');
    const calls = runFlowMock.mock.calls.slice(-2).map(([input]) => input);
    expect(calls.map((input) => input.resumeAsNewTurn)).toEqual([true, true]);
    expect(calls.map((input) => input.messages?.map((message) => message.content))).toEqual([
      ['First turn'],
      ['Second turn'],
    ]);
    expect(calls[0]?.conversationId).toBe(calls[1]?.conversationId);
    const saved = states.get(calls[0]!.conversationId!);
    expect(saved?.messages.map((message) => message.content)).toEqual(expect.arrayContaining([
      'First turn',
      expect.stringContaining('First turn'),
      'Second turn',
      expect.stringContaining('Second turn'),
    ]));
  });

  it('heals an orphaned working retry before claiming its task id', async () => {
    const { handleA2AJsonRpc } = await import('@/backend/services/a2a/server');
    const { saveA2ATask } = await import('@/backend/services/a2a/taskStore');
    const callerId = 'orphaned-retry-caller';
    await saveA2ATask({
      kind: 'task',
      id: 'orphaned-retry-task',
      contextId: 'orphaned-retry-context',
      status: { state: 'working', timestamp: new Date().toISOString() },
      history: [{
        kind: 'message',
        messageId: 'orphaned-retry-message',
        role: 'user',
        contextId: 'orphaned-retry-context',
        taskId: 'orphaned-retry-task',
        parts: [{ kind: 'text', text: 'Resume after restart.' }],
      }],
    }, callerId);

    const outcome = await handleA2AJsonRpc({
      jsonrpc: '2.0',
      id: 'orphaned-retry-request',
      method: 'message/send',
      params: {
        metadata: { skillId: 'flow-architect' },
        message: {
          kind: 'message',
          messageId: 'orphaned-retry-message',
          role: 'user',
          taskId: 'orphaned-retry-task',
          contextId: 'orphaned-retry-context',
          parts: [{ kind: 'text', text: 'Resume after restart.' }],
        },
      },
    }, { origin: 'http://localhost:4200', callerId });

    expect(outcome.kind).toBe('json');
    if (outcome.kind !== 'json') throw new Error('Expected JSON response.');
    expect(outcome.body).toMatchObject({
      result: {
        status: {
          state: 'failed',
          message: { parts: [{ text: expect.stringMatching(/restarted/i) }] },
        },
      },
    });
    expect(runFlowMock).not.toHaveBeenCalled();
  });

  it('recovers an answer saved just before a server restart', async () => {
    const { handleA2AJsonRpc } = await import('@/backend/services/a2a/server');
    const { saveA2ATask } = await import('@/backend/services/a2a/taskStore');
    const conversationId = 'answer-before-restart-chat';
    const callerId = 'answer-before-restart-caller';
    const now = Date.now();
    const question: FlujoChatMessage = { id: 'answer-before-restart-message', role: 'user', content: 'Finish once.', timestamp: now };
    const response: FlujoChatMessage = { id: 'answer-before-restart-response', role: 'assistant', content: 'Already finished.', timestamp: now + 1 };
    states.set(conversationId, {
      title: 'A2A Conversation',
      trackingInfo: { executionId: 'answer-before-restart-run', startTime: now, nodeExecutionTracker: [] },
      createdAt: now,
      updatedAt: now + 1,
      messages: [question, response],
      conversationId,
      flowId: 'flow-architect',
      status: 'completed',
      usage: { promptTokens: 1, completionTokens: 1, totalTokens: 2, costUsd: 0, byNode: {} },
    });
    await saveA2ATask({
      kind: 'task',
      id: 'answer-before-restart-task',
      contextId: 'answer-before-restart-context',
      status: { state: 'working', timestamp: new Date(now).toISOString() },
      history: [{
        kind: 'message',
        messageId: question.id,
        role: 'user',
        contextId: 'answer-before-restart-context',
        taskId: 'answer-before-restart-task',
        parts: [{ kind: 'text', text: 'Finish once.' }],
      }],
      metadata: { conversationId, target: 'flow-architect' },
    }, callerId);

    const outcome = await handleA2AJsonRpc({
      jsonrpc: '2.0', id: 'answer-before-restart-request', method: 'tasks/get', params: { id: 'answer-before-restart-task' },
    }, { origin: 'http://localhost:4200', callerId });

    expect(outcome.kind).toBe('json');
    if (outcome.kind !== 'json') throw new Error('Expected JSON response.');
    expect(outcome.body).toMatchObject({ result: {
      status: { state: 'completed', message: { parts: [{ text: 'Already finished.' }] } },
      artifacts: [{ parts: [{ text: 'Already finished.' }] }],
    } });
    expect(runFlowMock).not.toHaveBeenCalled();
  });

  it('recovers completed work after its first completed-state save fails', async () => {
    const { handleA2AJsonRpc } = await import('@/backend/services/a2a/server');
    const actualStorage = jest.requireActual<typeof import('@/utils/storage/backend')>('@/utils/storage/backend');
    let failed = false;
    mockSaveCollectionItem.mockImplementation(async (...args: Parameters<typeof actualStorage.saveCollectionItem>) => {
      const task = args[2] as { status?: { state?: string } };
      if (args[0] === 'a2a_tasks' && task.status?.state === 'completed' && !failed) {
        failed = true;
        throw new Error('completed save failed');
      }
      return actualStorage.saveCollectionItem(...args);
    });
    const request = {
      jsonrpc: '2.0', id: 'completed-save-request', method: 'message/send', params: {
        metadata: { skillId: 'flow-architect' },
        message: {
          kind: 'message', messageId: 'completed-save-message', role: 'user', taskId: 'completed-save-task',
          parts: [{ kind: 'text', text: 'Finish this once.' }],
        },
      },
    };

    await expect(handleA2AJsonRpc(request, { origin: 'http://localhost:4200', callerId: 'completed-save-caller' }))
      .rejects.toThrow('completed save failed');
    const recovered = await handleA2AJsonRpc(request, { origin: 'http://localhost:4200', callerId: 'completed-save-caller' });

    expect(recovered.kind).toBe('json');
    if (recovered.kind !== 'json') throw new Error('Expected JSON response.');
    expect(recovered.body).toMatchObject({ result: { status: { state: 'completed' } } });
    expect(runFlowMock).toHaveBeenCalledTimes(1);
  });

  it('returns an idempotent retry when the caller omitted contextId both times', async () => {
    const { handleA2AJsonRpc } = await import('@/backend/services/a2a/server');
    const { saveA2ATask } = await import('@/backend/services/a2a/taskStore');
    const callerId = 'retry-without-context-caller';
    await saveA2ATask({
      kind: 'task',
      id: 'retry-without-context-task',
      contextId: 'generated-original-context',
      status: { state: 'completed', timestamp: new Date().toISOString() },
      artifacts: [{
        artifactId: 'retry-without-context-answer',
        parts: [{ kind: 'text', text: 'Original answer.' }],
      }],
      history: [{
        kind: 'message',
        messageId: 'retry-without-context-message',
        role: 'user',
        contextId: 'generated-original-context',
        taskId: 'retry-without-context-task',
        parts: [{ kind: 'text', text: 'Do this once.' }],
      }],
    }, callerId);

    const outcome = await handleA2AJsonRpc({
      jsonrpc: '2.0',
      id: 'retry-without-context-request',
      method: 'message/send',
      params: {
        metadata: { skillId: 'flow-architect' },
        message: {
          kind: 'message',
          messageId: 'retry-without-context-message',
          role: 'user',
          taskId: 'retry-without-context-task',
          parts: [{ kind: 'text', text: 'Do this once.' }],
        },
      },
    }, { origin: 'http://localhost:4200', callerId });

    expect(outcome.kind).toBe('json');
    if (outcome.kind !== 'json') throw new Error('Expected JSON response.');
    expect(outcome.body).toMatchObject({
      result: {
        id: 'retry-without-context-task',
        contextId: 'generated-original-context',
        status: { state: 'completed' },
      },
    });
    expect(runFlowMock).not.toHaveBeenCalled();
  });

  it('does not treat an agent message id as an idempotent user retry', async () => {
    const { handleA2AJsonRpc } = await import('@/backend/services/a2a/server');
    const { saveA2ATask } = await import('@/backend/services/a2a/taskStore');
    const callerId = 'agent-id-retry-caller';
    await saveA2ATask({
      kind: 'task',
      id: 'agent-id-retry-task',
      contextId: 'agent-id-retry-context',
      status: { state: 'completed', timestamp: new Date().toISOString() },
      history: [{
        kind: 'message',
        messageId: 'same-message-id',
        role: 'agent',
        contextId: 'agent-id-retry-context',
        taskId: 'agent-id-retry-task',
        parts: [{ kind: 'text', text: 'Old answer.' }],
      }],
    }, callerId);

    const outcome = await handleA2AJsonRpc({
      jsonrpc: '2.0',
      id: 'agent-id-retry-request',
      method: 'message/send',
      params: {
        metadata: { skillId: 'flow-architect' },
        message: {
          kind: 'message',
          messageId: 'same-message-id',
          role: 'user',
          taskId: 'agent-id-retry-task',
          contextId: 'agent-id-retry-context',
          parts: [{ kind: 'text', text: 'A new request.' }],
        },
      },
    }, { origin: 'http://localhost:4200', callerId });

    expect(outcome.kind).toBe('json');
    if (outcome.kind !== 'json') throw new Error('Expected JSON response.');
    expect(outcome.body).toMatchObject({ error: { code: -32004 } });
  });

  it('does not reuse an earlier assistant answer when this turn produced none', async () => {
    const { handleA2AJsonRpc } = await import('@/backend/services/a2a/server');
    runFlowMock.mockImplementationOnce(async (input) => {
      const now = Date.now();
      const usage = {
        promptTokens: 10,
        completionTokens: 0,
        totalTokens: 10,
        costUsd: 0,
        byNode: {},
      };
      const messages: FlujoChatMessage[] = [
        { id: 'old-user', role: 'user', content: 'First question', timestamp: now - 3 },
        { id: 'old-answer', role: 'assistant', content: 'Answer from the first task.', timestamp: now - 2 },
        {
          id: 'own-user-message',
          role: 'user',
          content: 'Second question with no answer',
          timestamp: now - 1,
        },
      ];
      const sharedState: SharedState = {
        title: input.title ?? 'A2A Conversation',
        trackingInfo: { executionId: randomUUID(), startTime: now, nodeExecutionTracker: [] },
        createdAt: now,
        updatedAt: now,
        messages,
        conversationId: input.conversationId,
        flowId: input.flowId ?? 'flow-architect',
        status: 'completed',
        usage,
      };
      return {
        status: 'completed',
        conversationId: input.conversationId ?? 'stale-answer-conversation',
        runId: 'stale-answer-run',
        outputText: 'Answer from the first task.',
        messages,
        usage,
        sharedState,
      };
    });

    const outcome = await handleA2AJsonRpc({
      jsonrpc: '2.0',
      id: 'own-turn-no-answer-request',
      method: 'message/send',
      params: {
        metadata: { skillId: 'flow-architect' },
        message: {
          kind: 'message',
          messageId: 'own-user-message',
          role: 'user',
          taskId: 'own-turn-no-answer-task',
          contextId: 'shared-answer-context',
          parts: [{ kind: 'text', text: 'Second question with no answer' }],
        },
      },
    }, { origin: 'http://localhost:4200', callerId: 'own-turn-no-answer-caller' });

    expect(outcome.kind).toBe('json');
    if (outcome.kind !== 'json') throw new Error('Expected JSON response.');
    expect(outcome.body).toMatchObject({
      result: {
        status: {
          state: 'failed',
          message: { parts: [{ text: expect.stringMatching(/without writing an answer/i) }] },
        },
      },
    });
  });

  it.each(['initial read', 'target-error save'] as const)(
    'releases the task claim after an %s storage failure',
    async (failure) => {
      const { handleA2AJsonRpc } = await import('@/backend/services/a2a/server');
      const taskId = `storage-failure-${failure.replace(/\W/g, '-')}`;
      const request = {
        jsonrpc: '2.0',
        id: `request-${taskId}`,
        method: 'message/send',
        params: {
          metadata: { skillId: failure === 'initial read' ? 'flow-architect' : 'missing-target' },
          message: {
            kind: 'message',
            messageId: `message-${taskId}`,
            role: 'user',
            taskId,
            parts: [{ kind: 'text', text: 'Try once.' }],
          },
        },
      };
      if (failure === 'initial read') {
        mockLoadCollectionItem.mockRejectedValueOnce(new Error('read failed'));
      } else {
        mockSaveCollectionItem.mockRejectedValueOnce(new Error('save failed'));
      }

      await expect(handleA2AJsonRpc(request, {
        origin: 'http://localhost:4200',
        callerId: 'storage-test-caller',
      })).rejects.toThrow(/failed/);

      const retry = await handleA2AJsonRpc(request, {
        origin: 'http://localhost:4200',
        callerId: 'storage-test-caller',
      });
      expect(retry.kind).toBe('json');
      if (retry.kind !== 'json') throw new Error('Expected JSON response.');
      expect(retry.body).not.toMatchObject({ error: { message: expect.stringMatching(/already running/i) } });
    },
  );

  it('does not start a run when the task became terminal before working was saved', async () => {
    const { handleA2AJsonRpc } = await import('@/backend/services/a2a/server');
    const actualStorage = jest.requireActual<typeof import('@/utils/storage/backend')>(
      '@/utils/storage/backend',
    );
    let taskReads = 0;
    mockLoadCollectionItem.mockImplementation(async (...args: Parameters<typeof actualStorage.loadCollectionItem>) => {
      if (args[0] === 'a2a_tasks' && ++taskReads === 2) {
        return {
          kind: 'task',
          id: 'terminal-before-working',
          contextId: 'ctx-terminal-before-working',
          status: { state: 'canceled', timestamp: new Date().toISOString() },
        };
      }
      return actualStorage.loadCollectionItem(...args);
    });

    const outcome = await handleA2AJsonRpc({
      jsonrpc: '2.0',
      id: 'terminal-before-working',
      method: 'message/send',
      params: {
        metadata: { skillId: 'flow-architect' },
        message: {
          kind: 'message',
          messageId: 'terminal-before-working-message',
          role: 'user',
          taskId: 'terminal-before-working',
          contextId: 'ctx-terminal-before-working',
          parts: [{ kind: 'text', text: 'Do not start this.' }],
        },
      },
    }, { origin: 'http://localhost:4200', callerId: 'terminal-before-working-caller' });

    expect(outcome.kind).toBe('json');
    if (outcome.kind !== 'json') throw new Error('Expected JSON response.');
    expect(outcome.body).toMatchObject({ result: { status: { state: 'canceled' } } });
    expect(runFlowMock).not.toHaveBeenCalled();
  });

  it('does not heal a task as a restart failure while cancellation is being saved', async () => {
    const { handleA2AJsonRpc } = await import('@/backend/services/a2a/server');
    let runStarted!: () => void;
    const started = new Promise<void>((resolve) => { runStarted = resolve; });
    runFlowMock.mockImplementationOnce(async (input) => {
      runStarted();
      await new Promise<void>((resolve) => {
        if (input.abortSignal?.aborted) resolve();
        else input.abortSignal?.addEventListener('abort', () => resolve(), { once: true });
      });
      throw new Error('canceled');
    });
    const callerId = 'cancel-race-caller';
    const send = handleA2AJsonRpc({
      jsonrpc: '2.0',
      id: 'cancel-race-send',
      method: 'message/send',
      params: {
        metadata: { skillId: 'flow-architect' },
        message: {
          kind: 'message',
          messageId: 'cancel-race-message',
          role: 'user',
          taskId: 'cancel-race-task',
          parts: [{ kind: 'text', text: 'Wait for cancellation.' }],
        },
      },
    }, { origin: 'http://localhost:4200', callerId });
    await started;
    const { liveA2ATask } = await import('@/backend/services/a2a/taskStore');
    expect(liveA2ATask('cancel-race-task', callerId)).toBeDefined();

    const cancel = handleA2AJsonRpc({
      jsonrpc: '2.0',
      id: 'cancel-race-cancel',
      method: 'tasks/cancel',
      params: { id: 'cancel-race-task' },
    }, { origin: 'http://localhost:4200', callerId });
    const get = handleA2AJsonRpc({
      jsonrpc: '2.0',
      id: 'cancel-race-get',
      method: 'tasks/get',
      params: { id: 'cancel-race-task' },
    }, { origin: 'http://localhost:4200', callerId });
    const [cancelResult, getResult] = await Promise.all([cancel, get]);
    await send;

    expect(cancelResult.kind).toBe('json');
    expect(getResult.kind).toBe('json');
    if (cancelResult.kind !== 'json' || getResult.kind !== 'json') {
      throw new Error('Expected JSON responses.');
    }
    expect(cancelResult.body).toMatchObject({ result: { status: { state: 'canceled' } } });
    expect(JSON.stringify(getResult.body)).not.toMatch(/restarted before/i);
  });

  it('rejects unsupported send configuration, roles, and file parts instead of silently dropping them', async () => {
    const a2aRoute = await import('@/app/v1/a2a/route');
    const send = async (suffix: string, message: Record<string, unknown>, configuration?: Record<string, unknown>) => {
      const response = await a2aRoute.POST(
        makeLocalRequest({
          url: 'http://localhost:4200/v1/a2a',
          body: {
            jsonrpc: '2.0',
            id: `req-invalid-${suffix}`,
            method: 'message/send',
            params: {
              metadata: { skillId: 'flow-architect' },
              message: {
                kind: 'message',
                messageId: `message-invalid-${suffix}`,
                taskId: `task-invalid-${suffix}`,
                ...message,
              },
              ...(configuration ? { configuration } : {}),
            },
          },
        }) as never,
      );
      return response.json();
    };

    await expect(send('role', {
      role: 'agent',
      parts: [{ kind: 'text', text: 'not a user message' }],
    })).resolves.toMatchObject({ error: { code: -32602 } });
    await expect(send('file', {
      role: 'user',
      parts: [
        { kind: 'text', text: 'read this' },
        { kind: 'file', file: { name: 'secret.txt', bytes: 'abc' } },
      ],
    })).resolves.toMatchObject({ error: { code: -32005 } });
    expect(runFlowMock).not.toHaveBeenCalled();
    await expect(send('nonblocking', {
      role: 'user',
      parts: [{ kind: 'text', text: 'work now and return the current task state' }],
    }, { blocking: false })).resolves.toMatchObject({
      result: { status: { state: 'working' } },
    });
    const { liveA2ATask } = await import('@/backend/services/a2a/taskStore');
    const { callerIdForA2ARequest } = await import('@/backend/services/a2a/access');
    const callerId = callerIdForA2ARequest(new NextRequest('http://localhost:4200/v1/a2a'));
    await liveA2ATask('task-invalid-nonblocking', callerId)?.finished;
    expect(runFlowMock).toHaveBeenCalledTimes(1);
  });

  it('applies configuration.historyLength to the send response without truncating stored history', async () => {
    const a2aRoute = await import('@/app/v1/a2a/route');
    const response = await a2aRoute.POST(
      makeLocalRequest({
        url: 'http://localhost:4200/v1/a2a',
        body: {
          jsonrpc: '2.0',
          id: 'req-history-send',
          method: 'message/send',
          params: {
            metadata: { skillId: 'flow-architect' },
            configuration: { historyLength: 1 },
            message: {
              kind: 'message',
              messageId: 'message-history-send',
              role: 'user',
              taskId: 'task-history-send',
              parts: [{ kind: 'text', text: 'Give one answer.' }],
            },
          },
        },
      }) as never,
    );
    const body = await response.json();
    expect(body.result.history).toHaveLength(1);

    const storedResponse = await a2aRoute.POST(
      makeLocalRequest({
        url: 'http://localhost:4200/v1/a2a',
        body: { jsonrpc: '2.0', id: 'req-history-get', method: 'tasks/get', params: { id: 'task-history-send' } },
      }) as never,
    );
    const stored = await storedResponse.json();
    expect(stored.result.history).toHaveLength(2);
  });

  it('gives each signed-in person a distinct A2A caller identity', async () => {
    const { callerIdForA2ARequest } = await import('@/backend/services/a2a/access');
    const { runWithAccountPrincipal } = await import('@/backend/services/accounts/context');
    const request = new NextRequest('http://localhost:4200/v1/a2a', { method: 'POST' });
    const first = runWithAccountPrincipal(
      { kind: 'session', userId: 'person-a', sessionId: 'session-a', generation: 1 },
      () => callerIdForA2ARequest(request),
    );
    const second = runWithAccountPrincipal(
      { kind: 'session', userId: 'person-b', sessionId: 'session-b', generation: 1 },
      () => callerIdForA2ARequest(request),
    );

    expect(first).not.toBe(second);
    expect(first).toContain('person-a');
    expect(second).toContain('person-b');
  });

  it('isolates route tasks, conversations, and cancellation between signed-in people', async () => {
    const a2aRoute = await import('@/app/v1/a2a/route');
    const { runWithAccountPrincipal } = await import('@/backend/services/accounts/context');
    const asPerson = <T>(person: string, work: () => T) => runWithAccountPrincipal(
      { kind: 'session', userId: person, sessionId: `session-${person}`, generation: 1 },
      work,
    );
    const request = (id: string, method: string, params: Record<string, unknown>) => (
      makeLocalRequest({
        url: 'http://localhost:4200/v1/a2a',
        body: { jsonrpc: '2.0', id, method, params },
      }) as never
    );

    const sent = await asPerson('person-a', () => a2aRoute.POST(request('isolation-send', 'message/send', {
      metadata: { skillId: 'flow-architect' },
      message: {
        kind: 'message',
        messageId: 'isolation-message-a',
        role: 'user',
        taskId: 'shared-visible-task-id',
        contextId: 'shared-visible-context-id',
        parts: [{ kind: 'text', text: 'Person A work' }],
      },
    })));
    const sentBody = await sent.json();
    expect(sentBody.result.status.state).toBe('completed');
    const personAConversation = runFlowMock.mock.calls.at(-1)?.[0].conversationId;

    const getOther = await asPerson('person-b', () => a2aRoute.POST(request(
      'isolation-get-b',
      'tasks/get',
      { id: 'shared-visible-task-id' },
    )));
    const cancelOther = await asPerson('person-b', () => a2aRoute.POST(request(
      'isolation-cancel-b',
      'tasks/cancel',
      { id: 'shared-visible-task-id' },
    )));
    await expect(getOther.json()).resolves.toMatchObject({ error: { code: -32001 } });
    await expect(cancelOther.json()).resolves.toMatchObject({ error: { code: -32001 } });

    const ownSameId = await asPerson('person-b', () => a2aRoute.POST(request('isolation-send-b', 'message/send', {
      metadata: { skillId: 'flow-architect' },
      message: {
        kind: 'message',
        messageId: 'isolation-message-b',
        role: 'user',
        taskId: 'shared-visible-task-id',
        contextId: 'shared-visible-context-id',
        parts: [{ kind: 'text', text: 'Person B work' }],
      },
    })));
    expect((await ownSameId.json()).result.status.state).toBe('completed');
    expect(runFlowMock.mock.calls.at(-1)?.[0].conversationId).not.toBe(personAConversation);
  });

  it('refuses peer registration, refresh, invocation, and deletion for work a linked machine started', async () => {
    const peersRoute = await import('@/app/api/a2a/peers/route');
    const peerItemRoute = await import('@/app/api/a2a/peers/[peerId]/route');
    const invokeRoute = await import('@/app/api/a2a/peers/[peerId]/invoke/route');
    const { runForLinkedMachine } = await import('@/backend/services/fleet/fleetCaller');
    const createRes = await peersRoute.POST(ownerWriteRequest(
      'http://localhost:4200/api/a2a/peers',
      { url: `http://127.0.0.1:${peerPort}` },
    ));
    const { peer } = await createRes.json();
    const machine = 'm_abcdefghijklmnopqrstuvwxyz';

    const denied = await Promise.all([
      runForLinkedMachine(machine, () => peersRoute.POST(ownerWriteRequest(
        'http://localhost:4200/api/a2a/peers',
        { url: `http://127.0.0.1:${peerPort}` },
      ))),
      runForLinkedMachine(machine, () => peerItemRoute.PATCH(ownerWriteRequest(
        `http://localhost:4200/api/a2a/peers/${peer.id}`,
        { name: 'taken over' },
        'PATCH',
      ), { params: Promise.resolve({ peerId: peer.id }) })),
      runForLinkedMachine(machine, () => invokeRoute.POST(ownerWriteRequest(
        `http://localhost:4200/api/a2a/peers/${peer.id}/invoke`,
        { message: 'reach the outside agent' },
      ), { params: Promise.resolve({ peerId: peer.id }) })),
      runForLinkedMachine(machine, () => peerItemRoute.DELETE(ownerWriteRequest(
        `http://localhost:4200/api/a2a/peers/${peer.id}`,
        {},
        'DELETE',
      ), { params: Promise.resolve({ peerId: peer.id }) })),
    ]);

    expect(denied.map((response) => response.status)).toEqual([403, 403, 403, 403]);
  });
  it('names the address the caller reached it at, also behind a proxy that ends https', async () => {
    const { GET } = await import('@/app/v1/a2a/card/route');
    const cardFor = async (headers: Record<string, string>) => (await GET(new NextRequest('http://0.0.0.0:4200/v1/a2a/card', { headers }))).json();
    await expect(cardFor({ host: 'box.lan:4200' })).resolves.toMatchObject({ url: 'http://box.lan:4200/v1/a2a' });
    await expect(cardFor({ host: 'flujo.example', 'x-forwarded-proto': 'https' })).resolves.toMatchObject({ url: 'https://flujo.example/v1/a2a' });
  });

  describe('an outside agent the person connected', () => {
    const site = () => `http://127.0.0.1:${peerPort}`;
    const peersUrl = 'http://localhost:4200/api/a2a/peers';

    async function connect(body: Record<string, unknown> = {}) {
      const { POST } = await import('@/app/api/a2a/peers/route');
      const response = await POST(ownerWriteRequest(peersUrl, { url: site(), ...body }));
      return { status: response.status, body: await response.json() };
    }
    async function change(id: string, body: Record<string, unknown>) {
      const { PATCH } = await import('@/app/api/a2a/peers/[peerId]/route');
      const response = await PATCH(ownerWriteRequest(`${peersUrl}/${id}`, body, 'PATCH'), { params: Promise.resolve({ peerId: id }) });
      return { status: response.status, body: await response.json() };
    }
    async function remove(id: string) {
      const { DELETE } = await import('@/app/api/a2a/peers/[peerId]/route');
      const response = await DELETE(ownerWriteRequest(`${peersUrl}/${id}`, {}, 'DELETE'), { params: Promise.resolve({ peerId: id }) });
      return { status: response.status, body: await response.json() };
    }
    const savedModels = async () => (await import('@/backend/services/model')).modelService.loadModels();

    it('is an AI of this FLUJO that only knows which agent it stands for', async () => {
      const { status, body: { peer } } = await connect({ name: 'My Reviewer', authToken: 'secret' });
      expect(status).toBe(201);
      expect(peer).toMatchObject({ name: 'My Reviewer', url: site(), hasAuthToken: true, localModelId: `a2a:${peer.id}` });
      expect(JSON.stringify(peer)).not.toContain('secret');
      const model = (await savedModels()).find(({ id }) => id === peer.localModelId);
      expect(model).toMatchObject({ provider: 'a2a', adapter: 'a2a', displayName: 'My Reviewer', a2a: { peerId: peer.id } });
      expect(model?.baseUrl).toBeUndefined();
      const { modelService } = await import('@/backend/services/model');
      expect((await modelService.loadModelsFor('outside-app')).map(({ id }) => id)).not.toContain(peer.localModelId);
    });

    it('gets an id when the caller names none, and a bad one is refused (#1350)', async () => {
      const { body: { peer } } = await connect();
      expect(peer.id).toEqual(expect.stringMatching(/^[\w-]{8,}$/));
      expect(await connect({ id: '../elsewhere' })).toMatchObject({ status: 400, body: { error: expect.any(String) } });
    });

    it('is connected only by the person at this computer', async () => {
      const { POST } = await import('@/app/api/a2a/peers/route');
      expect((await POST(makeLocalRequest({ url: peersUrl, body: { url: site() } }) as never)).status).toBe(403);
    });

    it('keeps its id, its name and the name of its AI when the same address is connected or checked again', async () => {
      const { body: { peer } } = await connect({ name: 'My Reviewer' });
      const { modelService } = await import('@/backend/services/model');
      const model = (await savedModels()).find(({ id }) => id === peer.localModelId)!;
      expect((await modelService.updateModel({ ...model, displayName: 'My chosen reviewer' })).success).toBe(true);
      await expect(connect({ url: `${site()}/` })).resolves.toMatchObject({ body: { peer: { id: peer.id, name: 'My Reviewer' } } });
      await expect(change(peer.id, {})).resolves.toMatchObject({ status: 200, body: { peer: { name: 'My Reviewer' } } });
      expect((await savedModels()).find(({ id }) => id === peer.localModelId)?.displayName).toBe('My chosen reviewer');
    });

    it('gets an AI of its own when another agent has the same name', async () => {
      const [first, second] = [await connect({ id: 'same-name-one' }), await connect({ id: 'same-name-two' })];
      const names = (await savedModels()).filter(({ id }) => [first, second].some(({ body }) => body.peer.localModelId === id)).map(({ displayName }) => displayName);
      expect(names).toEqual(['External Reviewer Agent', 'External Reviewer Agent']);
    });

    it('is asked for its access key again before the key goes to another address', async () => {
      const { body: { peer } } = await connect({ url: `${site()}/kept`, authToken: 'saved-secret' });
      const moved = await change(peer.id, { url: `http://localhost:${peerPort}/kept` });
      expect(moved).toMatchObject({ status: 400, body: { error: expect.stringContaining('Enter the access key again') } });
      await expect(change(peer.id, { url: `http://localhost:${peerPort}/kept`, authToken: 'saved-secret' })).resolves.toMatchObject({ status: 200, body: { peer: { endpointUrl: `http://localhost:${peerPort}/a2a` } } });
    });

    it('is asked once with a conversation that goes on', async () => {
      const { body: { peer } } = await connect();
      const { POST } = await import('@/app/api/a2a/peers/[peerId]/invoke/route');
      const invoke = async (body: Record<string, unknown>) => (await POST(
        ownerWriteRequest(`${peersUrl}/${peer.id}/invoke`, body), { params: Promise.resolve({ peerId: peer.id }) },
      )).json();
      const first = await invoke({ message: 'Check auth boundary' });
      expect(first).toMatchObject({ answer: 'External A2A review (#1): Check auth boundary', contextId: expect.any(String) });
      await expect(invoke({ message: 'Follow up on tokens', contextId: first.contextId })).resolves.toMatchObject({ answer: 'External A2A review (#2): Follow up on tokens' });
      expect(peerReceivedContexts[0]).toBe(peerReceivedContexts[1]);
    });

    it('is removed at once with its AI, also when something still uses that AI', async () => {
      const { body: { peer } } = await connect({ name: 'Leaves' });
      const { modelService } = await import('@/backend/services/model');
      const stillUsed = jest.spyOn(modelService, 'deleteModel').mockResolvedValueOnce({ success: false, error: 'still used' });
      await expect(remove(peer.id)).resolves.toEqual({ status: 200, body: { deleted: true, trashId: expect.any(String), modelsLeft: ['Leaves'] } });
      stillUsed.mockRestore();
      expect((await remove(peer.id)).status).toBe(404);

      const again = (await connect({ name: 'Leaves too' })).body.peer;
      await expect(remove(again.id)).resolves.toMatchObject({ body: { modelsLeft: [] } });
      expect((await savedModels()).map(({ id }) => id)).not.toContain(again.localModelId);
    });

    it('comes back from the trash with its access key and its AIs, also after a restart', async () => {
      const { body: { peer } } = await connect({ name: 'Comes back', authToken: 'secret' });
      const { a2aModelFor } = await import('@/backend/services/a2a/peers');
      const skill = await a2aModelFor(peer.id, peer.card.skills[0].id);
      const before = (await savedModels()).filter((model) => model.a2a?.peerId === peer.id);
      const { body: { trashId } } = await remove(peer.id);
      expect((await savedModels()).some((model) => model.a2a?.peerId === peer.id)).toBe(false);

      jest.resetModules();
      const { GET } = await import('@/app/api/trash/route');
      const listed = await (await GET(new NextRequest('http://localhost:4200/api/trash?kind=outside-agent', { headers: { host: 'localhost:4200' } }))).json();
      expect(listed).toMatchObject([{ id: trashId, itemId: peer.id, label: 'Comes back' }]);
      expect(JSON.stringify(listed)).not.toContain('secret');
      const { POST } = await import('@/app/api/trash/[id]/restore/route');
      const restored = await POST(ownerWriteRequest(`http://localhost:4200/api/trash/${trashId}/restore`, {}), { params: Promise.resolve({ id: trashId }) });
      expect(restored.status).toBe(200);

      const { a2aPeerAuthToken, getStoredA2APeer } = await import('@/backend/services/a2a/peers');
      const back = await getStoredA2APeer(peer.id);
      expect(back).toMatchObject({ name: 'Comes back', url: peer.url });
      await expect(a2aPeerAuthToken(back!)).resolves.toBe('secret');
      const after = (await savedModels()).filter((model) => model.a2a?.peerId === peer.id);
      expect(after.map(({ id }) => id)).toContain(skill.id);
      expect(after).toEqual(before);
    });

    it('is really gone with its AIs when the trash lets it go', async () => {
      const { body: { peer } } = await connect({ name: 'Goes for good' });
      const { body: { trashId } } = await remove(peer.id);
      const { deleteTrashItemForGood, readTrashItems } = await import('@/backend/services/trash');
      await deleteTrashItemForGood(trashId);
      await expect(readTrashItems()).resolves.toEqual([]);
    });

    it('stays removed when it is checked at the same moment', async () => {
      const { body: { peer } } = await connect();
      const { getStoredA2APeer, refreshA2APeer } = await import('@/backend/services/a2a/peers');
      let isAsked!: () => void;
      const asked = new Promise<void>((resolve) => { isAsked = resolve; });
      let answerCard!: () => void;
      const mayAnswer = new Promise<void>((resolve) => { answerCard = resolve; });
      const fetcher = (async (...request: Parameters<typeof fetch>) => {
        isAsked();
        await mayAnswer;
        return fetch(...request);
      }) as typeof fetch;
      const check = refreshA2APeer(peer.id, { name: 'Came back' }, { fetcher });
      await asked;
      expect((await remove(peer.id)).status).toBe(200);
      answerCard();
      await expect(check).rejects.toThrow('no longer connected');
      await expect(getStoredA2APeer(peer.id)).resolves.toBeNull();
      expect((await savedModels()).map(({ id }) => id)).not.toContain(peer.localModelId);
    });

    it('keeps every change when several agents are connected at the same time', async () => {
      const ids = ['one', 'two', 'three', 'four'];
      await Promise.all(ids.map((id) => connect({ id, name: id })));
      const { listA2APeers } = await import('@/backend/services/a2a/peers');
      expect((await listA2APeers()).map(({ id }) => id).sort()).toEqual([...ids].sort());
      expect((await savedModels()).filter((model) => model.a2a).length).toBe(ids.length);
    });
  });
});
