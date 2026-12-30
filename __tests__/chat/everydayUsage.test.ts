/**
 * What a person does on an ordinary day with what was used and what is left:
 * comparing numbers in the chat, in its details and on Usage and All numbers,
 * across multi-step agents, helpers, workflows, meetings, teams and automations,
 * monthly spending limits, subscription plan allowances, time zones, midnight
 * and month boundaries, retries, cut-off answers, damaged logs, edits, branches,
 * deletions and FLUJO restarts — with only the AI endpoints played.
 */
import { randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { createBoxCommands, type CommandNote } from '@/frontend/chat/box/useCommands';
import { createChatStore } from '@/frontend/chat/store';
import { filesOf, textOf } from '@/frontend/chat/talk/messageContent';
import { chatService } from '@/frontend/services/chat';
import { deletionsService } from '@/frontend/services/deletions';
import { flowService } from '@/frontend/services/flow';
import { modelService } from '@/frontend/services/model';
import { ownTimeZone, statisticsService, todayIn } from '@/frontend/services/statistics';
import { trashService } from '@/frontend/services/trash';
import type { ChatSetup, FileReference } from '@/shared/types/chatPage';
import type { Deletion, ThingToDelete } from '@/shared/types/deletion';
import type { MCPServerConfig } from '@/shared/types/mcp';
import type { Model } from '@/shared/types/model';
import { summarizeTokenMeter } from '@/shared/utils/tokenUsage';
import { CHAT_NAME_INSTRUCTION } from '@/utils/shared/conversationTitle';
import { removeWithRetry } from '@/utils/transientFileRetry';
import { StandInDevice } from '../frontend/chat/standInServer';
import { RealChatServer } from '../helpers/realChatServer';
import { waitUntil } from '../helpers/waitFor';

jest.setTimeout(180_000);

interface UsageSpec {
  promptTokens: number;
  completionTokens: number;
  totalTokens?: number;
  cachedTokens?: number;
  cacheWriteTokens?: number;
  costUsd?: number;
}

interface ScriptedReply {
  match: string;
  once?: boolean;
  status?: number;
  errorMessage?: string;
  errorCode?: string;
  text?: string | null;
  finishReason?: 'stop' | 'length' | 'tool_calls';
  toolCalls?: Array<{ name: string; args: Record<string, unknown> }>;
  usage?: UsageSpec | null;
  cutStream?: boolean;
}

interface RecordedCall {
  endpoint: string;
  model: string;
  isNaming: boolean;
  promptText: string;
  status: number;
  usage: UsageSpec | null;
}

class MeteredAiServer {
  readonly calls: RecordedCall[] = [];
  private rules: ScriptedReply[] = [];
  defaultUsage: UsageSpec = { promptTokens: 80, completionTokens: 20, totalTokens: 100 };
  namingUsage: UsageSpec | null = { promptTokens: 15, completionTokens: 5, totalTokens: 20, costUsd: 0.01 };
  private server!: Server;
  origin = '';

  async start(): Promise<void> {
    this.server = createServer((req, res) => {
      void this.handle(req, res);
    });
    await new Promise<void>(resolve => this.server.listen(0, '127.0.0.1', resolve));
    this.origin = `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`;
  }

  urlFor(endpoint = 'default'): string {
    return `${this.origin}/${endpoint}/v1`;
  }

  reset(): void {
    this.rules = [];
    this.defaultUsage = { promptTokens: 80, completionTokens: 20, totalTokens: 100 };
    this.namingUsage = { promptTokens: 15, completionTokens: 5, totalTokens: 20, costUsd: 0.01 };
  }

  when(rule: ScriptedReply): void {
    this.rules.push(rule);
  }

  async close(): Promise<void> {
    this.server.closeAllConnections();
    await new Promise<void>(resolve => this.server.close(() => resolve()));
  }

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const chunks: Buffer[] = [];
    for await (const part of req) chunks.push(Buffer.from(part as Buffer));
    const raw = Buffer.concat(chunks).toString('utf8');
    const url = req.url ?? '/';
    const endpoint = url.split('/').filter(Boolean)[0] ?? 'default';

    if (req.method === 'GET' && url.endsWith('/models')) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ object: 'list', data: [{ id: 'metered-model', object: 'model' }] }));
      return;
    }

    const isResponses = url.includes('/responses');
    const body = raw
      ? (JSON.parse(raw) as {
          model?: string;
          stream?: boolean;
          messages?: unknown[];
          input?: unknown;
          instructions?: unknown;
        })
      : {};
    const promptText = JSON.stringify([body.instructions ?? null, body.messages ?? body.input ?? []]);
    const isNaming = promptText.includes(CHAT_NAME_INSTRUCTION);
    const silentEndpoint = endpoint === 'silent';

    if (isNaming) {
      const usage = silentEndpoint ? null : (endpoint === 'unpriced' || endpoint === 'ollama'
        ? (this.namingUsage ? { ...this.namingUsage, costUsd: undefined } : null)
        : this.namingUsage);
      this.calls.push({ endpoint, model: body.model ?? 'metered', isNaming: true, promptText, status: 200, usage });
      this.respond(res, body.stream === true, isResponses, {
        text: 'Named by Metered AI',
        finishReason: 'stop',
        usage,
      });
      return;
    }

    const ruleIndex = this.rules.findIndex(r => promptText.includes(r.match) || (body.model ?? '').includes(r.match));
    const rule = ruleIndex >= 0 ? this.rules[ruleIndex] : undefined;
    if (rule?.once && ruleIndex >= 0) this.rules.splice(ruleIndex, 1);

    const status = rule?.status ?? 200;
    const chosenUsage = silentEndpoint || rule?.usage === null
      ? null
      : (rule?.usage ?? this.defaultUsage);
    const effectiveUsage = chosenUsage && (endpoint === 'unpriced' || endpoint === 'ollama')
      ? { ...chosenUsage, costUsd: undefined }
      : chosenUsage;

    this.calls.push({
      endpoint,
      model: body.model ?? 'metered',
      isNaming: false,
      promptText,
      status,
      usage: status === 200 && !rule?.cutStream ? effectiveUsage : (rule?.usage ?? null),
    });

    if (status !== 200) {
      res.writeHead(status, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        error: {
          message: rule?.errorMessage ?? `HTTP ${status} provider error`,
          type: status === 429 ? 'rate_limit_error' : 'server_error',
          code: rule?.errorCode ?? (status === 429 ? 'rate_limit_exceeded' : 'server_error'),
        },
      }));
      return;
    }

    if (rule?.cutStream) {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.write(`data: ${JSON.stringify(isResponses
        ? { type: 'response.created', sequence_number: 0, response: { id: `resp_${this.calls.length}`, object: 'response', status: 'in_progress', output: [] } }
        : {
            id: `cmpl_${this.calls.length}`,
            object: 'chat.completion.chunk',
            created: 1,
            model: body.model ?? 'metered',
            choices: [{ index: 0, delta: { role: 'assistant', content: rule.text ?? 'Half of an answer...' }, finish_reason: null }],
          })}\n\n`);
      res.destroy();
      return;
    }

    this.respond(res, body.stream === true, isResponses, {
      text: rule?.toolCalls ? (rule.text ?? null) : (rule?.text ?? 'Metered answer.'),
      finishReason: rule?.finishReason ?? (rule?.toolCalls ? 'tool_calls' : 'stop'),
      toolCalls: rule?.toolCalls,
      usage: effectiveUsage,
    });
  }

  private respond(
    res: ServerResponse,
    streamed: boolean,
    isResponses: boolean,
    reply: {
      text: string | null;
      finishReason: 'stop' | 'length' | 'tool_calls';
      toolCalls?: Array<{ name: string; args: Record<string, unknown> }>;
      usage: UsageSpec | null;
    },
  ): void {
    const turn = this.calls.length;
    if (isResponses) {
      const outputItems: Array<Record<string, unknown>> = [];
      if (reply.toolCalls?.length) {
        for (const [index, tc] of reply.toolCalls.entries()) {
          outputItems.push({
            id: `fc_${turn}_${index}`,
            type: 'function_call',
            call_id: `call_${turn}_${index}`,
            name: tc.name,
            arguments: JSON.stringify(tc.args),
            status: 'completed',
          });
        }
      } else {
        outputItems.push({
          id: `msg_${turn}`,
          type: 'message',
          role: 'assistant',
          status: reply.finishReason === 'length' ? 'incomplete' : 'completed',
          content: [{ type: 'output_text', text: reply.text ?? '', annotations: [] }],
        });
      }
      const respUsage = reply.usage ? {
        input_tokens: reply.usage.promptTokens,
        output_tokens: reply.usage.completionTokens,
        total_tokens: reply.usage.totalTokens ?? (reply.usage.promptTokens + reply.usage.completionTokens),
        ...(reply.usage.cachedTokens !== undefined || reply.usage.cacheWriteTokens !== undefined
          ? {
              input_tokens_details: {
                ...(reply.usage.cachedTokens !== undefined ? { cached_tokens: reply.usage.cachedTokens } : {}),
                ...(reply.usage.cacheWriteTokens !== undefined ? { cache_write_tokens: reply.usage.cacheWriteTokens } : {}),
              },
            }
          : {}),
        ...(reply.usage.costUsd !== undefined ? { cost: reply.usage.costUsd } : {}),
      } : undefined;
      const responseObj = {
        id: `resp_${turn}`,
        object: 'response',
        created_at: 1,
        status: reply.finishReason === 'length' ? 'incomplete' : 'completed',
        ...(reply.finishReason === 'length' ? { incomplete_details: { reason: 'max_output_tokens' } } : {}),
        model: 'metered',
        output: outputItems,
        ...(respUsage ? { usage: respUsage } : {}),
      };
      if (!streamed) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(responseObj));
        return;
      }
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.write(`data: ${JSON.stringify({ type: 'response.created', sequence_number: 0, response: { ...responseObj, status: 'in_progress', output: [] } })}\n\n`);
      outputItems.forEach((item, idx) => {
        res.write(`data: ${JSON.stringify({ type: 'response.output_item.added', sequence_number: idx * 3 + 1, output_index: idx, item })}\n\n`);
        if (item.type === 'message') {
          const txt = ((item.content as Array<{ text: string }>)[0]?.text) ?? '';
          if (txt) {
            res.write(`data: ${JSON.stringify({ type: 'response.output_text.delta', sequence_number: idx * 3 + 2, item_id: item.id, output_index: idx, content_index: 0, delta: txt })}\n\n`);
          }
        }
        res.write(`data: ${JSON.stringify({ type: 'response.output_item.done', sequence_number: idx * 3 + 3, output_index: idx, item })}\n\n`);
      });
      const endType = reply.finishReason === 'length' ? 'response.incomplete' : 'response.completed';
      res.end(`data: ${JSON.stringify({ type: endType, sequence_number: 99, response: responseObj })}\n\n`);
      return;
    }
    const wireCalls = reply.toolCalls?.map((tc, index) => ({
      id: `call_${turn}_${index}`,
      index,
      type: 'function',
      function: { name: tc.name, arguments: JSON.stringify(tc.args) },
    }));
    const wireUsage = reply.usage ? {
      prompt_tokens: reply.usage.promptTokens,
      completion_tokens: reply.usage.completionTokens,
      total_tokens: reply.usage.totalTokens ?? (reply.usage.promptTokens + reply.usage.completionTokens),
      ...(reply.usage.cachedTokens !== undefined || reply.usage.cacheWriteTokens !== undefined
        ? {
            prompt_tokens_details: {
              ...(reply.usage.cachedTokens !== undefined ? { cached_tokens: reply.usage.cachedTokens } : {}),
              ...(reply.usage.cacheWriteTokens !== undefined ? { cache_write_tokens: reply.usage.cacheWriteTokens } : {}),
            },
          }
        : {}),
      ...(reply.usage.costUsd !== undefined ? { cost: reply.usage.costUsd } : {}),
    } : undefined;

    const message = {
      role: 'assistant',
      content: reply.text,
      ...(wireCalls ? { tool_calls: wireCalls } : {}),
    };

    if (!streamed) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        id: `cmpl_${turn}`,
        object: 'chat.completion',
        created: 1,
        model: 'metered',
        choices: [{ index: 0, finish_reason: reply.finishReason, message }],
        ...(wireUsage ? { usage: wireUsage } : {}),
      }));
      return;
    }

    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    res.write(`data: ${JSON.stringify({
      id: `cmpl_${turn}`,
      object: 'chat.completion.chunk',
      created: 1,
      model: 'metered',
      choices: [{ index: 0, delta: message, finish_reason: null }],
    })}\n\n`);
    res.write(`data: ${JSON.stringify({
      id: `cmpl_${turn}`,
      object: 'chat.completion.chunk',
      created: 1,
      model: 'metered',
      choices: [{ index: 0, delta: {}, finish_reason: reply.finishReason }],
      ...(wireUsage ? { usage: wireUsage } : {}),
    })}\n\n`);
    res.end('data: [DONE]\n\n');
  }
}

const USAGE_APP_SOURCE = `
import { createInterface } from 'node:readline';
const send = msg => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...msg }) + '\\n');
createInterface({ input: process.stdin }).on('line', line => {
  const { id, method, params } = JSON.parse(line);
  if (method === 'initialize') {
    send({ id, result: { protocolVersion: params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 'usageapp', version: '1.0.0' } } });
  } else if (method === 'tools/list') {
    send({ id, result: { tools: [
      { name: 'lookup_fact', description: 'Return a JSON fact', inputSchema: { type: 'object', properties: { topic: { type: 'string' } } } },
      { name: 'broken_tool', description: 'Fail on demand', inputSchema: { type: 'object', properties: { reason: { type: 'string' } } } },
    ] } });
  } else if (method === 'tools/call' && params.name === 'lookup_fact') {
    send({ id, result: { content: [{ type: 'text', text: JSON.stringify({ fact: 'FACT_' + (params.arguments?.topic ?? 'ok') }) }] } });
  } else if (method === 'tools/call' && params.name === 'broken_tool') {
    send({ id, result: { content: [{ type: 'text', text: 'BROKEN_' + (params.arguments?.reason ?? 'err') }], isError: true } });
  } else if (method === 'ping') {
    send({ id, result: {} });
  } else if (id !== undefined) {
    send({ id, error: { code: -32601, message: 'Method not found' } });
  }
}).on('close', () => process.exit(0));
`;

function createMemoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() { return map.size; },
    clear() { map.clear(); },
    getItem(key: string) { return map.get(key) ?? null; },
    key(index: number) { return [...map.keys()][index] ?? null; },
    removeItem(key: string) { map.delete(key); },
    setItem(key: string, value: string) { map.set(key, String(value)); },
  };
}

function installBrowserGlobals(origin = 'http://localhost'): void {
  const localStorage = createMemoryStorage();
  const win = Object.assign(new EventTarget(), {
    location: new URL(origin),
    localStorage,
    sessionStorage: localStorage,
    matchMedia: () => ({ matches: false, addEventListener: () => undefined, removeEventListener: () => undefined }),
  });
  Object.assign(globalThis, {
    window: win,
    localStorage,
    sessionStorage: localStorage,
    document: Object.assign(new EventTarget(), {
      visibilityState: 'visible',
      documentElement: { lang: 'en', dataset: {} },
    }),
    requestAnimationFrame: setTimeout,
    cancelAnimationFrame: clearTimeout,
  });
}

let flujo: RealChatServer;
let meteredAi: MeteredAiServer;
let seq = 0;
const nextId = (prefix: string) => `${prefix}-${(seq += 1)}`;
const tempDirs: string[] = [];

async function registerUsageApp(): Promise<void> {
  const folder = flujo.inDb('..', 'mcp-servers', 'usageapp');
  await fs.mkdir(folder, { recursive: true });
  const program = path.join(folder, 'server.mjs');
  await fs.writeFile(program, USAGE_APP_SOURCE, 'utf8');
  await flujo.withApps(apps =>
    apps.updateServerConfig(
      'usageapp',
      {
        name: 'usageapp',
        transport: 'stdio',
        command: process.execPath,
        args: [program],
        rootPath: folder,
        disabled: false,
      } as unknown as MCPServerConfig,
      { add: true },
    ),
  );
}

async function addModel(spec: Partial<Model> & { id: string; name: string }): Promise<Model> {
  const model: Model = {
    provider: 'openrouter',
    adapter: 'openai',
    ApiKey: 'sk-metered-key',
    baseUrl: meteredAi.urlFor('priced'),
    supportsTools: true,
    ...spec,
  };
  const added = await modelService.addModel(model);
  expect(added.success).toBe(true);
  return added.model ?? model;
}

function aiSetup(model: Pick<Model, 'id' | 'name' | 'displayName'>, apps: ChatSetup['apps'] = []): ChatSetup {
  return {
    answerer: { kind: 'ai', id: model.id, name: model.displayName || model.name },
    apps,
    level: 'never',
  };
}

async function uploadFile(name: string, content: string, type = 'text/plain'): Promise<FileReference> {
  const id = randomUUID();
  const response = await fetch(`/api/chat/attachments/${id}?${new URLSearchParams({ name, type })}`, {
    method: 'PUT',
    body: content,
  });
  expect(response.status).toBe(200);
  return (await response.json()) as FileReference;
}

async function deleteThroughPage(things: readonly ThingToDelete[]): Promise<Deletion> {
  let last: Deletion | undefined;
  for await (const now of deletionsService.delete(randomUUID(), things)) {
    if (now) last = now;
  }
  return last!;
}

async function flushStatistics(): Promise<void> {
  await flujo.part<typeof import('@/backend/services/statistics')>('backend/services/statistics').flushStatisticsEvents();
}

beforeAll(async () => {
  installBrowserGlobals();
  meteredAi = new MeteredAiServer();
  await meteredAi.start();
  flujo = await RealChatServer.start();
  installBrowserGlobals(flujo.address);
  await registerUsageApp();
});

afterEach(async () => {
  jest.restoreAllMocks();
  meteredAi.reset();
  flujo.ai.finishAll();
  await flujo.rest();
  await flushStatistics();
});

afterAll(async () => {
  (globalThis as { __flujo_app_installation_cron?: { stop(): void } }).__flujo_app_installation_cron?.stop();
  for (const fn of process.listeners('SIGTERM')) {
    if (String(fn).includes('stopFlujo')) process.off('SIGTERM', fn);
  }
  await flujo.close();
  await meteredAi.close();
  for (const dir of tempDirs) {
    await removeWithRetry(dir).catch(() => undefined);
  }
});

interface UsageRow {
  what: string;
  state: string;
  run: () => Promise<void>;
}

const ROWS: UsageRow[] = [
  {
    what: 'chats across multiple turns with a file, compares the number in the chat, in its details and on Usage, then branches, goes back with Undo, corrects a message, answers again, deletes the chats, and restarts',
    state: 'priced AI reporting prompt, completion, cache-read, cache-write tokens, context window and dollar cost',
    run: async () => {
      const tag = nextId('edit-usage');
      const model = await addModel({
        id: nextId('priced-edit-ai'),
        name: 'openrouter/metered-pro',
        displayName: `Metered Pro ${tag}`,
        provider: 'openrouter',
        adapter: 'openai',
        baseUrl: meteredAi.urlFor('priced'),
        contextWindow: 10_000,
      });
      const setup = aiSetup(model);
      const chatId = nextId('chat-usage');
      const file = await uploadFile(`budget-${tag}.txt`, `BudgetFilePayload_${tag}`, 'text/plain');

      try {
        // Turn 1: 120 prompt (20 cached, 10 cache-write) + 30 completion = 150 tokens, $0.12
        meteredAi.when({
          match: `turn1-${tag}`,
          once: true,
          text: `First reply ${tag}`,
          usage: {
            promptTokens: 120,
            completionTokens: 30,
            totalTokens: 150,
            cachedTokens: 20,
            cacheWriteTokens: 10,
            costUsd: 0.12,
          },
        });
        await flujo.api().sendMessage(chatId, {
          clientId: 'u1',
          text: `turn1-${tag}`,
          files: [file],
          when: 'now',
          setup,
        });
        await flujo.rest();
        expect(meteredAi.calls.some(c => !c.isNaming && c.promptText.includes(`BudgetFilePayload_${tag}`))).toBe(true);

        // Turn 2: 200 prompt (60 cached) + 50 completion = 250 tokens, $0.25
        meteredAi.when({
          match: `turn2-${tag}`,
          once: true,
          text: `Second reply ${tag}`,
          usage: {
            promptTokens: 200,
            completionTokens: 50,
            totalTokens: 250,
            cachedTokens: 60,
            costUsd: 0.25,
          },
        });
        await flujo.api().sendMessage(chatId, {
          clientId: 'u2',
          text: `turn2-${tag}`,
          when: 'now',
        });
        await flujo.rest();
        await flushStatistics();

        // 1. Check the number in the chat itself (/context command via createBoxCommands)
        const device = new StandInDevice();
        const page = createChatStore(flujo.api(), device.storage());
        const leavePage = page.start();
        try {
          page.openChat(chatId);
          await waitUntil(() => page.getState().chats.get(chatId)?.setup !== undefined, {
            waitingFor: 'page store to open chat',
          });
          let latestNote: CommandNote | undefined;
          const commands = createBoxCommands({
            box: chatId,
            chatId,
            setup,
            store: page,
            words: {
              t: (key, values) => `${key}:${JSON.stringify(values ?? {})}`,
              tp: (key, count, values) => `${key}:${count}:${JSON.stringify(values ?? {})}`,
              formatNumber: value => String(value),
            },
            onSend: () => chatId,
            onNote: note => { latestNote = note; },
          });
          const contextCmd = commands.find('/context')!;
          await commands.run(contextCmd.command, contextCmd.args, {
            chat: chatId,
            text: '/context',
            files: [],
            updatedAt: Date.now(),
          });
          expect(latestNote?.lines.join('\n')).toContain('"input":"320"');
          expect(latestNote?.lines.join('\n')).toContain('"output":"80"');
          expect(latestNote?.lines.join('\n')).toContain('"total":"10000"');
        } finally {
          leavePage();
        }

        // 2. Check the chat's details (getConversation + summarizeTokenMeter)
        const convAfter2 = await chatService.getConversation(chatId, { messageLimit: 1 });
        expect(convAfter2.usage).toMatchObject({
          promptTokens: 320,
          completionTokens: 80,
          totalTokens: 400,
          cacheReadTokens: 80,
          cacheWriteTokens: 10,
        });
        expect(convAfter2.usage?.costUsd).toBeCloseTo(0.37, 6);
        const meter2 = summarizeTokenMeter(convAfter2.usage!);
        expect(meter2).toMatchObject({
          processedTotalTokens: 400,
          meterTotalTokens: 320,
          freshPromptTokens: 240,
          completionTokens: 80,
          cacheReadTokens: 80,
          cacheWriteTokens: 10,
        });

        // 3. Compare with Usage and All numbers for this chat and model
        const today = todayIn(ownTimeZone());
        const chatCalls = meteredAi.calls.filter(c => c.promptText.includes(tag));
        const expectedProviderTokens = chatCalls.reduce(
          (sum, c) => sum + ((c.usage?.totalTokens) ?? ((c.usage?.promptTokens ?? 0) + (c.usage?.completionTokens ?? 0))),
          0,
        );
        const expectedProviderUsd = chatCalls.reduce((sum, c) => sum + (c.usage?.costUsd ?? 0), 0);

        const chatStats = await statisticsService.get(
          { range: { from: today, to: today }, conversationIds: [chatId] },
          ['models'],
        );
        expect(chatStats.summary.usage.totalTokens).toBe(expectedProviderTokens);
        expect(chatStats.summary.cost?.usd).toBeCloseTo(expectedProviderUsd, 6);
        expect(chatStats.rankings.models.find(r => r.id === model.id)?.usage.totalTokens).toBe(expectedProviderTokens);

        // Find Turn 1 assistant message to branch at
        const snap2 = await flujo.api().openChat(chatId, { limit: 50 });
        const u2Index = snap2.messages.findIndex(m => m.id === 'u2');
        expect(u2Index).toBeGreaterThan(0);
        const turn1EndMsg = snap2.messages[u2Index - 1]!;

        // 4. Branch the chat up to Turn 1's answer: branch details must keep Turn 1's 150 tokens & $0.12!
        const branchId = nextId('branch-usage');
        await flujo.api().branchChat(chatId, turn1EndMsg.id, branchId);
        const branchBefore = await chatService.getConversation(branchId, { messageLimit: 1 });
        expect(branchBefore.usage).toMatchObject({
          promptTokens: 120,
          completionTokens: 30,
          totalTokens: 150,
          cacheReadTokens: 20,
          cacheWriteTokens: 10,
        });
        expect(branchBefore.usage?.costUsd).toBeCloseTo(0.12, 6);

        // Send a turn in the branch (100 + 25 = 125 tokens, $0.10) -> branch details reach 275 tokens, $0.22
        meteredAi.when({
          match: `branch-turn-${tag}`,
          once: true,
          text: `Branch reply ${tag}`,
          usage: { promptTokens: 100, completionTokens: 25, totalTokens: 125, costUsd: 0.10 },
        });
        await flujo.api().sendMessage(branchId, {
          clientId: 'b2',
          text: `branch-turn-${tag}`,
          when: 'now',
        });
        await flujo.rest();
        const branchAfter = await chatService.getConversation(branchId, { messageLimit: 1 });
        expect(branchAfter.usage).toMatchObject({
          promptTokens: 220,
          completionTokens: 55,
          totalTokens: 275,
        });
        expect(branchAfter.usage?.costUsd).toBeCloseTo(0.22, 6);

        // 5. Go back to 'u2' in original chat: chat details drop Turn 2 (down to 150 tokens, $0.12)
        const preview1 = await flujo.api().previewGoBack(chatId, 'u2');
        const opId = randomUUID();
        await flujo.api().goBack(chatId, 'u2', preview1.previewId, 'chat-only', opId);
        const afterGoBack = await chatService.getConversation(chatId, { messageLimit: 1 });
        expect(afterGoBack.usage).toMatchObject({
          promptTokens: 120,
          completionTokens: 30,
          totalTokens: 150,
          cacheReadTokens: 20,
          cacheWriteTokens: 10,
        });
        expect(afterGoBack.usage?.costUsd).toBeCloseTo(0.12, 6);

        // Restart FLUJO and Undo Go back -> chat details restore Turn 1 + Turn 2 (400 tokens, $0.37)
        await flujo.restart();
        await flujo.api().undoGoBack(chatId, opId);
        const afterUndo = await chatService.getConversation(chatId, { messageLimit: 1 });
        expect(afterUndo.usage).toMatchObject({
          promptTokens: 320,
          completionTokens: 80,
          totalTokens: 400,
          cacheReadTokens: 80,
          cacheWriteTokens: 10,
        });
        expect(afterUndo.usage?.costUsd).toBeCloseTo(0.37, 6);

        // Go back again and send a replacement Turn 2 ('u2b': 180 + 20 = 200 tokens, $0.18 -> 350 tokens, $0.30)
        const preview2 = await flujo.api().previewGoBack(chatId, 'u2');
        await flujo.api().goBack(chatId, 'u2', preview2.previewId, 'chat-only', randomUUID());
        meteredAi.when({
          match: `turn2b-${tag}`,
          once: true,
          text: `Replacement reply ${tag}`,
          usage: { promptTokens: 180, completionTokens: 20, totalTokens: 200, costUsd: 0.18 },
        });
        await flujo.api().sendMessage(chatId, {
          clientId: 'u2b',
          text: `turn2b-${tag}`,
          when: 'now',
        });
        await flujo.rest();
        const afterResend = await chatService.getConversation(chatId, { messageLimit: 1 });
        expect(afterResend.usage).toMatchObject({
          promptTokens: 300,
          completionTokens: 50,
          totalTokens: 350,
        });
        expect(afterResend.usage?.costUsd).toBeCloseTo(0.30, 6);

        // 6. Correct Turn 2 ('u2b'): new version starts with Turn 1's 150 tokens & $0.12, keeps Turn 1's file, and adds corrected turn
        const correctedId = nextId('corrected-usage');
        await flujo.api().correctMessage(chatId, 'u2b', correctedId);
        const correctedBefore = await chatService.getConversation(correctedId, { messageLimit: 1 });
        expect(correctedBefore.usage).toMatchObject({
          promptTokens: 120,
          completionTokens: 30,
          totalTokens: 150,
        });
        expect(correctedBefore.usage?.costUsd).toBeCloseTo(0.12, 6);

        meteredAi.when({
          match: `turn2-corrected-${tag}`,
          once: true,
          text: `Corrected reply ${tag}`,
          usage: { promptTokens: 160, completionTokens: 40, totalTokens: 200, costUsd: 0.16 },
        });
        await flujo.api().sendMessage(correctedId, {
          clientId: 'u2-corr',
          text: `turn2-corrected-${tag}`,
          when: 'now',
        });
        await flujo.rest();
        expect(
          meteredAi.calls.some(
            c => c.promptText.includes(`turn2-corrected-${tag}`) && c.promptText.includes(`BudgetFilePayload_${tag}`),
          ),
        ).toBe(true);
        const correctedAfter = await chatService.getConversation(correctedId, { messageLimit: 1 });
        expect(correctedAfter.usage).toMatchObject({
          promptTokens: 280,
          completionTokens: 70,
          totalTokens: 350,
        });
        expect(correctedAfter.usage?.costUsd).toBeCloseTo(0.28, 6);

        // 7. Answer again on 'u2-corr': new version starts with Turn 1's 150 tokens & $0.12 and adds regenerated answer (90 + 10 = 100 tokens, $0.08)
        const againId = nextId('again-usage');
        const corrSnap = await flujo.api().openChat(correctedId, { limit: 50 });
        const corrMsg = corrSnap.messages.find(m => m.id === 'u2-corr')!;
        await flujo.api().correctMessage(correctedId, 'u2-corr', againId, true);
        meteredAi.when({
          match: `turn2-corrected-${tag}`,
          once: true,
          text: `Answered again ${tag}`,
          usage: { promptTokens: 90, completionTokens: 10, totalTokens: 100, costUsd: 0.08 },
        });
        await flujo.api().sendMessage(againId, {
          clientId: 'u2-again',
          text: textOf(corrMsg),
          files: filesOf(corrMsg),
          when: 'now',
        });
        await flujo.rest();
        const againAfter = await chatService.getConversation(againId, { messageLimit: 1 });
        expect(againAfter.usage).toMatchObject({
          promptTokens: 210,
          completionTokens: 40,
          totalTokens: 250,
        });
        expect(againAfter.usage?.costUsd).toBeCloseTo(0.20, 6);

        // 8. Delete the chats (and empty trash), restart FLUJO: historical Usage totals for the AI remain intact!
        await flushStatistics();
        const allModelCalls = meteredAi.calls.filter(c => c.promptText.includes(tag) || (c.isNaming && c.promptText.includes(tag)));
        const usageBeforeDelete = await statisticsService.getUsage(
          { from: today, to: today },
          'models',
          { field: 'tokens', direction: 'desc' },
        );
        const modelRowBefore = usageBeforeDelete.rows.find(r => r.id === model.id)!;
        expect(modelRowBefore).toBeDefined();
        expect(modelRowBefore.usage.totalTokens).toBeGreaterThanOrEqual(
          allModelCalls.filter(c => !c.isNaming).reduce((s, c) => s + (c.usage?.totalTokens ?? 0), 0),
        );

        await deleteThroughPage([
          { id: againId, name: 'Chat', kind: 'chat' },
          { id: branchId, name: 'Branch', kind: 'chat' },
        ]);
        for (const entry of await trashService.list('chat')) {
          await trashService.deleteForGood(entry.id);
        }

        await flujo.restart();
        flowService.forgetFlows();

        await waitUntil(async () => {
          const usageAfterRestart = await statisticsService.getUsage(
            { from: today, to: today },
            'models',
            { field: 'tokens', direction: 'desc' },
          );
          const rowAfter = usageAfterRestart.rows.find(r => r.id === model.id);
          return rowAfter?.usage.totalTokens === modelRowBefore.usage.totalTokens;
        }, { waitingFor: 'Usage totals to survive chat deletion and restart' });

        const usageAfterRestart = await statisticsService.getUsage(
          { from: today, to: today },
          'models',
          { field: 'tokens', direction: 'desc' },
        );
        const modelRowAfter = usageAfterRestart.rows.find(r => r.id === model.id)!;
        expect(modelRowAfter.usage.totalTokens).toBe(modelRowBefore.usage.totalTokens);
        expect(modelRowAfter.cost?.usd).toBeCloseTo(modelRowBefore.cost!.usd, 6);
        expect(usageAfterRestart.costs.find(c => c.id === 'openrouter')?.usd).toBeGreaterThanOrEqual(modelRowBefore.cost!.usd);
      } finally {
        await modelService.deleteModel(model.id).catch(() => undefined);
        for (const entry of await trashService.list('model').catch(() => [])) {
          await trashService.deleteForGood(entry.id).catch(() => undefined);
        }
      }
    },
  },
];

describe('everyday usage and limits', () => {
  it.each(ROWS)('$what ($state)', async ({ run }) => {
    await run();
  });
});
