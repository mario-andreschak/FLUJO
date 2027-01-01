import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, appendFileSync, readFileSync, promises as fs } from 'node:fs';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import type { GoogleGenAIOptions, Interactions } from '@google/genai';
import { Agent } from 'undici';
import { antigravityInputs } from '@/shared/types/model/antigravityInputs';
import type { ChatSetup } from '@/shared/types/chatPage';
import type { Model } from '@/shared/types/model';
import { StorageKey } from '@/shared/types/storage';
import { CHAT_NAME_INSTRUCTION } from '@/utils/shared/conversationTitle';
import { startAnthropicStandIn, systemTextOf as anthropicSystemTextOf, textOf as anthropicTextOf } from '../../scripts/anthropic-stand-in.mjs';
import type { RealChatServer } from './realChatServer';
import { waitUntil } from './waitFor';

const AGY_PEER = path.join(__dirname, 'antigravityStandInProgram.cjs');
const CODEX_PEER = path.join(__dirname, 'codexStandInProgram.cjs');

export type AiKind =
  | 'claude-sign-in'
  | 'codex-sign-in'
  | 'antigravity-sign-in'
  | 'antigravity-text-only'
  | 'signin-fallback'
  | 'key-openai'
  | 'key-responses'
  | 'key-anthropic'
  | 'key-gemini';

export interface ToolCallInstruction {
  name: string;
  args?: Record<string, unknown>;
}

export interface TurnAction {
  text?: string;
  partialText?: string;
  thought?: string;
  toolCalls?: ToolCallInstruction[];
  images?: string[];
  exit?: number;
  hang?: boolean;
  compact?: boolean;
  notice?: string;
  rpcError?: { code: number; message: string };
  codexError?: { kind: string; message: string };
  httpError?: { status: number; message: string; type?: string };
  requestUserInput?: Array<{
    id: string;
    header?: string;
    question: string;
    isOther?: boolean;
    isSecret?: boolean;
    options?: Array<{ label: string; description?: string }> | null;
  }>;
}

export interface ObservedPicture {
  mimeType?: string;
  bytes: number;
  exists?: boolean;
}

export interface ObservedDocument {
  mimeType?: string;
  bytes: number;
}

export interface ObservedTurn {
  provider: string;
  sessionId?: string;
  resumed: boolean;
  forked?: boolean;
  model?: string;
  effort?: string;
  systemPrompt?: string;
  text: string;
  pictures: ObservedPicture[];
  documents: ObservedDocument[];
  tools: string[];
  steered: Array<{ text: string; pictures: ObservedPicture[]; documents?: ObservedDocument[] }>;
  raw: unknown;
}

interface HeldTurn {
  turn: ObservedTurn;
  resolve: (action: TurnAction) => void;
}

interface RuntimeFlags {
  claudeMissing: boolean;
  claudeSignedIn: boolean;
  claudeVersion: string;
  codexMissing: boolean;
  codexSignedIn: boolean;
  codexVersion: string;
  agyMissing: boolean;
  agySignedIn: boolean;
  agyVersion: string;
  geminiOrigin: string;
  controlUrl: string;
}

const runtimeFlags: RuntimeFlags = {
  claudeMissing: false,
  claudeSignedIn: true,
  claudeVersion: '2.1.336',
  codexMissing: false,
  codexSignedIn: true,
  codexVersion: '0.180.0',
  agyMissing: false,
  agySignedIn: true,
  agyVersion: '1.5.22',
  geminiOrigin: '',
  controlUrl: '',
};

let activeController: SignInAiStandIns | undefined;

export function matchOfferedTool(offered: readonly string[], requested: string): string {
  if (offered.includes(requested)) return requested;
  const byDouble = offered.find(t => t.endsWith(`__${requested}`));
  if (byDouble) return byDouble;
  const byMcpHash = offered.find(t => t.startsWith(`mcp_${requested}_`));
  if (byMcpHash) return byMcpHash;
  const bySingle = offered.find(t => t.endsWith(`_${requested}`));
  if (bySingle) return bySingle;
  const byIncludes = offered.find(t => t.includes(requested));
  if (byIncludes) return byIncludes;
  if (requested.length > 24) {
    const prefix = requested.slice(0, 24);
    const byTruncated = offered.find(t => t.includes(prefix));
    if (byTruncated) return byTruncated;
  }
  return requested;
}

jest.mock('@/backend/services/model/adapters/antigravityAcpProfile', () => {
  const actual = jest.requireActual<typeof import('@/backend/services/model/adapters/antigravityAcpProfile')>(
    '@/backend/services/model/adapters/antigravityAcpProfile',
  );
  const { antigravityProblem } = jest.requireActual<typeof import('@/backend/services/model/adapters/antigravityAcpErrors')>(
    '@/backend/services/model/adapters/antigravityAcpErrors',
  );
  return {
    ...actual,
    isAntigravityCliInstalled: () => !runtimeFlags.agyMissing,
    resolveAgyRuntime: async () => {
      if (runtimeFlags.agyMissing) throw antigravityProblem('agy_missing');
      const ver = runtimeFlags.agyVersion;
      const parts = /^(\d+)\.(\d+)\.(\d+)$/.exec(ver)?.slice(1).map(Number);
      if (!parts || (parts[0] === 1 && (parts[1] < 5 || (parts[1] === 5 && parts[2] < 22)))) {
        throw Object.assign(antigravityProblem('agy_outdated', { version: ver }), { version: ver });
      }
      if (parts[0] > 1) {
        throw Object.assign(antigravityProblem('agy_unsupported_major', { version: ver }), { version: ver });
      }
      return { binary: process.execPath, version: ver };
    },
    agyLaunch: async (
      profile: Parameters<typeof actual.agyLaunch>[0],
      purpose: Parameters<typeof actual.agyLaunch>[1],
      extraArgs: readonly string[] = [],
      options: { recheck?: boolean; apiKey?: string } = {},
    ) => {
      if (runtimeFlags.agyMissing) throw antigravityProblem('agy_missing');
      return {
        command: process.execPath,
        args: [AGY_PEER, ...actual.agyArguments(profile, purpose, extraArgs)],
        cwd: profile.workDir,
        env: {
          ...actual.agyEnvironment(profile, process.env, options.apiKey),
          FLUJO_STANDIN_CONTROL_URL: runtimeFlags.controlUrl,
          FLUJO_STANDIN_AGY_VERSION: runtimeFlags.agyVersion,
        },
        version: runtimeFlags.agyVersion,
      };
    },
  };
});

jest.mock('@/backend/services/model/adapters/codexRuntimeUpdate', () => ({
  acquireOrdinaryCodexExecutable: async () => {
    if (runtimeFlags.codexMissing) {
      throw Object.assign(new Error('Codex CLI executable is missing on this computer.'), { code: 'ENOENT' });
    }
    return { executable: CODEX_PEER, release: async () => {} };
  },
  readOrdinaryCodexVersion: async () => {
    if (runtimeFlags.codexMissing) throw Object.assign(new Error('Codex CLI executable is missing.'), { code: 'ENOENT' });
    return runtimeFlags.codexVersion;
  },
  readCodexRuntimeCompatibility: async () => ({
    cliVersion: runtimeFlags.codexVersion,
    sdkVersion: '0.162.1',
    protocolContract: 'flujo-codex-app-server-v1',
  }),
}));

jest.mock('@/backend/services/model/adapters/codexModelCatalog', () => ({
  prepareCodexModelCatalogSnapshot: async () => undefined,
}));

jest.mock('@/backend/services/model/adapters/codexAppServerProcess', () => {
  const actual = jest.requireActual<typeof import('@/backend/services/model/adapters/codexAppServerProcess')>(
    '@/backend/services/model/adapters/codexAppServerProcess',
  );
  return {
    ...actual,
    startOwnedCodexAppServer: (input: Parameters<typeof actual.startOwnedCodexAppServer>[0]) => {
      if (input.executable === CODEX_PEER) {
        return actual.startOwnedCodexAppServer({
          ...input,
          executable: process.execPath,
          args: [CODEX_PEER, ...(input.args ?? ['app-server'])],
          env: {
            ...input.env,
            FLUJO_STANDIN_CONTROL_URL: runtimeFlags.controlUrl,
            FLUJO_STANDIN_CODEX_VERSION: runtimeFlags.codexVersion,
          },
        });
      }
      return actual.startOwnedCodexAppServer(input);
    },
  };
});

jest.mock('@anthropic-ai/claude-agent-sdk', () => ({
  query: (params: { prompt: AsyncIterable<unknown>; options: Record<string, unknown> }) => {
    if (!activeController) throw new Error('SignInAiStandIns is not active');
    return activeController.runClaudeQuery(params);
  },
  prewarm: jest.fn(),
  createSdkMcpServer: (cfg: unknown) => ({ __server: cfg }),
  tool: (name: string, description: string, shape: unknown, handler: unknown) => ({ name, description, shape, handler }),
}));

jest.mock('@google/genai', () => {
  const actual = jest.requireActual<typeof import('@google/genai')>('@google/genai');
  return {
    ...actual,
    GoogleGenAI: class extends actual.GoogleGenAI {
      constructor(options: GoogleGenAIOptions) {
        super({
          ...options,
          httpOptions: {
            ...options.httpOptions,
            baseUrl: runtimeFlags.geminiOrigin,
            apiVersion: 'v1beta',
            fetch: async (url, init) => {
              const response = await fetch(url, init);
              Object.defineProperty(response, 'json', { value: async () => JSON.parse(await response.text()) });
              return response;
            },
          },
        });
      }
    },
  };
});

function parseClaudeBlocks(content: unknown): {
  text: string;
  pictures: ObservedPicture[];
  documents: ObservedDocument[];
} {
  if (typeof content === 'string') return { text: content, pictures: [], documents: [] };
  if (!Array.isArray(content)) return { text: '', pictures: [], documents: [] };
  const texts: string[] = [];
  const pictures: ObservedPicture[] = [];
  const documents: ObservedDocument[] = [];
  for (const raw of content) {
    const block = raw as Record<string, unknown>;
    if (block?.type === 'text' && typeof block.text === 'string') {
      texts.push(block.text);
    } else if (block?.type === 'image') {
      const source = (block.source ?? {}) as Record<string, unknown>;
      const data = typeof source.data === 'string' ? source.data : '';
      pictures.push({
        mimeType: typeof source.media_type === 'string' ? source.media_type : undefined,
        bytes: data ? Buffer.from(data, 'base64').length : 0,
      });
    } else if (block?.type === 'document') {
      const source = (block.source ?? {}) as Record<string, unknown>;
      const data = typeof source.data === 'string' ? source.data : '';
      documents.push({
        mimeType: typeof source.media_type === 'string' ? source.media_type : undefined,
        bytes: data ? Buffer.from(data, 'base64').length : 0,
      });
    }
  }
  return { text: texts.join('\n'), pictures, documents };
}

function validateAnthropicMessagesWire(body: Record<string, unknown>): string | undefined {
  const messages = Array.isArray(body.messages) ? (body.messages as Array<Record<string, unknown>>) : [];
  if (messages.length === 0) return 'messages: at least one message is required';
  if (messages[0].role !== 'user') return `messages.0: first message must use the "user" role (got "${String(messages[0].role)}")`;
  if (messages.at(-1)?.role !== 'user') return 'messages: last message must use the "user" role';
  for (let i = 0; i < messages.length; i += 1) {
    const msg = messages[i];
    const content = msg.content;
    if (typeof content === 'string') {
      if (!content.length) return `messages.${i}.content: must not be empty`;
    } else if (Array.isArray(content)) {
      if (content.length === 0) return `messages.${i}.content: must not be empty`;
      for (const block of content as Array<Record<string, unknown>>) {
        if (block?.type === 'tool_use' && typeof block.name === 'string' && block.name.length > 128) {
          return `messages.${i}.tool_use.name: exceeds 128 characters`;
        }
      }
    } else {
      return `messages.${i}.content: invalid content`;
    }
  }
  return undefined;
}

function findOverlong64ToolName(names: readonly string[]): string | undefined {
  return names.find(name => name.length > 64);
}

async function readJsonBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) chunks.push(Buffer.from(chunk as Buffer));
  const raw = Buffer.concat(chunks).toString('utf8');
  return raw ? (JSON.parse(raw) as Record<string, unknown>) : {};
}

const dispatcherSymbol = Symbol.for('undici.globalDispatcher.1');

export class SignInAiStandIns {
  readonly flags = runtimeFlags;
  readonly turns: ObservedTurn[] = [];
  summariesCount = 0;
  thinks = false;
  nextAction: TurnAction | undefined;
  /** What the services do not take: a refusal for such a turn. */
  rules: ((turn: ObservedTurn) => TurnAction | undefined) | undefined;
  readonly held: HeldTurn[] = [];
  private controlServer!: Server;
  private responsesServer!: Server;
  private geminiServer!: Server;
  private anthropicStandIn!: Awaited<ReturnType<typeof startAnthropicStandIn>>;
  private undiciAgent: Agent | undefined;
  responsesBaseUrl = '';
  anthropicBaseUrl = '';

  static async start(flujo: RealChatServer): Promise<SignInAiStandIns> {
    const instance = new SignInAiStandIns();
    activeController = instance;
    if (!Reflect.get(globalThis, dispatcherSymbol)) {
      instance.undiciAgent = new Agent();
      Object.defineProperty(globalThis, dispatcherSymbol, { value: instance.undiciAgent, configurable: true });
    }
    await instance.startControlServer();
    await instance.startResponsesServer();
    await instance.startGeminiServer();
    await instance.startAnthropicServer();
    await instance.seedSignInHomes(flujo);
    return instance;
  }

  async seedSignInHomes(flujo: RealChatServer): Promise<void> {
    const codexHome = process.env.CODEX_HOME!;
    await fs.mkdir(codexHome, { recursive: true });
    await fs.writeFile(
      path.join(codexHome, 'auth.json'),
      JSON.stringify({ auth_mode: 'chatgpt', tokens: { account_id: 'stand-in-chatgpt-account', access_token: 'stand-in-token', refresh_token: 'stand-in-refresh' } }),
      'utf8',
    );
    process.env.FLUJO_TEST_CLAUDE_SESSION_DIR = flujo.inDb('..');
  }

  async registerModels(flujo: RealChatServer): Promise<Record<AiKind, ChatSetup>> {
    const { loadItem, saveItem } = flujo.part<typeof import('@/utils/storage/backend')>('utils/storage/backend');
    const existing = await loadItem<Model[]>(StorageKey.MODELS, []);
    const openAiBase = existing.find(m => m.id === 'played')?.baseUrl ?? '';
    const models: Model[] = [
      ...existing.filter(m => m.id === 'played'),
      {
        id: 'claude-sign-in',
        name: 'sonnet',
        displayName: 'Claude Sonnet (Sign-In)',
        provider: 'claude-subscription',
        adapter: 'claude-cli',
        ApiKey: '',
        baseUrl: '',
        promptTemplate: '',
        reasoningEffort: 'medium',
        supportsTools: true,
      },
      {
        id: 'codex-sign-in',
        name: 'gpt-5.4-codex',
        displayName: 'Codex (Sign-In)',
        provider: 'codex',
        adapter: 'codex-cli',
        ApiKey: '',
        baseUrl: '',
        promptTemplate: '',
        reasoningEffort: 'medium',
        supportsTools: true,
      },
      {
        id: 'antigravity-sign-in',
        name: 'gemini-3.1-pro',
        displayName: 'Gemini 3.1 Pro (Google Sign-In)',
        provider: 'antigravity-cli',
        adapter: 'antigravity-cli',
        ApiKey: '',
        baseUrl: '',
        promptTemplate: '',
        supportsTools: true,
        ...antigravityInputs('gemini-3.1-pro'),
      },
      {
        id: 'antigravity-text-only',
        name: 'gpt-oss-120b',
        displayName: 'GPT-OSS 120B (Google Sign-In)',
        provider: 'antigravity-cli',
        adapter: 'antigravity-cli',
        ApiKey: '',
        baseUrl: '',
        promptTemplate: '',
        supportsTools: true,
        ...antigravityInputs('gpt-oss-120b'),
      },
      {
        id: 'key-openai',
        name: 'gpt-4.1',
        displayName: 'OpenAI Key AI',
        provider: 'openai',
        adapter: 'openai',
        ApiKey: 'sk-standin-openai',
        baseUrl: this.responsesBaseUrl,
        promptTemplate: '',
        supportsTools: true,
      },
      {
        id: 'key-responses',
        name: 'gpt-5.4',
        displayName: 'OpenAI Responses Key AI',
        provider: 'openai',
        adapter: 'openai-responses',
        ApiKey: 'sk-standin-responses',
        baseUrl: this.responsesBaseUrl,
        promptTemplate: '',
        reasoningEffort: 'medium',
        supportsTools: true,
      },
      {
        id: 'key-anthropic',
        name: 'claude-sonnet-5-6',
        displayName: 'Anthropic Key AI',
        provider: 'anthropic',
        adapter: 'anthropic',
        ApiKey: 'sk-ant-api03-standin',
        baseUrl: this.anthropicBaseUrl,
        promptTemplate: '',
        reasoningEffort: 'medium',
        supportsTools: true,
      },
      {
        id: 'key-gemini',
        name: 'gemini-4-carbon',
        displayName: 'Gemini Key AI',
        provider: 'gemini',
        adapter: 'gemini',
        ApiKey: 'AIza-standin-gemini',
        baseUrl: '',
        promptTemplate: '',
        thinkingLevel: 'medium',
        supportsTools: true,
      },
      {
        id: 'signin-fallback',
        name: 'policy/signin-fallback',
        displayName: 'Sign-In Fallback Policy',
        provider: 'openai',
        ApiKey: '',
        baseUrl: '',
        promptTemplate: '',
        fallbackPolicy: {
          modelIds: ['claude-sign-in', 'antigravity-sign-in', 'codex-sign-in'],
          cooldownSeconds: 0,
        },
      },
    ];
    await saveItem(StorageKey.MODELS, models);

    const setupFor = (id: AiKind, name: string): ChatSetup => ({
      answerer: { kind: 'ai', id, name },
      apps: [],
      level: 'never',
    });
    return {
      'claude-sign-in': setupFor('claude-sign-in', 'Claude Sonnet (Sign-In)'),
      'codex-sign-in': setupFor('codex-sign-in', 'Codex (Sign-In)'),
      'antigravity-sign-in': setupFor('antigravity-sign-in', 'Gemini 3.1 Pro (Google Sign-In)'),
      'antigravity-text-only': setupFor('antigravity-text-only', 'GPT-OSS 120B (Google Sign-In)'),
      'signin-fallback': setupFor('signin-fallback', 'Sign-In Fallback Policy'),
      'key-openai': setupFor('key-openai', 'OpenAI Key AI'),
      'key-responses': setupFor('key-responses', 'OpenAI Responses Key AI'),
      'key-anthropic': setupFor('key-anthropic', 'Anthropic Key AI'),
      'key-gemini': setupFor('key-gemini', 'Gemini Key AI'),
    };
  }

  resetFlags(): void {
    this.thinks = false;
    this.summariesCount = 0;
    this.nextAction = undefined;
    for (const h of this.held.splice(0)) h.resolve({ text: 'Done.' });
    Object.assign(this.flags, {
      claudeMissing: false,
      claudeSignedIn: true,
      claudeVersion: '2.1.336',
      codexMissing: false,
      codexSignedIn: true,
      codexVersion: '0.180.0',
      agyMissing: false,
      agySignedIn: true,
      agyVersion: '1.5.22',
    });
  }

  isThinkingAbout(needle: string): boolean {
    return this.held.some(h => h.turn.text.includes(needle) || h.turn.steered.some(s => s.text.includes(needle)));
  }

  async goOn(needle: string, action: TurnAction | string = 'Done.'): Promise<void> {
    try {
      await waitUntil(() => this.isThinkingAbout(needle), { waitingFor: `stand-in AI to think about "${needle}"` });
    } catch (err) {
      const heldSummary = this.held.map(h => `${h.turn.provider}:${h.turn.text.slice(0, 160)}[steered:${h.turn.steered.map(s => s.text.slice(0, 80)).join(',')}]`).join(' || ');
      throw new Error(`${err instanceof Error ? err.message : String(err)} (held=${heldSummary || 'none'})`);
    }
    const idx = this.held.findIndex(h => h.turn.text.includes(needle) || h.turn.steered.some(s => s.text.includes(needle)));
    const [found] = this.held.splice(idx, 1);
    const normalized: TurnAction = typeof action === 'string' ? { text: action } : action;
    if (normalized.toolCalls) {
      normalized.toolCalls = normalized.toolCalls.map(tc => ({
        ...tc,
        name: matchOfferedTool(found.turn.tools, tc.name),
      }));
    }
    found.resolve(normalized);
  }

  lastTurn(provider?: string): ObservedTurn | undefined {
    return provider ? [...this.turns].reverse().find(t => t.provider === provider) : this.turns.at(-1);
  }

  private async decide(turn: ObservedTurn, signal?: AbortSignal): Promise<TurnAction> {
    if (turn.text.includes(CHAT_NAME_INSTRUCTION) || (turn.systemPrompt ?? '').includes(CHAT_NAME_INSTRUCTION)) {
      return { text: 'Named by its AI' };
    }
    const SUMMARY_NEEDLE = 'You keep the running summary of one long conversation';
    if (turn.text.includes(SUMMARY_NEEDLE) || (turn.systemPrompt ?? '').includes(SUMMARY_NEEDLE)) {
      this.summariesCount += 1;
      return { text: 'Summary of earlier turns.' };
    }
    const MEMORY_MAINT_NEEDLE = 'restricted post-Activity memory maintenance';
    if (turn.text.includes(MEMORY_MAINT_NEEDLE) || (turn.systemPrompt ?? '').includes(MEMORY_MAINT_NEEDLE)) {
      return { text: 'Done.' };
    }
    this.turns.push(turn);
    const refusal = this.rules?.(turn);
    if (refusal) return refusal;
    if (this.nextAction) {
      const act = this.nextAction;
      this.nextAction = undefined;
      if (act.toolCalls) {
        act.toolCalls = act.toolCalls.map(tc => ({ ...tc, name: matchOfferedTool(turn.tools, tc.name) }));
      }
      return act;
    }
    if (!this.thinks) return { text: 'Done.' };
    return new Promise<TurnAction>((resolve) => {
      const entry: HeldTurn = { turn, resolve };
      this.held.push(entry);
      signal?.addEventListener('abort', () => {
        const idx = this.held.indexOf(entry);
        if (idx >= 0) this.held.splice(idx, 1);
        resolve({ text: '' });
      }, { once: true });
    });
  }

  private async startControlServer(): Promise<void> {
    this.controlServer = createServer(async (req, res) => {
      const body = await readJsonBody(req);
      if (req.url === '/state') {
        const provider = String(body.provider ?? '');
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          signedIn: provider === 'antigravity' ? this.flags.agySignedIn : this.flags.codexSignedIn,
          agyVersion: this.flags.agyVersion,
          codexVersion: this.flags.codexVersion,
        }));
        return;
      }
      if (req.url === '/steered') {
        const sessionId = String(body.sessionId ?? '');
        const steer = (body.steer ?? {}) as { text?: string; pictures?: ObservedPicture[] };
        const active = [...this.turns].reverse().find(t => t.sessionId === sessionId);
        if (active) {
          active.steered.push({ text: String(steer.text ?? ''), pictures: steer.pictures ?? [] });
        }
        res.writeHead(200, { 'Content-Type': 'application/json' }).end('{}');
        return;
      }
      if (req.url === '/turn') {
        const inputs = Array.isArray(body.inputs) ? (body.inputs as Array<{ text?: string; pictures?: Array<Record<string, unknown>> }>) : [];
        const feedback = Array.isArray(body.toolFeedback) ? body.toolFeedback : [];
        const text = [
          ...inputs.map(i => i.text ?? ''),
          ...(feedback.length ? [JSON.stringify(feedback)] : []),
        ].filter(Boolean).join('\n');
        const pictures: ObservedPicture[] = inputs.flatMap(i => (i.pictures ?? []).map(p => ({
          mimeType: typeof p.mimeType === 'string' ? p.mimeType : typeof p.ext === 'string' ? `image/${p.ext}` : undefined,
          bytes: typeof p.bytes === 'number' ? p.bytes : typeof p.data === 'string' ? Buffer.from(p.data, 'base64').length : 0,
          ...(typeof p.exists === 'boolean' ? { exists: p.exists } : {}),
        })));
        const toolFeedbackPictures = feedback.flatMap((fb: Record<string, unknown>) =>
          (Array.isArray(fb.content) ? fb.content : [])
            .filter((c: Record<string, unknown>) => c?.type === 'image' && typeof c.data === 'string')
            .map((c: Record<string, unknown>) => ({
              mimeType: typeof c.mimeType === 'string' ? c.mimeType : undefined,
              bytes: Buffer.from(String(c.data), 'base64').length,
            })),
        );
        const abort = new AbortController();
        res.on('close', () => { if (!res.writableEnded) abort.abort(); });
        const observed: ObservedTurn = {
          provider: String(body.provider ?? ''),
          sessionId: typeof body.sessionId === 'string' ? body.sessionId : undefined,
          resumed: Boolean(body.resumed),
          forked: Boolean(body.forked),
          model: typeof body.model === 'string' ? body.model : undefined,
          effort: typeof body.effort === 'string' ? body.effort : undefined,
          systemPrompt: typeof body.developerInstructions === 'string' ? body.developerInstructions : undefined,
          text,
          pictures: [...pictures, ...toolFeedbackPictures],
          documents: [],
          tools: Array.isArray(body.tools) ? (body.tools as string[]) : [],
          steered: [],
          raw: body,
        };
        const action = await this.decide(observed, abort.signal);
        if (!res.writableEnded) {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify(action));
        }
        return;
      }
      res.writeHead(404).end();
    });
    await new Promise<void>(resolve => this.controlServer.listen(0, '127.0.0.1', resolve));
    this.flags.controlUrl = `http://127.0.0.1:${(this.controlServer.address() as AddressInfo).port}`;
  }

  runClaudeQuery({ prompt, options }: { prompt: AsyncIterable<unknown>; options: Record<string, unknown> }): AsyncGenerator<unknown> & { close?: () => Promise<void>; interrupt?: () => Promise<void> } {
    const flags = this.flags;
    const decideTurn = (turn: ObservedTurn, sig?: AbortSignal) => this.decide(turn, sig);
    const abortController = options.abortController as AbortController | undefined;
    const signal = abortController?.signal;
    const env = (options.env ?? {}) as Record<string, string>;
    const configDir = env.CLAUDE_CONFIG_DIR || '';
    const resumeId = typeof options.resume === 'string' ? options.resume : undefined;
    const sessionId = resumeId ?? randomUUID();
    const transcriptDir = configDir ? path.join(configDir, 'projects', 'workspace') : '';
    const transcriptFile = transcriptDir ? path.join(transcriptDir, `${sessionId}.jsonl`) : '';

    const mcpServer = (options.mcpServers as Record<string, { __server?: { tools?: Array<{ name: string; handler: (args: Record<string, unknown>, extra: unknown) => Promise<unknown> }> } }> | undefined)?.flujo?.__server;
    const sdkTools = mcpServer?.tools ?? [];
    const hooks = (options.hooks ?? {}) as Record<string, Array<{ hooks: Array<(...a: unknown[]) => Promise<unknown>> }>>;
    const canUseTool = options.canUseTool as ((name: string, input: Record<string, unknown>, opts: { toolUseID: string; signal?: AbortSignal }) => Promise<{ behavior: 'allow' | 'deny'; message?: string; updatedInput?: Record<string, unknown> }>) | undefined;
    const sysObj = options.systemPrompt as { prompt?: string } | string | undefined;
    const systemPrompt = typeof sysObj === 'string' ? sysObj : sysObj?.prompt ?? '';

    const appendTranscript = (entry: Record<string, unknown>) => {
      if (!transcriptFile) return;
      mkdirSync(transcriptDir, { recursive: true });
      appendFileSync(transcriptFile, `${JSON.stringify(entry)}\n`);
    };

    const gen = (async function* () {
      if (flags.claudeMissing) {
        throw Object.assign(new Error('Claude Code executable not found (ENOENT).'), { code: 'ENOENT' });
      }
      const iterator = prompt[Symbol.asyncIterator]();
      const first = await iterator.next();
      if (first.done) return;

      const firstMsg = first.value as { uuid?: string; message?: { content?: unknown } };
      if (!flags.claudeSignedIn) {
        yield {
          type: 'result',
          subtype: 'error_during_execution',
          is_error: true,
          api_error_status: 401,
          errors: ['OAuth token has expired or Claude Code is not signed in.'],
          session_id: sessionId,
          duration_ms: 1,
          duration_api_ms: 1,
          num_turns: 1,
          total_cost_usd: 0,
          usage: { input_tokens: 0, output_tokens: 0 },
          modelUsage: {},
          permission_denials: [],
          uuid: randomUUID(),
          user_message_uuid: firstMsg.uuid,
        };
        return;
      }

      if (resumeId && transcriptFile && !existsSync(transcriptFile)) {
        yield {
          type: 'result',
          subtype: 'error_during_execution',
          is_error: true,
          errors: [`No conversation found with session ID: ${resumeId}`],
          session_id: sessionId,
          duration_ms: 1,
          duration_api_ms: 1,
          num_turns: 1,
          total_cost_usd: 0,
          usage: { input_tokens: 0, output_tokens: 0 },
          modelUsage: {},
          permission_denials: [],
          uuid: randomUUID(),
          user_message_uuid: firstMsg.uuid,
        };
        return;
      }

      yield {
        type: 'system',
        subtype: 'init',
        session_id: sessionId,
        uuid: randomUUID(),
        cwd: String(options.cwd ?? ''),
        tools: sdkTools.map(t => `mcp__flujo__${t.name}`),
        mcp_servers: [{ name: 'flujo', status: 'connected' }],
        model: String(options.model ?? 'sonnet'),
        permissionMode: 'default',
        apiKeySource: 'none',
        slash_commands: [],
        output_style: 'default',
        claude_code_version: flags.claudeVersion,
      };

      const incomingPrompts: Array<{ uuid?: string; message?: { content?: unknown } }> = [firstMsg];
      let activeObserved: ObservedTurn | undefined;
      let readingMore = true;
      const pumpPrompts = (async () => {
        try {
          while (readingMore && !signal?.aborted) {
            const next = await iterator.next();
            if (next.done) break;
            const steeredMsg = next.value as { uuid?: string; message?: { content?: unknown } };
            incomingPrompts.push(steeredMsg);
            if (activeObserved) {
              const parsedSteer = parseClaudeBlocks(steeredMsg.message?.content);
              activeObserved.steered.push(parsedSteer);
            }
          }
        } catch {
          // Prompt stream closed.
        }
      })();

      let cumulativeInput = resumeId && transcriptFile && existsSync(transcriptFile)
        ? readFileSync(transcriptFile, 'utf8').split('\n').filter(Boolean).length * 10
        : 0;
      let cumulativeOutput = cumulativeInput > 0 ? 10 : 0;

      while (incomingPrompts.length > 0 && !signal?.aborted) {
        const currentUser = incomingPrompts.shift()!;
        const parsed = parseClaudeBlocks(currentUser.message?.content);
        appendTranscript({ type: 'user', uuid: currentUser.uuid, content: parsed.text, pictures: parsed.pictures.length, documents: parsed.documents.length });

        let loopText = parsed.text;
        let loopPictures = parsed.pictures;
        let loopDocuments = parsed.documents;
        let finalReply = 'Done.';

        while (!signal?.aborted) {
          const observed: ObservedTurn = {
            provider: 'claude',
            sessionId,
            resumed: Boolean(resumeId),
            model: typeof options.model === 'string' ? options.model : undefined,
            effort: typeof options.effort === 'string' ? options.effort : undefined,
            systemPrompt,
            text: loopText,
            pictures: loopPictures,
            documents: loopDocuments,
            tools: sdkTools.map(t => t.name),
            steered: [],
            raw: currentUser,
          };
          activeObserved = observed;
          const action = await decideTurn(observed, signal);
          if (signal?.aborted) return;

          if (action.exit !== undefined) {
            throw new Error(`Claude Code process exited unexpectedly with code ${action.exit}.`);
          }
          if (action.hang) {
            await new Promise<void>(resolve => signal?.addEventListener('abort', () => resolve(), { once: true }));
            return;
          }
          if (action.httpError) {
            yield {
              type: 'result',
              subtype: 'error_during_execution',
              is_error: true,
              api_error_status: action.httpError.status,
              api_error: action.httpError.type ?? 'rate_limit_error',
              errors: [action.httpError.message],
              session_id: sessionId,
              duration_ms: 1,
              duration_api_ms: 1,
              num_turns: 1,
              total_cost_usd: 0,
              usage: { input_tokens: 0, output_tokens: 0 },
              modelUsage: {},
              permission_denials: [],
              uuid: randomUUID(),
              user_message_uuid: currentUser.uuid,
            };
            readingMore = false;
            return;
          }
          if (action.compact) {
            for (const matcher of hooks.SessionStart ?? []) {
              for (const fn of matcher.hooks) {
                const carryOut = (await fn({ hook_event_name: 'SessionStart', source: 'compact', session_id: sessionId }, undefined, { signal })) as {
                  hookSpecificOutput?: { additionalContext?: string };
                };
                if (carryOut?.hookSpecificOutput?.additionalContext) {
                  loopText += `\n${carryOut.hookSpecificOutput.additionalContext}`;
                }
              }
            }
          }

          const apiMsgId = `msg_${randomUUID()}`;
          if (action.partialText) {
            yield {
              type: 'assistant',
              uuid: randomUUID(),
              session_id: sessionId,
              parent_tool_use_id: null,
              message: {
                id: apiMsgId,
                role: 'assistant',
                model: String(options.model ?? 'sonnet'),
                content: [
                  ...(action.thought ? [{ type: 'thinking', thinking: action.thought, signature: 'sig-1' }] : []),
                  { type: 'text', text: action.partialText },
                ],
                usage: { input_tokens: 12, output_tokens: 6 },
              },
            };
          }

          if (Array.isArray(action.toolCalls) && action.toolCalls.length > 0) {
            const toolResults: unknown[] = [];
            const batchCalls: Array<{ tool_use_id: string; tool_name: string }> = [];
            for (const tc of action.toolCalls) {
              if (signal?.aborted) return;
              const toolUseId = `toolu_${randomUUID()}`;
              const fullToolName = `mcp__flujo__${tc.name}`;
              batchCalls.push({ tool_use_id: toolUseId, tool_name: fullToolName });

              for (const matcher of hooks.PreToolUse ?? []) {
                for (const fn of matcher.hooks) {
                  await fn({ hook_event_name: 'PreToolUse', tool_name: fullToolName, tool_input: tc.args ?? {}, tool_use_id: toolUseId }, toolUseId, { signal });
                }
              }
              const decision = canUseTool
                ? await canUseTool(fullToolName, tc.args ?? {}, { toolUseID: toolUseId, signal })
                : { behavior: 'allow' as const };

              yield {
                type: 'assistant',
                uuid: randomUUID(),
                session_id: sessionId,
                parent_tool_use_id: null,
                message: {
                  id: `msg_tool_${randomUUID()}`,
                  role: 'assistant',
                  model: String(options.model ?? 'sonnet'),
                  content: [{ type: 'tool_use', id: toolUseId, name: fullToolName, input: tc.args ?? {} }],
                  usage: { input_tokens: 12, output_tokens: 6 },
                },
              };

              if (decision.behavior === 'deny') {
                const denyBlock = { type: 'tool_result', tool_use_id: toolUseId, content: decision.message ?? 'Denied', is_error: true };
                toolResults.push(denyBlock);
                yield { type: 'user', uuid: randomUUID(), session_id: sessionId, parent_tool_use_id: null, message: { role: 'user', content: [denyBlock] } };
                continue;
              }

              const found = sdkTools.find(t => t.name === tc.name);
              const res = found
                ? ((await found.handler(tc.args ?? {}, { _meta: { 'claudecode/toolUseId': toolUseId } })) as { content?: unknown[]; isError?: boolean })
                : { content: [{ type: 'text', text: `Unknown tool ${tc.name}` }], isError: true };
              const resBlock = { type: 'tool_result', tool_use_id: toolUseId, content: res.content ?? [], is_error: res.isError === true };
              toolResults.push(resBlock);
              yield { type: 'user', uuid: randomUUID(), session_id: sessionId, parent_tool_use_id: null, message: { role: 'user', content: [resBlock] } };
            }

            let stopAfterBatch = false;
            for (const matcher of hooks.PostToolBatch ?? []) {
              for (const fn of matcher.hooks) {
                const out = (await fn({ hook_event_name: 'PostToolBatch', tool_calls: batchCalls }, undefined, { signal })) as { continue?: boolean };
                if (out?.continue === false) stopAfterBatch = true;
              }
            }
            if (stopAfterBatch) {
              finalReply = action.partialText ?? '';
              break;
            }
            loopText = JSON.stringify(toolResults);
            loopPictures = toolResults.flatMap((tr: unknown) => {
              const rawContent = (tr as { content?: unknown }).content;
              const content = (Array.isArray(rawContent) ? rawContent : []) as Array<Record<string, unknown>>;
              return content
                .filter(c => c?.type === 'image' && typeof c.data === 'string')
                .map(c => ({ mimeType: typeof c.mimeType === 'string' ? c.mimeType : undefined, bytes: Buffer.from(String(c.data), 'base64').length }));
            });
            loopDocuments = [];
            continue;
          }

          finalReply = action.text ?? 'Done.';
          yield {
            type: 'assistant',
            uuid: randomUUID(),
            session_id: sessionId,
            parent_tool_use_id: null,
            message: {
              id: apiMsgId,
              role: 'assistant',
              model: String(options.model ?? 'sonnet'),
              content: [
                ...(action.thought ? [{ type: 'thinking', thinking: action.thought, signature: 'sig-final' }] : []),
                { type: 'text', text: finalReply },
              ],
              usage: { input_tokens: 20, output_tokens: 10 },
            },
          };
          break;
        }

        appendTranscript({ type: 'assistant', content: finalReply });
        cumulativeInput += 20;
        cumulativeOutput += 10;
        const modelKey = String(options.model ?? 'sonnet');

        yield {
          type: 'result',
          subtype: 'success',
          is_error: false,
          result: finalReply,
          stop_reason: 'end_turn',
          session_id: sessionId,
          duration_ms: 5,
          duration_api_ms: 5,
          num_turns: 1,
          total_cost_usd: 0.001,
          usage: { input_tokens: 20, output_tokens: 10 },
          modelUsage: {
            [modelKey]: {
              inputTokens: cumulativeInput,
              outputTokens: cumulativeOutput,
              cacheReadInputTokens: resumeId ? 10 : 0,
              cacheCreationInputTokens: 0,
              webSearchRequests: 0,
              costUSD: 0.001,
              contextWindow: 200000,
              maxOutputTokens: 8192,
            },
          },
          permission_denials: [],
          uuid: randomUUID(),
          user_message_uuid: currentUser.uuid,
        };
        await new Promise(resolve => setImmediate(resolve));
      }
      readingMore = false;
      void pumpPrompts;
    })() as AsyncGenerator<unknown> & { close?: () => Promise<void>; interrupt?: () => Promise<void> };

    gen.close = async () => { abortController?.abort(); };
    gen.interrupt = async () => { abortController?.abort(); };
    return gen;
  }

  private async startResponsesServer(): Promise<void> {
    this.responsesServer = createServer(async (req, res) => {
      const body = await readJsonBody(req);
      if (req.method === 'POST' && req.url?.endsWith('/chat/completions')) {
        const msgs = Array.isArray(body.messages) ? (body.messages as Array<Record<string, unknown>>) : [];
        const texts: string[] = [];
        const pictures: ObservedPicture[] = [];
        const documents: ObservedDocument[] = [];
        for (const m of msgs) {
          if (typeof m.content === 'string') texts.push(m.content);
          else if (Array.isArray(m.content)) {
            for (const p of m.content as Array<Record<string, unknown>>) {
              if (p.type === 'text' && typeof p.text === 'string') texts.push(p.text);
              else if (p.type === 'image_url') {
                const url = String((p.image_url as { url?: string } | undefined)?.url ?? '');
                const comma = url.indexOf(',');
                pictures.push({
                  mimeType: /^data:([^;,]+)/.exec(url)?.[1],
                  bytes: comma >= 0 ? Buffer.from(url.slice(comma + 1), 'base64').length : 0,
                });
              } else if (p.type === 'file') {
                const f = (p.file ?? {}) as { file_data?: string; mime_type?: string };
                const url = String(f.file_data ?? '');
                const comma = url.indexOf(',');
                documents.push({
                  mimeType: f.mime_type ?? /^data:([^;,]+)/.exec(url)?.[1],
                  bytes: comma >= 0 ? Buffer.from(url.slice(comma + 1), 'base64').length : 0,
                });
              }
            }
          }
        }
        const tools = (Array.isArray(body.tools) ? (body.tools as Array<{ function?: { name?: string } }>) : [])
          .map(t => String(t.function?.name ?? '')).filter(Boolean);
        const histNames = msgs.flatMap(m => Array.isArray(m.tool_calls)
          ? (m.tool_calls as Array<{ function?: { name?: string } }>).map(tc => String(tc.function?.name ?? ''))
          : []);
        const overlongOa = findOverlong64ToolName([...tools, ...histNames]);
        if (overlongOa) {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: { message: `Invalid function.name "${overlongOa}": maximum length 64` } }));
          return;
        }
        const abort = new AbortController();
        res.on('close', () => { if (!res.writableEnded) abort.abort(); });
        const action = await this.decide({
          provider: 'key-openai',
          resumed: false,
          model: typeof body.model === 'string' ? body.model : undefined,
          effort: typeof body.reasoning_effort === 'string' ? body.reasoning_effort : undefined,
          text: texts.join('\n'),
          pictures,
          documents,
          tools,
          steered: [],
          raw: body,
        }, abort.signal);
        if (action.httpError) {
          res.writeHead(action.httpError.status, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: { message: action.httpError.message } }));
          return;
        }
        const calls = action.toolCalls?.map((tc, i) => ({
          id: `call_oa_${i}_${randomUUID().slice(0, 12)}`,
          index: i,
          type: 'function',
          function: { name: tc.name, arguments: JSON.stringify(tc.args ?? {}) },
        }));
        const message: Record<string, unknown> = {
          role: 'assistant',
          content: calls?.length ? null : (action.text ?? 'Done.'),
          ...(action.thought ? { reasoning_content: action.thought } : {}),
          ...(calls?.length ? { tool_calls: calls } : {}),
          ...(action.images?.length ? { images: action.images.map(url => ({ image_url: { url } })) } : {}),
        };
        const reason = calls?.length ? 'tool_calls' : 'stop';
        if (body.stream) {
          res.writeHead(200, { 'Content-Type': 'text/event-stream' });
          res.write(`data: ${JSON.stringify({ id: 'chatcmpl_1', object: 'chat.completion.chunk', created: 1, model: body.model ?? 'gpt-4.1', choices: [{ index: 0, delta: message, finish_reason: null }] })}\n\n`);
          res.write(`data: ${JSON.stringify({ id: 'chatcmpl_1', object: 'chat.completion.chunk', created: 1, model: body.model ?? 'gpt-4.1', choices: [{ index: 0, delta: {}, finish_reason: reason }], usage: { prompt_tokens: 20, completion_tokens: 10, total_tokens: 30 } })}\n\n`);
          res.end('data: [DONE]\n\n');
          return;
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ id: 'chatcmpl_1', object: 'chat.completion', created: 1, model: body.model ?? 'gpt-4.1', choices: [{ index: 0, finish_reason: reason, message }], usage: { prompt_tokens: 20, completion_tokens: 10, total_tokens: 30 } }));
        return;
      }
      if (req.method !== 'POST' || !req.url?.endsWith('/responses')) {
        res.writeHead(404).end('{}');
        return;
      }
      const inputItems = Array.isArray(body.input) ? (body.input as Array<Record<string, unknown>>) : [];
      const texts: string[] = [];
      const pictures: ObservedPicture[] = [];
      const documents: ObservedDocument[] = [];
      for (const item of inputItems) {
        if (typeof item.content === 'string') texts.push(item.content);
        else if (Array.isArray(item.content)) {
          for (const part of item.content as Array<Record<string, unknown>>) {
            if ((part.type === 'input_text' || part.type === 'output_text' || part.type === 'text') && typeof part.text === 'string') {
              texts.push(part.text);
            } else if (part.type === 'input_image' && typeof part.image_url === 'string') {
              const comma = part.image_url.indexOf(',');
              pictures.push({
                mimeType: /^data:([^;,]+)/.exec(part.image_url)?.[1],
                bytes: comma >= 0 ? Buffer.from(part.image_url.slice(comma + 1), 'base64').length : 0,
              });
            } else if (part.type === 'input_file' && typeof part.file_data === 'string') {
              const comma = part.file_data.indexOf(',');
              documents.push({
                mimeType: /^data:([^;,]+)/.exec(part.file_data)?.[1],
                bytes: comma >= 0 ? Buffer.from(part.file_data.slice(comma + 1), 'base64').length : 0,
              });
            }
          }
        } else if (item.type === 'function_call_output' && typeof item.output === 'string') {
          texts.push(item.output);
        }
      }
      const tools = (Array.isArray(body.tools) ? (body.tools as Array<Record<string, unknown>>) : [])
        .map(t => String(t.name ?? '')).filter(Boolean);
      const histRespNames = inputItems
        .filter(item => item.type === 'function_call' && typeof item.name === 'string')
        .map(item => String(item.name));
      const overlongResp = findOverlong64ToolName([...tools, ...histRespNames]);
      if (overlongResp) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: { message: `Invalid function_call.name "${overlongResp}": maximum length 64` } }));
        return;
      }
      const abort = new AbortController();
      res.on('close', () => { if (!res.writableEnded) abort.abort(); });

      const action = await this.decide({
        provider: 'key-responses',
        resumed: false,
        model: typeof body.model === 'string' ? body.model : undefined,
        effort: (body.reasoning as { effort?: string } | undefined)?.effort,
        text: texts.join('\n'),
        pictures,
        documents,
        tools,
        steered: [],
        raw: body,
      }, abort.signal);

      if (action.httpError) {
        res.writeHead(action.httpError.status, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: { message: action.httpError.message, type: action.httpError.type ?? 'api_error' } }));
        return;
      }

      const id = `resp_${randomUUID()}`;
      const outputItems: Array<Record<string, unknown>> = [
        { id: `rs_${randomUUID()}`, type: 'reasoning', summary: [{ type: 'summary_text', text: action.thought ?? 'Thinking...' }], encrypted_content: 'enc_standin_reasoning' },
      ];
      if (action.toolCalls?.length) {
        for (const tc of action.toolCalls) {
          outputItems.push({
            id: `fc_${randomUUID()}`,
            type: 'function_call',
            call_id: `call_${randomUUID().replace(/-/g, '').slice(0, 24)}`,
            name: tc.name,
            arguments: JSON.stringify(tc.args ?? {}),
            status: 'completed',
          });
        }
      } else {
        outputItems.push({
          id: `msg_${randomUUID()}`,
          type: 'message',
          role: 'assistant',
          status: 'completed',
          content: [{ type: 'output_text', text: action.text ?? 'Done.', annotations: [] }],
        });
      }
      const responseObj = {
        id,
        object: 'response',
        created_at: Math.floor(Date.now() / 1000),
        status: 'completed',
        model: body.model ?? 'gpt-5.4',
        output: outputItems,
        usage: { input_tokens: 20, output_tokens: 10, total_tokens: 30, input_tokens_details: { cached_tokens: 0 }, output_tokens_details: { reasoning_tokens: 4 } },
      };
      if (body.stream) {
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        res.write(`data: ${JSON.stringify({ type: 'response.created', sequence_number: 0, response: { ...responseObj, status: 'in_progress', output: [] } })}\n\n`);
        outputItems.forEach((item, idx) => {
          res.write(`data: ${JSON.stringify({ type: 'response.output_item.added', sequence_number: idx * 2 + 1, output_index: idx, item })}\n\n`);
          if (item.type === 'message') {
            const txt = ((item.content as Array<{ text: string }>)[0]?.text) ?? '';
            res.write(`data: ${JSON.stringify({ type: 'response.output_text.delta', sequence_number: idx * 2 + 2, item_id: item.id, output_index: idx, content_index: 0, delta: txt })}\n\n`);
          }
          res.write(`data: ${JSON.stringify({ type: 'response.output_item.done', sequence_number: idx * 2 + 3, output_index: idx, item })}\n\n`);
        });
        res.end(`data: ${JSON.stringify({ type: 'response.completed', sequence_number: 99, response: responseObj })}\n\n`);
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(responseObj));
    });
    await new Promise<void>(resolve => this.responsesServer.listen(0, '127.0.0.1', resolve));
    this.responsesBaseUrl = `http://127.0.0.1:${(this.responsesServer.address() as AddressInfo).port}/v1`;
  }

  private async startAnthropicServer(): Promise<void> {
    this.anthropicStandIn = await startAnthropicStandIn({
      reply: async ({ body: rawBody }) => {
        const body = (rawBody ?? {}) as Record<string, unknown>;
        const violation = validateAnthropicMessagesWire(body);
        if (violation) {
          return { error: { status: 400, type: 'invalid_request_error', message: violation } };
        }
        const messages = Array.isArray(body.messages) ? (body.messages as Array<Record<string, unknown>>) : [];
        const systemPrompt = anthropicSystemTextOf(body.system);
        const texts: string[] = [];
        const pictures: ObservedPicture[] = [];
        const documents: ObservedDocument[] = [];
        for (const msg of messages) {
          texts.push(anthropicTextOf(msg.content));
          if (Array.isArray(msg.content)) {
            for (const b of msg.content as Array<Record<string, unknown>>) {
              if (b?.type === 'tool_result' && typeof b.content === 'string') texts.push(b.content);
              if (b?.type === 'image') {
                const src = (b.source ?? {}) as Record<string, unknown>;
                pictures.push({
                  mimeType: typeof src.media_type === 'string' ? src.media_type : undefined,
                  bytes: typeof src.data === 'string' ? Buffer.from(src.data, 'base64').length : 0,
                });
              }
              if (b?.type === 'document') {
                const src = (b.source ?? {}) as Record<string, unknown>;
                documents.push({
                  mimeType: typeof src.media_type === 'string' ? src.media_type : undefined,
                  bytes: typeof src.data === 'string' ? Buffer.from(src.data, 'base64').length : 0,
                });
              }
            }
          }
        }
        const tools = (Array.isArray(body.tools) ? (body.tools as Array<Record<string, unknown>>) : [])
          .map(t => String(t.name ?? '')).filter(Boolean);
        const action = await this.decide({
          provider: 'key-anthropic',
          resumed: false,
          model: typeof body.model === 'string' ? body.model : undefined,
          effort: (body.output_config as { effort?: string } | undefined)?.effort,
          systemPrompt,
          text: texts.filter(Boolean).join('\n'),
          pictures,
          documents,
          tools,
          steered: [],
          raw: body,
        });
        if (action.httpError) {
          return { error: { status: action.httpError.status, type: action.httpError.type ?? 'api_error', message: action.httpError.message } };
        }
        type AnthropicBlock =
          | { type: 'thinking'; thinking: string }
          | { type: 'tool_use'; name: string; input: Record<string, unknown> }
          | { type: 'text'; text: string };
        const blocks: AnthropicBlock[] = [
          { type: 'thinking', thinking: action.thought ?? 'Anthropic thinking step.' },
        ];
        if (action.toolCalls?.length) {
          for (const tc of action.toolCalls) {
            blocks.push({ type: 'tool_use', name: tc.name, input: tc.args ?? {} });
          }
        } else {
          blocks.push({ type: 'text', text: action.text ?? 'Done.' });
        }
        return { blocks };
      },
    });
    this.anthropicBaseUrl = this.anthropicStandIn.baseUrl;
  }

  private async startGeminiServer(): Promise<void> {
    this.geminiServer = createServer(async (req, res) => {
      const body = await readJsonBody(req);
      const steps = Array.isArray(body.input) ? (body.input as Array<Record<string, unknown>>) : [];
      const texts: string[] = [];
      const pictures: ObservedPicture[] = [];
      const documents: ObservedDocument[] = [];
      if (typeof body.system_instruction === 'string') texts.push(body.system_instruction);
      for (const step of steps) {
        if (Array.isArray(step.content)) {
          for (const part of step.content as Array<Record<string, unknown>>) {
            if (part.type === 'text' && typeof part.text === 'string') texts.push(part.text);
            else if (part.type === 'image' && typeof part.data === 'string') {
              pictures.push({ mimeType: typeof part.mime_type === 'string' ? part.mime_type : undefined, bytes: Buffer.from(part.data, 'base64').length });
            } else if (part.type === 'document' && typeof part.data === 'string') {
              documents.push({ mimeType: typeof part.mime_type === 'string' ? part.mime_type : undefined, bytes: Buffer.from(part.data, 'base64').length });
            }
          }
        } else if (step.type === 'function_result' && Array.isArray(step.result)) {
          for (const r of step.result as Array<Record<string, unknown>>) {
            if (typeof r.text === 'string') texts.push(r.text);
          }
        }
      }
      const tools = (Array.isArray(body.tools) ? (body.tools as Array<Record<string, unknown>>) : [])
        .map(t => String(t.name ?? '')).filter(Boolean);
      const histGemNames = steps
        .filter(s => (s.type === 'function_call' || s.type === 'function_result') && typeof s.name === 'string')
        .map(s => String(s.name));
      const overlongGem = findOverlong64ToolName([...tools, ...histGemNames]);
      if (overlongGem) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: { code: 400, message: `Invalid function name "${overlongGem}": exceeds 64 characters` } }));
        return;
      }
      const abort = new AbortController();
      res.on('close', () => { if (!res.writableEnded) abort.abort(); });

      const action = await this.decide({
        provider: 'key-gemini',
        resumed: false,
        model: typeof body.model === 'string' ? body.model : undefined,
        effort: (body.generation_config as { thinking_level?: string } | undefined)?.thinking_level,
        systemPrompt: typeof body.system_instruction === 'string' ? body.system_instruction : undefined,
        text: texts.join('\n'),
        pictures,
        documents,
        tools,
        steered: [],
        raw: body,
      }, abort.signal);

      if (action.httpError) {
        res.writeHead(action.httpError.status, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: { code: action.httpError.status, message: action.httpError.message } }));
        return;
      }

      const sig = createHash('sha256').update(randomUUID()).digest('hex').slice(0, 24);
      const usage = { total_input_tokens: 20, total_output_tokens: 10, total_thought_tokens: 4, total_cached_tokens: 0, total_tokens: 34 };
      const isStream = req.url?.includes('alt=sse') || body.stream === true;

      if (action.toolCalls?.length) {
        if (isStream) {
          const sse: Interactions.InteractionSSEEvent[] = [
            { event_type: 'interaction.created', interaction: { id: `int_${randomUUID()}`, status: 'in_progress' } },
            { event_type: 'step.start', index: 0, step: { type: 'thought' } },
            { event_type: 'step.delta', index: 0, delta: { type: 'thought_signature', signature: sig } },
            { event_type: 'step.stop', index: 0 },
          ];
          action.toolCalls.forEach((tc, i) => {
            const callId = `gcall_${randomUUID().slice(0, 12)}`;
            sse.push({ event_type: 'step.start', index: i + 1, step: { type: 'function_call', id: callId, name: tc.name, arguments: {} } });
            sse.push({ event_type: 'step.delta', index: i + 1, delta: { type: 'arguments_delta', arguments: JSON.stringify(tc.args ?? {}) } });
            sse.push({ event_type: 'step.stop', index: i + 1 });
          });
          sse.push({ event_type: 'interaction.completed', interaction: { id: `int_${randomUUID()}`, status: 'requires_action', usage } });
          res.writeHead(200, { 'Content-Type': 'text/event-stream' });
          res.end(sse.map(e => `event: ${e.event_type}\ndata: ${JSON.stringify(e)}\n\n`).join(''));
          return;
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          id: `int_${randomUUID()}`,
          status: 'requires_action',
          steps: [
            { type: 'thought', signature: sig },
            ...action.toolCalls.map(tc => ({ type: 'function_call', id: `gcall_${randomUUID().slice(0, 12)}`, name: tc.name, arguments: tc.args ?? {} })),
          ],
          usage,
        }));
        return;
      }

      const replyText = action.text ?? 'Done.';
      if (isStream) {
        const sse: Interactions.InteractionSSEEvent[] = [
          { event_type: 'interaction.created', interaction: { id: `int_${randomUUID()}`, status: 'in_progress' } },
          { event_type: 'step.start', index: 0, step: { type: 'thought' } },
          { event_type: 'step.delta', index: 0, delta: { type: 'thought_signature', signature: sig } },
          { event_type: 'step.stop', index: 0 },
          { event_type: 'step.start', index: 1, step: { type: 'model_output', content: [] } },
          { event_type: 'step.delta', index: 1, delta: { type: 'text', text: replyText } },
          { event_type: 'step.stop', index: 1 },
          { event_type: 'interaction.completed', interaction: { id: `int_${randomUUID()}`, status: 'completed', usage } },
        ];
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        res.end(sse.map(e => `event: ${e.event_type}\ndata: ${JSON.stringify(e)}\n\n`).join(''));
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        id: `int_${randomUUID()}`,
        status: 'completed',
        steps: [
          { type: 'thought', signature: sig },
          { type: 'model_output', content: [{ type: 'text', text: replyText }] },
        ],
        usage,
      }));
    });
    await new Promise<void>(resolve => this.geminiServer.listen(0, '127.0.0.1', resolve));
    this.flags.geminiOrigin = `http://127.0.0.1:${(this.geminiServer.address() as AddressInfo).port}`;
  }

  async close(): Promise<void> {
    this.resetFlags();
    activeController = undefined;
    delete process.env.FLUJO_TEST_CLAUDE_SESSION_DIR;
    await this.anthropicStandIn?.close();
    for (const srv of [this.controlServer, this.responsesServer, this.geminiServer]) {
      srv?.closeAllConnections();
      await new Promise<void>(resolve => srv ? srv.close(() => resolve()) : resolve());
    }
    if (this.undiciAgent) {
      Reflect.deleteProperty(globalThis, dispatcherSymbol);
      await this.undiciAgent.close();
    }
  }
}
