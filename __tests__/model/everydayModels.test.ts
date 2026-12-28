/**
 * What a person does on an ordinary day with AI models, usage, settings, shared values,
 * passwords, and the first start: the page's own code and services against the real
 * FLUJO server, real routes, real runs, real files, and restarts in between.
 */
import fs from 'node:fs/promises';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { v4 as uuid } from 'uuid';
import { answererOfAi } from '@/frontend/chat/setup/answerers';
import { signingInAgain } from '@/frontend/chat/setup/connecting';
import { everybody, memberOf, readyPlan } from '@/frontend/chat/setup/meeting/plan';
import { createSetupServices } from '@/frontend/chat/setup/services';
import { aisOfAgent, changeAiOfAgent } from '@/frontend/components/AgentWithMemory/agentAis';
import { newAgent } from '@/frontend/components/Agents/create/newAgent';
import { aisOfSteps, changeAis, takeBackAis, type ChangedAgent } from '@/frontend/components/Agents/steps/changeAis';
import {
  draftOf as automationDraftOf,
  inputOf as automationInputOf,
  newStart,
} from '@/frontend/components/automations/form/automationDraft';
import {
  changesOf,
  draftOf,
  withSharedKey,
  withTypedKey,
} from '@/frontend/components/models/page/connectionDraft';
import { placedNextTo } from '@/frontend/components/models/page/modelOrder';
import { stateOf } from '@/frontend/components/models/page/modelState';
import { ModelsStore } from '@/frontend/components/models/page/modelsStore';
import { readUiPreference, writeUiPreference } from '@/frontend/hooks/useUiPreference';
import { translate } from '@/frontend/i18n/messages';
import { LOCALE_STORAGE_KEY } from '@/frontend/i18n/locales';
import { deletionsService } from '@/frontend/services/deletions';
import { flowService } from '@/frontend/services/flow';
import { modelService } from '@/frontend/services/model';
import { personasService } from '@/frontend/services/personas';
import { plannedExecutionsService } from '@/frontend/services/plannedExecutions';
import { rolesService } from '@/frontend/services/roles';
import { changeSharedValues, ValuesChanged } from '@/frontend/services/sharedValues';
import { ownTimeZone, statisticsService, todayIn } from '@/frontend/services/statistics';
import {
  closeMonthNote,
  monthSpendingAddress,
  saveMonthAmount,
} from '@/frontend/services/statistics/monthSpending';
import { request } from '@/frontend/utils/request';
import { DEFAULT_FLUJO_AGENT_ID } from '@/shared/flujoAgent';
import type { ChatSetup } from '@/shared/types/chatPage';
import type { Deletion, ThingToDelete } from '@/shared/types/deletion';
import { MASKED_API_KEY } from '@/shared/types/constants';
import type { Model } from '@/shared/types/model';
import { modelApiName } from '@/shared/types/model/apiName';
import { answersNewChats, canAnswerChats, newChatAiOf } from '@/shared/types/model/newChats';
import type { MonthSpending } from '@/shared/types/monthAmount';
import { StorageKey, type Settings } from '@/shared/types/storage';
import type { ShownValues } from '@/shared/types/storage/globalValues';
import { CHAT_NAME_INSTRUCTION } from '@/utils/shared/conversationTitle';
import { modelUsage } from '@/utils/shared/whereUsed';
import { RealChatServer } from '../helpers/realChatServer';
import { SelfHostedServerStandIn, STAND_IN_MODEL } from '../helpers/selfHostedServerStandIn';
import { waitUntil } from '../helpers/waitFor';

jest.setTimeout(120_000);

interface ProviderCall {
  path: string;
  auth: string | undefined;
  model?: string;
  messages?: unknown[];
  stream?: boolean;
  temperature?: number;
  reasoningEffort?: string;
}

interface CustomTurn {
  status?: number;
  headers?: Record<string, string>;
  errorBody?: unknown;
  content?: string | null;
  reasoningContent?: string;
  toolCalls?: Array<{ id: string; type: 'function'; function: { name: string; arguments: string } }>;
}

const ONE_PIXEL_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);

class KeyCheckedProvider {
  readonly calls: ProviderCall[] = [];
  validKeys = new Set<string>(['sk-live-good']);
  requireAuth = true;
  supportsTools = true;
  costUsd: number | undefined;
  statusOverride: { status: number; message: string; code?: string; headers?: Record<string, string> } | undefined;
  readonly scriptedByModel = new Map<string, CustomTurn[]>();
  holdMatches: string | undefined;
  private held: Array<{ text: string; release: (reply?: string) => void }> = [];
  baseUrl = '';
  private server!: Server;

  async start(): Promise<void> {
    this.server = createServer((req, res) => void this.handle(req, res));
    await new Promise<void>(resolve => this.server.listen(0, '127.0.0.1', resolve));
    this.baseUrl = `http://127.0.0.1:${(this.server.address() as AddressInfo).port}/v1`;
  }

  async close(): Promise<void> {
    this.releaseAllHeld();
    this.server.closeAllConnections();
    await new Promise<void>(resolve => this.server.close(() => resolve()));
  }

  reset(): void {
    this.releaseAllHeld();
    this.calls.length = 0;
    this.validKeys = new Set(['sk-live-good']);
    this.requireAuth = true;
    this.supportsTools = true;
    this.costUsd = undefined;
    this.statusOverride = undefined;
    this.scriptedByModel.clear();
    this.holdMatches = undefined;
  }

  isHolding(substring: string): boolean {
    return this.held.some(h => h.text.includes(substring));
  }

  releaseHeld(substring: string, reply?: string): void {
    const idx = this.held.findIndex(h => h.text.includes(substring));
    if (idx >= 0) {
      const [item] = this.held.splice(idx, 1);
      item.release(reply);
    }
  }

  releaseAllHeld(): void {
    for (const item of this.held.splice(0)) item.release();
  }

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(Buffer.from(chunk as Buffer));
    const raw = Buffer.concat(chunks).toString('utf8');
    const authHeader = req.headers.authorization;
    const bearer = authHeader?.startsWith('Bearer ') ? authHeader.slice('Bearer '.length) : authHeader;
    const url = req.url ?? '';

    if (req.method === 'GET' && url.endsWith('/models')) {
      this.calls.push({ path: '/models', auth: bearer });
      if (this.requireAuth && (!bearer || !this.validKeys.has(bearer))) {
        res.writeHead(401, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: { message: 'Invalid API key', code: 'invalid_api_key' } }));
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ object: 'list', data: [{ id: 'custom-gpt', object: 'model' }] }));
      return;
    }

    const body = raw
      ? (JSON.parse(raw) as {
          model?: string;
          messages?: Array<{ role?: string; content?: unknown }>;
          stream?: boolean;
          temperature?: number;
          reasoning_effort?: string;
          tools?: Array<{ function?: { name?: string } }>;
        })
      : {};
    const msgText = JSON.stringify(body.messages ?? []);
    const isNaming = msgText.includes(CHAT_NAME_INSTRUCTION);
    if (!isNaming) {
      this.calls.push({
        path: url,
        auth: bearer,
        model: body.model,
        messages: body.messages,
        stream: body.stream,
        temperature: body.temperature,
        reasoningEffort: body.reasoning_effort,
      });
    }

    if (this.requireAuth && (!bearer || !this.validKeys.has(bearer))) {
      res.writeHead(401, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: { message: 'Incorrect API key provided', code: 'invalid_api_key' } }));
      return;
    }

    if (!isNaming && body.model && this.scriptedByModel.get(body.model)?.length) {
      const turn = this.scriptedByModel.get(body.model)!.shift()!;
      if (turn.status && turn.status >= 400) {
        res.writeHead(turn.status, { 'Content-Type': 'application/json', ...(turn.headers ?? {}) });
        res.end(JSON.stringify(turn.errorBody ?? { error: { message: `HTTP ${turn.status}` } }));
        return;
      }
      const usage = { prompt_tokens: 20, completion_tokens: 8, total_tokens: 28 };
      const finishReason = turn.toolCalls?.length ? 'tool_calls' : 'stop';
      if (body.stream) {
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        if (turn.reasoningContent) {
          res.write(`data: ${JSON.stringify({
            id: 'cmpl-custom',
            object: 'chat.completion.chunk',
            created: 1,
            model: body.model,
            choices: [{ index: 0, delta: { role: 'assistant', reasoning_content: turn.reasoningContent }, finish_reason: null }],
          })}\n\n`);
        }
        res.write(`data: ${JSON.stringify({
          id: 'cmpl-custom',
          object: 'chat.completion.chunk',
          created: 1,
          model: body.model,
          choices: [{
            index: 0,
            delta: {
              role: 'assistant',
              ...(turn.content !== undefined ? { content: turn.content } : {}),
              ...(turn.toolCalls ? { tool_calls: turn.toolCalls.map((tc, index) => ({ ...tc, index })) } : {}),
            },
            finish_reason: null,
          }],
        })}\n\n`);
        res.write(`data: ${JSON.stringify({
          id: 'cmpl-custom',
          object: 'chat.completion.chunk',
          created: 1,
          model: body.model,
          choices: [{ index: 0, delta: {}, finish_reason: finishReason }],
          usage,
        })}\n\n`);
        res.end('data: [DONE]\n\n');
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        id: 'cmpl-custom',
        object: 'chat.completion',
        created: 1,
        model: body.model,
        choices: [{
          index: 0,
          finish_reason: finishReason,
          message: {
            role: 'assistant',
            content: turn.content ?? null,
            ...(turn.reasoningContent ? { reasoning_content: turn.reasoningContent } : {}),
            ...(turn.toolCalls ? { tool_calls: turn.toolCalls } : {}),
          },
        }],
        usage,
      }));
      return;
    }

    if (!isNaming && this.statusOverride) {
      const { status, message, code, headers = {} } = this.statusOverride;
      this.statusOverride = undefined;
      res.writeHead(status, { 'Content-Type': 'application/json', ...headers });
      res.end(JSON.stringify({ error: { message, ...(code ? { code, type: code } : {}) } }));
      return;
    }

    const usage = {
      prompt_tokens: 40,
      completion_tokens: 10,
      total_tokens: 50,
      ...(this.costUsd !== undefined ? { cost: this.costUsd } : {}),
    };

    const diagReq = /requestId\s*\\*"([0-9a-f-]{36})\\*"/.exec(msgText);
    const receiptMatch = /(flujo-tool-[0-9a-f-]{36})/.exec(msgText);
    const toolName = body.tools?.[0]?.function?.name;
    if (this.supportsTools && diagReq && toolName && !receiptMatch) {
      const call = {
        id: `call_${this.calls.length}`,
        index: 0,
        type: 'function',
        function: { name: toolName, arguments: JSON.stringify({ requestId: diagReq[1], payload: { values: [2, 3] } }) },
      };
      if (body.stream) {
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        res.write(`data: ${JSON.stringify({
          id: 'cmpl-tool',
          object: 'chat.completion.chunk',
          created: 1,
          model: body.model ?? 'custom-gpt',
          choices: [{ index: 0, delta: { role: 'assistant', content: null, tool_calls: [call] }, finish_reason: null }],
        })}\n\n`);
        res.write(`data: ${JSON.stringify({
          id: 'cmpl-tool',
          object: 'chat.completion.chunk',
          created: 1,
          model: body.model ?? 'custom-gpt',
          choices: [{ index: 0, delta: {}, finish_reason: 'tool_calls' }],
          usage,
        })}\n\n`);
        res.end('data: [DONE]\n\n');
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        id: 'cmpl-tool',
        object: 'chat.completion',
        created: 1,
        model: body.model ?? 'custom-gpt',
        choices: [{ index: 0, finish_reason: 'tool_calls', message: { role: 'assistant', content: null, tool_calls: [call] } }],
        usage,
      }));
      return;
    }

    let customHeldReply: string | undefined;
    if (!isNaming && this.holdMatches && msgText.includes(this.holdMatches)) {
      if (body.stream) {
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        res.write(`data: ${JSON.stringify({
          id: 'cmpl-held',
          object: 'chat.completion.chunk',
          created: 1,
          model: body.model ?? 'custom-gpt',
          choices: [{ index: 0, delta: { role: 'assistant', content: 'First piece... ' }, finish_reason: null }],
        })}\n\n`);
      }
      customHeldReply = await new Promise<string | undefined>(resolve => {
        const entry = { text: msgText, release: resolve };
        this.held.push(entry);
        res.on('close', () => {
          this.held = this.held.filter(item => item !== entry);
          resolve(undefined);
        });
      });
    }

    const replyText = customHeldReply
      ?? (receiptMatch
        ? receiptMatch[1]
        : isNaming
          ? 'Everyday Chat'
          : `Answered by ${body.model ?? 'custom'}.`);

    if (body.stream) {
      if (!res.headersSent) res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.write(`data: ${JSON.stringify({
        id: 'cmpl-1',
        object: 'chat.completion.chunk',
        created: 1,
        model: body.model ?? 'custom-gpt',
        choices: [{ index: 0, delta: { role: 'assistant', content: replyText }, finish_reason: null }],
      })}\n\n`);
      res.write(`data: ${JSON.stringify({
        id: 'cmpl-1',
        object: 'chat.completion.chunk',
        created: 1,
        model: body.model ?? 'custom-gpt',
        choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
        usage,
      })}\n\n`);
      res.end('data: [DONE]\n\n');
      return;
    }

    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({
      id: 'cmpl-1',
      object: 'chat.completion',
      created: 1,
      model: body.model ?? 'custom-gpt',
      choices: [{ index: 0, finish_reason: 'stop', message: { role: 'assistant', content: replyText } }],
      usage,
    }));
  }
}

let flujo: RealChatServer;
let keyProvider: KeyCheckedProvider;
let selfHostedVllm: SelfHostedServerStandIn;
let selfHostedLlamaCpp: SelfHostedServerStandIn;
let seq = 0;
const nextId = (prefix: string) => `${prefix}-${(seq += 1)}`;

beforeAll(async () => {
  keyProvider = new KeyCheckedProvider();
  await keyProvider.start();
  selfHostedVllm = await SelfHostedServerStandIn.start('vllm');
  selfHostedLlamaCpp = await SelfHostedServerStandIn.start('llama.cpp');
  flujo = await RealChatServer.start();
});

beforeEach(() => {
  keyProvider.reset();
  selfHostedVllm.reset();
  selfHostedLlamaCpp.reset();
});

afterEach(async () => {
  keyProvider.releaseAllHeld();
  flujo.ai.finishAll();
  await flujo.rest();
});

afterAll(async () => {
  await flujo.close();
  await selfHostedVllm.close();
  await selfHostedLlamaCpp.close();
  await keyProvider.close();
});

const readEnvVars = async (): Promise<ShownValues> =>
  (await request<{ variables: ShownValues }>('/api/env?includeSecrets=false')).variables;

const aiSetup = (model: Pick<Model, 'id' | 'displayName' | 'name' | 'fallbackPolicy'>): ChatSetup => ({
  answerer: {
    kind: model.fallbackPolicy ? 'choice' : 'ai',
    id: model.id,
    name: model.displayName || model.name,
  },
  apps: [],
  level: 'never',
});

async function runDeletion(id: string, things: ThingToDelete[]): Promise<Deletion> {
  let last: Deletion | undefined;
  for await (const progress of deletionsService.delete(id, things)) {
    last = progress;
  }
  if (!last) throw new Error('Deletion produced no progress.');
  return last;
}

async function runUndo(id: string): Promise<Deletion> {
  let last: Deletion | undefined;
  for await (const progress of deletionsService.undo(id)) {
    last = progress;
  }
  if (!last) throw new Error('Undo produced no progress.');
  return last;
}

interface EverydayRow {
  what: string;
  state: string;
  run: () => Promise<void>;
}

const rows: EverydayRow[] = [
  {
    what: 'uses a shared value as an AI key, renames the shared value, and deletes the old shared value',
    state: 'AI whose key stands in a shared value that was renamed and then deleted',
    run: async () => {
      const envAfterCreate = await changeSharedValues({
        action: 'setAll',
        variables: { TEAM_AI_KEY: { value: 'sk-live-good', metadata: { isSecret: true } } },
      });
      expect(envAfterCreate.TEAM_AI_KEY).toBeDefined();

      const blank: Model = {
        id: nextId('shared-key-ai'),
        name: 'custom-gpt',
        displayName: 'Shared Key AI',
        provider: 'litellm',
        adapter: 'openai',
        baseUrl: keyProvider.baseUrl,
        ApiKey: '',
      };
      const draftWithShared = withSharedKey(draftOf(blank), '${global:TEAM_AI_KEY}');
      const added = await modelService.addModel({ ...blank, ...changesOf(draftWithShared, blank) });
      expect(added.success).toBe(true);
      const savedModel = added.model!;
      expect(savedModel.ApiKey).toBe('${global:TEAM_AI_KEY}');

      const chat1 = nextId('chat-shared-ok');
      await flujo.api().sendMessage(chat1, {
        clientId: 'm1',
        text: 'Hello via shared key',
        when: 'after',
        setup: aiSetup(savedModel),
      });
      await flujo.rest();
      const snap1 = await flujo.api().openChat(chat1, {});
      expect(snap1.messages.some(m => m.role === 'assistant' && String(m.content).includes('Answered by custom-gpt.'))).toBe(true);
      expect(keyProvider.calls.some(c => c.auth === 'sk-live-good')).toBe(true);

      const afterRename = await changeSharedValues({
        action: 'setAll',
        variables: { RENAMED_AI_KEY: { value: envAfterCreate.TEAM_AI_KEY.value, metadata: { isSecret: true } } },
        renames: { RENAMED_AI_KEY: 'TEAM_AI_KEY' },
      });
      expect(afterRename.RENAMED_AI_KEY).toBeDefined();
      expect(afterRename.TEAM_AI_KEY).toBeDefined();

      const testedAfterRename = await modelService.testModel({ modelId: savedModel.id });
      expect(testedAfterRename.ok).toBe(true);

      keyProvider.calls.length = 0;
      const afterDelete = await changeSharedValues({
        action: 'setAll',
        variables: {},
        remove: ['TEAM_AI_KEY'],
      });
      expect(afterDelete.TEAM_AI_KEY).toBeUndefined();

      const store = new ModelsStore(modelService);
      await store.load();
      const current = store.getView().items.find(m => m.id === savedModel.id)!;
      const envNow = await readEnvVars();
      expect(stateOf(current, { allowance: undefined, now: Date.now(), signIns: [], tested: undefined, sharedValues: envNow }))
        .toEqual({ kind: 'noKey' });

      await expect(modelService.testModel({ modelId: savedModel.id })).rejects.toThrow(/key/i);
      expect(await modelService.checkSavedKey(savedModel.id)).toBe('unknown');

      const chat2 = nextId('chat-shared-deleted');
      await flujo.api().sendMessage(chat2, {
        clientId: 'm2',
        text: 'Hello after key deleted',
        when: 'after',
        setup: aiSetup(savedModel),
      });
      await flujo.rest();
      await waitUntil(async () => {
        const opened = await flujo.api().openChat(chat2, {});
        return opened.row.status === 'error';
      }, { waitingFor: 'the chat with a deleted shared key to stop with an error' });

      expect(keyProvider.calls).toEqual([]);
      const reloaded = (await modelService.readModels()).find(m => m.id === savedModel.id)!;
      expect(reloaded.keyRefused).toBeUndefined();

      const switched = withSharedKey(draftOf(reloaded), '${global:RENAMED_AI_KEY}');
      const saveRes = await store.saveTogether(reloaded.id, changesOf(switched, reloaded));
      expect(saveRes.problem).toBeUndefined();

      await flujo.restart();
      const afterRestartEnv = await readEnvVars();
      const afterRestartModel = (await modelService.readModels()).find(m => m.id === savedModel.id)!;
      expect(stateOf(afterRestartModel, {
        allowance: undefined,
        now: Date.now(),
        signIns: [],
        tested: undefined,
        sharedValues: afterRestartEnv,
      })).toBeUndefined();
      expect((await modelService.testModel({ modelId: savedModel.id })).ok).toBe(true);
      await modelService.deleteModel(savedModel.id);
    },
  },
  {
    what: 'starts fresh with a non-tool AI first, adds chat AIs, makes another the normal AI, and replaces all AIs after deleting them',
    state: 'built-in agent and new-chat AI with a non-tool model at the top and deleted previous AIs',
    run: async () => {
      const existing = await modelService.readModels();
      const played = existing.find(m => m.id === 'played')!;
      try {
        for (const m of existing) await modelService.deleteModel(m.id);
        const initRes = await fetch('/api/init');
        expect(initRes.status).toBe(200);

        const noTools = await modelService.addModel({
          id: nextId('pictures-only'),
          name: 'pictures-v1',
          displayName: 'Pictures Only',
          provider: 'openai',
          adapter: 'openai',
          baseUrl: keyProvider.baseUrl,
          ApiKey: 'sk-live-good',
          supportsTools: false,
        });
        expect(noTools.success).toBe(true);

        const firstChat = await modelService.addModel({
          id: nextId('first-chat-ai'),
          name: 'chat-one',
          displayName: 'Chat One',
          provider: 'openai',
          adapter: 'openai',
          baseUrl: keyProvider.baseUrl,
          ApiKey: 'sk-live-good',
        });
        expect(firstChat.success).toBe(true);

        const flowsAfterFirst = await flowService.loadFlows({ refresh: true });
        expect(newChatAiOf(flowsAfterFirst)).toBe(firstChat.model!.id);

        const secondChat = await modelService.addModel({
          id: nextId('second-chat-ai'),
          name: 'chat-two',
          displayName: 'Chat Two',
          provider: 'openai',
          adapter: 'openai',
          baseUrl: keyProvider.baseUrl,
          ApiKey: 'sk-live-good',
        });
        expect(secondChat.success).toBe(true);

        const rememberedChat = nextId('remember-chat-one');
        await flujo.api().sendMessage(rememberedChat, {
          clientId: 'c1',
          text: 'Remember me',
          when: 'after',
          setup: aiSetup(firstChat.model!),
        });
        await flujo.rest();

        const setup = createSetupServices();
        expect((await setup.newChat()).answerer.id).toBe(firstChat.model!.id);

        const store = new ModelsStore(modelService);
        await store.load();
        const modelsNow = [...store.getView().items];
        const moveChanges = placedNextTo(modelsNow, secondChat.model!, firstChat.model!, 'above');
        const firstAnswering = answersNewChats(modelsNow);
        store.change(secondChat.model!.id, moveChanges);
        if ((moveChanges.before === modelsNow[0]?.id || moveChanges.before === firstAnswering?.id)
          && canAnswerChats(secondChat.model!, modelsNow)) {
          await setup.forgetLastAnswerer();
        }
        await store.flush();

        expect((await setup.newChat()).answerer.id).toBe(secondChat.model!.id);
        expect(newChatAiOf(await flowService.loadFlows({ refresh: true }))).toBe(secondChat.model!.id);

        for (const m of await modelService.readModels()) {
          await modelService.deleteModel(m.id);
        }
        const freshAi = await modelService.addModel({
          id: nextId('fresh-ai'),
          name: 'fresh-chat',
          displayName: 'Fresh Chat AI',
          provider: 'openai',
          adapter: 'openai',
          baseUrl: keyProvider.baseUrl,
          ApiKey: 'sk-live-good',
        });
        expect(freshAi.success).toBe(true);
        expect(newChatAiOf(await flowService.loadFlows({ refresh: true }))).toBe(freshAi.model!.id);

        const agentChat = nextId('default-agent-chat');
        await flujo.api().sendMessage(agentChat, {
          clientId: 'a1',
          text: 'Hello built-in agent',
          when: 'after',
          setup: { answerer: { kind: 'agent', id: DEFAULT_FLUJO_AGENT_ID, name: 'FLUJO' }, apps: [], level: 'never' },
        });
        await flujo.rest();
        const opened = await flujo.api().openChat(agentChat, {});
        expect(opened.messages.some(m => m.role === 'assistant' && String(m.content).includes('Answered by fresh-chat.'))).toBe(true);
      } finally {
        const remaining = await modelService.readModels();
        for (const m of remaining) {
          if (m.id !== played.id) await modelService.deleteModel(m.id);
        }
        if (!remaining.some(m => m.id === played.id)) {
          await modelService.addModel({ ...played, ApiKey: 'played' });
        }
      }
    },
  },
  {
    what: 'reads usage by AI, agent, automation, and day, sets an amount per month, crosses it to pause automations, and resumes them',
    state: 'usage statistics across models and agents with monthly USD limit crossed, dismissed, persisted across restart, and cleared',
    run: async () => {
      const meterAiA = (await modelService.addModel({
        id: nextId('meter-ai-a'),
        name: 'meter-alpha',
        displayName: 'Meter Alpha',
        provider: 'openai',
        adapter: 'openai',
        baseUrl: keyProvider.baseUrl,
        ApiKey: 'sk-live-good',
      })).model!;
      const meterAiB = (await modelService.addModel({
        id: nextId('meter-ai-b'),
        name: 'meter-beta',
        displayName: 'Meter Beta',
        provider: 'openai',
        adapter: 'openai',
        baseUrl: keyProvider.baseUrl,
        ApiKey: 'sk-live-good',
      })).model!;
      const meterAgent = newAgent('Metered Research Agent', {
        name: 'Answer',
        model: meterAiB,
        instructions: 'Answer concisely.',
      });
      expect((await flowService.addFlow(meterAgent)).success).toBe(true);

      try {
        const beforeMonth = await request<MonthSpending>(monthSpendingAddress());
        const limitUsd = Number((beforeMonth.usd + 2.5).toFixed(2));

        // Set monthly limit with pausesAutomations: true BEFORE crossing it
        const setRes = await saveMonthAmount({ usd: limitUsd, pausesAutomations: true });
        expect(setRes.amount).toMatchObject({ usd: limitUsd, pausesAutomations: true });
        expect(setRes.isNews).toBeFalsy();

        // Run chat on Meter Alpha ($1.25) and agent run on Metered Research Agent ($1.75) -> total +$3.00 crosses +$2.50!
        keyProvider.costUsd = 1.25;
        const chatAlpha = nextId('usage-alpha');
        await flujo.api().sendMessage(chatAlpha, {
          clientId: 'ua-1',
          text: 'Count alpha usage',
          when: 'after',
          setup: aiSetup(meterAiA),
        });
        await flujo.rest();

        keyProvider.costUsd = 1.75;
        const chatBeta = nextId('usage-beta-agent');
        await flujo.api().sendMessage(chatBeta, {
          clientId: 'ub-1',
          text: 'Count beta agent usage',
          when: 'after',
          setup: { answerer: { kind: 'agent', id: meterAgent.id, name: meterAgent.name }, apps: [], level: 'never' },
        });
        await flujo.rest();

        // Wait until usage projection includes both models and monthly spending crosses limitUsd
        const today = todayIn(ownTimeZone());
        await waitUntil(async () => {
          const monthNow = await request<MonthSpending>(monthSpendingAddress());
          const usageNow = await statisticsService.getUsage(
            { from: today, to: today },
            'models',
            { field: 'tokens', direction: 'desc' },
            false,
          );
          return monthNow.usd >= limitUsd
            && monthNow.isNews === true
            && usageNow.rows.some(r => r.id === meterAiA.id && (r.cost?.usd ?? 0) >= 1.25)
            && usageNow.rows.some(r => r.id === meterAiB.id && (r.cost?.usd ?? 0) >= 1.75);
        }, { waitingFor: 'monthly spending and usage rows to reflect both runs' });

        // Read usage by AI, by agent (flow), by day, and across every workspace
        const byModels = await statisticsService.getUsage(
          { from: today, to: today },
          'models',
          { field: 'tokens', direction: 'desc' },
          false,
        );
        expect(byModels.total.usage.totalTokens).toBeGreaterThanOrEqual(100);
        expect(byModels.rows.some(r => r.id === meterAiA.id && (r.cost?.usd ?? 0) >= 1.25)).toBe(true);
        expect(byModels.rows.some(r => r.id === meterAiB.id && (r.cost?.usd ?? 0) >= 1.75)).toBe(true);
        expect(byModels.daily.some(d => d.date === today && d.summary.usage.totalTokens >= 100)).toBe(true);

        const byAgents = await statisticsService.getUsage(
          { from: today, to: today },
          'flows',
          { field: 'tokens', direction: 'desc' },
          false,
        );
        expect(byAgents.rows.some(r => r.id === meterAgent.id && r.runs >= 1)).toBe(true);

        const acrossAll = await statisticsService.getUsage(
          { from: today, to: today },
          'models',
          { field: 'tokens', direction: 'desc' },
          true,
        );
        expect(acrossAll.total.usage.totalTokens).toBeGreaterThanOrEqual(byModels.total.usage.totalTokens);

        const ranking = await statisticsService.getRanking(
          { range: { from: today, to: today }, sort: { field: 'tokens', direction: 'desc' } },
          { dimension: 'models' },
        );
        expect(ranking.rows.some(r => r.id === meterAiA.id)).toBe(true);

        // Verify automations page sees paused === true and goesOnAt when monthly amount is crossed
        const pausedList = await plannedExecutionsService.list();
        expect(pausedList.paused).toBe(true);
        expect(pausedList.goesOnAt).toBeTruthy();

        // Dismiss the notice; persists across restart
        const afterClose = await closeMonthNote();
        expect(afterClose.isNews).toBeFalsy();

        await flujo.restart();
        const afterRestartMonth = await request<MonthSpending>(monthSpendingAddress());
        expect(afterRestartMonth.amount).toMatchObject({ usd: limitUsd, pausesAutomations: true });
        expect(afterRestartMonth.isNews).toBeFalsy();
        expect((await plannedExecutionsService.list()).paused).toBe(true);

        // Clear the monthly limit -> automations are no longer paused
        const cleared = await saveMonthAmount({ usd: null });
        expect(cleared.amount).toBeUndefined();
        expect((await plannedExecutionsService.list()).paused).toBe(false);
      } finally {
        await saveMonthAmount({ usd: null }).catch(() => undefined);
        await runDeletion(uuid(), [{ id: meterAgent.id, name: meterAgent.name, kind: 'agent' }]).catch(() => undefined);
        await modelService.deleteModel(meterAiA.id).catch(() => undefined);
        await modelService.deleteModel(meterAiB.id).catch(() => undefined);
      }
    },
  },
];

function createMemoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear() {
      map.clear();
    },
    getItem(key: string) {
      return map.has(key) ? map.get(key)! : null;
    },
    key(index: number) {
      return [...map.keys()][index] ?? null;
    },
    removeItem(key: string) {
      map.delete(key);
    },
    setItem(key: string, value: string) {
      map.set(key, String(value));
    },
  };
}

class FetchXmlHttpRequest {
  method = 'GET';
  url = '';
  headers: Record<string, string> = {};
  status = 0;
  responseText = '';
  upload: { onprogress?: (event: { loaded: number }) => void } = {};
  onload?: () => void;
  onerror?: () => void;
  onabort?: () => void;
  onloadend?: () => void;
  private controller = new AbortController();

  open(method: string, url: string): void {
    this.method = method;
    this.url = url;
  }

  setRequestHeader(name: string, value: string): void {
    this.headers[name] = value;
  }

  abort(): void {
    this.controller.abort();
  }

  send(body?: Blob | null): void {
    void (async () => {
      try {
        const size = body ? body.size : 0;
        const response = await globalThis.fetch(this.url, {
          method: this.method,
          headers: this.headers,
          body: body ?? undefined,
          signal: this.controller.signal,
        });
        this.upload.onprogress?.({ loaded: size });
        this.status = response.status;
        this.responseText = await response.text();
        this.onload?.();
      } catch {
        if (this.controller.signal.aborted) this.onabort?.();
        else this.onerror?.();
      } finally {
        this.onloadend?.();
      }
    })();
  }
}

async function withXhr<T>(work: () => Promise<T>): Promise<T> {
  const host = globalThis as { XMLHttpRequest?: unknown };
  const hadXhr = 'XMLHttpRequest' in host;
  const previousXhr = host.XMLHttpRequest;
  host.XMLHttpRequest = FetchXmlHttpRequest;
  try {
    return await work();
  } finally {
    if (!hadXhr) Reflect.deleteProperty(host, 'XMLHttpRequest');
    else host.XMLHttpRequest = previousXhr;
  }
}

/** Runs browser-only service calls with an EventTarget `window` + `localStorage`, then restores Node's global state. */
async function withBrowserWindow<T>(work: () => Promise<T>): Promise<T> {
  const host = globalThis as { window?: unknown };
  const hadWindow = 'window' in host;
  const previousWindow = host.window;
  if (!hadWindow) {
    const win = Object.assign(new EventTarget(), { localStorage: createMemoryStorage() });
    host.window = win;
  }
  try {
    return await work();
  } finally {
    if (!hadWindow) Reflect.deleteProperty(host, 'window');
    else host.window = previousWindow;
  }
}

describe('everyday work with AI models, usage, settings, and the first start', () => {
  it.each(rows)('$what ($state)', async ({ run }) => {
    await withBrowserWindow(run);
  });
});
