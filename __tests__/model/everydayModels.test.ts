/**
 * What a person does on an ordinary day with AI models, usage, settings, shared values,
 * passwords, and the first start: the page's own code and services against the real
 * FLUJO server, real routes, real runs, real files, and restarts in between.
 */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createSetupServices } from '@/frontend/chat/setup/services';
import { changesOf, draftOf, withSharedKey } from '@/frontend/components/models/page/connectionDraft';
import { placedNextTo } from '@/frontend/components/models/page/modelOrder';
import { stateOf } from '@/frontend/components/models/page/modelState';
import { ModelsStore } from '@/frontend/components/models/page/modelsStore';
import { flowService } from '@/frontend/services/flow';
import { modelService } from '@/frontend/services/model';
import { changeSharedValues } from '@/frontend/services/sharedValues';
import { request } from '@/frontend/utils/request';
import { DEFAULT_FLUJO_AGENT_ID } from '@/shared/flujoAgent';
import type { ChatSetup } from '@/shared/types/chatPage';
import type { Model } from '@/shared/types/model';
import { answersNewChats, canAnswerChats, newChatAiOf } from '@/shared/types/model/newChats';
import type { ShownValues } from '@/shared/types/storage/globalValues';
import { CHAT_NAME_INSTRUCTION } from '@/utils/shared/conversationTitle';
import { RealChatServer } from '../helpers/realChatServer';
import { waitUntil } from '../helpers/waitFor';

jest.setTimeout(90_000);

interface ProviderCall {
  path: string;
  auth: string | undefined;
  model?: string;
  messages?: unknown[];
  stream?: boolean;
}

class KeyCheckedProvider {
  readonly calls: ProviderCall[] = [];
  validKeys = new Set<string>(['sk-live-good']);
  supportsTools = true;
  costUsd: number | undefined;
  statusOverride: { status: number; message: string; headers?: Record<string, string> } | undefined;
  baseUrl = '';
  private server!: Server;

  async start(): Promise<void> {
    this.server = createServer((req, res) => void this.handle(req, res));
    await new Promise<void>(resolve => this.server.listen(0, '127.0.0.1', resolve));
    this.baseUrl = `http://127.0.0.1:${(this.server.address() as AddressInfo).port}/v1`;
  }

  async close(): Promise<void> {
    this.server.closeAllConnections();
    await new Promise<void>(resolve => this.server.close(() => resolve()));
  }

  reset(): void {
    this.calls.length = 0;
    this.validKeys = new Set(['sk-live-good']);
    this.supportsTools = true;
    this.costUsd = undefined;
    this.statusOverride = undefined;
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
      if (!bearer || !this.validKeys.has(bearer)) {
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
          tools?: Array<{ function?: { name?: string } }>;
        })
      : {};
    const msgText = JSON.stringify(body.messages ?? []);
    if (!msgText.includes(CHAT_NAME_INSTRUCTION)) {
      this.calls.push({ path: url, auth: bearer, model: body.model, messages: body.messages, stream: body.stream });
    }

    if (!bearer || !this.validKeys.has(bearer)) {
      res.writeHead(401, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: { message: 'Incorrect API key provided', code: 'invalid_api_key' } }));
      return;
    }

    if (this.statusOverride) {
      const { status, message, headers = {} } = this.statusOverride;
      this.statusOverride = undefined;
      res.writeHead(status, { 'Content-Type': 'application/json', ...headers });
      res.end(JSON.stringify({ error: { message } }));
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

    const replyText = receiptMatch
      ? receiptMatch[1]
      : msgText.includes(CHAT_NAME_INSTRUCTION)
        ? 'Everyday Chat'
        : `Answered by ${body.model ?? 'custom'}.`;

    if (body.stream) {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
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
let seq = 0;
const nextId = (prefix: string) => `${prefix}-${(seq += 1)}`;

beforeAll(async () => {
  keyProvider = new KeyCheckedProvider();
  await keyProvider.start();
  flujo = await RealChatServer.start();
});

beforeEach(() => {
  keyProvider.reset();
});

afterEach(async () => {
  flujo.ai.finishAll();
  await flujo.rest();
});

afterAll(async () => {
  await flujo.close();
  await keyProvider.close();
});

const readEnvVars = async (): Promise<ShownValues> =>
  (await request<{ variables: ShownValues }>('/api/env?includeSecrets=false')).variables;

const aiSetup = (model: Pick<Model, 'id' | 'displayName' | 'name'>): ChatSetup => ({
  answerer: { kind: 'ai', id: model.id, name: model.displayName || model.name },
  apps: [],
  level: 'never',
});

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
      // Remote-like service (litellm at custom baseUrl) so FLUJO requires a key instead of treating localhost as key-free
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

      // Chat works with the shared value key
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

      // Rename TEAM_AI_KEY -> RENAMED_AI_KEY (masked secret rename keeps TEAM_AI_KEY so existing AI still works)
      const afterRename = await changeSharedValues({
        action: 'setAll',
        variables: { RENAMED_AI_KEY: { value: envAfterCreate.TEAM_AI_KEY.value, metadata: { isSecret: true } } },
        renames: { RENAMED_AI_KEY: 'TEAM_AI_KEY' },
      });
      expect(afterRename.RENAMED_AI_KEY).toBeDefined();
      expect(afterRename.TEAM_AI_KEY).toBeDefined();

      const testedAfterRename = await modelService.testModel({ modelId: savedModel.id });
      expect(testedAfterRename.ok).toBe(true);

      // Now delete TEAM_AI_KEY while the AI still points to ${global:TEAM_AI_KEY}
      keyProvider.calls.length = 0;
      const afterDelete = await changeSharedValues({
        action: 'setAll',
        variables: {},
        remove: ['TEAM_AI_KEY'],
      });
      expect(afterDelete.TEAM_AI_KEY).toBeUndefined();

      // 1) Page state must show noKey now that TEAM_AI_KEY is gone from shared values
      const store = new ModelsStore(modelService);
      await store.load();
      const current = store.getView().items.find(m => m.id === savedModel.id)!;
      const envNow = await readEnvVars();
      expect(stateOf(current, { allowance: undefined, now: Date.now(), signIns: [], tested: undefined, sharedValues: envNow }))
        .toEqual({ kind: 'noKey' });

      // 2) Neither testModel, checkSavedKey, nor a chat turn may send literal "${global:TEAM_AI_KEY}" to the server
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

      // The provider must NEVER have received literal "${global:TEAM_AI_KEY}" over the wire,
      // and the AI must NOT be marked keyRefused as if the provider refused a real key.
      expect(keyProvider.calls).toEqual([]);
      const reloaded = (await modelService.readModels()).find(m => m.id === savedModel.id)!;
      expect(reloaded.keyRefused).toBeUndefined();

      // Pointing the AI at the renamed shared value restores service across a restart
      const setupServices = createSetupServices();
      void setupServices;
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
    },
  },
  {
    what: 'starts fresh with a non-tool AI first, adds chat AIs, makes another the normal AI, and replaces all AIs after deleting them',
    state: 'built-in agent and new-chat AI with a non-tool model at the top and deleted previous AIs',
    run: async () => {
      // Ensure first-start initialization creates the shipped FLUJO agent in a clean workspace state
      const existing = await modelService.readModels();
      const played = existing.find(m => m.id === 'played')!;
      try {
        for (const m of existing) await modelService.deleteModel(m.id);
        const initRes = await fetch('/api/init');
        expect(initRes.status).toBe(200);

        // 1) Add an AI without tool support first (e.g. an image/plain-text model)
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

        // 2) Add the first chat-capable AI: shipped FLUJO agent must adopt it even though Pictures Only is at index 0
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

        // 3) Add a second chat-capable AI, start a chat with it (recording LAST_CHOICES), then move it above Chat One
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

        // Start a chat explicitly with Chat One so LAST_CHOICES remembers Chat One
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

        // Move Chat Two above Chat One while Pictures Only sits at index 0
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

        // 4) Delete all models, then add a brand-new AI: the shipped FLUJO agent must adopt it instead of keeping the deleted id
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

        // Running the shipped FLUJO agent in a chat succeeds with Fresh Chat AI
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
        // Restore the standard played model for subsequent rows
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
];

/** Runs browser-only service calls with an EventTarget `window`, then restores Node's global state. */
async function withBrowserWindow<T>(work: () => Promise<T>): Promise<T> {
  const host = globalThis as { window?: unknown };
  const hadWindow = 'window' in host;
  const previous = host.window;
  if (!hadWindow) host.window = new EventTarget();
  try {
    return await work();
  } finally {
    if (!hadWindow) Reflect.deleteProperty(host, 'window');
    else host.window = previous;
  }
}

describe('everyday work with AI models, usage, settings, and the first start', () => {
  it.each(rows)('$what ($state)', async ({ run }) => {
    await withBrowserWindow(run);
  });
});
