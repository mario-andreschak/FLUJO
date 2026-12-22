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
import { makeLocalRequest } from '../utils/localRequest';

const runFlowMock = jest.fn<Promise<FlowRunResult>, [FlowRunInput]>();
const loadConversationStateMock = jest.fn<Promise<SharedState | undefined>, [string]>();
const fleetFetchMock = jest.fn<Promise<Response>, [string, string, Record<string, unknown>?]>();
const askMachineMock = jest.fn();

jest.mock('@/backend/execution/flow/runFlow', () => ({
  runFlow: (input: FlowRunInput) => runFlowMock(input),
}));

jest.mock('@/backend/execution/flow/loadConversationState', () => ({
  loadConversationState: (conversationId: string) => loadConversationStateMock(conversationId),
}));

jest.mock('@/backend/services/fleet/client', () => ({
  fleetFetch: (machineId: string, pathArg: string, init?: Record<string, unknown>) =>
    fleetFetchMock(machineId, pathArg, init),
}));

jest.mock('@/backend/services/fleet/remoteWork', () => ({
  askMachine: (...args: unknown[]) => askMachineMock(...args),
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
    states.clear();
    peerReceivedContexts.length = 0;
    runFlowMock.mockReset();
    loadConversationStateMock.mockReset();
    fleetFetchMock.mockReset();
    askMachineMock.mockReset();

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
      const incoming: FlujoChatMessage[] = (input.messages ?? []).map((m) => ({
        id: m.id ?? `msg-${randomUUID()}`,
        role: m.role === 'assistant' ? 'assistant' : m.role === 'system' ? 'system' : 'user',
        content: typeof m.content === 'string' ? m.content : '',
        timestamp: m.timestamp ?? Date.now(),
      }));
      const userCount = incoming.filter((m) => m.role === 'user').length;
      const latestUser = [...incoming].reverse().find((m) => m.role === 'user');
      const reply = `Architect turn ${userCount}: ${String(latestUser?.content ?? '')}`;
      const now = Date.now();
      const assistantMsg: FlujoChatMessage = {
        id: `asst-${randomUUID()}`,
        role: 'assistant',
        content: reply,
        timestamp: now,
      };
      const allMessages: FlujoChatMessage[] = [...incoming, assistantMsg];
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
    expect(card.skills).toEqual(
      expect.arrayContaining([expect.objectContaining({ id: 'flow-architect', name: 'System Architect' })]),
    );

    const singleRes = await v1Card.GET(
      makeLocalRequest({ url: 'http://localhost:4200/v1/a2a/card?agent=flow-architect' }) as never,
    );
    const singleCard = await singleRes.json();
    expect(singleCard.name).toBe('System Architect');
    expect(singleCard.url).toContain('agent=flow-architect');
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
    expect(streamText).toContain('"kind":"artifact-update"');
    expect(streamText).toContain('"final":true');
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
    const createRes = await peersRoute.POST(
      makeLocalRequest({
        url: 'http://localhost:4200/api/a2a/peers',
        body: { url: `http://127.0.0.1:${peerPort}` },
      }) as never,
    );
    expect(createRes.status).toBe(201);
    const { peer } = await createRes.json();
    expect(peer.id).toMatch(/^[0-9a-f-]{36}$/);
    expect(peer.name).toBe('External Reviewer Agent');
    expect(peer.localModelId).toBe(`a2a:${peer.id}`);

    const getRes = await peerItemRoute.GET(
      makeLocalRequest({ url: `http://localhost:4200/api/a2a/peers/${peer.id}` }) as never,
      { params: Promise.resolve({ peerId: peer.id }) },
    );
    expect(getRes.status).toBe(200);

    const invoke1 = await invokeRoute.POST(
      makeLocalRequest({
        url: `http://localhost:4200/api/a2a/peers/${peer.id}/invoke`,
        body: { message: 'Check auth boundary' },
      }) as never,
      { params: Promise.resolve({ peerId: peer.id }) },
    );
    expect(invoke1.status).toBe(200);
    const inv1Body = await invoke1.json();
    expect(inv1Body.answer).toBe('External A2A review (#1): Check auth boundary');
    expect(inv1Body.contextId).toBeTruthy();

    const invoke2 = await invokeRoute.POST(
      makeLocalRequest({
        url: `http://localhost:4200/api/a2a/peers/${peer.id}/invoke`,
        body: { message: 'Follow up on tokens', contextId: inv1Body.contextId },
      }) as never,
      { params: Promise.resolve({ peerId: peer.id }) },
    );
    const inv2Body = await invoke2.json();
    expect(inv2Body.answer).toBe('External A2A review (#2): Follow up on tokens');
    expect(peerReceivedContexts[0]).toBe(peerReceivedContexts[1]);

    // Verify loopback OpenAI model relay works with the peer's encrypted relay ApiKey
    const models = await modelService.loadModels();
    const relayModel = models.find((m) => m.id === peer.localModelId);
    expect(relayModel).toBeDefined();

    const { DEFAULT_WORKSPACE } = await import('@/utils/workspace');
    const { resolveAndDecryptApiKey } = await import('@/backend/services/model/encryption');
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
  });

  it('invokes Fleet remote machines over A2A JSON-RPC and falls back to /v1/chat/completions on older peers', async () => {
    const { invokeFleetA2A } = await import('@/backend/services/a2a');

    fleetFetchMock.mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          jsonrpc: '2.0',
          id: '1',
          result: {
            kind: 'task',
            id: 'fleet-task-1',
            contextId: 'fleet-ctx-99',
            status: { state: 'completed', timestamp: new Date().toISOString() },
            artifacts: [{ artifactId: 'a1', parts: [{ kind: 'text', text: 'Fleet A2A answer from Studio PC' }] }],
          },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      ),
    );

    const res1 = await invokeFleetA2A('m_studiopc123456789012345678', {
      message: 'Review GPU memory layout',
      target: 'flow-architect',
      targetKind: 'agent',
    });
    expect(fleetFetchMock).toHaveBeenCalledWith(
      'm_studiopc123456789012345678',
      '/v1/a2a',
      expect.objectContaining({ method: 'POST' }),
    );
    expect(res1.answer).toBe('Fleet A2A answer from Studio PC');
    expect(res1.contextId).toBe('fleet-ctx-99');

    fleetFetchMock.mockResolvedValueOnce(new Response('Not Found', { status: 404 }));
    askMachineMock.mockResolvedValueOnce({
      machineId: 'm_legacy12345678901234567890',
      asked: 'flow-FLUJO',
      answer: 'Legacy 3.51.0 completion fallback',
      conversationId: 'conv_legacy_1',
    });

    const res2 = await invokeFleetA2A('m_legacy12345678901234567890', {
      message: 'Fallback check',
      target: 'flow-FLUJO',
      targetKind: 'agent',
    });
    expect(res2.answer).toBe('Legacy 3.51.0 completion fallback');
    expect(res2.contextId).toBe('conv_legacy_1');
  });
});
