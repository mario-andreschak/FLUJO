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

describe('A2A protocol server, peer registry, loopback relay, and Fleet A2A', () => {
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
    await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => undefined);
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

  it('keeps an idle stream alive and aborts its run when the reader leaves', async () => {
    let runSignal: AbortSignal | undefined;
    runFlowMock.mockImplementationOnce(async (input) => {
      runSignal = input.abortSignal;
      return new Promise<FlowRunResult>((_resolve, reject) => {
        input.abortSignal?.addEventListener(
          'abort',
          () => reject(input.abortSignal?.reason),
          { once: true },
        );
      });
    });
    const a2aRoute = await import('@/app/v1/a2a/route');
    const response = await a2aRoute.POST(makeLocalRequest({
      url: 'http://localhost:4200/v1/a2a',
      body: {
        jsonrpc: '2.0',
        id: 'req-idle-stream',
        method: 'message/stream',
        params: {
          metadata: { skillId: 'flow-architect' },
          message: {
            kind: 'message',
            messageId: 'message-idle-stream',
            role: 'user',
            taskId: 'task-idle-stream',
            parts: [{ kind: 'text', text: 'Wait for work.' }],
          },
        },
      },
    }) as never);
    const reader = response.body!.getReader();
    const first = await reader.read();
    expect(new TextDecoder().decode(first.value)).toContain('"state":"working"');
    await waitUntil(() => Boolean(runSignal), {
      timeoutMs: 5_000,
      waitingFor: 'the streamed A2A run to start',
    });
    const keepAlive = await reader.read();
    expect(new TextDecoder().decode(keepAlive.value)).toContain(': ping');
    await reader.cancel('reader left');
    await Promise.resolve();
    expect(runSignal?.aborted).toBe(true);
  }, 25_000);

  it('builds direct outside-app model calls without FLUJO tools', async () => {
    const { modelService } = await import('@/backend/services/model');
    const { synthesizeFlowForModel } = await import('@/backend/services/a2a/server');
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

    const built = await synthesizeFlowForModel('outside-direct-model', 'a2a-direct-conversation');
    expect(built).toHaveProperty('flow');
    if (!('flow' in built)) throw new Error(built.error);
    expect(built.flow.nodes.some((node) => node.type === 'mcp')).toBe(false);
    const process = built.flow.nodes.find((node) => node.type === 'process');
    expect(process?.data?.properties).not.toMatchObject({ enableTodoTool: true });
    expect(process?.data?.properties).not.toHaveProperty('ultracode');
  });

  it('resolves exact model and flow ids before names or the model- shorthand', async () => {
    const { flowService } = await import('@/backend/services/flow');
    const { modelService } = await import('@/backend/services/model');
    const { buildLocalAgentCard, handleA2AJsonRpc, synthesizeFlowForModel } = await import('@/backend/services/a2a/server');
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

    const built = await synthesizeFlowForModel('b', 'exact-id-model-conversation');
    expect(built).toMatchObject({ modelId: 'b', modelName: 'Exact model' });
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
      expect(runFlowMock.mock.calls.at(-1)?.[0].onApprovalRequired).toBe('fail');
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
    expect(text).toBe('This task stopped because it needs a person in FLUJO (a tool approval or a Human step), which an A2A caller cannot provide. Ask the person on this machine, then start a new task.');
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
          message: { parts: [{ text: expect.stringMatching(/without producing an answer/i) }] },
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
    const { hasLiveA2ATask } = await import('@/backend/services/a2a/taskStore');
    expect(hasLiveA2ATask('cancel-race-task', callerId)).toBe(true);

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
      result: { status: { state: 'completed' } },
    });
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

  it('requires the bearer again before moving an authenticated peer to another origin', async () => {
    const peersRoute = await import('@/app/api/a2a/peers/route');
    const peerItemRoute = await import('@/app/api/a2a/peers/[peerId]/route');
    const create = await peersRoute.POST(ownerWriteRequest(
      'http://localhost:4200/api/a2a/peers',
      {
        id: 'authenticated-peer',
        url: `http://127.0.0.1:${peerPort}/authenticated`,
        authToken: 'saved-secret',
        makeUsableAsModel: false,
      },
    ));
    expect(create.status).toBe(201);
    const { peer } = await create.json();
    const { registerA2APeer } = await import('@/backend/services/a2a/peers');
    await expect(registerA2APeer({
      id: peer.id,
      url: `http://localhost:${peerPort}/authenticated`,
      makeUsableAsModel: false,
    })).rejects.toThrow(/token.*another origin/i);

    const moved = await peerItemRoute.PATCH(ownerWriteRequest(
      `http://localhost:4200/api/a2a/peers/${peer.id}`,
      { url: `http://localhost:${peerPort}/authenticated` },
      'PATCH',
    ), { params: Promise.resolve({ peerId: peer.id }) });
    expect(moved.status).toBe(400);
    await expect(moved.json()).resolves.toMatchObject({
      error: expect.stringMatching(/token.*another origin/i),
    });
  });

  it('keeps same-named peers distinct and treats an already deleted relay model as gone', async () => {
    const peersRoute = await import('@/app/api/a2a/peers/route');
    const peerItemRoute = await import('@/app/api/a2a/peers/[peerId]/route');
    const { modelService } = await import('@/backend/services/model');

    const create = async (id: string) => peersRoute.POST(ownerWriteRequest(
      'http://localhost:4200/api/a2a/peers',
      { id, url: `http://127.0.0.1:${peerPort}` },
    ));
    const first = await create('same-name-peer-one');
    const second = await create('same-name-peer-two');
    expect([first.status, second.status]).toEqual([201, 201]);
    const peers = [await first.json(), await second.json()];
    const models = await modelService.loadModels();
    const displayNames = peers.map(({ peer }) => (
      models.find((model) => model.id === peer.localModelId)?.displayName
    ));
    expect(new Set(displayNames).size).toBe(2);

    const removedModel = await modelService.deleteModel(peers[0].peer.localModelId);
    expect(removedModel.success).toBe(true);
    const removedPeer = await peerItemRoute.DELETE(
      ownerWriteRequest(
        `http://localhost:4200/api/a2a/peers/${peers[0].peer.id}`,
        {},
        'DELETE',
      ),
      { params: Promise.resolve({ peerId: peers[0].peer.id }) },
    );
    expect(removedPeer.status).toBe(200);
  });

  it('keeps both the peer and model when the model catalog cannot be read for deletion', async () => {
    const { modelService } = await import('@/backend/services/model');
    const {
      deleteA2APeer,
      getStoredA2APeer,
      registerA2APeer,
    } = await import('@/backend/services/a2a/peers');
    const actualStorage = jest.requireActual<typeof import('@/utils/storage/backend')>(
      '@/utils/storage/backend',
    );
    const peer = await registerA2APeer({
      id: 'catalog-read-failure-peer',
      url: `http://127.0.0.1:${peerPort}`,
    });
    const modelId = peer.localModelId!;

    mockLoadItem.mockRejectedValueOnce(new Error('model catalog read failed'));
    await expect(deleteA2APeer(peer.id)).rejects.toThrow(/model catalog read failed/i);

    mockLoadItem.mockImplementation(actualStorage.loadItem);
    await expect(getStoredA2APeer(peer.id)).resolves.toMatchObject({ id: peer.id });
    expect((await modelService.loadModels()).some((model) => model.id === modelId)).toBe(true);
  });

  it('keeps a model display name the person chose when checking its A2A peer', async () => {
    const { modelService } = await import('@/backend/services/model');
    const { refreshA2APeer, registerA2APeer } = await import('@/backend/services/a2a/peers');
    const peer = await registerA2APeer({
      id: 'chosen-model-name-peer',
      url: `http://127.0.0.1:${peerPort}`,
    });
    const model = (await modelService.loadModels()).find((item) => item.id === peer.localModelId)!;
    expect((await modelService.updateModel({ ...model, displayName: 'My chosen reviewer' })).success).toBe(true);

    await refreshA2APeer(peer.id);
    expect((await modelService.loadModels()).find((item) => item.id === peer.localModelId)?.displayName)
      .toBe('My chosen reviewer');
  });

  it('serializes deletion from another module copy so a refresh cannot resurrect a deleted peer', async () => {
    const peersRoute = await import('@/app/api/a2a/peers/route');
    const {
      getStoredA2APeer,
      refreshA2APeer,
    } = await import('@/backend/services/a2a/peers');
    let deleteFromOtherCopy!: typeof import('@/backend/services/a2a/peers').deleteA2APeer;
    jest.isolateModules(() => {
      deleteFromOtherCopy = jest.requireActual<typeof import('@/backend/services/a2a/peers')>(
        '@/backend/services/a2a/peers',
      ).deleteA2APeer;
    });
    const created = await peersRoute.POST(ownerWriteRequest(
      'http://localhost:4200/api/a2a/peers',
      {
        id: 'delete-during-refresh-peer',
        url: `http://127.0.0.1:${peerPort}`,
        makeUsableAsModel: false,
      },
    ));
    expect(created.status).toBe(201);

    let discoveryStarted = false;
    let finishDiscovery!: () => void;
    const discoveryGate = new Promise<void>((resolve) => { finishDiscovery = resolve; });
    const fetcher = jest.fn(async () => {
      discoveryStarted = true;
      await discoveryGate;
      return Response.json({
        protocolVersion: '0.3.0',
        name: 'External Reviewer Agent',
        url: `http://127.0.0.1:${peerPort}/a2a`,
        version: '1.2.0',
        capabilities: {},
        defaultInputModes: ['text'],
        defaultOutputModes: ['text'],
        skills: [],
      });
    }) as typeof fetch;

    const refresh = refreshA2APeer(
      'delete-during-refresh-peer',
      { name: 'Refreshed before deletion' },
      { fetcher },
    );
    await waitUntil(() => discoveryStarted, {
      timeoutMs: 5_000,
      waitingFor: 'A2A peer discovery to begin',
    });
    const actualStorage = jest.requireActual<typeof import('@/utils/storage/backend')>(
      '@/utils/storage/backend',
    );
    let deletionReadStarted = false;
    mockLoadCollectionItem.mockImplementation(async (...args: Parameters<typeof actualStorage.loadCollectionItem>) => {
      if (args[0] === 'a2a_peers' && args[1] === 'delete-during-refresh-peer') {
        deletionReadStarted = true;
      }
      return actualStorage.loadCollectionItem(...args);
    });
    const deletion = deleteFromOtherCopy('delete-during-refresh-peer');
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(deletionReadStarted).toBe(false);
    finishDiscovery();
    await expect(refresh).resolves.toMatchObject({ name: 'Refreshed before deletion' });
    await expect(deletion).resolves.toBe(true);
    await expect(getStoredA2APeer('delete-during-refresh-peer')).resolves.toBeNull();
    await expect(refreshA2APeer(
      'delete-during-refresh-peer',
      {},
      { fetcher },
    )).rejects.toThrow(/not found/i);
  });

  it('serializes concurrent peer refreshes and leaves the saved relay key usable', async () => {
    const peersRoute = await import('@/app/api/a2a/peers/route');
    const peerItemRoute = await import('@/app/api/a2a/peers/[peerId]/route');
    const { modelService } = await import('@/backend/services/model');
    const { getStoredA2APeer } = await import('@/backend/services/a2a/peers');
    const { resolveAndDecryptApiKey } = await import('@/backend/services/model/encryption');
    const { createHash } = await import('node:crypto');

    const created = await peersRoute.POST(ownerWriteRequest(
      'http://localhost:4200/api/a2a/peers',
      { id: 'concurrent-refresh-peer', url: `http://127.0.0.1:${peerPort}` },
    ));
    const { peer } = await created.json();
    expect((await modelService.deleteModel(peer.localModelId)).success).toBe(true);

    const refresh = (name: string) => peerItemRoute.PATCH(
      ownerWriteRequest(
        `http://localhost:4200/api/a2a/peers/${peer.id}`,
        { name },
        'PATCH',
      ),
      { params: Promise.resolve({ peerId: peer.id }) },
    );
    const responses = await Promise.all([refresh('Refresh one'), refresh('Refresh two')]);
    expect(responses.map((response) => response.status)).toEqual([200, 200]);

    const model = (await modelService.loadModels()).find((item) => item.id === peer.localModelId);
    const token = await resolveAndDecryptApiKey(model!.ApiKey!);
    const record = await getStoredA2APeer(peer.id);
    expect(record?.relayTokenHash).toBe(createHash('sha256').update(token!).digest('hex'));
  });

  it('stages a replacement relay token before exposing its new model key', async () => {
    const { createHash } = await import('node:crypto');
    const { modelService } = await import('@/backend/services/model');
    const {
      getStoredA2APeer,
      refreshA2APeer,
      registerA2APeer,
    } = await import('@/backend/services/a2a/peers');
    const created = await registerA2APeer({
      id: 'crash-safe-refresh-peer',
      url: `http://127.0.0.1:${peerPort}`,
    });
    expect((await modelService.deleteModel(created.localModelId!)).success).toBe(true);

    const realAddModel = modelService.addModel.bind(modelService);
    let stagedHashes: string[] = [];
    const addSpy = jest.spyOn(modelService, 'addModel').mockImplementationOnce(async (model) => {
      const staged = await getStoredA2APeer(created.id);
      stagedHashes = [
        ...(staged?.relayTokenHash ? [staged.relayTokenHash] : []),
        ...(staged?.relayTokenHashes ?? []),
      ];
      const newTokenHash = createHash('sha256').update(String(model.ApiKey)).digest('hex');
      expect(stagedHashes).toContain(newTokenHash);
      return realAddModel(model);
    });

    try {
      await expect(refreshA2APeer(created.id)).resolves.toMatchObject({ id: created.id });
    } finally {
      addSpy.mockRestore();
    }
    expect(new Set(stagedHashes).size).toBeGreaterThanOrEqual(2);
  });

  it('removes a new relay model when the new peer record cannot be saved', async () => {
    const { modelService } = await import('@/backend/services/model');
    const {
      getStoredA2APeer,
      registerA2APeer,
    } = await import('@/backend/services/a2a/peers');
    const actualStorage = jest.requireActual<typeof import('@/utils/storage/backend')>(
      '@/utils/storage/backend',
    );
    mockSaveCollectionItem.mockImplementation(async (...args: Parameters<typeof actualStorage.saveCollectionItem>) => {
      const [collection, id, value] = args;
      if (
        collection === 'a2a_peers'
        && id === 'new-peer-save-failure'
        && value
        && typeof value === 'object'
        && 'localModelId' in value
      ) {
        throw new Error('final peer save failed');
      }
      return actualStorage.saveCollectionItem(...args);
    });

    await expect(registerA2APeer({
      id: 'new-peer-save-failure',
      url: `http://127.0.0.1:${peerPort}`,
    })).rejects.toThrow(/final peer save failed/i);
    await expect(getStoredA2APeer('new-peer-save-failure')).resolves.toBeNull();
    expect((await modelService.loadModels()).some((model) => model.id === 'a2a:new-peer-save-failure')).toBe(false);
  });

  it('does not write a partial model catalog when rollback cannot read it', async () => {
    const { StorageKey } = await import('@/shared/types/storage');
    const { modelService } = await import('@/backend/services/model');
    const {
      refreshA2APeer,
      registerA2APeer,
    } = await import('@/backend/services/a2a/peers');
    const actualStorage = jest.requireActual<typeof import('@/utils/storage/backend')>(
      '@/utils/storage/backend',
    );
    const created = await registerA2APeer({
      id: 'rollback-unreadable',
      url: `http://127.0.0.1:${peerPort}`,
      name: 'Before rollback',
    });
    await expect(modelService.addModel({
      id: 'unrelated-model',
      name: 'unrelated-model',
      displayName: 'Unrelated model',
      provider: 'openai',
      adapter: 'openai',
      ApiKey: '',
    })).resolves.toMatchObject({ success: true });

    let modelsUnreadable = false;
    mockLoadItem.mockImplementation(async (...args: Parameters<typeof actualStorage.loadItem>) => {
      if (modelsUnreadable && args[0] === StorageKey.MODELS) {
        throw new Error('models are temporarily unreadable');
      }
      return actualStorage.loadItem(...args);
    });
    mockSaveCollectionItem.mockImplementation(async (...args: Parameters<typeof actualStorage.saveCollectionItem>) => {
      const [collection, id, value] = args;
      if (
        collection === 'a2a_peers'
        && id === created.id
        && value
        && typeof value === 'object'
        && 'name' in value
        && value.name === 'Unreadable rollback'
      ) {
        modelsUnreadable = true;
        throw new Error('peer save failed');
      }
      return actualStorage.saveCollectionItem(...args);
    });
    const addSpy = jest.spyOn(modelService, 'addModel');

    try {
      await expect(refreshA2APeer(created.id, { name: 'Unreadable rollback' }))
        .rejects.toThrow(/previous peer\/model pair could not be restored.*temporarily unreadable/i);
      expect(addSpy).not.toHaveBeenCalled();
    } finally {
      modelsUnreadable = false;
      addSpy.mockRestore();
    }
    await expect(modelService.loadModels()).resolves.toEqual(expect.arrayContaining([
      expect.objectContaining({ id: created.localModelId }),
      expect.objectContaining({ id: 'unrelated-model' }),
    ]));
  });

  it('registers A2A peers with generated ids (#1350), invokes them, and bridges them as loopback OpenAI models', async () => {
    const peersRoute = await import('@/app/api/a2a/peers/route');
    const peerItemRoute = await import('@/app/api/a2a/peers/[peerId]/route');
    const invokeRoute = await import('@/app/api/a2a/peers/[peerId]/invoke/route');
    const relayCompletionsRoute = await import(
      '@/app/api/a2a/relay/[workspace]/[peerId]/v1/chat/completions/route'
    );
    const { modelService } = await import('@/backend/services/model');

    // #1350: omitting `id` generates a fresh safe record id via newRecordId.
    const missingOwnerProof = await peersRoute.POST(
      makeLocalRequest({
        url: 'http://localhost:4200/api/a2a/peers',
        body: { url: `http://127.0.0.1:${peerPort}` },
      }) as never,
    );
    expect(missingOwnerProof.status).toBe(403);

    const createRes = await peersRoute.POST(
      ownerWriteRequest(
        'http://localhost:4200/api/a2a/peers',
        { url: `http://127.0.0.1:${peerPort}`, name: 'My Reviewer' },
      ),
    );
    expect(createRes.status).toBe(201);
    const { peer } = await createRes.json();
    expect(peer.id).toMatch(/^[0-9a-f-]{36}$/);
    expect(peer.name).toBe('My Reviewer');
    expect(peer.localModelId).toBe(`a2a:${peer.id}`);

    const { resolveAndDecryptApiKey } = await import('@/backend/services/model/encryption');
    const relayToken = async () => {
      const model = (await modelService.loadModels()).find((item) => item.id === peer.localModelId);
      return resolveAndDecryptApiKey(model!.ApiKey!);
    };
    const firstRelayToken = await relayToken();
    const refreshRes = await peerItemRoute.PATCH(
      ownerWriteRequest(`http://localhost:4200/api/a2a/peers/${peer.id}`, {}, 'PATCH'),
      { params: Promise.resolve({ peerId: peer.id }) },
    );
    expect(refreshRes.status).toBe(200);
    expect(await relayToken()).toBe(firstRelayToken);

    mockSaveCollectionItem.mockRejectedValueOnce(new Error('disk full'));
    const failedRefresh = await peerItemRoute.PATCH(
      ownerWriteRequest(
        `http://localhost:4200/api/a2a/peers/${peer.id}`,
        { name: 'Must not partially save' },
        'PATCH',
      ),
      { params: Promise.resolve({ peerId: peer.id }) },
    );
    expect(failedRefresh.status).toBe(400);
    const afterFailedRefresh = await peerItemRoute.GET(
      makeLocalRequest({ url: `http://localhost:4200/api/a2a/peers/${peer.id}` }) as never,
      { params: Promise.resolve({ peerId: peer.id }) },
    );
    await expect(afterFailedRefresh.json()).resolves.toMatchObject({ peer: { name: 'My Reviewer' } });
    expect(await relayToken()).toBe(firstRelayToken);

    const realUpdateModel = modelService.updateModel.bind(modelService);
    const updateSpy = jest.spyOn(modelService, 'updateModel')
      .mockImplementationOnce((model) => realUpdateModel(model))
      .mockResolvedValueOnce({ success: false, error: 'rollback refused' });
    mockSaveCollectionItem.mockRejectedValueOnce(new Error('disk full again'));
    const failedRollback = await peerItemRoute.PATCH(
      ownerWriteRequest(
        `http://localhost:4200/api/a2a/peers/${peer.id}`,
        { name: 'Rollback must be checked' },
        'PATCH',
      ),
      { params: Promise.resolve({ peerId: peer.id }) },
    );
    updateSpy.mockRestore();
    expect(failedRollback.status).toBe(400);
    await expect(failedRollback.json()).resolves.toMatchObject({
      error: expect.stringMatching(/previous peer\/model pair could not be restored.*rollback refused/i),
    });

    const getRes = await peerItemRoute.GET(
      makeLocalRequest({ url: `http://localhost:4200/api/a2a/peers/${peer.id}` }) as never,
      { params: Promise.resolve({ peerId: peer.id }) },
    );
    expect(getRes.status).toBe(200);

    const invoke1 = await invokeRoute.POST(
      ownerWriteRequest(
        `http://localhost:4200/api/a2a/peers/${peer.id}/invoke`,
        { message: 'Check auth boundary' },
      ),
      { params: Promise.resolve({ peerId: peer.id }) },
    );
    expect(invoke1.status).toBe(200);
    const inv1Body = await invoke1.json();
    expect(inv1Body.answer).toBe('External A2A review (#1): Check auth boundary');
    expect(inv1Body.contextId).toBeTruthy();

    const invoke2 = await invokeRoute.POST(
      ownerWriteRequest(
        `http://localhost:4200/api/a2a/peers/${peer.id}/invoke`,
        { message: 'Follow up on tokens', contextId: inv1Body.contextId },
      ),
      { params: Promise.resolve({ peerId: peer.id }) },
    );
    const inv2Body = await invoke2.json();
    expect(inv2Body.answer).toBe('External A2A review (#2): Follow up on tokens');
    expect(peerReceivedContexts[0]).toBe(peerReceivedContexts[1]);

    const duplicateRes = await peersRoute.POST(
      ownerWriteRequest(
        'http://localhost:4200/api/a2a/peers',
        { url: `http://127.0.0.1:${peerPort}` },
      ),
    );
    const duplicateBody = await duplicateRes.json();
    expect(duplicateBody.peer.id).toBe(peer.id);
    expect(duplicateBody.peer.name).toBe('My Reviewer');
    expect(await relayToken()).toBe(firstRelayToken);

    // Verify loopback OpenAI model relay works with the peer's encrypted relay ApiKey
    const models = await modelService.loadModels();
    const relayModel = models.find((m) => m.id === peer.localModelId);
    expect(relayModel).toBeDefined();

    const { DEFAULT_WORKSPACE } = await import('@/utils/workspace');
    const decryptedToken = await resolveAndDecryptApiKey(relayModel!.ApiKey!);
    const relayReq = new NextRequest(
      `http://127.0.0.1:4200/api/a2a/relay/${DEFAULT_WORKSPACE}/${peer.id}/v1/chat/completions`,
      {
        method: 'POST',
        headers: {
          host: '127.0.0.1:4200',
          'content-type': 'application/json',
          authorization: `Bearer ${decryptedToken}`,
        },
        body: JSON.stringify({
          model: 'security-review',
          messages: [{ role: 'user', content: 'Hello via Talk model relay' }],
          stream: false,
        }),
      },
    );
    const relayRes = await relayCompletionsRoute.POST(relayReq, {
      params: Promise.resolve({ workspace: DEFAULT_WORKSPACE, peerId: peer.id }),
    });
    expect(relayRes.status).toBe(200);
    const relayJson = await relayRes.json();
    expect(relayJson.choices[0].message.content).toContain('Hello via Talk model relay');
    expect(relayJson.usage.prompt_tokens).toBeGreaterThan(0);
    expect(relayJson.usage.completion_tokens).toBeGreaterThan(0);

    const relayStreamReq = new NextRequest(
      `http://127.0.0.1:4200/api/a2a/relay/${DEFAULT_WORKSPACE}/${peer.id}/v1/chat/completions`,
      {
        method: 'POST',
        headers: {
          host: '127.0.0.1:4200',
          'content-type': 'application/json',
          authorization: `Bearer ${decryptedToken}`,
        },
        body: JSON.stringify({
          model: 'security-review',
          messages: [{ role: 'user', content: 'Stream through the peer' }],
          stream: true,
        }),
      },
    );
    const relayStreamRes = await relayCompletionsRoute.POST(relayStreamReq, {
      params: Promise.resolve({ workspace: DEFAULT_WORKSPACE, peerId: peer.id }),
    });
    const relayStreamText = await relayStreamRes.text();
    expect(relayStreamRes.headers.get('content-type')).toContain('text/event-stream');
    expect(relayStreamText).toContain('Stream through the peer');
    expect(relayStreamText).toContain('data: [DONE]');

    const deleteFailure = jest.spyOn(modelService, 'deleteModel').mockResolvedValueOnce({
      success: false,
      error: 'The model is still used by a flow.',
    });
    const refusedDelete = await peerItemRoute.DELETE(
      ownerWriteRequest(
        `http://localhost:4200/api/a2a/peers/${peer.id}`,
        {},
        'DELETE',
      ),
      { params: Promise.resolve({ peerId: peer.id }) },
    );
    expect(refusedDelete.status).toBe(409);
    deleteFailure.mockRestore();
    const stillThere = await peerItemRoute.GET(
      makeLocalRequest({ url: `http://localhost:4200/api/a2a/peers/${peer.id}` }) as never,
      { params: Promise.resolve({ peerId: peer.id }) },
    );
    expect(stillThere.status).toBe(200);

    const directOnlyRes = await peersRoute.POST(
      ownerWriteRequest(
        'http://localhost:4200/api/a2a/peers',
        { url: `http://127.0.0.1:${peerPort}/direct-only`, makeUsableAsModel: false },
      ),
    );
    expect(directOnlyRes.status).toBe(201);
    const directOnly = (await directOnlyRes.json()).peer;
    expect(directOnly.localModelId).toBeUndefined();
    const refreshedDirectOnlyRes = await peerItemRoute.PATCH(
      ownerWriteRequest(
        `http://localhost:4200/api/a2a/peers/${directOnly.id}`,
        { name: 'Direct-only reviewer' },
        'PATCH',
      ),
      { params: Promise.resolve({ peerId: directOnly.id }) },
    );
    const refreshedDirectOnly = (await refreshedDirectOnlyRes.json()).peer;
    expect(refreshedDirectOnly.localModelId).toBeUndefined();
    expect((await modelService.loadModels()).some((model) => model.id === `a2a:${directOnly.id}`)).toBe(false);
  });


});
