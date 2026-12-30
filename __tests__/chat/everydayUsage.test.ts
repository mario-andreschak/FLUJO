/**
 * What a person does on an ordinary day with what was used and what is left:
 * comparing numbers in the chat, in its details and on Usage and All numbers,
 * across multi-step agents, helpers, workflows, meetings, teams and automations,
 * monthly spending limits, subscription plan allowances, time zones, midnight
 * and month boundaries, retries, cut-off answers, damaged logs, edits, branches,
 * deletions and FLUJO restarts — with only the AI endpoints played.
 */
import { randomUUID, type UUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { createBoxCommands, type CommandNote } from '@/frontend/chat/box/useCommands';
import { createChatStore } from '@/frontend/chat/store';
import { filesOf, textOf } from '@/frontend/chat/talk/messageContent';
import { newAgent } from '@/frontend/components/Agents/create/newAgent';
import { addApp, addHelper, addStep, changeStep, makeStep, oneWay, withValues } from '@/frontend/components/Agents/steps/stepEdits';
import { aisOfAgent, changeAiOfAgent } from '@/frontend/components/AgentWithMemory/agentAis';
import { draftOf as automationDraftOf, inputOf as automationInputOf } from '@/frontend/components/automations/form/automationDraft';
import { doneBy } from '@/frontend/components/automations/form/WhatPart';
import { workflowTokens } from '@/frontend/components/Chat/WorkflowRun';
import { groupAllowances } from '@/frontend/components/shared/AllowanceBar';
import { readTeam } from '@/frontend/components/Ultrateam/api';
import { VIEWS as ALL_NUMBERS_VIEWS } from '@/frontend/components/usage/all/AllNumbersPage';
import { barsOf, periodNamed, periodOfDays } from '@/frontend/components/usage/period';
import { isNotReported, workedShare } from '@/frontend/components/usage/useUsageWords';
import { chatService } from '@/frontend/services/chat';
import { deletionsService } from '@/frontend/services/deletions';
import { flowService } from '@/frontend/services/flow';
import { modelService } from '@/frontend/services/model';
import { personasService } from '@/frontend/services/personas';
import { plannedExecutionsService } from '@/frontend/services/plannedExecutions';
import { rolesService } from '@/frontend/services/roles';
import { ownTimeZone, statisticsService, todayIn } from '@/frontend/services/statistics';
import { closeMonthNote, monthSpendingAddress, saveMonthAmount } from '@/frontend/services/statistics/monthSpending';
import { trashService } from '@/frontend/services/trash';
import { workflowService } from '@/frontend/services/workflows';
import type { ChatSetup, FileReference } from '@/shared/types/chatPage';
import type { Deletion, ThingToDelete } from '@/shared/types/deletion';
import type { MCPServerConfig } from '@/shared/types/mcp';
import type { Model } from '@/shared/types/model';
import {
  allowanceLevel,
  currentAllowanceWindows,
  isSubscriptionAllowance,
  tightestLimit,
  type WorkspaceAllowance,
} from '@/shared/types/model/allowance';
import type { MonthSpending } from '@/shared/types/monthAmount';
import type { StatisticsAggregateResponse } from '@/shared/types/statistics';
import { summarizeTokenMeter } from '@/shared/utils/tokenUsage';
import { CHAT_NAME_INSTRUCTION } from '@/utils/shared/conversationTitle';
import { removeWithRetry } from '@/utils/transientFileRetry';
import { StandInDevice } from '../frontend/chat/standInServer';
import { takeNodeParts } from '../helpers/nodeParts';
import { RealChatServer } from '../helpers/realChatServer';
import { waitUntil } from '../helpers/waitFor';

takeNodeParts();
jest.setTimeout(90_000);

const RealDate = globalThis.Date;
let clockOffsetMs = 0;
let clockFloorMs = 0;

function currentClockMs(): number {
  const now = Math.max(clockFloorMs, RealDate.now() + clockOffsetMs);
  clockFloorMs = now;
  return now;
}

function advanceClockForward(deltaMs: number): number {
  if (deltaMs < 0) throw new Error('Test clock only moves forward.');
  clockOffsetMs += deltaMs;
  return currentClockMs();
}

class ForwardOnlyDate extends RealDate {
  constructor(...args: unknown[]) {
    if (args.length === 0) super(currentClockMs());
    else if (args.length === 1) super(args[0] as number | string | Date);
    else super(...(args as [number, number, number, number, number, number, number]));
  }
  static override now(): number {
    return currentClockMs();
  }
}
globalThis.Date = ForwardOnlyDate as DateConstructor;

interface ClaudePlanStandInState {
  failUsage: boolean;
  fiveHourUtil: number;
  fiveHourResetsAt: string | null;
  sevenDayUtil: number;
  calls: Array<{ isNaming: boolean; text: string }>;
}

const claudePlanHost = globalThis as typeof globalThis & {
  __testClaudePlanStandIn?: ClaudePlanStandInState;
};
const claudePlanState: ClaudePlanStandInState = (claudePlanHost.__testClaudePlanStandIn ??= {
  failUsage: false,
  fiveHourUtil: 28,
  fiveHourResetsAt: null,
  sevenDayUtil: 59,
  calls: [],
});

jest.mock('@anthropic-ai/claude-agent-sdk', () => ({
  __esModule: true,
  createSdkMcpServer: (cfg: unknown) => ({ __server: cfg }),
  tool: (name: string, description: string, shape: unknown, handler: unknown) => ({ name, description, shape, handler }),
  prewarm: () => undefined,
  query: ({ prompt, options }: { prompt: AsyncIterable<unknown>; options: Record<string, unknown> }) => {
    const state = (globalThis as typeof claudePlanHost).__testClaudePlanStandIn!;
    const abortController = options.abortController as AbortController | undefined;
    const spawner = options.spawnClaudeCodeProcess as
      | ((opts: { command: string; args: string[]; cwd: string; env: Record<string, string>; signal?: AbortSignal }) => {
          stdin?: { end?: () => void };
          kill?: () => void;
        })
      | undefined;
    const child = spawner?.({
      command: process.execPath,
      args: ['-e', 'process.stdin.on("end", () => process.exit(0)); process.stdin.resume();'],
      cwd: String(options.cwd ?? process.cwd()),
      env: (options.env as Record<string, string>) ?? {},
      signal: abortController?.signal,
    });
    const sessionId = randomUUID() as UUID;
    const gen = (async function* () {
      const iterator = prompt[Symbol.asyncIterator]();
      const first = await iterator.next();
      if (first.done || abortController?.signal.aborted) return;
      const combined = JSON.stringify([options.systemPrompt ?? null, first.value]);
      const isNaming = combined.includes(CHAT_NAME_INSTRUCTION);
      state.calls.push({ isNaming, text: combined });
      const replyText = isNaming ? 'Plan Chat' : 'Answered on subscription plan.';
      yield { type: 'system', subtype: 'init', session_id: sessionId };
      yield {
        type: 'assistant',
        session_id: sessionId,
        message: {
          role: 'assistant',
          content: [{ type: 'text', text: replyText }],
          usage: { input_tokens: 45, output_tokens: 15 },
        },
      };
      yield {
        type: 'result',
        subtype: 'success',
        is_error: false,
        result: replyText,
        session_id: sessionId,
        usage: { input_tokens: 45, output_tokens: 15 },
      };
    })() as AsyncGenerator<unknown> & {
      initializationResult?: () => Promise<Record<string, unknown>>;
      usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET?: () => Promise<unknown>;
      close?: () => Promise<void>;
      interrupt?: () => Promise<void>;
    };
    gen.initializationResult = async () => ({});
    gen.usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET = async () => {
      if (state.failUsage) throw new Error('Plan usage temporarily unreachable');
      return {
        rate_limits_available: true,
        rate_limits: {
          five_hour: { utilization: state.fiveHourUtil, resets_at: state.fiveHourResetsAt },
          seven_day: { utilization: state.sevenDayUtil, resets_at: null },
        },
      };
    };
    const endChild = async () => {
      try { child?.stdin?.end?.(); } catch { /* ignore */ }
      abortController?.abort();
    };
    gen.close = endChild;
    gen.interrupt = endChild;
    return gen;
  },
}));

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
  omitErrorCode?: boolean;
  text?: string | null;
  finishReason?: 'stop' | 'length' | 'tool_calls';
  toolCalls?: Array<{ name: string; args: Record<string, unknown> }>;
  chooseTools?: (offeredTools: string[]) => Array<{ name: string; args: Record<string, unknown> }>;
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
      void this.handle(req, res).catch(err => {
        if (!res.headersSent) {
          res.writeHead(500, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: { message: err instanceof Error ? err.message : String(err) } }));
        } else {
          res.destroy();
        }
      });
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
          tools?: Array<{ name?: string; function?: { name?: string } }>;
        })
      : {};
    const offeredTools = (body.tools ?? []).flatMap(t => {
      const name = t.function?.name ?? t.name;
      return name ? [name] : [];
    });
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
      res.writeHead(status, {
        'Content-Type': 'application/json',
        ...(status === 429 ? { 'Retry-After': '0' } : {}),
      });
      res.end(JSON.stringify({
        error: rule?.omitErrorCode
          ? { message: rule.errorMessage ?? `HTTP ${status} provider error` }
          : {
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

    const resolvedTools = rule?.chooseTools ? rule.chooseTools(offeredTools) : rule?.toolCalls;
    this.respond(res, body.stream === true, isResponses, {
      text: resolvedTools?.length ? (rule?.text ?? null) : (rule?.text ?? 'Metered answer.'),
      finishReason: rule?.finishReason ?? (resolvedTools?.length ? 'tool_calls' : 'stop'),
      toolCalls: resolvedTools,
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

async function personasAtRest(): Promise<void> {
  await flujo.rest();
  const dispatcher = () =>
    flujo.part<typeof import('@/backend/services/enduringAgents/personaDispatcher')>(
      'backend/services/enduringAgents/personaDispatcher',
    );
  await waitUntil(
    async () =>
      (await dispatcher().listPersonaFlowDispatches()).every(
        ({ state }) => state !== 'queued' && state !== 'running',
      ),
    { waitingFor: 'agents with memory to finish', timeoutMs: 25_000 },
  );
  await flujo
    .part<typeof import('@/backend/services/enduringAgents/behaviorMaintenance')>(
      'backend/services/enduringAgents/behaviorMaintenance',
    )
    .reconcileBehaviorMaintenanceRuns();
  await flujo.rest();
}

function registerLongWorkTools(): void {
  flujo.part<typeof import('@/backend/execution/flow/ultracode/ultracodeTools')>(
    'backend/execution/flow/ultracode/ultracodeTools',
  ).registerUltracodeToolSets();
}

async function restartFlujo(meanwhile?: () => Promise<void>): Promise<void> {
  await flujo.restart(meanwhile);
  registerLongWorkTools();
  flowService.forgetFlows();
}

beforeAll(async () => {
  installBrowserGlobals();
  meteredAi = new MeteredAiServer();
  await meteredAi.start();
  flujo = await RealChatServer.start();
  installBrowserGlobals(flujo.address);
  registerLongWorkTools();
  await registerUsageApp();
});

afterEach(async () => {
  jest.restoreAllMocks();
  const ultrateam = flujo.part<typeof import('@/backend/services/ultrateam')>('backend/services/ultrateam');
  for (const team of await ultrateam.listUltrateams().catch(() => [])) {
    if (!ultrateam.hasUltrateamEnded(team)) await ultrateam.stopUltrateam(team.teamId).catch(() => null);
  }
  meteredAi.reset();
  flujo.ai.finishAll();
  await flujo.rest();
  await flushStatistics();
});

afterAll(async () => {
  globalThis.Date = RealDate;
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
          expect(latestNote?.lines?.join('\n')).toContain('"input":"320"');
          expect(latestNote?.lines?.join('\n')).toContain('"output":"80"');
          expect(latestNote?.lines?.join('\n')).toContain('"total":"10000"');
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
        await restartFlujo();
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

        // Correcting the very last message (where leftOut is empty) drops that last message's usage too
        const trimLastId = nextId('trim-last-usage');
        const againSnap = await flujo.api().openChat(againId, { limit: 50 });
        const lastMsg = againSnap.messages.at(-1)!;
        await flujo.api().correctMessage(againId, lastMsg.id, trimLastId);
        const trimLastConv = await chatService.getConversation(trimLastId, { messageLimit: 1 });
        expect(trimLastConv.usage).toMatchObject({
          promptTokens: 120,
          completionTokens: 30,
          totalTokens: 150,
        });
        expect(trimLastConv.usage?.costUsd).toBeCloseTo(0.12, 6);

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

        await flujo.api().deleteChats([againId, branchId]);
        for (const entry of await trashService.list('chat')) {
          await trashService.deleteForGood(entry.id);
        }

        await restartFlujo();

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
  {
    what: 'lets a multi-turn AI team, a workflow helper with schema correction, a two-round meeting, and an automation work, and compares each one with its own chat details and Usage across a restart',
    state: 'members, helpers and meeting participants continuing across multiple turns in the same child conversations with metered token and dollar usage',
    run: async () => {
      const tag = nextId('team-work');
      const model = await addModel({
        id: nextId('team-metered-ai'),
        name: 'custom-team-gpt',
        displayName: `Team Meter ${tag}`,
        provider: 'litellm',
        adapter: 'openai',
        baseUrl: meteredAi.urlFor('priced'),
      });
      const setup = aiSetup(model);
      let createdAutomationId: string | undefined;

      try {
        // 1. Multi-turn AI Team: planner and reviewer each run 2 turns in their persistent member seats
        const teamChat = nextId('team-host');
        meteredAi.when({
          match: `boot-team-${tag}`,
          once: true,
          text: `Ready for team ${tag}`,
          usage: { promptTokens: 50, completionTokens: 10, totalTokens: 60, costUsd: 0.03 },
        });
        await flujo.api().sendMessage(teamChat, {
          clientId: 't-boot',
          text: `boot-team-${tag}`,
          when: 'now',
          setup,
        });
        await flujo.rest();

        const reviewed = { mode: 'review-only', reason: 'Reviewer checks it.' };
        // Planner Turn 1 (2 calls: 100+20 and 110+15 -> 210 input, 35 output)
        meteredAi.when({
          match: 'You lead this team.',
          once: true,
          toolCalls: [
            { name: 'factory_workflow', args: { action: 'claim', taskId: 'goal' } },
            {
              name: 'factory_assign',
              args: {
                taskId: 'part-1',
                assignee: 'builder',
                parentTask: 'goal',
                problem: `Build summary ${tag}`,
                acceptance: 'Summary built.',
                verificationPolicy: reviewed,
              },
            },
          ],
          usage: { promptTokens: 100, completionTokens: 20, totalTokens: 120, costUsd: 0.06 },
        });
        meteredAi.when({
          match: 'You lead this team.',
          once: true,
          text: 'Assigned part-1 to builder.',
          usage: { promptTokens: 110, completionTokens: 15, totalTokens: 125, costUsd: 0.06 },
        });

        // Builder Turn 1 (2 calls: 80+20 and 90+10 -> 170 input, 30 output)
        meteredAi.when({
          match: 'You are builder',
          once: true,
          toolCalls: [
            { name: 'factory_workflow', args: { action: 'claim', taskId: 'part-1' } },
            {
              name: 'factory_submit_workspace',
              args: {
                taskId: 'part-1',
                submissionId: 'sub-part-1',
                summary: `Built ${tag}`,
                files: [{ path: 'summary.txt', content: `SUMMARY_${tag}` }],
              },
            },
          ],
          usage: { promptTokens: 80, completionTokens: 20, totalTokens: 100, costUsd: 0.05 },
        });
        meteredAi.when({
          match: 'You are builder',
          once: true,
          text: 'Submitted part-1.',
          usage: { promptTokens: 90, completionTokens: 10, totalTokens: 100, costUsd: 0.05 },
        });

        // Reviewer Turn 1 (2 calls: 70+15 and 75+10 -> 145 input, 25 output)
        meteredAi.when({
          match: 'You are reviewer',
          once: true,
          toolCalls: [
            { name: 'factory_review', args: { candidateId: 'sub-part-1', accepted: true, rationale: 'Verified.' } },
          ],
          usage: { promptTokens: 70, completionTokens: 15, totalTokens: 85, costUsd: 0.04 },
        });
        meteredAi.when({
          match: 'You are reviewer',
          once: true,
          text: 'Accepted part-1.',
          usage: { promptTokens: 75, completionTokens: 10, totalTokens: 85, costUsd: 0.04 },
        });

        // Planner Turn 2 in the SAME seat conversation (2 calls: 130+25 and 140+20 -> 270 input, 45 output)
        meteredAi.when({
          match: 'You lead this team.',
          once: true,
          toolCalls: [
            { name: 'factory_workflow', args: { action: 'claim', taskId: 'goal' } },
            {
              name: 'factory_submit_workspace',
              args: {
                taskId: 'goal',
                submissionId: 'sub-goal',
                summary: `Integrated ${tag}`,
                files: [{ path: 'summary.txt', content: `SUMMARY_${tag}` }],
              },
            },
          ],
          usage: { promptTokens: 130, completionTokens: 25, totalTokens: 155, costUsd: 0.08 },
        });
        meteredAi.when({
          match: 'You lead this team.',
          once: true,
          text: 'Submitted goal.',
          usage: { promptTokens: 140, completionTokens: 20, totalTokens: 160, costUsd: 0.08 },
        });

        // Reviewer Turn 2 in the SAME seat conversation (2 calls: 85+15 and 95+10 -> 180 input, 25 output)
        meteredAi.when({
          match: 'You are reviewer',
          once: true,
          toolCalls: [
            { name: 'factory_review', args: { candidateId: 'sub-goal', accepted: true, rationale: 'Complete.' } },
          ],
          usage: { promptTokens: 85, completionTokens: 15, totalTokens: 100, costUsd: 0.05 },
        });
        meteredAi.when({
          match: 'You are reviewer',
          once: true,
          text: 'Accepted goal.',
          usage: { promptTokens: 95, completionTokens: 10, totalTokens: 105, costUsd: 0.05 },
        });

        const startTeamRes = await fetch('/api/ultrateam', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            conversationId: teamChat,
            goal: `Deliver summary ${tag}`,
            members: [
              { name: 'planner', role: 'lead', model: model.id },
              { name: 'builder', role: 'builder', model: model.id },
              { name: 'reviewer', role: 'reviewer', model: model.id },
            ],
          }),
        });
        expect(startTeamRes.status).toBe(201);
        const { teamId } = (await startTeamRes.json()) as { teamId: string };

        await waitUntil(async () => (await readTeam(teamId)).team.status === 'finished', {
          waitingFor: 'AI team to finish all turns',
          timeoutMs: 25_000,
        });
        await flujo.rest();
        await waitUntil(async () => (await readTeam(teamId)).team.members.find(({ name }) => name === 'reviewer')?.turns === 2, {
          waitingFor: 'the last turn of the team to be counted',
        });

        const { team } = await readTeam(teamId);
        for (const member of team.members) {
          const memberConv = await chatService.getConversation(member.childConversationId, { messageLimit: 1 });
          expect(member.usage).toEqual({
            inputTokens: memberConv.usage!.promptTokens,
            outputTokens: memberConv.usage!.completionTokens,
          });
        }
        expect(team.members.find(m => m.name === 'planner')?.usage).toEqual({ inputTokens: 480, outputTokens: 80 });
        expect(team.members.find(m => m.name === 'builder')?.usage).toEqual({ inputTokens: 170, outputTokens: 30 });
        expect(team.members.find(m => m.name === 'reviewer')?.usage).toEqual({ inputTokens: 325, outputTokens: 50 });

        // 2. Workflow helper with JSON schema that retries once in the same child conversation
        const wfChat = nextId('wf-host');
        await flujo.api().sendMessage(wfChat, {
          clientId: 'wf-1',
          text: `init-wf-${tag}`,
          when: 'now',
          setup,
        });
        await flujo.rest();
        await workflowService.setChatUltracode(wfChat, 'on');

        meteredAi.when({
          match: `run-wf-${tag}`,
          once: true,
          toolCalls: [{
            name: 'run_workflow',
            args: {
              script: `export const meta = { name: 'Schema Audit ${tag}', phases: [{ title: 'Audit' }] };
phase('Audit');
const checked = await agent('wf-' + 'schema-${tag}', {
  label: 'Auditor',
  phase: 'Audit',
  schema: { type: 'object', properties: { count: { type: 'number' } }, required: ['count'] },
});
return checked;`,
            },
          }],
          usage: { promptTokens: 60, completionTokens: 15, totalTokens: 75, costUsd: 0.04 },
        });
        meteredAi.when({
          match: `run-wf-${tag}`,
          once: true,
          text: `Started workflow ${tag}`,
          usage: { promptTokens: 65, completionTokens: 10, totalTokens: 75, costUsd: 0.04 },
        });
        // Helper first answer is plain text (fails JSON schema), structured retry (if tried) also plain text, then conversation retry succeeds!
        meteredAi.when({
          match: 'Put the answer below into JSON',
          once: true,
          text: 'still plain words',
          usage: { promptTokens: 25, completionTokens: 5, totalTokens: 30, costUsd: 0.01 },
        });
        meteredAi.when({
          match: `wf-schema-${tag}`,
          once: true,
          text: 'The count is forty-two.',
          usage: { promptTokens: 70, completionTokens: 15, totalTokens: 85, costUsd: 0.04 },
        });
        meteredAi.when({
          match: `wf-schema-${tag}`,
          once: true,
          text: '{"count":42}',
          usage: { promptTokens: 90, completionTokens: 10, totalTokens: 100, costUsd: 0.05 },
        });

        await flujo.api().sendMessage(wfChat, {
          clientId: 'wf-2',
          text: `run-wf-${tag}`,
          when: 'now',
        });
        await waitUntil(async () => (await workflowService.listRuns(wfChat))[0]?.status === 'completed', {
          waitingFor: 'workflow with schema-retried helper to complete',
          timeoutMs: 25_000,
        });
        await flujo.rest();

        const wfRun = (await workflowService.listRuns(wfChat))[0]!;
        const wfHelperConvId = wfRun.helpers[0]!.childConversationId!;
        const wfHelperConv = await chatService.getConversation(wfHelperConvId, { messageLimit: 1 });
        expect(wfHelperConv.usage).toMatchObject({ promptTokens: 160, completionTokens: 25, totalTokens: 185 });
        expect(wfRun.usage).toEqual({ inputTokens: 160, outputTokens: 25 });
        expect(workflowTokens(wfRun)).toBe(185);

        // 3. Two-round Meeting with two AI participants: meeting.usage matches sum of participant conversations
        const meetChat = nextId('meet-usage');
        meteredAi.when({
          match: `meet-topic-${tag}`,
          usage: { promptTokens: 60, completionTokens: 15, totalTokens: 75, costUsd: 0.04 },
          text: `Participant thought on ${tag}`,
        });
        await flujo.api().sendMessage(meetChat, {
          clientId: 'm-start',
          text: `meet-topic-${tag}`,
          when: 'now',
          setup: {
            answerer: { kind: 'meeting', id: 'meeting', name: 'Meeting' },
            apps: [],
            level: 'never',
            meeting: {
              participants: [
                { id: 'p-alpha', name: 'Alpha', modelId: model.id },
                { id: 'p-beta', name: 'Beta', modelId: model.id },
              ],
              policy: { maxRounds: 2 },
            },
          },
        });
        await waitUntil(async () => {
          const rec = await flujo.api().meeting(meetChat).catch(() => undefined);
          return rec !== undefined && rec.status !== 'draft' && rec.status !== 'running';
        }, { waitingFor: '2-round meeting to finish running', timeoutMs: 25_000 });
        await flujo.rest();

        const meetingRec = await flujo.api().meeting(meetChat);
        // 2 participants × 2 rounds × 75 tokens ($0.04) = 300 tokens ($0.16)
        expect(meetingRec.usage).toMatchObject({
          promptTokens: 240,
          completionTokens: 60,
          totalTokens: 300,
        });
        expect(meetingRec.usage?.costUsd).toBeCloseTo(0.16, 6);

        // 4. Automation run: RunRecord.usage matches its run conversation and Usage source=schedule
        const quietHour = (new Date().getHours() + 12) % 24;
        const draft = {
          ...automationDraftOf(),
          ...doneBy({ kind: 'ai', id: model.id, name: model.displayName || model.name }, automationDraftOf()),
          trigger: { type: 'schedule' as const, cron: `0 ${quietHour} * * *` },
          prompt: `auto-digest-${tag}`,
        };
        const createdAuto = await plannedExecutionsService.create(automationInputOf(draft, `Digest ${tag}`));
        expect(createdAuto.success).toBe(true);
        createdAutomationId = createdAuto.execution!.id;

        meteredAi.when({
          match: `auto-digest-${tag}`,
          once: true,
          text: `Digest ready ${tag}`,
          usage: { promptTokens: 110, completionTokens: 30, totalTokens: 140, costUsd: 0.09 },
        });
        expect((await plannedExecutionsService.runNow(createdAutomationId)).success).toBe(true);
        await waitUntil(async () => {
          const runs = (await plannedExecutionsService.loadRuns(createdAutomationId!))?.runs ?? [];
          return runs.some(r => r.status === 'completed');
        }, { waitingFor: 'automation run to complete', timeoutMs: 25_000 });
        await flujo.rest();
        await flushStatistics();

        const autoRun = (await plannedExecutionsService.loadRuns(createdAutomationId))!.runs[0]!;
        expect(autoRun.usage).toMatchObject({ promptTokens: 110, completionTokens: 30, totalTokens: 140 });
        expect(autoRun.usage?.costUsd).toBeCloseTo(0.09, 6);

        // Restart FLUJO and verify team, workflow, meeting, automation, and Usage totals all agree!
        await restartFlujo();

        const today = todayIn(ownTimeZone());
        const { team: teamAfter } = await readTeam(teamId);
        expect(teamAfter.members.find(m => m.name === 'planner')?.usage).toEqual({ inputTokens: 480, outputTokens: 80 });
        expect(workflowTokens((await workflowService.listRuns(wfChat))[0]!)).toBe(185);
        expect((await flujo.api().meeting(meetChat)).usage?.totalTokens).toBe(300);

        const meetStats = await statisticsService.get(
          { range: { from: today, to: today }, sources: ['meeting'], modelIds: [model.id] },
          ['models'],
        );
        expect(meetStats.summary.usage.totalTokens).toBe(300);

        const autoStats = await statisticsService.get(
          { range: { from: today, to: today }, plannedExecutionIds: [createdAutomationId] },
          ['plannedExecutions'],
        );
        expect(autoStats.summary.usage.totalTokens).toBe(140);
        expect(autoStats.rankings.plannedExecutions.find(r => r.id === createdAutomationId)?.usage.totalTokens).toBe(140);
      } finally {
        if (createdAutomationId) {
          await deleteThroughPage([{ id: createdAutomationId, name: 'Digest', kind: 'automation' }]).catch(() => undefined);
        }
        await modelService.deleteModel(model.id).catch(() => undefined);
        for (const kind of ['automation', 'model']) {
          for (const entry of await trashService.list(kind).catch(() => [])) {
            await trashService.deleteForGood(entry.id).catch(() => undefined);
          }
        }
      }
    },
  },
  {
    what: 'lets a multi-step agent with an app tool, a saved helper and a workflow helper work, and compares per-step details, By agent, By app, Helpers and single calls across a restart',
    state: 'two-step saved agent calling an MCP app tool, a saved Subflow helper and a background workflow helper with distinct step and helper token usage',
    run: async () => {
      const tag = nextId('steps-helpers');
      const model = await addModel({
        id: nextId('steps-ai'),
        name: 'custom-steps-gpt',
        displayName: `Steps Meter ${tag}`,
        provider: 'litellm',
        adapter: 'openai',
        baseUrl: meteredAi.urlFor('priced'),
      });
      let helperFlowId: string | undefined;
      let mainFlowId: string | undefined;

      try {
        const helperAgent = newAgent(`Helper Specialist ${tag}`, {
          name: 'Inspect',
          model,
          instructions: `Inspect helper input ${tag}.`,
        });
        expect((await flowService.addFlow(helperAgent)).success).toBe(true);
        helperFlowId = helperAgent.id;

        let mainAgent = newAgent(`Two-Step Researcher ${tag}`, {
          name: 'Gather',
          model,
          instructions: `Gather facts with app and helper for ${tag}.`,
        });
        const step1Id = mainAgent.nodes.find(n => n.data.type === 'process')!.id;
        mainAgent = addApp(mainAgent, step1Id, {
          server: 'usageapp',
          name: 'usageapp',
          tools: ['lookup_fact'],
        });
        mainAgent = addHelper(mainAgent, step1Id, helperAgent);

        const step2 = makeStep('process', {
          label: 'Synthesize',
          properties: {
            boundModel: model.id,
            modelName: model.name,
            nameIsCustom: true,
            promptTemplate: `Synthesize findings and launch Field Scout for ${tag}.`,
            ultracode: 'always',
          },
        });
        mainAgent = addStep(mainAgent, step2);
        const step2Id = step2.id;
        mainAgent = {
          ...mainAgent,
          edges: mainAgent.edges.map(e => (e.source === step1Id && e.target === step2Id ? oneWay(e) : e)),
        };
        mainAgent = changeStep(mainAgent, step1Id, data => withValues(data, { nameIsCustom: true }));
        expect((await flowService.addFlow(mainAgent)).success).toBe(true);
        mainFlowId = mainAgent.id;

        // Saved helper's own model call (90 + 20 = 110 tokens, $0.05)
        meteredAi.when({
          match: `Inspect helper input ${tag}.`,
          once: true,
          text: `Specialist verified ${tag}.`,
          usage: { promptTokens: 90, completionTokens: 20, totalTokens: 110, costUsd: 0.05 },
        });
        // Workflow helper "Field Scout" call (75 + 25 = 100 tokens, $0.04)
        meteredAi.when({
          match: `field-scout-prompt-${tag}`,
          once: true,
          text: `Field Scout report ${tag}.`,
          usage: { promptTokens: 75, completionTokens: 25, totalTokens: 100, costUsd: 0.04 },
        });
        // Step 1 call 1: calls usageapp lookup_fact
        meteredAi.when({
          match: `Gather facts with app and helper for ${tag}.`,
          once: true,
          chooseTools: offered => {
            const appTool = offered.find(n => n.includes('lookup_fact'));
            expect(appTool).toBeDefined();
            return [{ name: appTool!, args: { topic: `billing-${tag}` } }];
          },
          usage: { promptTokens: 120, completionTokens: 30, totalTokens: 150, costUsd: 0.08 },
        });
        // Step 1 call 2: calls guided helper ("Helper Specialist") via handoff_to_*
        meteredAi.when({
          match: `Gather facts with app and helper for ${tag}.`,
          once: true,
          chooseTools: offered => {
            const helperTool = offered.find(n => n.startsWith('handoff_to_') && n.includes('helper_specialist'));
            expect(helperTool).toBeDefined();
            return [{ name: helperTool!, args: { prompt: `check-${tag}`, task: `check-${tag}` } }];
          },
          usage: { promptTokens: 140, completionTokens: 20, totalTokens: 160, costUsd: 0.09 },
        });
        // Step 1 call 3 (after Helper Specialist returns): hands off to Step 2 (Synthesize)
        meteredAi.when({
          match: `Gather facts with app and helper for ${tag}.`,
          once: true,
          chooseTools: offered => {
            const synthTool = offered.find(n => n.startsWith('handoff_to_') && n.includes('synthesize'));
            expect(synthTool).toBeDefined();
            return [{ name: synthTool!, args: {} }];
          },
          usage: { promptTokens: 110, completionTokens: 20, totalTokens: 130, costUsd: 0.07 },
        });
        // Step 2 call 1: launches workflow helper "Field Scout"
        meteredAi.when({
          match: `Synthesize findings and launch Field Scout for ${tag}.`,
          once: true,
          toolCalls: [{
            name: 'run_workflow',
            args: {
              script: `export const meta = { name: 'Scout Sweep ${tag}', phases: [{ title: 'Scout' }] };
phase('Scout');
return await agent('field-' + 'scout-prompt-${tag}', { label: 'Field Scout ${tag}', phase: 'Scout' });`,
            },
          }],
          usage: { promptTokens: 160, completionTokens: 30, totalTokens: 190, costUsd: 0.10 },
        });
        // Step 2 call 2+ (after run_workflow and after background workflow delivery): hands off to Finish if offered, else plain answer
        meteredAi.when({
          match: `Synthesize findings and launch Field Scout for ${tag}.`,
          text: `All findings synthesized for ${tag}.`,
          chooseTools: offered => {
            const finish = offered.find(n => n.startsWith('handoff_to_') && n.includes('finish'));
            return finish ? [{ name: finish, args: {} }] : [];
          },
          usage: { promptTokens: 180, completionTokens: 20, totalTokens: 200, costUsd: 0.11 },
        });

        const chatId = nextId('agent-steps-chat');
        await flujo.api().sendMessage(chatId, {
          clientId: 's-1',
          text: `run-research-${tag}`,
          when: 'now',
          setup: {
            answerer: { kind: 'agent', id: mainAgent.id, name: mainAgent.name },
            apps: [],
            level: 'never',
          },
        });
        await waitUntil(async () => (await workflowService.listRuns(chatId))[0]?.status === 'completed', {
          waitingFor: 'Step 2 workflow helper Field Scout to complete',
          timeoutMs: 25_000,
        });
        await flujo.rest();
        await flushStatistics();

        // 1. Chat Details: per-step breakdown (byNode) + model turns list
        const conv = await chatService.getConversation(chatId, { messageLimit: 1 });
        expect(conv.usage?.byNode?.[step1Id]?.totalTokens).toBeGreaterThanOrEqual(440);
        expect(conv.usage?.byNode?.[step1Id]?.costUsd).toBeGreaterThanOrEqual(0.24 - 1e-6);
        expect(conv.usage?.byNode?.[step2Id]?.totalTokens).toBeGreaterThanOrEqual(390);
        const sumOfSteps = Object.values(conv.usage?.byNode ?? {}).reduce((sum, n) => sum + n.totalTokens, 0);
        expect(conv.usage?.totalTokens).toBe(sumOfSteps);
        const turns = (await chatService.getModelTurns(chatId)).turns;
        expect(turns.filter(t => t.node.nodeId === step1Id).length).toBeGreaterThanOrEqual(3);
        expect(turns.filter(t => t.node.nodeId === step2Id).length).toBeGreaterThanOrEqual(2);

        // 2. Usage & All numbers: steps, apps, tools, helpers, and single calls
        const today = todayIn(ownTimeZone());
        const allStats = await statisticsService.get(
          { range: { from: today, to: today }, modelIds: [model.id] },
          ['flows', 'nodes', 'apps', 'tools', 'subflows'],
        );
        expect(allStats.rankings.apps.find(r => r.id === 'usageapp')?.toolCalls).toBe(1);
        expect(allStats.rankings.tools.find(r => r.id.includes('lookup_fact'))?.toolCalls).toBe(1);
        expect(allStats.rankings.nodes.find(r => r.id === step1Id)?.nodeVisits).toBeGreaterThanOrEqual(1);
        expect(allStats.rankings.nodes.find(r => r.id === step2Id)?.nodeVisits).toBeGreaterThanOrEqual(1);

        // Both the saved Subflow helper AND the workflow helper ("Field Scout") must appear in Helpers (subflows)!
        const subflowStats = await statisticsService.get(
          { range: { from: today, to: today } },
          ['subflows'],
        );
        const savedHelperRow = subflowStats.rankings.subflows.find(r => r.id === helperAgent.id);
        const workflowHelperRow = subflowStats.rankings.subflows.find(r => r.name === `Field Scout ${tag}`);
        expect(savedHelperRow?.subflowCalls).toBe(1);
        expect(workflowHelperRow?.subflowCalls).toBe(1);

        // Single tool uses & Single calls of helpers
        const toolDetails = await statisticsService.getDetails({ range: { from: today, to: today } }, { kind: 'tools', limit: 50 });
        expect(toolDetails.rows.some(r => r.kind === 'tool' && r.toolId.includes('lookup_fact') && r.outcome === 'completed')).toBe(true);

        const helperDetails = await statisticsService.getDetails({ range: { from: today, to: today } }, { kind: 'subflows', limit: 50 });
        expect(helperDetails.rows.some(r => r.kind === 'subflow' && r.subflowId === helperAgent.id && r.outcome === 'completed')).toBe(true);
        expect(helperDetails.rows.some(r => r.kind === 'subflow' && r.subflowName === `Field Scout ${tag}` && r.outcome === 'completed')).toBe(true);

        // Restart FLUJO and verify everything still holds
        await restartFlujo();
        const afterRestart = await statisticsService.get({ range: { from: today, to: today } }, ['subflows', 'apps']);
        expect(afterRestart.rankings.apps.find(r => r.id === 'usageapp')?.toolCalls).toBe(1);
        expect(afterRestart.rankings.subflows.find(r => r.id === helperAgent.id)?.subflowCalls).toBe(1);
        expect(afterRestart.rankings.subflows.find(r => r.name === `Field Scout ${tag}`)?.subflowCalls).toBe(1);
      } finally {
        const toDelete: ThingToDelete[] = [];
        if (mainFlowId) toDelete.push({ id: mainFlowId, name: 'Two-Step Researcher', kind: 'agent' });
        if (helperFlowId) toDelete.push({ id: helperFlowId, name: 'Helper Specialist', kind: 'agent' });
        if (toDelete.length) await deleteThroughPage(toDelete).catch(() => undefined);
        await modelService.deleteModel(model.id).catch(() => undefined);
        for (const kind of ['flow', 'model']) {
          for (const entry of await trashService.list(kind).catch(() => [])) {
            await trashService.deleteForGood(entry.id).catch(() => undefined);
          }
        }
      }
    },
  },
  {
    what: 'compares two versions of an agent with a helper, checks Helpers columns on All numbers, paginates and searches renamed or duplicate-named AIs and agents, and deletes an AI, agent and agent with memory across a restart',
    state: 'two saved revisions of an agent calling a token-using helper, >12 AIs with duplicate names, an agent with memory whose inner runs roll up into one row, Trash (deleted) badges and permanent erasure',
    run: async () => {
      const tag = nextId('lifecycle');
      const createdModelIds: string[] = [];
      const createdFlowIds: string[] = [];
      let personaId: string | undefined;

      try {
        const primaryModel = await addModel({
          id: nextId('life-primary'),
          name: 'shared-model-name',
          displayName: `Twin Model ${tag}`,
          provider: 'litellm',
          adapter: 'openai',
          baseUrl: meteredAi.urlFor('priced'),
        });
        createdModelIds.push(primaryModel.id);

        const twinModel = await addModel({
          id: nextId('life-twin'),
          name: 'shared-model-name',
          displayName: `Twin Model ${tag}`,
          provider: 'openai',
          adapter: 'openai',
          baseUrl: meteredAi.urlFor('priced'),
        });
        createdModelIds.push(twinModel.id);

        // Add 10 more models so ranking has >10 rows for cursor pagination & search
        for (let i = 0; i < 10; i += 1) {
          const extra = await addModel({
            id: nextId(`life-extra-${i}`),
            name: `extra-gpt-${i}`,
            displayName: `Catalog Meter ${tag} #${i}`,
            provider: 'litellm',
            adapter: 'openai',
            baseUrl: meteredAi.urlFor('priced'),
          });
          createdModelIds.push(extra.id);
          meteredAi.when({
            match: `ping-extra-${tag}-${i}`,
            once: true,
            text: `Pong ${i}`,
            usage: { promptTokens: 20 + i, completionTokens: 5, totalTokens: 25 + i, costUsd: 0.01 },
          });
          await flujo.api().sendMessage(nextId(`extra-chat-${i}`), {
            clientId: 'e-1',
            text: `ping-extra-${tag}-${i}`,
            when: 'now',
            setup: aiSetup(extra),
          });
        }
        await flujo.rest();

        // Run both Twin Models so Usage disambiguates their identical displayName by service
        for (const [idx, m] of [primaryModel, twinModel].entries()) {
          meteredAi.when({
            match: `twin-ask-${tag}-${idx}`,
            once: true,
            text: `Twin reply ${idx}`,
            usage: { promptTokens: 50, completionTokens: 10, totalTokens: 60, costUsd: 0.03 },
          });
          await flujo.api().sendMessage(nextId(`twin-chat-${idx}`), {
            clientId: 'tw-1',
            text: `twin-ask-${tag}-${idx}`,
            when: 'now',
            setup: aiSetup(m),
          });
        }
        await flujo.rest();

        // Helper that genuinely uses 95 tokens, plus an agent saved in two versions (keepsVersion: true)
        const helper = newAgent(`Versioned Helper ${tag}`, {
          name: 'Assist',
          model: primaryModel,
          instructions: `Assist versioned agent ${tag}.`,
        });
        expect((await flowService.addFlow(helper)).success).toBe(true);
        createdFlowIds.push(helper.id);

        let v1 = newAgent(`Release Writer ${tag}`, {
          name: 'Draft',
          model: primaryModel,
          instructions: `Draft v1 for ${tag}.`,
        });
        const v1StepId = v1.nodes.find(n => n.data.type === 'process')!.id;
        v1 = addHelper(v1, v1StepId, helper);
        expect((await flowService.addFlow(v1)).success).toBe(true);
        createdFlowIds.push(v1.id);

        // Duplicate-named agent in a folder to verify folder disambiguation in rankings.flows
        const duplicateFolderAgent = {
          ...newAgent(`Release Writer ${tag}`, {
            name: 'Draft',
            model: primaryModel,
            instructions: `Folder twin agent ${tag}.`,
          }),
          folder: 'Editorial',
        };
        expect((await flowService.addFlow(duplicateFolderAgent)).success).toBe(true);
        createdFlowIds.push(duplicateFolderAgent.id);

        // Run Version 1 (calls helper using 95 tokens; v1 itself uses 150 + 150 = 300 tokens)
        meteredAi.when({
          match: `Assist versioned agent ${tag}.`,
          once: true,
          text: `Helper note ${tag}`,
          usage: { promptTokens: 75, completionTokens: 20, totalTokens: 95, costUsd: 0.04 },
        });
        meteredAi.when({
          match: `Draft v1 for ${tag}.`,
          once: true,
          chooseTools: offered => {
            const hTool = offered.find(n => n.startsWith('handoff_to_') && n.includes('versioned_helper'));
            expect(hTool).toBeDefined();
            return [{ name: hTool!, args: { prompt: `help-v1-${tag}`, task: `help-v1-${tag}` } }];
          },
          usage: { promptTokens: 120, completionTokens: 30, totalTokens: 150, costUsd: 0.07 },
        });
        meteredAi.when({
          match: `Draft v1 for ${tag}.`,
          once: true,
          chooseTools: offered => {
            const fin = offered.find(n => n.startsWith('handoff_to_') && n.includes('finish'));
            return fin ? [{ name: fin, args: {} }] : [];
          },
          text: `Finished v1 ${tag}.`,
          usage: { promptTokens: 125, completionTokens: 25, totalTokens: 150, costUsd: 0.07 },
        });
        await flujo.api().sendMessage(nextId('v1-chat'), {
          clientId: 'v1-1',
          text: `run-v1-${tag}`,
          when: 'now',
          setup: { answerer: { kind: 'agent', id: v1.id, name: v1.name }, apps: [], level: 'never' },
        });

        // Also run folder-twin agent once
        meteredAi.when({
          match: `Folder twin agent ${tag}.`,
          once: true,
          text: `Editorial twin done ${tag}.`,
          usage: { promptTokens: 40, completionTokens: 10, totalTokens: 50, costUsd: 0.02 },
        });
        await flujo.api().sendMessage(nextId('folder-twin-chat'), {
          clientId: 'ft-1',
          text: `run-ft-${tag}`,
          when: 'now',
          setup: { answerer: { kind: 'agent', id: duplicateFolderAgent.id, name: duplicateFolderAgent.name }, apps: [], level: 'never' },
        });
        await flujo.rest();

        // Save Version 2 of Release Writer with keepsVersion: true and run it (uses 120 tokens — fewer than v1's 300!)
        const savedV1 = (await flowService.readFlow(v1.id))!;
        const editedV2 = changeStep(savedV1, v1StepId, data =>
          withValues(data, { promptTemplate: `Draft v2 leaner for ${tag}.` }),
        );
        const savedV2 = await flowService.saveChanges(savedV1, editedV2, { keepsVersion: true });

        meteredAi.when({
          match: `Draft v2 leaner for ${tag}.`,
          once: true,
          chooseTools: offered => {
            const fin = offered.find(n => n.startsWith('handoff_to_') && n.includes('finish'));
            return fin ? [{ name: fin, args: {} }] : [];
          },
          text: `Finished v2 ${tag}.`,
          usage: { promptTokens: 100, completionTokens: 20, totalTokens: 120, costUsd: 0.05 },
        });
        await flujo.api().sendMessage(nextId('v2-chat'), {
          clientId: 'v2-1',
          text: `run-v2-${tag}`,
          when: 'now',
          setup: { answerer: { kind: 'agent', id: savedV2.id, name: savedV2.name }, apps: [], level: 'never' },
        });
        await flujo.rest();

        // Create and run an Agent with memory (Persona): inner flows roll up under persona's name & id
        const role = await rolesService.create({
          name: `Analyst Role ${tag}`,
          prompt: `Keep memory notes for ${tag}.`,
        });
        const createdPersona = await personasService.create({
          name: `Nora ${tag}`,
          mission: `Track metrics ${tag}`,
          roleVersionId: role.currentVersionId,
          interruptionPolicy: 'queue',
          appRefs: [],
          behaviorFlowRefs: [],
          idempotencyKey: randomUUID(),
          initialMemories: [{ content: `Baseline ${tag}` }],
        });
        personaId = createdPersona.persona.id;
        const allModels = await modelService.loadModels();
        const [currentPersonaAi] = aisOfAgent(await personasService.getComposition(personaId), allModels).keys();
        if (currentPersonaAi && currentPersonaAi !== primaryModel.id) {
          await changeAiOfAgent(personaId, currentPersonaAi, primaryModel, allModels);
        }
        const personaChat = nextId('nora-chat');
        await personasService.startConversation({
          id: personaChat,
          title: `Talk with Nora ${tag}`,
          flowId: null,
          personaTargetId: personaId,
          createdAt: Date.now(),
          updatedAt: Date.now(),
        });
        meteredAi.when({
          match: `nora-ask-${tag}`,
          once: true,
          text: `Nora recorded ${tag}.`,
          usage: { promptTokens: 85, completionTokens: 15, totalTokens: 100, costUsd: 0.05 },
        });
        await flujo.api().sendMessage(personaChat, {
          clientId: 'n-1',
          text: `nora-ask-${tag}`,
          when: 'now',
          setup: { answerer: { kind: 'memory', id: personaId, name: createdPersona.persona.name }, apps: [], level: 'never' },
        });
        await waitUntil(async () => {
          const snap = await chatService.getConversation(personaChat, { messageLimit: 20 }).catch(() => undefined);
          return Boolean(snap?.messages.some(m => m.role === 'assistant' && textOf(m).includes(`Nora recorded ${tag}`)));
        }, { waitingFor: 'Agent with memory Nora to answer', timeoutMs: 25_000 });
        await personasAtRest();
        await flushStatistics();

        const today = todayIn(ownTimeZone());

        // 1. All numbers -> Helpers view columns must NOT include 'tokens' (which would show 0 tokens for Versioned Helper even though it used 95 tokens!)
        const helperCheck = await statisticsService.get({ range: { from: today, to: today } }, ['subflows', 'flows']);
        const helperInFlows = helperCheck.rankings.flows.find(r => r.id === helper.id);
        const helperInSubflows = helperCheck.rankings.subflows.find(r => r.id === helper.id);
        expect(helperInFlows?.usage.totalTokens).toBe(95);
        expect(helperInSubflows?.subflowCalls).toBe(1);
        expect(helperInSubflows?.usage.totalTokens).toBe(0);
        expect(ALL_NUMBERS_VIEWS.helpers[0]!.columns).not.toContain('tokens');

        // 2. Compare two versions of Release Writer
        const revStats = await statisticsService.get(
          { range: { from: today, to: today }, flowIds: [v1.id] },
          ['revisions'],
        );
        expect(revStats.rankings.revisions.length).toBe(2);
        const [revSmaller, revLarger] = [...revStats.rankings.revisions].sort(
          (a, b) => a.usage.totalTokens - b.usage.totalTokens,
        );
        expect(revLarger!.usage.totalTokens).toBeGreaterThanOrEqual(300);
        expect(revSmaller!.usage.totalTokens).toBeGreaterThanOrEqual(120);
        const comparison = await statisticsService.compare(
          { range: { from: today, to: today }, flowIds: [v1.id] },
          {
            baselineRevisionIds: [revLarger!.id],
            candidateRevisionIds: [revSmaller!.id],
          },
        );
        expect(comparison.baseline.summary.usage.totalTokens).toBe(revLarger!.usage.totalTokens);
        expect(comparison.candidate.summary.usage.totalTokens).toBe(revSmaller!.usage.totalTokens);
        expect(comparison.warnings).toEqual(
          expect.arrayContaining(['insufficient_baseline_samples', 'insufficient_candidate_samples']),
        );
        const tokenDelta = comparison.deltas.find(d => d.metric === 'totalTokens');
        expect(tokenDelta?.absoluteDelta).toBe(revSmaller!.usage.totalTokens - revLarger!.usage.totalTokens);
        expect(tokenDelta?.absoluteDelta).toBeLessThan(0);

        // 3. Duplicate names disambiguated + >10 models paginated & searched + rename reflected live
        const twinStats = await statisticsService.get(
          { range: { from: today, to: today }, sort: { field: 'tokens', direction: 'desc' } },
          ['models', 'flows'],
        );
        const twinRows = twinStats.rankings.models.filter(r => r.id === primaryModel.id || r.id === twinModel.id);
        expect(twinRows).toHaveLength(2);
        expect(twinRows[0]!.name).not.toBe(twinRows[1]!.name);

        const folderTwinRows = twinStats.rankings.flows.filter(
          r => r.id === v1.id || r.id === duplicateFolderAgent.id,
        );
        expect(folderTwinRows).toHaveLength(2);
        expect(folderTwinRows[0]!.name).not.toBe(folderTwinRows[1]!.name);

        const page1Res = await fetch(
          `/api/statistics?${new URLSearchParams({
            view: 'ranking',
            dimension: 'models',
            from: today,
            to: today,
            timeZone: ownTimeZone(),
            sort: 'tokens',
            direction: 'desc',
            limit: '5',
          })}`,
        );
        expect(page1Res.status).toBe(200);
        const page1 = (await page1Res.json()) as { rows: Array<{ id: string }>; nextCursor?: string };
        expect(page1.rows).toHaveLength(5);
        expect(page1.nextCursor).toBeDefined();
        const page2 = await statisticsService.getRanking(
          { range: { from: today, to: today }, sort: { field: 'tokens', direction: 'desc' } },
          { dimension: 'models', cursor: page1.nextCursor },
        );
        expect(page2.rows.length).toBeGreaterThanOrEqual(7);
        expect(page2.rows.some(r => page1.rows.some(p => p.id === r.id))).toBe(false);

        // Rename primaryModel -> Usage immediately shows the new name and search finds it
        await modelService.updateModel({ ...primaryModel, displayName: `Renamed Meter ${tag}` });
        const searched = await statisticsService.getRanking(
          { range: { from: today, to: today } },
          { dimension: 'models', search: [`Renamed Meter ${tag}`] },
        );
        expect(searched.rows.map(r => r.id)).toEqual([primaryModel.id]);

        // 4. Agent with memory (Persona) rolled up into one row under Nora's name & filterable by flowIds: [personaId]
        const noraRow = twinStats.rankings.flows.find(r => r.id === personaId);
        expect(noraRow?.name).toBe(`Nora ${tag}`);
        expect(noraRow?.usage.totalTokens).toBeGreaterThanOrEqual(100);
        const filteredNora = await statisticsService.get(
          { range: { from: today, to: today }, flowIds: [personaId] },
          ['flows'],
        );
        expect(filteredNora.summary.usage.totalTokens).toBe(noraRow?.usage.totalTokens);

        // 5. Move AI, agent and Persona to Trash -> isGone: true; erase Persona for good -> anonymized but tokens kept
        await deleteThroughPage([
          { id: twinModel.id, name: 'Twin Model', kind: 'ai' },
          { id: duplicateFolderAgent.id, name: 'Release Writer', kind: 'agent' },
          { id: personaId, name: createdPersona.persona.name, kind: 'agent-with-memory' },
        ]);
        const afterTrash = await statisticsService.get({ range: { from: today, to: today } }, ['models', 'flows', 'personas']);
        expect(afterTrash.rankings.models.find(r => r.id === twinModel.id)?.isGone).toBe(true);
        expect(afterTrash.rankings.flows.find(r => r.id === duplicateFolderAgent.id)?.isGone).toBe(true);
        expect(afterTrash.rankings.personas.find(r => r.id === personaId)?.isGone).toBe(true);

        const personaTrash = (await trashService.list('persona')).find(item => item.itemId === personaId);
        expect(personaTrash).toBeDefined();
        await trashService.deleteForGood(personaTrash!.id);
        personaId = undefined;

        await restartFlujo();
        const afterErase = await statisticsService.get({ range: { from: today, to: today } }, ['personas', 'models']);
        expect(afterErase.rankings.personas.find(r => r.id === createdPersona.persona.id)).toBeUndefined();
        expect(afterErase.summary.usage.totalTokens).toBeGreaterThanOrEqual(afterTrash.summary.usage.totalTokens);
      } finally {
        if (personaId) {
          await deleteThroughPage([{ id: personaId, name: 'Nora', kind: 'agent-with-memory' }]).catch(() => undefined);
        }
        const flowTrash: ThingToDelete[] = createdFlowIds.map(id => ({ id, name: 'Agent', kind: 'agent' }));
        if (flowTrash.length) await deleteThroughPage(flowTrash).catch(() => undefined);
        for (const id of createdModelIds) await modelService.deleteModel(id).catch(() => undefined);
        for (const kind of ['persona', 'flow', 'model']) {
          for (const entry of await trashService.list(kind).catch(() => [])) {
            await trashService.deleteForGood(entry.id).catch(() => undefined);
          }
        }
      }
    },
  },
  {
    what: 'deletes an agent with memory to the trash, still sees it rolled up as one deleted agent on By agent and when filtering by it across a restart, then restores it',
    state: 'agent with memory whose owned core and behavior flows stay hidden from live agents while it waits in the trash',
    run: async () => {
      const tag = nextId('trashed-persona');
      const model = await addModel({
        id: nextId('vera-ai'),
        name: 'vera-gpt',
        displayName: `Vera Meter ${tag}`,
        provider: 'litellm',
        adapter: 'openai',
        baseUrl: meteredAi.urlFor('priced'),
      });
      let personaId: string | undefined;

      try {
        const role = await rolesService.create({
          name: `Archivist Role ${tag}`,
          prompt: `Keep archive notes for ${tag}.`,
        });
        const created = await personasService.create({
          name: `Vera ${tag}`,
          mission: `Archive reports ${tag}`,
          roleVersionId: role.currentVersionId,
          interruptionPolicy: 'queue',
          appRefs: [],
          behaviorFlowRefs: [],
          idempotencyKey: randomUUID(),
          initialMemories: [{ content: `Archive seed ${tag}` }],
        });
        personaId = created.persona.id;
        const allModels = await modelService.loadModels();
        const [currentAi] = aisOfAgent(await personasService.getComposition(personaId), allModels).keys();
        if (currentAi && currentAi !== model.id) {
          await changeAiOfAgent(personaId, currentAi, model, allModels);
        }

        const chatId = nextId('vera-chat');
        await personasService.startConversation({
          id: chatId,
          title: `Talk with Vera ${tag}`,
          flowId: null,
          personaTargetId: personaId,
          createdAt: Date.now(),
          updatedAt: Date.now(),
        });
        meteredAi.when({
          match: `vera-question-${tag}`,
          once: true,
          text: `Vera archived ${tag}.`,
          usage: { promptTokens: 110, completionTokens: 30, totalTokens: 140, costUsd: 0.07 },
        });
        await flujo.api().sendMessage(chatId, {
          clientId: 'v-1',
          text: `vera-question-${tag}`,
          when: 'now',
          setup: { answerer: { kind: 'memory', id: personaId, name: created.persona.name }, apps: [], level: 'never' },
        });
        await waitUntil(async () => {
          const snap = await chatService.getConversation(chatId, { messageLimit: 20 }).catch(() => undefined);
          return Boolean(snap?.messages.some(m => m.role === 'assistant' && textOf(m).includes(`Vera archived ${tag}`)));
        }, { waitingFor: 'Vera to answer', timeoutMs: 25_000 });
        await personasAtRest();
        await flushStatistics();

        const today = todayIn(ownTimeZone());
        const beforeTrash = await statisticsService.getUsage(
          { from: today, to: today },
          'flows',
          { field: 'tokens', direction: 'desc' },
        );
        const liveRow = beforeTrash.rows.find(r => r.id === personaId);
        expect(liveRow?.name).toBe(`Vera ${tag}`);
        expect(liveRow?.isGone).toBeUndefined();
        const tokensBefore = liveRow!.usage.totalTokens;
        expect(tokensBefore).toBeGreaterThanOrEqual(140);

        // Move Vera to Trash: By agent (flows) MUST still roll up her inner flows under personaId with isGone: true!
        await deleteThroughPage([{ id: personaId, name: created.persona.name, kind: 'agent-with-memory' }]);
        await flushStatistics();

        const checkWhileInTrash = async () => {
          const byAgent = await statisticsService.getUsage(
            { from: today, to: today },
            'flows',
            { field: 'tokens', direction: 'desc' },
          );
          const deletedRow = byAgent.rows.find(r => r.id === personaId);
          expect(deletedRow?.name).toBe(`Vera ${tag}`);
          expect(deletedRow?.isGone).toBe(true);
          expect(deletedRow?.usage.totalTokens).toBeGreaterThanOrEqual(tokensBefore);

          const filtered = await statisticsService.get(
            { range: { from: today, to: today }, flowIds: [personaId!] },
            ['flows'],
          );
          expect(filtered.summary.usage.totalTokens).toBe(deletedRow?.usage.totalTokens);
          expect(filtered.rankings.flows.find(r => r.id === personaId)?.isGone).toBe(true);

          const singleRuns = await statisticsService.getDetails(
            { range: { from: today, to: today }, flowIds: [personaId!] },
            { kind: 'runs', limit: 20 },
          );
          expect(singleRuns.rows.length).toBeGreaterThanOrEqual(1);
          expect(singleRuns.rows.every(r => r.kind === 'run' && r.flowName === `Vera ${tag}`)).toBe(true);
        };

        await checkWhileInTrash();
        await restartFlujo();
        await checkWhileInTrash();

        // Restore Vera from Trash -> live again (isGone cleared)
        const trashItem = (await trashService.list('persona')).find(item => item.itemId === personaId);
        expect(trashItem).toBeDefined();
        await trashService.restore(trashItem!.id);

        const afterRestore = await statisticsService.getUsage(
          { from: today, to: today },
          'flows',
          { field: 'tokens', direction: 'desc' },
        );
        const restoredRow = afterRestore.rows.find(r => r.id === personaId);
        expect(restoredRow?.name).toBe(`Vera ${tag}`);
        expect(restoredRow?.isGone).toBeUndefined();
      } finally {
        await personasAtRest().catch(() => undefined);
        if (personaId) {
          await deleteThroughPage([{ id: personaId, name: 'Vera', kind: 'agent-with-memory' }]).catch(() => undefined);
        }
        await modelService.deleteModel(model.id).catch(() => undefined);
        for (const kind of ['persona', 'model']) {
          for (const entry of await trashService.list(kind).catch(() => [])) {
            await trashService.deleteForGood(entry.id).catch(() => undefined);
          }
        }
      }
    },
  },
  {
    what: 'queries today, last month, custom days and a packed 400-day year across time zones, midnight, month rollover, DST clock changes, damaged JSONL and gzip tails, and pending spool replay across a restart',
    state: '400 days of packed statistics, work spanning midnight and November->December rollover, UTC / New York / Auckland / Kolkata time zones, spring & fall DST days, truncated .jsonl and .runs.jsonl.gz tails, and .pending.jsonl spool',
    run: async () => {
      const tag = nextId('calendar-resilience');
      const statsBackend = () =>
        flujo.part<typeof import('@/backend/services/statistics')>('backend/services/statistics');
      const statsFiles = () =>
        flujo.part<typeof import('@/backend/services/statistics/files')>('backend/services/statistics/files');

      const recordCompleteRun = (opts: {
        runId: string;
        startedAt: string;
        attempts: Array<{ at: string; tokens: number; costUsd?: number }>;
        finishedAt: string;
        modelId: string;
        flowId: string;
      }) => {
        const { createStatisticsEvent, recordStatisticsEvent } = statsBackend();
        const runCtx = {
          source: 'chat' as const,
          flow: { id: opts.flowId, name: `Calendar Agent ${tag}` },
          conversationId: `conv-${opts.runId}`,
          startedAt: opts.startedAt,
        };
        recordStatisticsEvent(createStatisticsEvent({
          type: 'run.started',
          timestamp: opts.startedAt,
          runId: opts.runId,
          source: 'chat',
          flow: runCtx.flow,
          conversationId: runCtx.conversationId,
        }));
        let total = 0;
        for (const [idx, att] of opts.attempts.entries()) {
          total += att.tokens;
          recordStatisticsEvent(createStatisticsEvent({
            type: 'model.attempt',
            timestamp: att.at,
            runId: opts.runId,
            run: runCtx,
            attemptId: `att-${opts.runId}-${idx}`,
            attempt: 1,
            model: { id: opts.modelId, name: `Calendar AI ${tag}` },
            provider: { id: 'openrouter', name: 'OpenRouter' },
            outcome: 'completed',
            durationMs: 25,
            usage: {
              inputTokens: Math.floor(att.tokens * 0.8),
              outputTokens: att.tokens - Math.floor(att.tokens * 0.8),
              totalTokens: att.tokens,
              ...(att.costUsd !== undefined ? { costUsd: att.costUsd } : {}),
            },
          }));
        }
        recordStatisticsEvent(createStatisticsEvent({
          type: 'run.finished',
          timestamp: opts.finishedAt,
          runId: opts.runId,
          source: 'chat',
          flow: runCtx.flow,
          outcome: 'completed',
          durationMs: Math.max(1, Date.parse(opts.finishedAt) - Date.parse(opts.startedAt)),
          usage: {
            inputTokens: Math.floor(total * 0.8),
            outputTokens: total - Math.floor(total * 0.8),
            totalTokens: total,
          },
        }));
      };

      const yearModelId = nextId('year-ai');
      const yearFlowId = nextId('year-flow');
      const crossModelId = nextId('cross-tz-ai');
      const crossFlowId = nextId('cross-tz-flow');
      const dstModelId = nextId('dst-ai');

      // 1. Seed 400 days of historical records (100 tokens/day = 40,000 tokens across >1 year)
      const baseEpoch = Date.UTC(2025, 8, 1, 12, 0, 0); // 2025-09-01T12:00:00Z -> 400 days through 2026-10-05
      for (let d = 0; d < 400; d += 1) {
        const ts = new Date(baseEpoch + d * 86_400_000).toISOString();
        recordCompleteRun({
          runId: `yr-${tag}-${d}`,
          startedAt: ts,
          attempts: [{ at: ts, tokens: 100 }],
          finishedAt: ts,
          modelId: yearModelId,
          flowId: yearFlowId,
        });
      }

      // 2. Work spanning midnight & month boundary: 2026-11-30T23:55Z -> 2026-12-01T00:10Z (200 + 300 = 500 tokens)
      recordCompleteRun({
        runId: `cross-${tag}`,
        startedAt: '2026-11-30T23:55:00.000Z',
        attempts: [
          { at: '2026-11-30T23:58:00.000Z', tokens: 200 },
          { at: '2026-12-01T00:05:00.000Z', tokens: 300 },
        ],
        finishedAt: '2026-12-01T00:10:00.000Z',
        modelId: crossModelId,
        flowId: crossFlowId,
      });

      // 3. DST clock-change days in America/New_York: spring-forward (2026-03-08, 23h day) & fall-back (2026-11-01, 25h day)
      recordCompleteRun({
        runId: `dst-spring-a-${tag}`,
        startedAt: '2026-03-08T06:30:00.000Z', // 01:30 EST (before 2am jump)
        attempts: [{ at: '2026-03-08T06:30:00.000Z', tokens: 111 }],
        finishedAt: '2026-03-08T06:31:00.000Z',
        modelId: dstModelId,
        flowId: crossFlowId,
      });
      recordCompleteRun({
        runId: `dst-spring-b-${tag}`,
        startedAt: '2026-03-08T07:30:00.000Z', // 03:30 EDT (after jump over 2am)
        attempts: [{ at: '2026-03-08T07:30:00.000Z', tokens: 222 }],
        finishedAt: '2026-03-08T07:31:00.000Z',
        modelId: dstModelId,
        flowId: crossFlowId,
      });
      recordCompleteRun({
        runId: `dst-fall-a-${tag}`,
        startedAt: '2026-11-01T05:30:00.000Z', // first 01:30 EDT
        attempts: [{ at: '2026-11-01T05:30:00.000Z', tokens: 150 }],
        finishedAt: '2026-11-01T05:31:00.000Z',
        modelId: dstModelId,
        flowId: crossFlowId,
      });
      recordCompleteRun({
        runId: `dst-fall-b-${tag}`,
        startedAt: '2026-11-01T06:30:00.000Z', // repeated 01:30 EST
        attempts: [{ at: '2026-11-01T06:30:00.000Z', tokens: 250 }],
        finishedAt: '2026-11-01T06:31:00.000Z',
        modelId: dstModelId,
        flowId: crossFlowId,
      });

      await flushStatistics();

      // Pack older finished days into .runs.jsonl.gz / .totals.jsonl.gz / .columns.gz and monthly rollups!
      const packed = await statsBackend().packStatistics();
      expect(packed.packed).toBeGreaterThanOrEqual(390);

      // 4. Damage the tail of a live .jsonl file AND a packed .runs.jsonl.gz file, plus seed .pending.jsonl spool!
      const dir = statsFiles().statisticsDir();
      const todayUtc = new Date().toISOString().slice(0, 10);
      recordCompleteRun({
        runId: `today-valid-${tag}`,
        startedAt: `${todayUtc}T01:00:00.000Z`,
        attempts: [{ at: `${todayUtc}T01:00:01.000Z`, tokens: 175 }],
        finishedAt: `${todayUtc}T01:00:02.000Z`,
        modelId: crossModelId,
        flowId: crossFlowId,
      });
      await flushStatistics();
      await fs.appendFile(statsFiles().recordsFile(dir, todayUtc), '{"schemaVersion":1,"type":"run.finished","truncated', 'utf8');
      await fs.appendFile(statsFiles().packedFile(dir, '2025-09-02'), Buffer.from([0x1f, 0x8b, 0x08, 0x00, 0xff]));

      const spoolAttempt = statsBackend().createStatisticsEvent({
        type: 'model.attempt',
        timestamp: `${todayUtc}T02:00:00.000Z`,
        runId: `spool-${tag}`,
        run: { source: 'chat', flow: { id: crossFlowId, name: 'Spool' }, conversationId: `conv-spool-${tag}` },
        attemptId: `att-spool-${tag}`,
        attempt: 1,
        model: { id: crossModelId, name: 'Spool AI' },
        provider: { id: 'openrouter', name: 'OpenRouter' },
        outcome: 'completed',
        durationMs: 10,
        usage: { inputTokens: 60, outputTokens: 15, totalTokens: 75 },
      });
      const spoolFinish = statsBackend().createStatisticsEvent({
        type: 'run.finished',
        timestamp: `${todayUtc}T02:00:01.000Z`,
        runId: `spool-${tag}`,
        source: 'chat',
        flow: { id: crossFlowId, name: 'Spool' },
        outcome: 'completed',
        durationMs: 10,
        usage: { inputTokens: 60, outputTokens: 15, totalTokens: 75 },
      });
      await fs.writeFile(`${dir}.pending.jsonl`, `${JSON.stringify(spoolAttempt)}\n${JSON.stringify(spoolFinish)}\n`, 'utf8');

      // Restart FLUJO and replay spooled pending events
      await restartFlujo();
      await statsBackend().replayStatisticsEvents();
      await flushStatistics();
      expect(await statsBackend().pendingStatisticsEventCount()).toBe(0);

      const queryTz = async (from: string, to: string, timeZone: string, modelId: string) => {
        const res = await fetch(
          `/api/statistics?${new URLSearchParams({ from, to, timeZone, modelId, rankings: 'models' })}`,
        );
        expect(res.status).toBe(200);
        return (await res.json()) as StatisticsAggregateResponse;
      };

      // Midnight & month boundary across UTC, New York (UTC-5), Auckland (UTC+13), and Kolkata (UTC+5:30)
      const utcNov30 = await queryTz('2026-11-30', '2026-11-30', 'UTC', crossModelId);
      const utcDec01 = await queryTz('2026-12-01', '2026-12-01', 'UTC', crossModelId);
      expect(utcNov30.summary.usage.totalTokens).toBe(200);
      expect(utcDec01.summary.usage.totalTokens).toBe(300);

      const nyNov30 = await queryTz('2026-11-30', '2026-11-30', 'America/New_York', crossModelId);
      const nyDec01 = await queryTz('2026-12-01', '2026-12-01', 'America/New_York', crossModelId);
      expect(nyNov30.summary.usage.totalTokens).toBe(500);
      expect(nyDec01.summary.usage.totalTokens).toBe(0);

      const aklDec01 = await queryTz('2026-12-01', '2026-12-01', 'Pacific/Auckland', crossModelId);
      const istDec01 = await queryTz('2026-12-01', '2026-12-01', 'Asia/Kolkata', crossModelId);
      expect(aklDec01.summary.usage.totalTokens).toBe(500);
      expect(istDec01.summary.usage.totalTokens).toBe(500);

      // DST spring-forward (111 + 222 = 333) and fall-back (150 + 250 = 400) in America/New_York
      const dstSpring = await queryTz('2026-03-08', '2026-03-08', 'America/New_York', dstModelId);
      const dstFall = await queryTz('2026-11-01', '2026-11-01', 'America/New_York', dstModelId);
      expect(dstSpring.summary.usage.totalTokens).toBe(333);
      expect(dstFall.summary.usage.totalTokens).toBe(400);

      // Damaged today.jsonl tail + replayed .pending.jsonl spool both yield exact 175 + 75 = 250 tokens
      const todayCheck = await queryTz(todayUtc, todayUtc, 'UTC', crossModelId);
      expect(todayCheck.summary.usage.totalTokens).toBe(250);

      // Packed 400-day year (including damaged 2025-09-02 .runs.jsonl.gz tail) + period presets & chart bar steps
      const allPeriod = periodNamed('all', todayUtc);
      const allYearRes = await queryTz(allPeriod.from, allPeriod.to, 'UTC', yearModelId);
      expect(allYearRes.summary.runs).toBe(400);
      expect(allYearRes.summary.usage.totalTokens).toBe(40_000);

      const monthPeriod = periodNamed('30', todayUtc);
      const yearPeriod = periodNamed('year', todayUtc);
      expect(barsOf(allYearRes.daily, monthPeriod).step).toBe('day');
      expect(barsOf(allYearRes.daily, yearPeriod).step).toBe('week');
      expect(barsOf(allYearRes.daily, periodOfDays('2027-01-15', '2025-09-01')!).step).toBe('month');

      // Reversed custom date range ("last month" Nov 2026) normalizes from <= to
      const lastMonthReversed = periodOfDays('2026-11-30', '2026-11-01')!;
      expect(lastMonthReversed).toEqual({ name: 'days', from: '2026-11-01', to: '2026-11-30' });
      const lastMonthNy = await queryTz(lastMonthReversed.from, lastMonthReversed.to, 'America/New_York', crossModelId);
      expect(lastMonthNy.summary.usage.totalTokens).toBe(500);
    },
  },
  {
    what: 'chats with a silent AI, a local AI on this computer, an unpriced AI, a retried 429 and empty-reply AI, a cut-off answer, and a stopped chat, comparing Chat Details and Usage across a restart',
    state: 'silent provider omitting usage, Ollama local model, unpriced API model, transient HTTP 429 without error code + empty-answer steering retry, max-tokens cut-off answer, and user-cancelled turn',
    run: async () => {
      const tag = nextId('provider-states');
      const createdModelIds: string[] = [];

      try {
        const silentModel = await addModel({
          id: nextId('silent-ai'),
          name: 'silent-gpt',
          displayName: `Silent AI ${tag}`,
          provider: 'litellm',
          adapter: 'openai',
          baseUrl: meteredAi.urlFor('silent'),
        });
        createdModelIds.push(silentModel.id);

        const localModel = await addModel({
          id: nextId('local-ollama'),
          name: 'llama3.2:latest',
          displayName: `Local Llama ${tag}`,
          provider: 'ollama',
          adapter: 'openai',
          ApiKey: '',
          baseUrl: meteredAi.urlFor('ollama'),
        });
        createdModelIds.push(localModel.id);

        const unpricedModel = await addModel({
          id: nextId('unpriced-ai'),
          name: 'unpriced-gpt',
          displayName: `Unpriced API ${tag}`,
          provider: 'litellm',
          adapter: 'openai',
          baseUrl: meteredAi.urlFor('unpriced'),
        });
        createdModelIds.push(unpricedModel.id);

        const flakyModel = await addModel({
          id: nextId('flaky-ai'),
          name: 'flaky-gpt',
          displayName: `Flaky Meter ${tag}`,
          provider: 'litellm',
          adapter: 'openai',
          baseUrl: meteredAi.urlFor('priced'),
        });
        createdModelIds.push(flakyModel.id);

        // 1. Silent AI (says no numbers): Chat Details & Usage both report "not reported", never 0!
        const silentChat = nextId('silent-chat');
        await flujo.api().sendMessage(silentChat, {
          clientId: 'sil-1',
          text: `ask-silent-${tag}`,
          when: 'now',
          setup: aiSetup(silentModel),
        });
        await flujo.rest();

        const silentConv = await chatService.getConversation(silentChat, { messageLimit: 5 });
        expect(silentConv.usage?.totalTokens).toBe(0);
        expect(silentConv.usage?.unreportedCalls).toBe(1);
        expect(summarizeTokenMeter(silentConv.usage!).processedTotalTokens).toBe(0);

        // 2. Local Ollama AI on this computer (billing: 'local', cost: undefined) & unpriced API AI (billing: 'api', cost: undefined)
        meteredAi.when({
          match: `ask-local-${tag}`,
          once: true,
          text: `Local answer ${tag}`,
          usage: { promptTokens: 90, completionTokens: 30, totalTokens: 120, costUsd: 0.99 },
        });
        await flujo.api().sendMessage(nextId('local-chat'), {
          clientId: 'loc-1',
          text: `ask-local-${tag}`,
          when: 'now',
          setup: aiSetup(localModel),
        });

        meteredAi.when({
          match: `ask-unpriced-${tag}`,
          once: true,
          text: `Unpriced answer ${tag}`,
          usage: { promptTokens: 80, completionTokens: 25, totalTokens: 105, costUsd: 0.88 },
        });
        await flujo.api().sendMessage(nextId('unpriced-chat'), {
          clientId: 'unp-1',
          text: `ask-unpriced-${tag}`,
          when: 'now',
          setup: aiSetup(unpricedModel),
        });
        await flujo.rest();

        // 3. Request tried again: 3x HTTP 429 (without error.code/error.type, exhausting SDK internal retries so FLUJO's retry loop observes HTTP 429!) + empty answer nudged (empty_reply_retry) -> 200!
        for (let attempt = 0; attempt < 3; attempt += 1) {
          meteredAi.when({
            match: `retry-me-${tag}`,
            once: true,
            status: 429,
            omitErrorCode: true,
            errorMessage: 'Too many requests right now',
          });
        }
        meteredAi.when({
          match: `retry-me-${tag}`,
          once: true,
          text: '',
          usage: { promptTokens: 40, completionTokens: 0, totalTokens: 40, costUsd: 0.02 },
        });
        meteredAi.when({
          match: `retry-me-${tag}`,
          once: true,
          text: `Recovered after 429 and empty nudge ${tag}`,
          usage: { promptTokens: 110, completionTokens: 30, totalTokens: 140, costUsd: 0.07 },
        });
        const retryChat = nextId('retry-chat');
        await flujo.api().sendMessage(retryChat, {
          clientId: 'ret-1',
          text: `retry-me-${tag}`,
          when: 'now',
          setup: aiSetup(flakyModel),
        });
        await flujo.rest();

        const retryConv = await chatService.getConversation(retryChat, { messageLimit: 10 });
        expect(retryConv.messages.some(m => m.role === 'assistant' && textOf(m).includes('Recovered after 429'))).toBe(true);

        // Cut-off answer (finish_reason: 'length')
        meteredAi.when({
          match: `cutoff-me-${tag}`,
          once: true,
          text: `Half of an essay that hit max_tokens ${tag}`,
          finishReason: 'length',
          usage: { promptTokens: 70, completionTokens: 50, totalTokens: 120, costUsd: 0.06 },
        });
        const cutoffChat = nextId('cutoff-chat');
        await flujo.api().sendMessage(cutoffChat, {
          clientId: 'cut-1',
          text: `cutoff-me-${tag}`,
          when: 'now',
          setup: aiSetup(flakyModel),
        });
        await flujo.rest();

        const cutoffConv = await chatService.getConversation(cutoffChat, { messageLimit: 10 });
        const cutoffMsg = cutoffConv.messages.find(m => m.role === 'assistant');
        expect(cutoffMsg?.cutOff).toBe('length');
        expect(cutoffConv.usage?.totalTokens).toBe(120);

        // 4. Stopped chat (cancelled): increments cancelled without lowering workedShare!
        const stopChatId = nextId('stop-chat');
        flujo.ai.thinks = true;
        await flujo.api().sendMessage(stopChatId, {
          clientId: 'stp-1',
          text: `stop-me-${tag}`,
          when: 'after',
          setup: { answerer: { kind: 'ai', id: 'played', name: 'played' }, apps: [], level: 'never' },
        });
        await waitUntil(() => flujo.ai.isThinkingAbout(`stop-me-${tag}`), {
          waitingFor: 'played AI to start thinking before stop',
          timeoutMs: 15_000,
        });
        await flujo.api().stopChat(stopChatId, { messages: ['stp-1'] });
        flujo.ai.thinks = false;
        flujo.ai.finishAll();
        await flujo.rest();
        await flushStatistics();

        await restartFlujo();

        const today = todayIn(ownTimeZone());
        const usage = await statisticsService.getUsage(
          { from: today, to: today },
          'models',
          { field: 'tokens', direction: 'desc' },
        );
        const silentRow = usage.rows.find(r => r.id === silentModel.id)!;
        expect(silentRow).toBeDefined();
        expect(silentRow.usage.totalTokens).toBe(0);
        expect(silentRow.usage.unreportedCalls).toBeGreaterThanOrEqual(1);
        expect(isNotReported(silentRow.usage)).toBe(true);

        const localRow = usage.rows.find(r => r.id === localModel.id)!;
        expect(localRow.billing).toBe('local');
        expect(localRow.cost).toBeUndefined();
        expect(localRow.usage.totalTokens).toBeGreaterThanOrEqual(120);

        const unpricedRow = usage.rows.find(r => r.id === unpricedModel.id)!;
        expect(unpricedRow.billing).toBe('api');
        expect(unpricedRow.cost).toBeUndefined();
        expect(unpricedRow.usage.totalTokens).toBeGreaterThanOrEqual(105);

        const flakyStats = await statisticsService.get(
          { range: { from: today, to: today }, modelIds: [flakyModel.id] },
          ['models'],
        );
        expect(flakyStats.summary.providerErrors).toBeGreaterThanOrEqual(1);
        expect(flakyStats.summary.errorClasses.rate_limit).toBeGreaterThanOrEqual(1);
        expect(flakyStats.summary.steering?.empty_reply_retry).toBeGreaterThanOrEqual(1);

        const overallStats = await statisticsService.get({ range: { from: today, to: today } }, []);
        expect(overallStats.summary.cancelled).toBeGreaterThanOrEqual(1);
        expect(workedShare(overallStats.summary)).toBe(
          overallStats.summary.successes
            / (overallStats.summary.successes + overallStats.summary.errors + overallStats.summary.capped),
        );
      } finally {
        flujo.ai.thinks = false;
        flujo.ai.finishAll();
        for (const id of createdModelIds) await modelService.deleteModel(id).catch(() => undefined);
        for (const entry of await trashService.list('model').catch(() => [])) {
          await trashService.deleteForGood(entry.id).catch(() => undefined);
        }
      }
    },
  },
  {
    what: 'signs in with a subscription plan shared by two AIs, reaches its 0% limit, keeps the last reading across a failed refresh, and sees 100% left again an hour later across a restart',
    state: 'two subscription-plan models sharing one account login whose 5-hour window hits 0%, fails one refresh, expires after an hour, and refills to 100%',
    run: async () => {
      const tag = nextId('plan-limit');
      const createdModelIds: string[] = [];
      const refreshPlan = async (modelIds: string[]): Promise<WorkspaceAllowance> => {
        const res = await fetch('/api/model/allowance', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ modelIds }),
        });
        expect(res.status).toBe(200);
        return (await res.json()) as WorkspaceAllowance;
      };
      const readPlan = async (): Promise<WorkspaceAllowance> => {
        const res = await fetch('/api/model/allowance');
        expect(res.status).toBe(200);
        return (await res.json()) as WorkspaceAllowance;
      };

      try {
        const sonnet = await addModel({
          id: nextId('plan-sonnet'),
          name: 'claude-sonnet-4-6',
          displayName: `Plan Sonnet ${tag}`,
          provider: 'claude-subscription',
          adapter: 'claude-cli',
          ApiKey: 'sk-ant-oat01-played-plan-token',
          baseUrl: '',
        });
        createdModelIds.push(sonnet.id);

        const opus = await addModel({
          id: nextId('plan-opus'),
          name: 'claude-opus-4-6',
          displayName: `Plan Opus ${tag}`,
          provider: 'claude-subscription',
          adapter: 'claude-cli',
          ApiKey: 'sk-ant-oat01-played-plan-token',
          baseUrl: '',
        });
        createdModelIds.push(opus.id);

        // 1. Fresh plan reading: 72% left on 5-hour window, 41% left on 7-day window -> tightest is 41% ('ok')
        claudePlanState.failUsage = false;
        claudePlanState.fiveHourUtil = 28;
        claudePlanState.fiveHourResetsAt = new Date(Date.now() + 60 * 60_000).toISOString();
        claudePlanState.sevenDayUtil = 59;
        claudePlanState.calls.length = 0;

        const initialSnap = await refreshPlan([sonnet.id, opus.id]);
        const initialRows = initialSnap.models.filter(m => m.modelId === sonnet.id || m.modelId === opus.id);
        expect(initialRows).toHaveLength(2);
        for (const row of initialRows) {
          expect(row.billing).toBe('subscription');
          expect(isSubscriptionAllowance(row)).toBe(true);
          expect(row.status).toBe('available');
        }
        expect(initialRows[0]!.accountGroup).toBeDefined();
        expect(initialRows[0]!.accountGroup).toBe(initialRows[1]!.accountGroup);

        const groupedInitial = groupAllowances(initialRows, Date.now());
        expect(groupedInitial).toHaveLength(1);
        expect(tightestLimit(groupedInitial[0]!)?.remainingPercent).toBe(41);
        expect(allowanceLevel(41)).toBe('ok');

        // Chat while plan has plenty left -> background chat naming runs normally
        const okChat = nextId('plan-ok-chat');
        await flujo.api().sendMessage(okChat, {
          clientId: 'pok-1',
          text: `Plan question with quota ${tag}`,
          when: 'now',
          setup: aiSetup(sonnet),
        });
        await flujo.rest();
        await flushStatistics();
        expect(claudePlanState.calls.some(c => !c.isNaming)).toBe(true);
        expect(claudePlanState.calls.some(c => c.isNaming)).toBe(true);

        const today = todayIn(ownTimeZone());
        const usageToday = await statisticsService.getUsage(
          { from: today, to: today },
          'models',
          { field: 'tokens', direction: 'desc' },
        );
        const sonnetUsage = usageToday.rows.find(r => r.id === sonnet.id)!;
        expect(sonnetUsage).toBeDefined();
        expect(sonnetUsage.billing).toBe('subscription');
        expect(sonnetUsage.cost).toBeUndefined();
        expect(sonnetUsage.usage.totalTokens).toBeGreaterThan(0);

        // 2. Plan reaches 0% left ('critical') -> background chat naming is skipped so remaining quota is not wasted
        claudePlanState.fiveHourUtil = 100;
        claudePlanState.fiveHourResetsAt = new Date(Date.now() + 60 * 60_000).toISOString();
        const zeroSnap = await refreshPlan([sonnet.id, opus.id]);
        const zeroRows = zeroSnap.models.filter(m => m.modelId === sonnet.id || m.modelId === opus.id);
        const groupedZero = groupAllowances(zeroRows, Date.now());
        expect(groupedZero).toHaveLength(1);
        expect(tightestLimit(groupedZero[0]!)?.remainingPercent).toBe(0);
        expect(allowanceLevel(0)).toBe('critical');

        claudePlanState.calls.length = 0;
        const criticalChat = nextId('plan-crit-chat');
        await flujo.api().sendMessage(criticalChat, {
          clientId: 'pcrit-1',
          text: `Plan question at zero ${tag}`,
          when: 'now',
          setup: aiSetup(sonnet),
        });
        await flujo.rest();
        expect(claudePlanState.calls.some(c => !c.isNaming)).toBe(true);
        expect(claudePlanState.calls.some(c => c.isNaming)).toBe(false);

        // 3. Transient refresh failure preserves the last known 0% reading while flagging refreshFailed
        claudePlanState.failUsage = true;
        const failedSnap = await refreshPlan([sonnet.id, opus.id]);
        const failedRows = failedSnap.models.filter(m => m.modelId === sonnet.id || m.modelId === opus.id);
        expect(failedRows[0]!.refreshFailed).toBe(true);
        expect(tightestLimit(failedRows[0]!)?.remainingPercent).toBe(0);

        // 4. An hour later: expired 5-hour window drops to null until refreshed, then shows 100% left again
        advanceClockForward(65 * 60_000);
        const expiredWindows = currentAllowanceWindows(zeroRows[0]!.windows, Date.now());
        const fiveHourExpired = expiredWindows.find(w => w.id === 'five_hour' || w.id.includes('5'));
        expect(fiveHourExpired?.remainingPercent).toBeNull();

        claudePlanState.failUsage = false;
        claudePlanState.fiveHourUtil = 0;
        claudePlanState.fiveHourResetsAt = new Date(Date.now() + 5 * 3600_000).toISOString();
        claudePlanState.sevenDayUtil = 0;
        const refilledSnap = await refreshPlan([sonnet.id, opus.id]);
        const refilledRows = refilledSnap.models.filter(m => m.modelId === sonnet.id || m.modelId === opus.id);
        const groupedRefilled = groupAllowances(refilledRows, Date.now());
        expect(groupedRefilled).toHaveLength(1);
        expect(groupedRefilled[0]!.refreshFailed).toBeFalsy();
        expect(tightestLimit(groupedRefilled[0]!)?.remainingPercent).toBe(100);
        expect(allowanceLevel(100)).toBe('ok');

        // 5. Restart FLUJO -> passive GET still identifies both models as subscription-plan models
        await restartFlujo();
        const afterRestart = await readPlan();
        const afterRows = afterRestart.models.filter(m => m.modelId === sonnet.id || m.modelId === opus.id);
        expect(afterRows).toHaveLength(2);
        for (const row of afterRows) {
          expect(row.billing).toBe('subscription');
          expect(isSubscriptionAllowance(row)).toBe(true);
        }
      } finally {
        claudePlanState.failUsage = false;
        for (const id of createdModelIds) await modelService.deleteModel(id).catch(() => undefined);
        for (const entry of await trashService.list('model').catch(() => [])) {
          await trashService.deleteForGood(entry.id).catch(() => undefined);
        }
      }
    },
  },
  {
    what: 'sets a monthly spending amount without and with automations rest, reaches it, closes the notice, raises it, rolls into the next month, and takes it away across restarts',
    state: 'fresh calendar month combining a local AI at $0 and a priced AI crossing $1.00 and $2.50 limits before rolling into the 1st of next month',
    run: async () => {
      const tag = nextId('month-budget');
      const createdModelIds: string[] = [];
      let createdAutomationId: string | undefined;

      // Move forward into a fresh calendar month so earlier rows' dollar amounts do not mix in
      const nowDate = new Date();
      const freshMonthMs = Date.UTC(nowDate.getUTCFullYear(), nowDate.getUTCMonth() + 2, 3, 12, 0, 0);
      if (freshMonthMs > Date.now()) {
        advanceClockForward(freshMonthMs - Date.now());
      }

      const readMonth = async (): Promise<MonthSpending> => {
        const res = await fetch(monthSpendingAddress());
        expect(res.status).toBe(200);
        return (await res.json()) as MonthSpending;
      };

      try {
        meteredAi.namingUsage = null;
        const pricedModel = await addModel({
          id: nextId('budget-priced-ai'),
          name: 'openrouter/budget-pro',
          displayName: `Budget Pro ${tag}`,
          provider: 'openrouter',
          adapter: 'openai',
          baseUrl: meteredAi.urlFor('budget'),
        });
        createdModelIds.push(pricedModel.id);

        const localPort = new URL(meteredAi.origin).port;
        const localModel = await addModel({
          id: nextId('budget-local-ai'),
          name: 'llama3.2:latest',
          displayName: `Budget Local ${tag}`,
          provider: 'ollama',
          adapter: 'openai',
          ApiKey: '',
          baseUrl: `http://127.0.0.1:${localPort}/ollama-budget/v1`,
        });
        createdModelIds.push(localModel.id);

        const quietHour = (new Date().getHours() + 12) % 24;
        const autoDraft = {
          ...automationDraftOf(),
          ...doneBy({ kind: 'ai', id: pricedModel.id, name: pricedModel.displayName || pricedModel.name }, automationDraftOf()),
          trigger: { type: 'schedule' as const, cron: `0 ${quietHour} * * *` },
          prompt: `budget-auto-${tag}`,
        };
        const createdAuto = await plannedExecutionsService.create(automationInputOf(autoDraft, `Budget Auto ${tag}`));
        expect(createdAuto.success).toBe(true);
        createdAutomationId = createdAuto.execution!.id;

        // 1. Fresh month starts at $0 with no limit set
        await saveMonthAmount({ usd: null });
        const initial = await readMonth();
        const activeMonth = initial.month;
        expect(initial.usd).toBe(0);
        expect(initial.amount).toBeUndefined();
        expect(initial.isForYou).toBe(true);

        // 2. Set $1.00 per month WITHOUT "automations rest"
        const configured = await saveMonthAmount({ usd: 1.0 });
        expect(configured.amount).toMatchObject({ usd: 1.0, timeZone: ownTimeZone() });
        expect(configured.amount?.pausesAutomations).toBeUndefined();

        // Local AI on this computer adds tokens without adding estimated dollar spending
        meteredAi.when({
          match: `local-free-${tag}`,
          once: true,
          text: `Local answer ${tag}`,
          usage: { promptTokens: 90, completionTokens: 30, totalTokens: 120 },
        });
        await flujo.api().sendMessage(nextId('budget-local-chat'), {
          clientId: 'bl-1',
          text: `local-free-${tag}`,
          when: 'now',
          setup: aiSetup(localModel),
        });
        await flujo.rest();
        await flushStatistics();
        expect((await readMonth()).usd).toBe(0);

        // Spend $0.40 -> below $1.00 limit, no notice
        const budgetChat = nextId('budget-priced-chat');
        meteredAi.when({
          match: `spend-040-${tag}`,
          once: true,
          text: `Spent forty cents ${tag}`,
          usage: { promptTokens: 100, completionTokens: 25, totalTokens: 125, costUsd: 0.4 },
        });
        await flujo.api().sendMessage(budgetChat, {
          clientId: 'bp-1',
          text: `spend-040-${tag}`,
          when: 'now',
          setup: aiSetup(pricedModel),
        });
        await flujo.rest();
        await flushStatistics();
        const afterForty = await readMonth();
        expect(afterForty.usd).toBeCloseTo(0.4, 6);
        expect(afterForty.isNews).toBeUndefined();

        // Spend $0.90 more ($1.30 total >= $1.00) -> notice appears, automations do NOT rest
        meteredAi.when({
          match: `spend-090-${tag}`,
          once: true,
          text: `Spent ninety cents ${tag}`,
          usage: { promptTokens: 150, completionTokens: 50, totalTokens: 200, costUsd: 0.9 },
        });
        await flujo.api().sendMessage(budgetChat, {
          clientId: 'bp-2',
          text: `spend-090-${tag}`,
          when: 'now',
        });
        await flujo.rest();
        await flushStatistics();

        await waitUntil(async () => (await readMonth()).isNews === true, {
          waitingFor: 'monthly spending notice after crossing $1.00',
        });
        const crossedNoPause = await readMonth();
        expect(crossedNoPause.usd).toBeCloseTo(1.3, 6);
        expect(crossedNoPause.isNews).toBe(true);
        expect((await plannedExecutionsService.list({ throwOnError: true })).paused).toBe(false);

        // Close the notice and restart FLUJO -> stays closed across restart
        const dismissed = await closeMonthNote();
        expect(dismissed.isNews).toBeUndefined();
        await restartFlujo();
        meteredAi.namingUsage = null;
        const afterDismissRestart = await readMonth();
        expect(afterDismissRestart.usd).toBeCloseTo(1.3, 6);
        expect(afterDismissRestart.isNews).toBeUndefined();

        // 3. Enable "automations rest" at $1.00 -> since $1.30 is already spent, automations rest immediately
        await saveMonthAmount({ usd: 1.0, pausesAutomations: true });
        const restingNow = await plannedExecutionsService.list({ throwOnError: true });
        expect(restingNow.paused).toBe(true);
        expect(restingNow.goesOnAt).toBeDefined();

        // 4. Raise the monthly amount to $2.50 -> automations wake up and notice clears
        const raised = await saveMonthAmount({ usd: 2.5, pausesAutomations: true });
        expect(raised.isNews).toBeUndefined();
        const resumedList = await plannedExecutionsService.list({ throwOnError: true });
        expect(resumedList.paused).toBe(false);
        expect(resumedList.goesOnAt).toBeUndefined();

        // 5. Spend $1.50 more ($2.80 total >= $2.50) -> notice appears and automations rest again across a restart
        meteredAi.when({
          match: `spend-150-${tag}`,
          once: true,
          text: `Spent one fifty ${tag}`,
          usage: { promptTokens: 200, completionTokens: 60, totalTokens: 260, costUsd: 1.5 },
        });
        await flujo.api().sendMessage(budgetChat, {
          clientId: 'bp-3',
          text: `spend-150-${tag}`,
          when: 'now',
        });
        await flujo.rest();
        await flushStatistics();

        await waitUntil(async () => (await plannedExecutionsService.list({ throwOnError: true })).paused === true, {
          waitingFor: 'automations to rest after crossing raised $2.50 amount',
        });
        await restartFlujo();
        const restingAfterRestart = await plannedExecutionsService.list({ throwOnError: true });
        expect(restingAfterRestart.paused).toBe(true);
        expect(restingAfterRestart.goesOnAt).toBeDefined();
        expect((await readMonth()).isNews).toBe(true);

        // 6. Cross into the 1st of the next calendar month -> spending resets to $0 and automations resume by themselves
        const resumeMs = Date.parse(restingAfterRestart.goesOnAt!);
        expect(Number.isFinite(resumeMs)).toBe(true);
        if (resumeMs >= Date.now()) {
          advanceClockForward(resumeMs - Date.now() + 60_000);
        }
        const nextMonthState = await readMonth();
        expect(nextMonthState.month > activeMonth).toBe(true);
        expect(nextMonthState.usd).toBe(0);
        expect(nextMonthState.isNews).toBeUndefined();
        expect(nextMonthState.amount?.usd).toBe(2.5);
        expect((await plannedExecutionsService.list({ throwOnError: true })).paused).toBe(false);

        // 7. Take the monthly spending amount away and restart -> stays removed
        const cleared = await saveMonthAmount({ usd: null });
        expect(cleared.amount).toBeUndefined();
        await restartFlujo();
        const afterClearRestart = await readMonth();
        expect(afterClearRestart.amount).toBeUndefined();
        expect(afterClearRestart.isNews).toBeUndefined();
        expect((await plannedExecutionsService.list({ throwOnError: true })).paused).toBe(false);
      } finally {
        await saveMonthAmount({ usd: null }).catch(() => undefined);
        if (createdAutomationId) {
          await deleteThroughPage([{ id: createdAutomationId, name: 'Budget Auto', kind: 'automation' }]).catch(() => undefined);
        }
        for (const id of createdModelIds) await modelService.deleteModel(id).catch(() => undefined);
        for (const kind of ['automation', 'model']) {
          for (const entry of await trashService.list(kind).catch(() => [])) {
            await trashService.deleteForGood(entry.id).catch(() => undefined);
          }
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
