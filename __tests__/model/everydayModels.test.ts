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
import { changesOfMove } from '@/frontend/components/models/page/modelOrder';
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
import { changedModel } from '@/shared/types/model/changes';
import { answersNewChats, canAnswerChats, newChatAiOf } from '@/shared/types/model/newChats';
import type { MonthSpending } from '@/shared/types/monthAmount';
import { StorageKey, type Settings } from '@/shared/types/storage';
import type { ShownValues } from '@/shared/types/storage/globalValues';
import { CHAT_NAME_INSTRUCTION } from '@/utils/shared/conversationTitle';
import { modelUsage } from '@/utils/shared/whereUsed';
import { RealChatServer } from '../helpers/realChatServer';
import { SelfHostedServerStandIn, STAND_IN_MODEL } from '../helpers/selfHostedServerStandIn';
import { waitUntil } from '../helpers/waitFor';

jest.setTimeout(180_000);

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
      const added = await modelService.addModel(changedModel(blank, changesOf(draftWithShared, blank)));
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
        const [{ changes: moveChanges }] = changesOfMove(modelsNow, { ids: [secondChat.model!.id], near: { id: firstChat.model!.id, side: 'above' } });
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
    what: 'adds AIs with a key, a wrong key, no key, on this computer, at an own address, tests them, and duplicates one',
    state: 'valid key, refused key repaired, missing key, local Ollama without key, self-hosted vLLM and llama.cpp streaming and one-piece, and AI without tool support',
    run: async () => {
      const createdIds: string[] = [];
      try {
        const wrongKeyRes = await modelService.addModel({
          id: nextId('wrong-key-ai'),
          name: 'custom-gpt',
          displayName: 'Wrong Key AI',
          provider: 'openai',
          adapter: 'openai',
          baseUrl: keyProvider.baseUrl,
          ApiKey: 'sk-wrong-key',
        });
        expect(wrongKeyRes.success).toBe(true);
        createdIds.push(wrongKeyRes.model!.id);

        expect(await modelService.checkSavedKey(wrongKeyRes.model!.id)).toBe('refused');
        const afterRefusal = (await modelService.readModels()).find(m => m.id === wrongKeyRes.model!.id)!;
        expect(afterRefusal.keyRefused).toBe(true);
        expect(stateOf(afterRefusal, { allowance: undefined, now: Date.now(), signIns: [], tested: undefined }))
          .toEqual({ kind: 'keyRefused' });

        const testedBad = await modelService.testModel({ modelId: wrongKeyRes.model!.id });
        expect(testedBad.ok).toBe(false);

        const store = new ModelsStore(modelService);
        await store.load();
        const repairedDraft = withTypedKey(draftOf(afterRefusal), afterRefusal, 'sk-live-good');
        const repairedSave = await store.saveTogether(afterRefusal.id, changesOf(repairedDraft, afterRefusal));
        expect(repairedSave.problem).toBeUndefined();

        const afterRepair = (await modelService.readModels()).find(m => m.id === wrongKeyRes.model!.id)!;
        expect(afterRepair.keyRefused).toBeUndefined();
        expect(await modelService.checkSavedKey(afterRepair.id)).toBe('works');
        expect((await modelService.testModel({ modelId: afterRepair.id })).ok).toBe(true);

        const noKeyRes = await modelService.addModel({
          id: nextId('no-key-ai'),
          name: 'custom-gpt',
          displayName: 'No Key AI',
          provider: 'litellm',
          adapter: 'openai',
          baseUrl: keyProvider.baseUrl,
          ApiKey: '',
        });
        expect(noKeyRes.success).toBe(true);
        createdIds.push(noKeyRes.model!.id);
        expect(stateOf(noKeyRes.model!, { allowance: undefined, now: Date.now(), signIns: [], tested: undefined }))
          .toEqual({ kind: 'noKey' });

        keyProvider.requireAuth = false;
        const localRes = await modelService.addModel({
          id: nextId('local-ollama'),
          name: 'qwen-local',
          displayName: 'Local Ollama',
          provider: 'ollama',
          adapter: 'openai',
          baseUrl: keyProvider.baseUrl,
          ApiKey: '',
        });
        expect(localRes.success).toBe(true);
        createdIds.push(localRes.model!.id);
        const loadedLocal = (await modelService.readModels()).find(m => m.id === localRes.model!.id)!;
        expect(loadedLocal.ApiKey).toBe(MASKED_API_KEY);
        expect(stateOf(loadedLocal, { allowance: undefined, now: Date.now(), signIns: [], tested: undefined })).toBeUndefined();

        const localChat = nextId('local-ollama-chat');
        await flujo.api().sendMessage(localChat, {
          clientId: 'loc-1',
          text: 'Hello local computer',
          when: 'after',
          setup: aiSetup(loadedLocal),
        });
        await flujo.rest();
        expect((await flujo.api().openChat(localChat, {})).messages.some(
          m => m.role === 'assistant' && String(m.content).includes('Answered by qwen-local.'),
        )).toBe(true);
        keyProvider.requireAuth = true;

        selfHostedVllm.script = [{ say: 'Hello from self-hosted vLLM!' }, { say: 'VLLM Chat Title' }];
        const vllmRes = await modelService.addModel({
          id: nextId('own-vllm'),
          name: STAND_IN_MODEL,
          displayName: 'Own vLLM',
          provider: 'openai',
          adapter: 'openai',
          baseUrl: selfHostedVllm.baseUrl,
          ApiKey: 'own-vllm-token',
        });
        expect(vllmRes.success).toBe(true);
        createdIds.push(vllmRes.model!.id);

        const vllmChat = nextId('vllm-chat');
        await flujo.api().sendMessage(vllmChat, {
          clientId: 'v1',
          text: 'Question for own vLLM',
          when: 'after',
          setup: aiSetup(vllmRes.model!),
        });
        await flujo.rest();
        expect((await flujo.api().openChat(vllmChat, {})).messages.some(
          m => m.role === 'assistant' && String(m.content).includes('Hello from self-hosted vLLM!'),
        )).toBe(true);
        expect(selfHostedVllm.refusals).toEqual([]);

        selfHostedLlamaCpp.script = [{ say: 'One-piece answer from llama.cpp.' }];
        const llamaRes = await modelService.addModel({
          id: nextId('own-llamacpp'),
          name: STAND_IN_MODEL,
          displayName: 'Own llama.cpp',
          provider: 'openai',
          adapter: 'openai',
          baseUrl: selfHostedLlamaCpp.baseUrl,
          ApiKey: 'own-llama-token',
        });
        expect(llamaRes.success).toBe(true);
        createdIds.push(llamaRes.model!.id);

        const onePieceRes = await fetch('/v1/chat/completions', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            model: `model-${modelApiName(llamaRes.model!)}`,
            stream: false,
            messages: [{ role: 'user', content: 'Answer in one piece' }],
          }),
        });
        expect(onePieceRes.status).toBe(200);
        const onePieceBody = (await onePieceRes.json()) as { choices: Array<{ message: { content: string } }> };
        expect(onePieceBody.choices[0].message.content).toBe('One-piece answer from llama.cpp.');
        expect(selfHostedLlamaCpp.refusals).toEqual([]);

        keyProvider.supportsTools = false;
        const testedNoTools = await modelService.testModel({ modelId: afterRepair.id });
        expect(testedNoTools.sdk.ok).toBe(true);
        expect(testedNoTools.tool?.ok).toBe(false);
        expect(stateOf(afterRepair, {
          allowance: undefined,
          now: Date.now(),
          signIns: [],
          tested: testedNoTools.ok ? 'works' : testedNoTools.sdk.ok ? 'noTools' : 'fails',
        })).toEqual({ kind: 'noTools' });
        keyProvider.supportsTools = true;

        const sameHostCopy = await modelService.addModel({
          ...afterRepair,
          id: nextId('dup-same-host'),
          displayName: 'Copy Same Host',
          credentialSourceId: afterRepair.id,
        } as Model);
        expect(sameHostCopy.success).toBe(true);
        createdIds.push(sameHostCopy.model!.id);
        expect((await modelService.testModel({ modelId: sameHostCopy.model!.id })).ok).toBe(true);

        const otherHostCopy = await modelService.addModel({
          ...afterRepair,
          id: nextId('dup-other-host'),
          displayName: 'Copy Other Host',
          baseUrl: 'https://other-host.example/v1',
          credentialSourceId: afterRepair.id,
        } as Model);
        expect(otherHostCopy.success).toBe(true);
        expect(otherHostCopy.model!.ApiKey).toBe('');
        createdIds.push(otherHostCopy.model!.id);

        await flujo.restart();
        expect((await modelService.testModel({ modelId: sameHostCopy.model!.id })).ok).toBe(true);
      } finally {
        for (const id of createdIds) await modelService.deleteModel(id).catch(() => undefined);
      }
    },
  },
  {
    what: 'changes an AI name, key, address, and settings while a chat is actively streaming with it',
    state: 'slowly streaming AI whose displayName, key, baseUrl, model name, temperature, reasoningEffort, contextWindow, and guidance change mid-turn',
    run: async () => {
      const standInTarget = await modelService.addModel({
        id: nextId('stand-in-target'),
        name: 'backup-gpt',
        displayName: 'Backup GPT',
        provider: 'openai',
        adapter: 'openai',
        baseUrl: keyProvider.baseUrl,
        ApiKey: 'sk-live-good',
      });
      const liveAi = await modelService.addModel({
        id: nextId('live-edit-ai'),
        name: 'before-edit-gpt',
        displayName: 'Before Edit AI',
        provider: 'openai',
        adapter: 'openai',
        baseUrl: keyProvider.baseUrl,
        ApiKey: 'sk-live-good',
        temperature: '0.2',
      });
      expect(liveAi.success).toBe(true);

      try {
        keyProvider.holdMatches = 'Hold this slow stream';
        const chat = nextId('chat-edit-while-working');
        await flujo.api().sendMessage(chat, {
          clientId: 'slow-1',
          text: 'Hold this slow stream',
          when: 'after',
          setup: aiSetup(liveAi.model!),
        });
        await waitUntil(() => keyProvider.isHolding('Hold this slow stream'), {
          waitingFor: 'the AI to begin streaming the first turn',
        });

        const store = new ModelsStore(modelService);
        await store.load();
        const current = store.getView().items.find(m => m.id === liveAi.model!.id)!;
        store.change(current.id, {
          displayName: 'Renamed Mid-Run AI',
          temperature: '0.7',
          reasoningEffort: 'high',
          reasoningEffortOptions: ['low', 'medium', 'high'],
          contextWindow: 65_536,
          guidance: 'light',
          standInId: standInTarget.model!.id,
        });
        await store.flush();

        const movedDraft = withTypedKey(
          { ...draftOf(current), baseUrl: selfHostedVllm.baseUrl, name: STAND_IN_MODEL },
          current,
          'sk-moved-vllm-key',
        );
        const connSaved = await store.saveTogether(current.id, changesOf(movedDraft, current));
        expect(connSaved.problem).toBeUndefined();

        keyProvider.holdMatches = undefined;
        keyProvider.releaseHeld('Hold this slow stream', 'second piece complete.');
        await flujo.rest();

        const snapAfterFirst = await flujo.api().openChat(chat, {});
        expect(snapAfterFirst.row.status).toBe('completed');
        expect(snapAfterFirst.messages.some(
          m => m.role === 'assistant' && String(m.content).includes('First piece... second piece complete.'),
        )).toBe(true);

        selfHostedVllm.script = [{ say: 'Second turn from new vLLM address!' }];
        await flujo.api().sendMessage(chat, {
          clientId: 'turn-2',
          text: 'Ask after moving address',
          when: 'after',
          setup: aiSetup({ ...liveAi.model!, displayName: 'Renamed Mid-Run AI' }),
        });
        await flujo.rest();

        const snapAfterSecond = await flujo.api().openChat(chat, {});
        expect(snapAfterSecond.messages.some(
          m => m.role === 'assistant' && String(m.content).includes('Second turn from new vLLM address!'),
        )).toBe(true);
        expect(selfHostedVllm.answered.length).toBeGreaterThanOrEqual(1);

        await flujo.restart();
        const persisted = (await modelService.readModels()).find(m => m.id === liveAi.model!.id)!;
        expect(persisted).toMatchObject({
          displayName: 'Renamed Mid-Run AI',
          baseUrl: selfHostedVllm.baseUrl,
          name: STAND_IN_MODEL,
          temperature: '0.7',
          reasoningEffort: 'high',
          contextWindow: 65_536,
          guidance: 'light',
          standInId: standInTarget.model!.id,
        });
      } finally {
        await modelService.deleteModel(liveAi.model!.id).catch(() => undefined);
        await modelService.deleteModel(standInTarget.model!.id).catch(() => undefined);
      }
    },
  },
  {
    what: 'adds twenty AIs at once, stars, groups, and reorders them, and deletes all twenty with Undo',
    state: 'twenty AIs added together across folders and favorites, deleted in one step, undone, and restarted',
    run: async () => {
      const batchIds: string[] = [];
      try {
        for (let i = 1; i <= 20; i += 1) {
          const id = nextId(`twenty-ai-${i}`);
          const added = await modelService.addModel({
            id,
            name: `batch-model-${i}`,
            displayName: `Batch AI ${String(i).padStart(2, '0')}`,
            provider: 'openai',
            adapter: 'openai',
            baseUrl: keyProvider.baseUrl,
            ApiKey: 'sk-live-good',
            folder: i <= 10 ? 'Everyday' : 'Research',
            favorite: i % 5 === 0,
          });
          expect(added.success).toBe(true);
          batchIds.push(id);
        }

        const store = new ModelsStore(modelService);
        await store.load();
        const allBefore = store.getView().items;
        expect(batchIds.every(id => allBefore.some(m => m.id === id))).toBe(true);

        const firstBatch = allBefore.find(m => m.id === batchIds[0])!;
        const lastBatch = allBefore.find(m => m.id === batchIds[19])!;
        changesOfMove(allBefore, { ids: [lastBatch.id], near: { id: firstBatch.id, side: 'above' } }).forEach(({ id, changes }) => store.change(id, changes));
        await store.flush();

        const reordered = await modelService.readModels();
        expect(reordered.findIndex(m => m.id === batchIds[19])).toBeLessThan(
          reordered.findIndex(m => m.id === batchIds[0]),
        );

        const deletionId = uuid();
        const things: ThingToDelete[] = batchIds.map((id, idx) => ({
          id,
          name: `Batch AI ${String(idx + 1).padStart(2, '0')}`,
          kind: 'ai',
        }));
        const deleted = await runDeletion(deletionId, things);
        expect(deleted.isDone).toBe(true);
        expect(deleted.deleted).toHaveLength(20);
        expect(deleted.kept).toEqual([]);

        const afterDelete = await modelService.readModels();
        expect(batchIds.some(id => afterDelete.some(m => m.id === id))).toBe(false);

        const undone = await runUndo(deletionId);
        expect(undone.undo?.isDone).toBe(true);
        expect(undone.undo?.failed).toEqual([]);

        await flujo.restart();
        const afterRestart = await modelService.readModels();
        expect(batchIds.every(id => afterRestart.some(m => m.id === id))).toBe(true);
        expect(afterRestart.findIndex(m => m.id === batchIds[19])).toBeLessThan(
          afterRestart.findIndex(m => m.id === batchIds[0]),
        );
        expect(afterRestart.find(m => m.id === batchIds[4])?.favorite).toBe(true);
        expect(afterRestart.find(m => m.id === batchIds[15])?.folder).toBe('Research');
        expect((await modelService.testModel({ modelId: batchIds[0] })).ok).toBe(true);
      } finally {
        for (const id of batchIds) await modelService.deleteModel(id).catch(() => undefined);
      }
    },
  },
  {
    what: 'deletes an AI with Undo while chats, agents, memory agents, automations, and meetings use it, and chooses another AI for them',
    state: 'in-flight chat, custom agent, memory agent, scheduled automation, and meeting bound to a deleted AI with stand-in, replacement, and Undo',
    run: async () => {
      const standInAi = (await modelService.addModel({
        id: nextId('replacement-ai'),
        name: 'replacement-gpt',
        displayName: 'Replacement AI',
        provider: 'openai',
        adapter: 'openai',
        baseUrl: keyProvider.baseUrl,
        ApiKey: 'sk-live-good',
      })).model!;
      const doomedAi = (await modelService.addModel({
        id: nextId('doomed-ai'),
        name: 'doomed-gpt',
        displayName: 'Doomed AI',
        provider: 'openai',
        adapter: 'openai',
        baseUrl: keyProvider.baseUrl,
        ApiKey: 'sk-live-good',
        standInId: standInAi.id,
      })).model!;

      let agentId = '';
      let personaId = '';
      let automationId = '';
      try {
        const customAgent = newAgent('Daily Helper Agent', {
          name: 'Answer',
          model: doomedAi,
          instructions: 'Help the person.',
        });
        agentId = customAgent.id;
        expect((await flowService.addFlow(customAgent)).success).toBe(true);

        const role = await rolesService.create({ name: nextId('MemRole'), prompt: 'Keep notes.' });
        const createdPersona = await personasService.create({
          name: 'Memory Steward',
          roleVersionId: role.currentVersionId,
          idempotencyKey: nextId('mem-steward'),
        });
        personaId = createdPersona.persona.id;
        const comp0 = await personasService.getComposition(personaId);
        await personasService.addBehavior(personaId, {
          expectedUpdatedAt: comp0.expectedUpdatedAt,
          sourceFlowRef: customAgent.id,
          mode: 'shared',
        });

        const createdAuto = await plannedExecutionsService.create(
          automationInputOf(
            {
              ...automationDraftOf(),
              flowId: '',
              modelId: doomedAi.id,
              prompt: 'Morning briefing',
              trigger: newStart('schedule'),
            },
            'Morning Briefing',
          ),
        );
        expect(createdAuto.success).toBe(true);
        automationId = createdAuto.execution!.id;

        const meetingChat = nextId('meeting-with-doomed');
        const initialPlan = {
          participants: [memberOf(answererOfAi(doomedAi)), memberOf(answererOfAi(standInAi))],
          policy: { maxRounds: 1 },
        };
        await flujo.api().sendMessage(meetingChat, {
          clientId: 'meet-1',
          text: 'Discuss our release plan.',
          when: 'after',
          setup: {
            answerer: { kind: 'meeting', id: 'meeting', name: 'Meeting' },
            apps: [],
            level: 'never',
            meeting: initialPlan,
          },
        });
        await flujo.rest();
        await waitUntil(async () => (await flujo.api().meeting(meetingChat)).status === 'completed', {
          waitingFor: 'the first round of the meeting to complete',
        });

        const [flowsBefore, modelsBefore, personasBefore, autosBefore] = await Promise.all([
          flowService.loadFlows({ refresh: true }),
          modelService.readModels(),
          personasService.list(),
          plannedExecutionsService.list(),
        ]);
        const usedMap = modelUsage(
          flowsBefore,
          modelsBefore,
          personasBefore,
          autosBefore.executions.map(({ execution }) => execution),
        );
        expect(usedMap[doomedAi.id]?.map(u => u.kind)).toEqual(
          expect.arrayContaining(['flow', 'automation']),
        );
        expect(usedMap[standInAi.id]?.some(u => u.kind === 'policy' && u.id === doomedAi.id)).toBe(true);

        keyProvider.holdMatches = 'Finish even while deleted';
        const activeChat = nextId('chat-doomed-inflight');
        await flujo.api().sendMessage(activeChat, {
          clientId: 'd1',
          text: 'Finish even while deleted',
          when: 'after',
          setup: aiSetup(doomedAi),
        });
        await waitUntil(() => keyProvider.isHolding('Finish even while deleted'), {
          waitingFor: 'doomedAi chat to be actively streaming',
        });

        const delId = uuid();
        const delResult = await runDeletion(delId, [{ id: doomedAi.id, name: 'Doomed AI', kind: 'ai' }]);
        expect(delResult.deleted).toHaveLength(1);

        keyProvider.holdMatches = undefined;
        keyProvider.releaseHeld('Finish even while deleted', 'completed from trash.');
        await flujo.rest();

        const snapAfterDelete = await flujo.api().openChat(activeChat, {});
        expect(snapAfterDelete.row.status).toBe('completed');
        expect(snapAfterDelete.messages.some(
          m => m.role === 'assistant' && String(m.content).includes('completed from trash.'),
        )).toBe(true);
        expect(snapAfterDelete.setup.missing).toMatchObject({
          kind: 'ai',
          id: doomedAi.id,
          goesOnWith: { kind: 'ai', name: 'played' },
        });
        await flujo.api().sendMessage(activeChat, {
          clientId: 'd2',
          text: 'Follow up before replacement chosen',
          when: 'after',
        });
        await flujo.rest();
        expect((await flujo.api().openChat(activeChat, {})).messages.some(
          m => m.role === 'assistant' && String(m.content).includes('Done.'),
        )).toBe(true);

        const listedAuto = (await plannedExecutionsService.list()).executions.find(e => e.execution.id === automationId)!;
        expect(listedAuto.missing).toMatchObject({ kind: 'ai', id: doomedAi.id });

        await flujo.api().changeSetup(activeChat, aiSetup(standInAi));
        expect((await flujo.api().openChat(activeChat, {})).setup.missing).toBeUndefined();
        await flujo.api().sendMessage(activeChat, {
          clientId: 'd3',
          text: 'Follow up with chosen Replacement AI',
          when: 'after',
        });
        await flujo.rest();
        expect((await flujo.api().openChat(activeChat, {})).messages.some(
          m => m.role === 'assistant' && String(m.content).includes('Answered by replacement-gpt.'),
        )).toBe(true);

        const modelsAfterDelete = await modelService.readModels();
        const agentBeforeChange = (await flowService.readFlow(agentId))!;
        const [stepAiNow] = aisOfSteps(agentBeforeChange, modelsAfterDelete);
        const changedAgents: ChangedAgent[] = [];
        await changeAis(
          [agentId],
          modelsAfterDelete,
          new Map([[stepAiNow, standInAi]]),
          changed => changedAgents.push(changed),
        );
        expect(changedAgents).toHaveLength(1);
        expect((await flowService.readFlow(agentId))!.nodes.some(n => n.data.properties?.boundModel === standInAi.id)).toBe(true);

        const comp1 = await personasService.getComposition(personaId);
        const [currentMemAi] = aisOfAgent(comp1, modelsAfterDelete).keys();
        const changedMemAis = await changeAiOfAgent(personaId, currentMemAi, standInAi, modelsAfterDelete);
        expect(changedMemAis.length).toBeGreaterThan(0);
        expect([...aisOfAgent(await personasService.getComposition(personaId), modelsAfterDelete).keys()]).toContain(standInAi.id);

        const updatedAuto = await plannedExecutionsService.update(automationId, { modelId: standInAi.id });
        expect(updatedAuto.success).toBe(true);
        const repairedAutoEntry = (await plannedExecutionsService.list()).executions.find(e => e.execution.id === automationId);
        expect(repairedAutoEntry).toBeDefined();
        expect(repairedAutoEntry?.missing).toBeUndefined();

        const setupServices = createSetupServices();
        const currentMeetingSetup = (await flujo.api().openChat(meetingChat, {})).setup;
        const repairedPlan = readyPlan(
          currentMeetingSetup.meeting!,
          await everybody(setupServices),
          answererOfAi(standInAi),
        );
        await flujo.api().changeSetup(meetingChat, { ...currentMeetingSetup, meeting: repairedPlan });
        await flujo.api().goOnWithMeeting(meetingChat, 1);
        await waitUntil(async () => (await flujo.api().meeting(meetingChat)).status === 'completed', {
          waitingFor: 'the second round of the repaired meeting to complete',
        });

        const undone = await runUndo(delId);
        expect(undone.undo?.isDone).toBe(true);
        await takeBackAis(changedAgents);

        await flujo.restart();
        expect((await modelService.readModels()).some(m => m.id === doomedAi.id)).toBe(true);
        expect((await modelService.testModel({ modelId: doomedAi.id })).ok).toBe(true);
      } finally {
        if (automationId) await runDeletion(uuid(), [{ id: automationId, name: 'Morning Briefing', kind: 'automation' }]).catch(() => undefined);
        if (personaId) await personasService.delete(personaId).catch(() => undefined);
        if (agentId) await runDeletion(uuid(), [{ id: agentId, name: agentId, kind: 'agent' }]).catch(() => undefined);
        await modelService.deleteModel(doomedAi.id).catch(() => undefined);
        await modelService.deleteModel(standInAi.id).catch(() => undefined);
      }
    },
  },
  {
    what: 'handles rate limits, quota exhaustion, context overflow, server errors, empty replies, stray tool calls, thinking, pictures, plans, and turned-off model access',
    state: 'every AI runtime failure, fallback order, vision routing, plan allowance/sign-in state, and workspace modelAccess off',
    run: async () => {
      const textOnlyPrimary = (await modelService.addModel({
        id: nextId('primary-no-vision'),
        name: 'primary-text-model',
        displayName: 'Primary Text AI',
        provider: 'openai',
        adapter: 'openai',
        baseUrl: keyProvider.baseUrl,
        ApiKey: 'sk-live-good',
        visionInputCapability: 'unsupported',
      })).model!;
      const visionBackup = (await modelService.addModel({
        id: nextId('backup-vision'),
        name: 'backup-vision-model',
        displayName: 'Backup Vision AI',
        provider: 'openai',
        adapter: 'openai',
        baseUrl: keyProvider.baseUrl,
        ApiKey: 'sk-live-good',
        visionInputCapability: 'supported',
      })).model!;
      const soloAi = (await modelService.addModel({
        id: nextId('solo-states-ai'),
        name: 'solo-states-model',
        displayName: 'Solo States AI',
        provider: 'openai',
        adapter: 'openai',
        baseUrl: keyProvider.baseUrl,
        ApiKey: 'sk-live-good',
      })).model!;
      const planAi = (await modelService.addModel({
        id: nextId('plan-codex-ai'),
        name: 'gpt-5-codex',
        displayName: 'Plan Codex AI',
        provider: 'codex',
        adapter: 'codex-cli',
        ApiKey: '',
      })).model!;

      let orderModelId = '';
      try {
        const setup = createSetupServices();
        const orderAi = await setup.connectInOrder([textOnlyPrimary, visionBackup]);
        orderModelId = orderAi.id;

        const rateLimitTurn: CustomTurn = {
          status: 429,
          headers: { 'Retry-After': '0' },
          errorBody: { error: { message: 'Rate limit reached: too many requests', type: 'rate_limit_error' } },
        };
        keyProvider.scriptedByModel.set('primary-text-model', [
          rateLimitTurn,
          rateLimitTurn,
          rateLimitTurn,
          rateLimitTurn,
        ]);
        const rateChat = nextId('chat-rate-fallback');
        await flujo.api().sendMessage(rateChat, {
          clientId: 'rl-1',
          text: 'Answer despite 429',
          when: 'after',
          setup: aiSetup(orderAi),
        });
        await flujo.rest();
        expect((await flujo.api().openChat(rateChat, {})).messages.some(
          m => m.role === 'assistant' && String(m.content).includes('Answered by backup-vision-model.'),
        )).toBe(true);

        const uploadedPic = await withXhr(() => flujo.api().uploadFile(
          { id: uuid(), name: 'diagram.png', type: 'image/png' },
          new Blob([ONE_PIXEL_PNG], { type: 'image/png' }),
          { signal: new AbortController().signal, onProgress: () => undefined },
        ));
        keyProvider.calls.length = 0;
        const picChat = nextId('chat-vision-route');
        await flujo.api().sendMessage(picChat, {
          clientId: 'pic-1',
          text: 'Read this picture',
          files: [uploadedPic],
          when: 'after',
          setup: aiSetup(orderAi),
        });
        await flujo.rest();
        const snapPic = await flujo.api().openChat(picChat, {});
        expect(snapPic.messages.some(
          m => m.role === 'assistant' && String(m.content).includes('Answered by backup-vision-model.'),
        )).toBe(true);
        expect(keyProvider.calls.some(c => c.model === 'primary-text-model')).toBe(false);

        for (const [label, turn] of [
          ['quota', {
            status: 402,
            errorBody: { error: { message: 'You exceeded your current quota, no money left.', code: 'insufficient_quota', type: 'insufficient_quota' } },
          }],
          ['too-long', {
            status: 400,
            errorBody: { error: { message: 'This model maximum context length is 4096 tokens; the text is too long.', code: 'context_length_exceeded', type: 'invalid_request_error' } },
          }],
        ] as const) {
          keyProvider.scriptedByModel.set('solo-states-model', [turn, turn, turn, turn]);
          const errChat = nextId(`chat-err-${label}`);
          await flujo.api().sendMessage(errChat, {
            clientId: 'e1',
            text: `Trigger ${label}`,
            when: 'after',
            setup: aiSetup(soloAi),
          });
          await flujo.rest();
          await waitUntil(async () => (await flujo.api().openChat(errChat, {})).row.status === 'error', {
            waitingFor: `${label} chat to end in error state without hanging`,
          });
        }

        const serverErrTurn: CustomTurn = {
          status: 500,
          errorBody: { error: { message: 'Upstream GPU crashed', type: 'server_error' } },
        };
        keyProvider.scriptedByModel.set('solo-states-model', [
          serverErrTurn,
          serverErrTurn,
          serverErrTurn,
          serverErrTurn,
        ]);
        const serverErrChat = nextId('chat-err-server-500');
        await flujo.api().sendMessage(serverErrChat, {
          clientId: 'e500',
          text: 'Trigger 500 retry window',
          when: 'after',
          setup: aiSetup(soloAi),
        });
        await waitUntil(async () => (await flujo.api().openChat(serverErrChat, {})).row.retryAt !== undefined, {
          waitingFor: 'HTTP 500 chat to advertise retryAt while waiting to try again',
        });
        const waiting500 = await flujo.api().openChat(serverErrChat, {});
        await flujo.api().stopChat(serverErrChat, { run: waiting500.row.run, messages: ['e500'] });
        await flujo.rest();

        keyProvider.scriptedByModel.set('solo-states-model', [
          { reasoningContent: 'Checking steps carefully...', content: 'Thoughtful final answer.' },
        ]);
        const thinkChat = nextId('chat-thinking');
        await flujo.api().sendMessage(thinkChat, {
          clientId: 'th-1',
          text: 'Think first',
          when: 'after',
          setup: aiSetup(soloAi),
        });
        await flujo.rest();
        expect((await flujo.api().openChat(thinkChat, {})).messages.some(
          m => m.role === 'assistant' && String(m.content).includes('Thoughtful final answer.'),
        )).toBe(true);

        keyProvider.scriptedByModel.set('solo-states-model', [{ content: '' }, { content: '' }]);
        const emptyChat = nextId('chat-empty-reply');
        await flujo.api().sendMessage(emptyChat, {
          clientId: 'emp-1',
          text: 'Say nothing',
          when: 'after',
          setup: aiSetup(soloAi),
        });
        await flujo.rest();
        const emptySnap = await flujo.api().openChat(emptyChat, {});
        expect(['completed', 'error']).toContain(emptySnap.row.status);

        keyProvider.scriptedByModel.set('solo-states-model', [{
          content: null,
          toolCalls: [{ id: 'call_ghost', type: 'function', function: { name: 'unoffered_ghost_tool', arguments: '{}' } }],
        }]);
        const strayRes = await fetch('/v1/chat/completions', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            model: `model-${modelApiName(soloAi)}`,
            stream: false,
            messages: [{ role: 'user', content: 'No tools offered here' }],
          }),
        });
        expect(strayRes.status).toBeLessThan(500);

        const now = Date.now();
        const observedIso = new Date(now).toISOString();
        const untilIso = new Date(now + 3_600_000).toISOString();
        expect(stateOf(planAi, {
          allowance: {
            modelId: planAi.id,
            provider: 'codex',
            billing: 'subscription',
            status: 'available',
            observedAt: observedIso,
            source: 'codex-app-server',
            windows: [{ id: '5h', label: '5h', remainingPercent: 65, resetAt: untilIso }],
          },
          now,
          signIns: [{ provider: 'codex', found: true, ready: true }],
          tested: undefined,
        })).toEqual({ kind: 'left', percent: 65, until: untilIso });

        expect(stateOf(planAi, {
          allowance: {
            modelId: planAi.id,
            provider: 'codex',
            billing: 'subscription',
            status: 'available',
            observedAt: observedIso,
            source: 'codex-app-server',
            windows: [{ id: '5h', label: '5h', remainingPercent: 0, resetAt: untilIso }],
          },
          now,
          signIns: [{ provider: 'codex', found: true, ready: true }],
          tested: undefined,
        })).toEqual({ kind: 'usedUp', until: untilIso });

        expect(stateOf(planAi, {
          allowance: undefined,
          now,
          signIns: [{ provider: 'codex', found: true, ready: false, next: 'sign-in' }],
          tested: undefined,
        })).toEqual({ kind: 'signedOut', provider: 'codex' });

        await signingInAgain(planAi).connectWithKey('openai', { apiKey: 'sk-plan-token' });
        expect((await modelService.readModels()).find(m => m.id === planAi.id)?.ApiKey).toBeTruthy();

        const beforeSettings = (await request<{ value: Settings }>(
          `/api/storage?key=${encodeURIComponent(StorageKey.SPEECH_SETTINGS)}&defaultValue=${encodeURIComponent('{}')}`,
        )).value;
        try {
          await request('/api/storage', 'POST', {
            key: StorageKey.SPEECH_SETTINGS,
            value: { ...beforeSettings, modelAccess: { directModelCalls: false, quickChat: false } },
          });
          const listedOff = (await (await fetch('/v1/models')).json()) as { data: Array<{ id: string }> };
          expect(listedOff.data.some(entry => entry.id.startsWith('model-'))).toBe(false);
          const completionOff = await fetch('/v1/chat/completions', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              model: `model-${modelApiName(soloAi)}`,
              stream: false,
              messages: [{ role: 'user', content: 'Blocked while direct calls off' }],
            }),
          });
          expect(completionOff.status).toBe(403);
        } finally {
          await request('/api/storage', 'POST', {
            key: StorageKey.SPEECH_SETTINGS,
            value: { ...beforeSettings, modelAccess: { directModelCalls: true, quickChat: true } },
          });
        }
        const listedOn = (await (await fetch('/v1/models')).json()) as { data: Array<{ id: string }> };
        expect(listedOn.data.some(entry => entry.id === `model-${modelApiName(soloAi)}`)).toBe(true);
      } finally {
        if (orderModelId) await modelService.deleteModel(orderModelId).catch(() => undefined);
        for (const m of [textOnlyPrimary, visionBackup, soloAi, planAi]) {
          await modelService.deleteModel(m.id).catch(() => undefined);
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
  {
    what: 'changes language, look, folder for new chats, saves shared values and uses them in an agent, and sets and changes the password',
    state: 'German locale, dark theme and landscape, project folder for new chats, plain and secret shared values in an agent, and password rotation across locked restart',
    run: async () => {
      const tempFolder = await fs.mkdtemp(path.join(os.tmpdir(), 'flujo-everyday-chat-folder-'));
      const pwWorkspaceTitle = `Password Day ${seq}`;
      let pwWorkspace = '';
      let valAgentId = '';
      const realFetch = globalThis.fetch;
      try {
        window.localStorage.setItem(LOCALE_STORAGE_KEY, 'de');
        expect(translate('de', 'language.title')).toBe('Sprache');
        expect(translate('de', 'language.title')).not.toBe(translate('en', 'language.title'));

        await request('/api/storage', 'POST', { key: StorageKey.THEME, value: 'dark' });
        writeUiPreference('flujo-ui:landscape', 'everywhere');
        writeUiPreference('flujo-ui:chat:shown-work', 'everything');
        expect(readUiPreference('flujo-ui:landscape', 'off')).toBe('everywhere');
        expect(readUiPreference('flujo-ui:chat:shown-work', 'normal')).toBe('everything');

        const setup = createSetupServices();
        const addedProj = await setup.changeProjects('add', { path: tempFolder });
        expect(addedProj.projects.some(p => p.path === tempFolder)).toBe(true);
        const chosenNew = await setup.newChat({
          folder: { path: tempFolder, name: path.basename(tempFolder) },
        });
        expect(chosenNew.folder?.path).toBe(tempFolder);

        const savedVars = await changeSharedValues({
          action: 'setAll',
          variables: {
            OFFICE_MOTTO: { value: 'Ship $& Shine', metadata: { isSecret: false } },
            SECRET_BADGE: { value: 'badge-9999', metadata: { isSecret: true } },
          },
        });
        expect(savedVars.OFFICE_MOTTO.value).toBe('Ship $& Shine');

        await expect(
          changeSharedValues({
            action: 'setAll',
            variables: { OFFICE_MOTTO: { value: 'Stale overwrite', metadata: { isSecret: false } } },
            seen: { OFFICE_MOTTO: '00000000000000000000000000000000' },
          }),
        ).rejects.toBeInstanceOf(ValuesChanged);

        const mottoAi = (await modelService.addModel({
          id: nextId('motto-ai'),
          name: 'motto-gpt',
          displayName: 'Motto AI',
          provider: 'openai',
          adapter: 'openai',
          baseUrl: keyProvider.baseUrl,
          ApiKey: 'sk-live-good',
        })).model!;
        const mottoAgent = newAgent('Motto Agent', {
          name: 'Answer',
          model: mottoAi,
          instructions: 'Motto: ${global:OFFICE_MOTTO}. Secret: ${global:SECRET_BADGE}.',
        });
        valAgentId = mottoAgent.id;
        expect((await flowService.addFlow(mottoAgent)).success).toBe(true);

        keyProvider.calls.length = 0;
        const mottoChat = nextId('motto-chat');
        await flujo.api().sendMessage(mottoChat, {
          clientId: 'mot-1',
          text: 'What is our motto?',
          when: 'after',
          setup: {
            answerer: { kind: 'agent', id: mottoAgent.id, name: mottoAgent.name },
            apps: [],
            level: 'never',
            folder: chosenNew.folder,
          },
        });
        await flujo.rest();
        expect((await setup.newChat()).folder?.path).toBe(tempFolder);
        const sentPrompt = JSON.stringify(keyProvider.calls.find(c => c.model === 'motto-gpt')?.messages ?? []);
        expect(sentPrompt).toContain('Motto: Ship $& Shine.');
        expect(sentPrompt).not.toContain('badge-9999');
        expect(sentPrompt).toContain('${global:SECRET_BADGE}');
        await modelService.deleteModel(mottoAi.id);

        const createdWs = await realFetch('/api/workspaces', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ name: pwWorkspaceTitle }),
        });
        expect(createdWs.status).toBe(201);
        pwWorkspace = ((await createdWs.json()) as { workspace: { name: string } }).workspace.name;

        const wsFetch = (url: string, init?: RequestInit) => {
          const [route, qs] = url.split('?');
          const params = new URLSearchParams(qs);
          params.set('workspace', pwWorkspace);
          return realFetch(`${route}?${params.toString()}`, init);
        };
        globalThis.fetch = wsFetch as typeof fetch;

        const pwAi = (await modelService.addModel({
          id: nextId('pw-protected-ai'),
          name: 'pw-gpt',
          displayName: 'Protected AI',
          provider: 'openai',
          adapter: 'openai',
          baseUrl: keyProvider.baseUrl,
          ApiKey: 'sk-live-good',
        })).model!;

        const firstPw = 'first-workspace-passphrase-2026!';
        const secondPw = 'second-workspace-passphrase-2026!';
        const initPwRes = await fetch('/api/encryption/secure', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'initialize', password: firstPw }),
        });
        expect(initPwRes.status).toBe(200);

        const statusAfterInit = (await (await fetch('/api/encryption/secure')).json()) as {
          protection: string;
          locked: boolean;
        };
        expect(statusAfterInit).toMatchObject({ protection: 'passphrase', locked: false });

        const changePwRes = await fetch('/api/encryption/secure', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'change_password', oldPassword: firstPw, newPassword: secondPw }),
        });
        expect(changePwRes.status).toBe(200);

        globalThis.fetch = realFetch;
        await flujo.restart();
        globalThis.fetch = wsFetch as typeof fetch;

        const lockedStatus = (await (await fetch('/api/encryption/secure')).json()) as {
          protection: string;
          locked: boolean;
        };
        expect(lockedStatus).toMatchObject({ protection: 'passphrase', locked: true });
        expect((await fetch('/api/model')).status).toBe(423);

        const badAuth = await fetch('/api/encryption/secure', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'authenticate', password: firstPw }),
        });
        expect(badAuth.status).toBe(401);

        const goodAuth = await fetch('/api/encryption/secure', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'authenticate', password: secondPw }),
        });
        expect(goodAuth.status).toBe(200);

        expect((await modelService.testModel({ modelId: pwAi.id })).ok).toBe(true);
        const pwChat = nextId('pw-unlocked-chat');
        await flujo.api().sendMessage(pwChat, {
          clientId: 'pw-1',
          text: 'Chat after password change and restart',
          when: 'after',
          setup: aiSetup(pwAi),
        });
        await flujo.rest();
        expect((await flujo.api().openChat(pwChat, {})).messages.some(
          m => m.role === 'assistant' && String(m.content).includes('Answered by pw-gpt.'),
        )).toBe(true);

        globalThis.fetch = realFetch;
        expect((await createSetupServices().newChat()).folder?.path).toBe(tempFolder);
        const themeAfterRestart = (await request<{ value: string }>(
          `/api/storage?key=${encodeURIComponent(StorageKey.THEME)}&defaultValue=${encodeURIComponent('"system"')}`,
        )).value;
        expect(themeAfterRestart).toBe('dark');
      } finally {
        globalThis.fetch = realFetch;
        if (valAgentId) await runDeletion(uuid(), [{ id: valAgentId, name: valAgentId, kind: 'agent' }]).catch(() => undefined);
        await createSetupServices().newChat({ folder: undefined }).catch(() => undefined);
        await createSetupServices().changeProjects('remove', { path: tempFolder }).catch(() => undefined);
        if (pwWorkspace) {
          await realFetch('/api/workspaces', {
            method: 'DELETE',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ name: pwWorkspace }),
          }).catch(() => undefined);
          await realFetch(`/api/workspaces/deleted/${encodeURIComponent(pwWorkspace)}`, {
            method: 'DELETE',
          }).catch(() => undefined);
        }
        await fs.rm(tempFolder, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }).catch(() => undefined);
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
