import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { NextRequest } from 'next/server';
import { conversationStateFile } from '@/backend/execution/flow/conversationFiles';
import { _setConversationLogDirForTests, flushConversationLog } from '@/backend/execution/flow/conversationLog';
import { getConversationStates } from '@/backend/execution/flow/conversationStateRegistry';
import { getFlowRunAdmissionDiagnostics } from '@/backend/execution/flow/runAdmission';
import { learnRunOwner } from '@/backend/execution/flow/runOwner';
import { flowService } from '@/backend/services/flow';
import { modelService } from '@/backend/services/model';
import type { FlujoChatMessage } from '@/shared/types/chat';
import type { ChatSetup, SetupAnswer } from '@/shared/types/chatPage';
import type { Flow } from '@/shared/types/flow';
import type { Model } from '@/shared/types/model';
import { CHAT_NAME_INSTRUCTION } from '@/utils/shared/conversationTitle';
import { ensureWorkspaceDirs, getWorkspaceDataDir } from '@/utils/workspace';
import { provisionOperatorSecret } from '../fixtures/operatorSecret';
import { stopBackgroundWorkers } from './backgroundWorkers';
import { waitUntil } from './waitFor';

const ENV = ['FLUJO_DATA_DIR', 'FLUJO_ENCRYPTION_SECRET_FILE'] as const;

export interface AskedAi {
  model: string;
  /** Everything it was told, as one text. */
  said: string;
  tools: string[];
}

type UsedTool = string | { name: string; args: object };
type RequestBody = { model: string; stream?: boolean; messages: Array<{ role: string; content: unknown }>; tools?: Array<{ function?: { name: string } }> };

/** Chats through the real routes, storage and locks, answered by a server of the test's own. */
export class ChatsWithAis {
  readonly asked: AskedAi[] = [];
  /** The tools the AIs use next, one after the other, before they answer in words. A list is used in one answer. `null`: words in between. */
  toolsToUse: Array<UsedTool | UsedTool[] | null> = [];
  /** These AIs answer that they have too much to do. */
  readonly busy = new Set<string>();
  /** What an AI says instead of its usual answer. */
  says: (asked: AskedAi) => string | undefined = () => undefined;
  private held: Array<() => void> | undefined;
  private env: Array<string | undefined> = [];
  private logs = '';

  private constructor(private readonly root: string, private readonly server: Server) {}

  static async start(): Promise<ChatsWithAis> {
    const root = await fs.mkdtemp(path.join(await fs.realpath(os.tmpdir()), 'flujo-chats-with-ais-'));
    const server = createServer((request, response) => {
      void (async () => {
        const parts: Buffer[] = [];
        for await (const part of request) parts.push(Buffer.from(part as Buffer));
        const body = JSON.parse(Buffer.concat(parts).toString('utf8')) as RequestBody;
        if (chats.busy.has(body.model)) {
          response.writeHead(503, { 'content-type': 'application/json' }).end('{"error":{"message":"Too much to do"}}');
          return;
        }
        const said = await chats.answer(body);
        const answer = { id: `answer-${randomUUID()}`, created: 1, model: body.model };
        const finish = 'tool_calls' in said ? 'tool_calls' : 'stop';
        const usage = { prompt_tokens: 5, completion_tokens: 5, total_tokens: 10 };
        response.writeHead(200, { 'content-type': body.stream ? 'text/event-stream' : 'application/json' });
        if (!body.stream) {
          response.end(JSON.stringify({ ...answer, object: 'chat.completion', choices: [{ index: 0, message: said, finish_reason: finish }], usage }));
          return;
        }
        for (const [delta, finish_reason] of [[said, null], [{}, finish]]) {
          response.write(`data: ${JSON.stringify({ ...answer, object: 'chat.completion.chunk', choices: [{ index: 0, delta, finish_reason }], usage })}\n\n`);
        }
        response.end('data: [DONE]\n\n');
      })();
    });
    const chats = new ChatsWithAis(root, server);
    chats.env = ENV.map(name => process.env[name]);
    process.env.FLUJO_DATA_DIR = path.join(root, 'data');
    await provisionOperatorSecret(root);
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    await ensureWorkspaceDirs();
    await learnRunOwner();
    chats.logs = _setConversationLogDirForTests(path.join(getWorkspaceDataDir(), 'db', 'conversation-logs'));
    return chats;
  }

  async stop(): Promise<void> {
    this.letAnswer();
    await this.settle();
    await stopBackgroundWorkers();
    _setConversationLogDirForTests(this.logs);
    this.server.closeAllConnections();
    await new Promise<void>(resolve => this.server.close(() => resolve()));
    ENV.forEach((name, index) => {
      if (this.env[index] === undefined) delete process.env[name];
      else process.env[name] = this.env[index];
    });
    await fs.rm(this.root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }

  async connectAi(id: string, fields: Partial<Model> & Record<string, unknown> = {}): Promise<void> {
    const { port } = this.server.address() as AddressInfo;
    const saved = await modelService.addModel({
      id, name: id, displayName: `AI ${id}`, provider: 'openai', adapter: 'openai', ApiKey: 'key', baseUrl: `http://127.0.0.1:${port}/v1`,
      supportsReasoningEffort: true, ...fields,
    } as Parameters<typeof modelService.addModel>[0]);
    if (!saved.success) throw new Error(saved.error);
  }

  async saveAgent(id: string, ai: string, says: string): Promise<Flow> {
    const node = (type: string, properties: Record<string, unknown>) =>
      ({ id: `${id}-${type}`, type, position: { x: 0, y: 0 }, data: { type, label: type, properties } });
    const edge = (from: string, to: string) => ({
      id: `${id}-${from}-${to}`, source: `${id}-${from}`, target: `${id}-${to}`, type: 'custom', data: { edgeType: 'standard' },
    });
    const flow = {
      id, name: `Agent_${id}`, nodes: [node('start', { promptTemplate: says }), node('process', { boundModel: ai }), node('finish', {})],
      edges: [edge('start', 'process'), edge('process', 'finish')],
    } as unknown as Flow;
    const saved = await flowService.saveFlow(flow);
    if (!saved.success) throw new Error(saved.error);
    return flow;
  }

  private async answer({ model, messages, tools = [] }: RequestBody): Promise<object> {
    const role = 'assistant';
    if (messages[0]?.content === CHAT_NAME_INSTRUCTION) return { role, content: 'A chat with AIs' };
    const asked = {
      model,
      said: messages.map(({ content }) => typeof content === 'string' ? content : JSON.stringify(content)).join('\n'),
      tools: tools.flatMap(tool => tool.function ? [tool.function.name] : []),
    };
    this.asked.push(asked);
    if (this.held) await new Promise<void>(resolve => this.held?.push(resolve));
    const next = this.toolsToUse.shift();
    if (!next) return { role, content: this.says(asked) ?? `Answer of ${model}` };
    const calls = [next].flat().map((used, index) => {
      const wanted = typeof used === 'string' ? { name: used, args: {} } : used;
      const name = tools.find(tool => tool.function?.name.includes(wanted.name))?.function?.name;
      return { index, id: randomUUID(), type: 'function', function: { name, arguments: JSON.stringify(wanted.args) } };
    });
    return { role, content: null, tool_calls: calls };
  }

  /** From now on every AI waits with its answer. */
  holdAnswers(): void { this.held ??= []; }

  letAnswer(): void {
    const waiting = this.held ?? [];
    this.held = undefined;
    for (const answer of waiting) answer();
  }

  async settle(): Promise<void> {
    await waitUntil(() => getFlowRunAdmissionDiagnostics().activeRuns === 0, { timeoutMs: 30_000, waitingFor: 'the answers to be saved' });
  }

  /** What a new FLUJO knows of a chat: nothing but what was saved. */
  async restart(chat: string): Promise<void> {
    await this.settle();
    await flushConversationLog(chat).catch(() => undefined);
    getConversationStates().clear();
  }

  private request(path: string, method: string, body?: unknown): NextRequest {
    const text = body === undefined ? undefined : JSON.stringify(body);
    return new NextRequest(`http://localhost${path}`, {
      method,
      headers: { host: 'localhost', ...(text ? { 'content-type': 'application/json', 'content-length': String(Buffer.byteLength(text)) } : {}) },
      ...(text ? { body: text } : {}),
    });
  }

  async newChat(id: string, fields: Record<string, unknown> = {}): Promise<void> {
    const { POST } = await import('@/app/v1/chat/conversations/route');
    const response = await POST(this.request('/v1/chat/conversations', 'POST', { id, title: id, flowId: 'first', createdAt: 1, updatedAt: 1, ...fields }));
    if (!response.ok) throw new Error(await response.text());
  }

  async changeSetup(chat: string, change: { [Part in keyof ChatSetup]?: unknown }): Promise<Response> {
    const { PATCH } = await import('@/app/v1/chat/conversations/[conversationId]/setup/route');
    return PATCH(this.request(`/v1/chat/conversations/${chat}/setup`, 'PATCH', change), { params: Promise.resolve({ conversationId: chat }) });
  }

  async setup(chat: string, change: { [Part in keyof ChatSetup]?: unknown }): Promise<ChatSetup> {
    const response = await this.changeSetup(chat, change);
    if (!response.ok) throw new Error(await response.text());
    return (await response.json() as SetupAnswer).setup;
  }

  async patch(chat: string, body: Record<string, unknown>): Promise<Response> {
    const { PATCH } = await import('@/app/v1/chat/conversations/[conversationId]/route');
    return PATCH(this.request(`/v1/chat/conversations/${chat}`, 'PATCH', body), { params: Promise.resolve({ conversationId: chat }) });
  }

  /** The person says yes to what the chat asks. */
  async allow(chat: string): Promise<Response> {
    const { POST } = await import('@/app/v1/chat/conversations/[conversationId]/respond/route');
    const [{ id: toolCallId }] = getConversationStates().get(chat)!.pendingToolCalls!;
    return POST(this.request(`/v1/chat/conversations/${chat}/respond`, 'POST', { action: 'approve', toolCallId }),
      { params: Promise.resolve({ conversationId: chat }) });
  }

  async disableMessage(chat: string, messageId: string): Promise<Response> {
    const { PATCH } = await import('@/app/v1/chat/conversations/[conversationId]/disabled-messages/route');
    return PATCH(this.request(`/v1/chat/conversations/${chat}/disabled-messages`, 'PATCH', { messageIds: [messageId], disabled: true }),
      { params: Promise.resolve({ conversationId: chat }) });
  }

  async remove(chat: string): Promise<Response> {
    const { DELETE } = await import('@/app/v1/chat/conversations/[conversationId]/route');
    return DELETE(this.request(`/v1/chat/conversations/${chat}`, 'DELETE'), { params: Promise.resolve({ conversationId: chat }) });
  }

  /** A copy of the chat with everything in it. */
  async copy(chat: string): Promise<Response> {
    const { POST } = await import('@/app/v1/chat/conversations/[conversationId]/fork/route');
    const messageId = (await this.read(chat)).messages.at(-1)!.id;
    return POST(this.request(`/v1/chat/conversations/${chat}/fork`, 'POST', { messageId }), { params: Promise.resolve({ conversationId: chat }) });
  }

  /** While this runs, nothing about the chat itself can be saved. */
  async withoutSaving<T>(chat: string, work: () => Promise<T>): Promise<T> {
    const file = conversationStateFile(chat);
    await fs.rename(file, `${file}.kept`);
    await fs.mkdir(path.join(file, 'in-the-way'), { recursive: true });
    try {
      return await work();
    } finally {
      await fs.rm(file, { recursive: true, maxRetries: 10, retryDelay: 100 });
      await fs.rename(`${file}.kept`, file);
    }
  }

  async read(chat: string): Promise<{ setup: ChatSetup; title: string; messages: FlujoChatMessage[]; flowId: string | null; status?: string }> {
    const { GET } = await import('@/app/v1/chat/conversations/[conversationId]/route');
    const response = await GET(this.request(`/v1/chat/conversations/${chat}`, 'GET'), { params: Promise.resolve({ conversationId: chat }) });
    if (!response.ok) throw new Error(await response.text());
    return response.json();
  }

  /** A message the way the chat page sends it: with the talk so far. */
  async send(chat: string, text: string, metadata: Record<string, string> = {}): Promise<Response> {
    const { POST } = await import('@/app/v1/chat/completions/route');
    return POST(this.request('/v1/chat/completions', 'POST', {
      model: 'flow-chat', stream: false,
      metadata: { flujo: 'true', conversationId: chat, appendMessages: 'true', ...metadata },
      messages: [{ id: randomUUID(), role: 'user', content: text }],
    }));
  }

  async ask(chat: string, text: string, metadata?: Record<string, string>): Promise<void> {
    const response = await this.send(chat, text, metadata);
    if (!response.ok) throw new Error(await response.text());
    await this.settle();
  }
}
