/**
 * A question, a form or an approval waits for a person without an end: it is saved with its
 * chat the moment it is asked, survives a restart, and the answer goes to exactly the call that
 * asked (docs/architecture/human-input-waiting.md).
 *
 * Real runs: runFlow, the nodes, the OpenAI adapter, storage, recovery and the answer service run
 * for real against a loopback provider; only the MCP layer and the flow and model stores are
 * replaced. A restart loads every module anew and forgets everything FLUJO keeps in memory, while
 * the old run is left where it was, as after a kill: what was saved is all that remains.
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { promises as fs } from 'node:fs';
import { createServer, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import type { Flow, FlowNode } from '@/shared/types/flow';
import type { SharedState } from '@/backend/execution/flow/types';
import type { MatterAnswer } from '@/shared/types/chatPage';
import type { MCPServerConfig } from '@/shared/types/mcp';
import type { StorageKey } from '@/shared/types/storage';
import type { OpenAntigravitySessionOptions } from '@/backend/services/model/adapters/antigravityAcpPool';
import type { BridgeTool } from '@/backend/services/model/adapters/codexToolBridge';
import { endTurn, fakeAntigravityLease } from '../model/fixtures/antigravityFakeLease';
import { goneProcess } from '../helpers/goneProcess';
import { packagesStayLoaded } from '../helpers/packagesStayLoaded';
import { pausesAreOverAtOnce } from '../helpers/shortPauses';
import { nextTurn, waitUntil } from '../helpers/waitFor';

jest.mock('@/utils/encryption/lockGate', () => ({ assertUnlocked: async () => undefined }));
jest.mock('@/utils/http/localRequest', () => ({ ...jest.requireActual('@/utils/http/localRequest'), assertLocalRequest: () => null }));
const mockCallTool = jest.fn();
const mockSkill = {
  uri: 'skill://refunds/SKILL.md', frontmatter: { name: 'refunds', description: 'Refunds by the rules' },
  resources: [{ uri: 'skill://refunds/SKILL.md', digest: `sha256:${'a'.repeat(64)}`, size: 10 }],
};
const mockUpdateServerConfig = jest.fn();
const mockDisconnectServer = jest.fn(async (..._args: unknown[]) => ({ success: true }));
const mockSavedApp = { name: 'srv', transport: 'stdio', command: 'node', args: ['srv.mjs'], env: {}, disabled: false };
let mockServerConfigs: unknown[] = [mockSavedApp];
/** The app `srv`: one tool that only reads, one that says nothing about itself. */
const mockListedTools = () => ['read_it', 'send_it'].map((name) => ({
  name, description: name, inputSchema: { type: 'object' as const, properties: {} }, annotations: { readOnlyHint: name === 'read_it' },
}));
jest.mock('@/backend/services/mcp', () => {
  const known: Record<string, unknown> = {
    callTool: (...args: unknown[]) => mockCallTool(...args),
    loadServerConfigs: async () => mockServerConfigs,
    updateServerConfig: (...args: unknown[]) => mockUpdateServerConfig(...args),
    disconnectServer: (...args: unknown[]) => mockDisconnectServer(...args),
    getServerSkill: async () => ({ success: true, data: { skill: mockSkill } }),
    loadVerifiedSkill: async () => ({ success: true, data: {
      identity: { serverName: 'srv', skillUri: mockSkill.uri }, entry: mockSkill, verification: 'sha256', trust: 'untrusted-external-content',
      manifest: { ...mockSkill.resources[0], mimeType: 'text/markdown', text: 'Step 1' }, resources: [{ ...mockSkill.resources[0], mimeType: 'text/markdown', text: 'Step 1' }],
    } }),
    listServerTools: async () => ({ tools: mockListedTools() }),
    getClient: () => ({}),
    getClientGeneration: () => 0,
    getToolSchemaHash: () => undefined,
  };
  return { mcpService: new Proxy(known, { get: (target, name: string) => target[name] ?? (async () => ({})) }) };
});
const mockFlows = new Map<string, unknown>();
jest.mock('@/backend/services/flow', () => ({
  flowService: { getFlow: async (id: string) => mockFlows.get(id) ?? null, loadFlows: async () => [...mockFlows.values()] },
}));
jest.mock('@/backend/services/flow/index', () => ({
  flowService: { getFlow: async (id: string) => mockFlows.get(id) ?? null, loadFlows: async () => [...mockFlows.values()] },
}));

/** One turn of an AI program that runs its own tool loop: what FLUJO tells it, and how it calls a tool of the bridge. */
interface ProgramTurn { told: string; callTool: (name: string, args: Record<string, unknown>, signal?: AbortSignal) => Promise<unknown> }
let mockProgram: (turn: ProgramTurn) => Promise<string>;
const mockBridgeTool = <Tool extends { name: string }>(tools: readonly Tool[], name: string) => tools.find((tool) => tool.name.endsWith(name))!;
let mockCodexTools: BridgeTool[] = [];
jest.mock('@openai/codex-sdk', () => {
  const thread = { runStreamed: async (told: unknown) => ({ events: (async function* () {
    const text = await mockProgram({ told: JSON.stringify(told), callTool: (name, args, signal) => mockBridgeTool(mockCodexTools, name).handler(args, undefined, signal) });
    yield { type: 'item.completed', item: { id: 'said', type: 'agent_message', text } };
    yield { type: 'turn.completed', usage: { input_tokens: 1, output_tokens: 1 } };
  })() }) };
  return { Codex: class { startThread() { return thread; } resumeThread() { return thread; } } };
}, { virtual: true });
jest.mock('@/backend/services/model/adapters/codexToolBridge', () => ({
  startCodexToolBridge: async (tools: BridgeTool[]) => {
    mockCodexTools = tools;
    return { url: 'http://127.0.0.1:1/mcp', close: async () => undefined };
  },
}));
jest.mock('@/backend/services/model/adapters/codexModelCatalog', () => ({
  prepareCodexModelCatalogSnapshot: async () => ({ path: 'models_cache.json', cleanup: async () => undefined }),
}));
jest.mock('@/backend/services/model/adapters/codexRuntimeHome', () => ({
  prepareCodexRuntimeEnvironment: async () => ({ home: 'codex-home', workingDirectory: 'codex-home', env: {} }),
}));
interface ClaudeOptions {
  hooks: { PreToolUse: Array<{ hooks: Array<(input: unknown, id: string, options: { signal?: AbortSignal }) => Promise<unknown>> }> };
  canUseTool: (name: string, input: unknown, options: { toolUseID: string; signal?: AbortSignal }) => Promise<{ behavior: string; message?: string }>;
  mcpServers: { flujo: { tools: Array<{ name: string; handler: (args: unknown, extra: unknown) => Promise<unknown> }> } };
}
jest.mock('@anthropic-ai/claude-agent-sdk', () => ({
  createSdkMcpServer: (config: unknown) => config,
  tool: (name: string, _description: string, _shape: unknown, handler: unknown) => ({ name, handler }),
  query: ({ prompt, options }: { prompt: unknown; options: ClaudeOptions }) => (async function* () {
    let calls = 0;
    const told = typeof prompt === 'string' ? prompt : JSON.stringify((await (prompt as AsyncIterable<unknown>)[Symbol.asyncIterator]().next()).value);
    const result = await mockProgram({ told, callTool: async (name, args, signal) => {
      const { name: tool, handler } = mockBridgeTool(options.mcpServers.flujo.tools, name);
      const id = `toolu_${tool}_${calls += 1}`;
      await options.hooks.PreToolUse[0].hooks[0]({ hook_event_name: 'PreToolUse', tool_name: `mcp__flujo__${tool}`, tool_input: args, tool_use_id: id }, id, { signal });
      const { behavior, message } = await options.canUseTool(`mcp__flujo__${tool}`, args, { toolUseID: id, signal });
      return behavior === 'allow' ? handler(args, { signal, _meta: { 'claudecode/toolUseId': id } }) : message;
    } });
    yield { type: 'result', subtype: 'success', session_id: 'claude-session', result };
  })(),
}));
jest.mock('@/backend/services/model/adapters/claudeRuntimeHome', () => ({
  prepareClaudeRuntimeEnvironment: async () => ({ home: 'claude-home', workingDirectory: 'claude-home', env: {} }),
}));
jest.mock('@/backend/services/model/adapters/antigravityAcpPool', () => ({
  ...jest.requireActual('@/backend/services/model/adapters/antigravityAcpPool'),
  leaseAntigravitySession: async (options: OpenAntigravitySessionOptions) => fakeAntigravityLease(options, async (prompt) => {
    prompt.say(await mockProgram({ told: prompt.text, callTool: (name, args, signal) => prompt.callTool(mockBridgeTool(options.tools, name).name, args, signal) }));
    return endTurn();
  }).lease,
}));

const mockPrograms: Record<string, object> = {
  Codex: { name: 'gpt-5.5', provider: 'codex', adapter: 'codex-cli' },
  Claude: { name: 'sonnet', provider: 'claude-subscription', adapter: 'claude-cli' },
  Antigravity: { name: 'default', provider: 'antigravity-cli', adapter: 'antigravity-cli' },
};
let mockBaseUrl = '';
jest.mock('@/backend/services/model', () => ({
  modelService: {
    getModel: async (id: string) => ({
      id, name: 'waiting-fixture', provider: 'openai', adapter: 'openai', ApiKey: '', baseUrl: mockBaseUrl, ...mockPrograms[id],
    }),
    loadModels: async () => [{ id: 'waiting-model', name: 'waiting-fixture' }],
    resolveAndDecryptApiKey: async () => 'loopback-fixture-key',
  },
}));
jest.mock('@/backend/execution/flow/chatName', () => ({
  ...jest.requireActual('@/backend/execution/flow/chatName'), nameChatByItsAi: () => undefined,
}));
jest.mock('@/backend/execution/flow/validateFlowForRun', () => ({
  validateFlowForRun: async () => ({ isRunnable: true, issues: [] }),
  validateFlowObjectForRun: async () => ({ isRunnable: true, issues: [] }),
}));

jest.setTimeout(60_000);

function loadFlujo() {
  const { ToolHandler } = require('@/backend/execution/flow/handlers/ToolHandler') as typeof import('@/backend/execution/flow/handlers/ToolHandler');
  const names = require('@/backend/execution/flow/handlers/toolNamespace') as typeof import('@/backend/execution/flow/handlers/toolNamespace');
  jest.spyOn(ToolHandler, 'processMCPNodes').mockImplementation(async (input) => ({
    success: true,
    value: { availableTools: mockListedTools().map((tool) => ({
      ...tool, name: names.encodeToolName('srv', tool.name), originalName: tool.name, server: 'srv', nodeId: input.mcpNodes?.[0]?.id,
    })) },
  }) as never);
  return {
    ...require('@/backend/execution/flow/runFlow') as typeof import('@/backend/execution/flow/runFlow'),
    ...require('@/backend/execution/flow/runAdmission') as typeof import('@/backend/execution/flow/runAdmission'),
    ...require('@/backend/execution/flow/toolApprovalGate') as typeof import('@/backend/execution/flow/toolApprovalGate'),
    ...require('@/backend/execution/flow/runTurn') as typeof import('@/backend/execution/flow/runTurn'),
    ...require('@/backend/execution/flow/cancellationCoordinator') as typeof import('@/backend/execution/flow/cancellationCoordinator'),
    ...require('@/backend/execution/flow/conversationExecutionLock') as typeof import('@/backend/execution/flow/conversationExecutionLock'),
    ...require('@/backend/execution/flow/loadConversationState') as typeof import('@/backend/execution/flow/loadConversationState'),
    ...require('@/backend/execution/flow/conversationLog') as typeof import('@/backend/execution/flow/conversationLog'),
    ...require('@/backend/execution/flow/handlers/handedBackToolCalls') as typeof import('@/backend/execution/flow/handlers/handedBackToolCalls'),
    ...require('@/backend/execution/flow/chatSetup/changeSetup') as typeof import('@/backend/execution/flow/chatSetup/changeSetup'),
    ...require('@/backend/execution/flow/chatSnapshot') as typeof import('@/backend/execution/flow/chatSnapshot'),
    ...require('@/backend/services/scheduler/whenAtRest') as typeof import('@/backend/services/scheduler/whenAtRest'),
    ...require('@/backend/execution/flow/pendingInputs') as typeof import('@/backend/execution/flow/pendingInputs'),
    ...require('@/backend/execution/flow/resumeAfterApproval') as typeof import('@/backend/execution/flow/resumeAfterApproval'),
    ...require('@/backend/execution/flow/handlers/subflowDetachedInvocation') as typeof import('@/backend/execution/flow/handlers/subflowDetachedInvocation'),
    ...require('@/backend/services/accounts/context') as typeof import('@/backend/services/accounts/context'),
    ...require('@/backend/services/mcp/retiringServers') as typeof import('@/backend/services/mcp/retiringServers'),
    ...require('@/backend/services/trash') as typeof import('@/backend/services/trash'),
    ...require('@/backend/services/mcp/flowTools') as typeof import('@/backend/services/mcp/flowTools'),
    ...require('@/backend/services/mcp/internalTools') as typeof import('@/backend/services/mcp/internalTools'),
    ...require('@/backend/services/subflowTasks') as typeof import('@/backend/services/subflowTasks'),
    ...require('@/backend/execution/flow/conversationFiles') as typeof import('@/backend/execution/flow/conversationFiles'),
    ...require('@/backend/execution/flow/conversationPublication') as typeof import('@/backend/execution/flow/conversationPublication'),
    ...require('@/backend/execution/flow/conversationStateRegistry') as typeof import('@/backend/execution/flow/conversationStateRegistry'),
    ...names,
    ...require('@/backend/execution/flow/handlers/mcpSkillTools') as typeof import('@/backend/execution/flow/handlers/mcpSkillTools'),
    ...require('@/backend/services/accounts/outsideCaller') as typeof import('@/backend/services/accounts/outsideCaller'),
    ...require('@/backend/services/approvals/permissions') as typeof import('@/backend/services/approvals/permissions'),
    ...require('@/backend/execution/meeting') as typeof import('@/backend/execution/meeting'),
    ...require('@/backend/services/agentPermissions') as typeof import('@/backend/services/agentPermissions'),
    ...require('@/backend/services/fleet/fleetCaller') as typeof import('@/backend/services/fleet/fleetCaller'),
    ...require('@/backend/services/mcp/elicitation') as typeof import('@/backend/services/mcp/elicitation'),
    ...require('@/backend/services/meetings/eventLog') as typeof import('@/backend/services/meetings/eventLog'),
    ...require('@/backend/services/meetings/store') as typeof import('@/backend/services/meetings/store'),
    ...require('@/backend/services/mcp/toolCallsInFlight') as typeof import('@/backend/services/mcp/toolCallsInFlight'),
    ...require('@/backend/services/pendingInputs/answerPendingInput') as typeof import('@/backend/services/pendingInputs/answerPendingInput'),
    ...require('@/backend/services/pendingInputs/goOnAfterRestart') as typeof import('@/backend/services/pendingInputs/goOnAfterRestart'),
    ...require('@/backend/services/pendingInputs/matterNews') as typeof import('@/backend/services/pendingInputs/matterNews'),
    ...require('@/backend/services/pendingInputs/openMatters') as typeof import('@/backend/services/pendingInputs/openMatters'),
    ...require('@/backend/services/workspace/layoutReadiness') as typeof import('@/backend/services/workspace/layoutReadiness'),
    ...require('@/utils/storage/backend') as typeof import('@/utils/storage/backend'),
    ...require('@/utils/workspace') as typeof import('@/utils/workspace'),
    cancel: require('@/app/v1/chat/conversations/[conversationId]/cancel/route') as typeof import('@/app/v1/chat/conversations/[conversationId]/cancel/route'),
    inject: require('@/app/v1/chat/conversations/[conversationId]/inject/route') as typeof import('@/app/v1/chat/conversations/[conversationId]/inject/route'),
    respond: require('@/app/v1/chat/conversations/[conversationId]/respond/route') as typeof import('@/app/v1/chat/conversations/[conversationId]/respond/route'),
    truncate: require('@/app/v1/chat/conversations/[conversationId]/truncate/route') as typeof import('@/app/v1/chat/conversations/[conversationId]/truncate/route'),
    ...require('@/backend/services/scheduler/pendingApprovals') as typeof import('@/backend/services/scheduler/pendingApprovals'),
    approvals: require('@/app/api/approvals/route') as typeof import('@/app/api/approvals/route'),
    approval: require('@/app/api/approvals/[id]/route') as typeof import('@/app/api/approvals/[id]/route'),
    setup: require('@/app/v1/chat/conversations/[conversationId]/setup/route') as typeof import('@/app/v1/chat/conversations/[conversationId]/setup/route'),
    conversation: require('@/app/v1/chat/conversations/[conversationId]/route') as typeof import('@/app/v1/chat/conversations/[conversationId]/route'),
  };
}
let flujo: ReturnType<typeof loadFlujo>;

/** Node tells every context that was ever entered about each new promise; those of a killed FLUJO are switched off. */
const entered = new Set<AsyncLocalStorage<unknown>>();
const { run } = AsyncLocalStorage.prototype;
beforeAll(() => {
  AsyncLocalStorage.prototype.run = function (this: AsyncLocalStorage<unknown>, ...args: Parameters<typeof run>) {
    entered.add(this);
    return run.apply(this, args);
  } as typeof run;
});
afterAll(() => { AsyncLocalStorage.prototype.run = run; });

const globals = globalThis as unknown as Record<PropertyKey, unknown>;
const beforeFlujo = new Set(Reflect.ownKeys(globals));
const timers = jest.spyOn(globalThis, 'setTimeout');
/** With a killed FLUJO its timers are gone too: a call it waited for is not handed back to its AI later. */
function startFlujo(): void {
  for (const { value } of timers.mock.results) clearTimeout(value);
  timers.mockClear();
  for (const key of Reflect.ownKeys(globals)) if (!beforeFlujo.has(key) && /flujo/i.test(String(key))) delete globals[key];
  packagesStayLoaded();
  jest.resetModules();
  for (const context of entered) context.disable();
  entered.clear();
  flujo = loadFlujo();
  flujo.setWorkspaceLayoutPreparation(Promise.resolve());
}

/** The file work FLUJO has under way, and how much it ever began. */
const fileWork = { open: 0, begun: 0 };
function countWork(files: object): void {
  for (const name of Reflect.ownKeys(files)) {
    const { value: work, ...property } = Object.getOwnPropertyDescriptor(files, name)!;
    if (typeof work !== 'function' || name === 'constructor') continue;
    Object.defineProperty(files, name, { ...property, value(this: unknown, ...args: unknown[]) {
      const result = work.apply(this, args);
      if (typeof result?.then !== 'function') return result;
      fileWork.begun += 1;
      fileWork.open += 1;
      const ended = () => { fileWork.open -= 1; };
      result.then(ended, ended);
      return result;
    } });
  }
}
beforeAll(async () => {
  countWork(fs);
  const file = await fs.open(__filename);
  countWork(Object.getPrototypeOf(file));
  await file.close();
});
/** A FLUJO that is in the middle of something would go on with it beside the one that starts next. */
async function isAtRest(): Promise<boolean> {
  const { begun } = fileWork;
  for (let turn = 0; turn < 20; turn++) await nextTurn();
  return fileWork.open === 0 && fileWork.begun === begun;
}

/** What FLUJO knows of its chats is on disk, and nothing writes any more. */
async function allSaved(): Promise<void> {
  const known = (chat: SharedState | undefined) => JSON.stringify([chat?.status, chat?.messages.map(({ id }) => id), chat?.pendingInputs, chat?.pendingInputAnswers]);
  const isSaved = async (id: string) => {
    const chat = flujo.getConversationStates().get(id);
    return !chat || known(chat) === known(await savedChat(id));
  };
  await waitUntil(async () => (await Promise.all([...chats].map(isSaved))).every(Boolean)
    && flujo.getConversationPublicationDiagnostics().owners === 0 && await isAtRest(), { waitingFor: 'the chats to be saved' });
}
/** Kills FLUJO: what is on disk is all that remains, and its runs neither go on nor write anything. */
async function restart(): Promise<void> {
  await allSaved();
  for (const chat of flujo.getConversationStates().values()) {
    chat.executionAuthority = {
      signal: new AbortController().signal, assertCurrent: () => new Promise(() => undefined), commitWhileCurrent: async () => undefined as never,
    };
  }
  startFlujo();
}

const question = (prompt: string) => ({ name: 'question', args: { questions: [{ prompt, options: ['Blue', 'Red'] }] } });
interface Call { name: string; args?: unknown }
/** What the model does turn by turn, by the prompt of the step that calls it: tool calls, or its answer in words, which can depend on what it was told. */
let script: Record<string, Array<Call[] | string | ((told: string) => Call[] | string)>>;
/** The requests the provider refuses, counted from one: with this status, these words and this Retry-After. */
let refusals: Record<number, { status: number; message: string; code?: string; retryAfter?: number }>;
/** The step whose requests get no answer, as when the AI thinks for long. */
let thinksAbout: string | undefined;
type WireMessage = { role: string; content?: unknown; tool_call_id?: string; tool_calls?: Array<{ id: string }> };
let requests: Array<{ step: string; messages: WireMessage[] }>;

/** `isRepeat`: the client of the provider sends a refused request again at once, before FLUJO hears of the refusal. */
function reply(response: ServerResponse, isRepeat: boolean, body: { stream?: boolean; messages: WireMessage[] }): void {
  const text = JSON.stringify(body.messages);
  const [step, turns] = Object.entries(script).find(([prompt]) => text.includes(prompt))!;
  if (!isRepeat) requests.push({ step, messages: body.messages });
  if (step === thinksAbout) return;
  const refusal = refusals[requests.length];
  if (refusal) {
    const { status, retryAfter, ...error } = refusal;
    response.writeHead(status, { 'Content-Type': 'application/json', ...(retryAfter === undefined ? {} : { 'retry-after': String(retryAfter) }) });
    response.end(JSON.stringify({ error }));
    return;
  }
  const turn = body.messages.filter((message) => message.role === 'assistant' && message.tool_calls?.length).length;
  const planned = turns.at(turn) ?? `${step} is done`;
  const now = typeof planned === 'function' ? planned(text) : planned;
  const calls = Array.isArray(now) ? now.map((call, index) => ({
    id: `${step.replace(/\W/g, '')}_${turn}_${index}`, index, type: 'function', function: { name: call.name, arguments: JSON.stringify(call.args ?? {}) },
  })) : undefined;
  const message = { role: 'assistant', content: calls ? null : now, ...(calls ? { tool_calls: calls } : {}) };
  const completion = { id: 'c', object: 'chat.completion', created: 1, model: 'waiting-fixture' };
  const finish = calls ? 'tool_calls' : 'stop';
  if (!body.stream) {
    response.writeHead(200, { 'Content-Type': 'application/json' });
    response.end(JSON.stringify({ ...completion, choices: [{ index: 0, finish_reason: finish, message }] }));
    return;
  }
  const chunk = (delta: unknown, reason: string | null) =>
    `data: ${JSON.stringify({ ...completion, object: 'chat.completion.chunk', choices: [{ index: 0, delta, finish_reason: reason }] })}\n\n`;
  response.writeHead(200, { 'Content-Type': 'text/event-stream' });
  response.end(`${chunk(message, null)}${chunk({}, finish)}data: [DONE]\n\n`);
}

let server: Server;
beforeAll(async () => {
  server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on('data', (chunk) => chunks.push(Buffer.from(chunk)));
    request.on('end', () => reply(response, Number(request.headers['x-stainless-retry-count']) > 0, JSON.parse(Buffer.concat(chunks).toString('utf8'))));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  mockBaseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;
});
afterAll(async () => {
  server.closeAllConnections();
  await new Promise<void>((resolve) => server.close(() => resolve()));
});
beforeAll(async () => {
  process.env.FLUJO_CODEX_APP_SERVER = '0';
  startFlujo();
  await flujo.saveItem('models' as StorageKey, [{ id: 'waiting-model', name: 'waiting-fixture', provider: 'openai', adapter: 'openai', ApiKey: '', baseUrl: mockBaseUrl },
    ...Object.entries(mockPrograms).map(([id, program]) => ({ id, ApiKey: '', ...program }))]);
});
beforeEach(() => {
  mockFlows.clear();
  chats.clear();
  ends.length = 0;
  requests = [];
  refusals = {};
  thinksAbout = undefined;
  mockDisconnectServer.mockClear();
  mockCallTool.mockReset().mockResolvedValue({ success: true, data: { content: [{ type: 'text', text: 'sent' }] } });
});
afterEach(() => allSaved());

function node(id: string, type: string, properties: Record<string, unknown> = {}): FlowNode {
  return { id, type, position: { x: 0, y: 0 }, data: { label: id, type, properties } } as FlowNode;
}
const edge = (source: string, target: string, edgeType = 'standard') => ({ id: `${source}-${target}`, source, target, data: { edgeType } });

/** Start -> one AI step with the question tool and the tools of one app. */
function chatFlow(id: string, prompt: string, extra: { nodes?: FlowNode[]; edges?: unknown[]; step?: Record<string, unknown> } = {}): Flow {
  const flow = {
    id, name: id,
    nodes: [
      node('start', 'start'),
      node('work', 'process', { boundModel: 'waiting-model', promptTemplate: prompt, allowQuestion: true, ...extra.step }),
      node('tools', 'mcp', { boundServer: 'srv', enabledTools: ['read_it', 'send_it'] }),
      ...(extra.nodes ?? []),
    ],
    edges: [edge('start', 'work'), edge('work', 'tools', 'mcp'), ...(extra.edges ?? [])],
  } as unknown as Flow;
  mockFlows.set(id, flow);
  return flow;
}

const chats = new Set<string>();
/** How the runs of this case ended, for the message of a wait that never ends. */
const ends: string[] = [];
const start = async (conversationId: string, flow: Flow, input: Record<string, unknown> = {}) => {
  chats.add(conversationId);
  const place = await flujo.acquireFlowRunAdmissionWhenAvailable({ conversationId }, { deadline: Date.now() + 10_000 });
  const run = flujo.withFlowRunAdmission(place, () => flujo.withConversationExecutionLock(conversationId, () => flujo.runFlow({
    conversationId, flowId: flow.id, prompt: 'Please work.', source: 'chat', mode: 'conversation', flujo: true, userTurn: true, ...input,
  })));
  run.then(({ sharedState }) => ends.push(`${conversationId}: ${sharedState.status}`), (error) => ends.push(`${conversationId}: ${error}`));
  return run;
};
/** What waits in the chats this case started. */
const openMatters = async () => (await flujo.listOpenMatters({ personas: true, machines: false })).matters.filter((matter) => chats.has(matter.chat));
function requestFor(conversationId: string, method: string, path = '', body?: unknown) {
  const { NextRequest } = require('next/server') as typeof import('next/server');
  return new NextRequest(`http://localhost/v1/chat/conversations/${conversationId}${path}`, {
    method, headers: { host: 'localhost', 'content-type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}
async function send(route: 'inject' | 'respond' | 'truncate', conversationId: string, body: unknown) {
  const response = await flujo[route].POST(requestFor(conversationId, 'POST', `/${route}`, body), { params: Promise.resolve({ conversationId }) });
  return { status: response.status, body: await response.json() };
}
/** The tools of the app work from now on until the returned function is called. */
function slowTool(): () => void {
  let finish!: () => void;
  const finished = new Promise<void>((resolve) => { finish = resolve; });
  mockCallTool.mockImplementation(async (server: string) => {
    if (server === 'srv') await finished;
    return { success: true, data: { content: [{ type: 'text', text: 'sent' }] } };
  });
  return finish;
}
/** Nothing of this chat can be written from now on, until the returned function is called. */
function fillDisk(conversationId: string): () => void {
  const [open, rename] = [fs.open.bind(fs), fs.rename.bind(fs)];
  const refuse = () => { throw Object.assign(new Error('ENOSPC: no space left on device'), { code: 'ENOSPC' }); };
  const reads = (flags: string | number = 'r') => typeof flags === 'string' ? flags === 'r' : (flags & 3) === 0;
  const spies = [
    jest.spyOn(fs, 'rename').mockImplementation(async (from, to) => String(to).includes(conversationId) ? refuse() : rename(from, to)),
    jest.spyOn(fs, 'open').mockImplementation(async (file, flags, mode) => String(file).includes(conversationId) && !reads(flags) ? refuse() : open(file, flags, mode)),
  ];
  return () => spies.forEach((spy) => spy.mockRestore());
}
/** The chat as it is on disk; a read that meets a write is tried again. */
async function savedChat(conversationId: string): Promise<SharedState | undefined> {
  for (;;) {
    try {
      return await flujo.loadConversationFile<SharedState | undefined>(conversationId, undefined);
    } catch (error) {
      if (!['UNSAFE_FILE', 'FILE_CHANGED'].includes((error as { code: string }).code)) throw error;
    }
  }
}
/** Below the time limit of a test, so that a wait that never ends says what it saw instead of only that time ran out. */
const STUCK_AFTER_MS = 45_000;
async function reaches(waitingFor: string, reached: () => Promise<boolean>): Promise<void> {
  try {
    await waitUntil(reached, { waitingFor, timeoutMs: STUCK_AFTER_MS });
  } catch (error) {
    const seen = await Promise.all([...chats].map(async (id) => {
      const { status, requireApproval, chosen, pendingInputs, pendingInputAnswers } = await savedChat(id) ?? {};
      return { id, status, requireApproval, chosen, pendingInputs, pendingInputAnswers };
    }));
    throw new Error(`${(error as Error).message}. ${JSON.stringify({ ends, open: await openMatters(), calls: mockCallTool.mock.calls.map((call) => call.slice(0, 2)), seen })}`);
  }
}
/** Everything that waits, once this many matters are saved. */
async function matters(count = 1) {
  let open: Awaited<ReturnType<typeof openMatters>> = [];
  await reaches(`${count} open matters`, async () => (open = await openMatters()).length === count);
  return open;
}
const pick = (option: string) => ({ action: 'answer', answers: [[option]] });
const answer = (id: string, given: MatterAnswer) => flujo.answerMatter(id, given, true);
/** What a helper asks, once its own chat is saved with it. The chat it works for shows the same card, but it is one matter. */
async function matterOfHelper() {
  await reaches('the matter of the helper', async () => (await openMatters()).some((matter) => matter.helper));
  return matters();
}
async function finished(conversationId: string, status = 'completed'): Promise<SharedState> {
  await reaches(`${conversationId} to be ${status}`, async () => (await savedChat(conversationId))?.status === status);
  return (await savedChat(conversationId))!;
}
/** The chats ask when it matters, as if the person had chosen that while they worked. */
async function askWhenItMatters(...ids: string[]): Promise<void> {
  for (const id of ids) {
    const file = flujo.conversationStateFile(id);
    const chat = JSON.parse(await fs.readFile(file, 'utf8'));
    await fs.writeFile(file, JSON.stringify({ ...chat, requireApproval: true, chosen: { ...chat.chosen, level: 'matters' } }));
  }
}
const toolCalls = (name: string) => mockCallTool.mock.calls.filter(([server, tool]) => server === 'srv' && tool === name);
const resultOf = (state: SharedState, toolCallId: string) =>
  state.messages.filter((message) => message.role === 'tool' && message.tool_call_id === toolCallId).map((message) => String(message.content));

describe('a question of a chat', () => {
  beforeEach(() => { script = { 'Ask main.': [[question('Which colour?')]] }; });

  it('still waits after six hours and takes the answer then', async () => {
    const run = start('six-hours', chatFlow('six-hours', 'Ask main.'));
    const [open] = await matters();
    expect(open).toMatchObject({ kind: 'question', source: 'chat', chat: 'six-hours', text: 'Which colour?', actions: ['answer', 'decline'] });
    jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate', 'queueMicrotask'] });
    jest.advanceTimersByTime(6 * 60 * 60 * 1000);
    jest.useRealTimers();
    expect(await matters()).toEqual([open]);

    await answer(open.id, pick('Red'));
    expect((await run).status).toBe('completed');
    expect(resultOf(await finished('six-hours'), 'Askmain_0_0')).toEqual([expect.stringContaining('"Which colour?" = "Red"')]);
  });

  it('is there again after a restart, and its answer becomes the result of exactly that call', async () => {
    void start('restarted', chatFlow('restarted', 'Ask main.'));
    const [open] = await matters();
    await restart();

    expect(await matters()).toEqual([open]);
    expect(await flujo.loadConversationState('restarted')).toMatchObject({ status: 'awaiting_tool_approval' });
    expect(requests).toHaveLength(1);

    await answer(open.id, pick('Blue'));
    const done = await finished('restarted');
    expect(resultOf(done, 'Askmain_0_0')).toEqual([expect.stringContaining('"Which colour?" = "Blue"')]);
    expect(done.messages.at(-1)).toMatchObject({ role: 'assistant', content: 'Ask main. is done' });
    expect(requests).toHaveLength(2);
    expect(await openMatters()).toEqual([]);
  });

  it.each(['running', 'restarted'])('gives the first answer back when a %s chat is answered twice', async (kind) => {
    void start(`twice-${kind}`, chatFlow(`twice-${kind}`, 'Ask main.'));
    const [open] = await matters();
    if (kind === 'restarted') await restart();
    const phone = `m_${'p'.repeat(26)}`;
    const first = await flujo.runForLinkedMachine(flujo.actingAsPerson(phone), () => answer(open.id, pick('Red')));
    const second = await answer(open.id, pick('Blue'));
    expect(first).toMatchObject({ input: { outcome: 'answered', answer: { action: 'answer', value: [['Red']], answeredOn: phone } } });
    expect(first).not.toMatchObject({ input: { repeat: true } });
    expect(second).toEqual({ input: { ...(first as { input: object }).input, repeat: true } });
    expect(resultOf(await finished(`twice-${kind}`), 'Askmain_0_0')).toEqual([expect.stringContaining('"Red"')]);
  });

  describe('while another FLUJO that uses the same data works on the chat', () => {
    const theirRunIs = async (id: string, classification: 'running' | 'paused') => {
      const file = flujo.conversationStateFile(id);
      const chat = JSON.parse(await fs.readFile(file, 'utf8')) as SharedState;
      Object.assign(chat.recovery!, {
        classification, ownerId: 'the-other-flujo', owner: { pid: process.ppid, processInstanceId: 'the-other-flujo' }, updatedAt: Date.now(),
      });
      await fs.writeFile(file, JSON.stringify({ ...chat, status: 'awaiting_tool_approval' }));
    };
    const asksThere = async (id: string) => {
      void start(id, chatFlow(id, 'Ask main.'));
      const [open] = await matters();
      await restart();
      await theirRunIs(id, 'running');
      return open;
    };
    afterEach(() => { delete process.env.FLUJO_CHAT_ADMISSION_WAIT_MS; });

    it('waits with its answer until the run there rests, and then goes on with it', async () => {
      const open = await asksThere('answered-from-here');
      const told = answer(open.id, pick('Red'));
      const isTold = jest.fn();
      void told.then(isTold);
      while (!await isAtRest()) await nextTurn();
      expect([isTold.mock.calls.length, (await savedChat('answered-from-here'))!.pendingInputs?.length]).toEqual([0, 1]);

      await theirRunIs('answered-from-here', 'paused');
      expect(await told).toMatchObject({ input: { outcome: 'answered' } });
      expect(resultOf(await finished('answered-from-here'), 'Askmain_0_0')).toEqual([expect.stringContaining('"Which colour?" = "Red"')]);
    });

    it.each(['before the answer', 'while the answer waits'])('takes a yes to a call the chat holds, also when it was saved there %s', async (when) => {
      const id = `held-${when.split(' ')[0]}`;
      script = { 'Ask main.': [[{ name: flujo.encodeToolName('srv', 'send_it') }]] };
      void start(id, chatFlow(id, 'Ask main.'), { requireApproval: true });
      const [open] = await matters();
      await restart();
      await flujo.loadConversationState(id);
      const isWaiting = when !== 'before the answer';
      await theirRunIs(id, isWaiting ? 'running' : 'paused');
      const told = answer(open.id, { action: 'approve' });
      if (isWaiting) {
        while (!await isAtRest()) await nextTurn();
        await theirRunIs(id, 'paused');
      }
      expect(await told).toMatchObject({ input: { outcome: 'answered', answer: { action: 'approve' } } });
      expect(resultOf(await finished(id), 'Askmain_0_0')).toEqual([expect.stringContaining('sent')]);
      expect(toolCalls('send_it')).toHaveLength(1);
    });

    it('says where to answer when that run does not come to its rest, and keeps the question', async () => {
      const open = await asksThere('answer-it-there');
      process.env.FLUJO_CHAT_ADMISSION_WAIT_MS = '50';
      expect(await answer(open.id, pick('Red'))).toMatchObject({ input: { outcome: 'refused', status: 409, error: expect.stringContaining('answer there') } });
      expect(await matters()).toEqual([open]);
    });
  });

  it.each(['running', 'restarted'])('ends when a %s chat is stopped: a late answer finds nothing waiting', async (kind) => {
    const id = `stopped-${kind}`;
    void start(id, chatFlow(id, 'Ask main.'));
    const [open] = await matters();
    if (kind === 'restarted') await restart();
    await flujo.cancel.POST(requestFor(id, 'POST', '/cancel'), { params: Promise.resolve({ conversationId: id }) });
    await finished(id, 'error');
    expect(await openMatters()).toEqual([]);
    expect(await answer(open.id, pick('Red'))).toMatchObject({ input: { answer: { action: 'cancel' } } });
    expect(requests).toHaveLength(1);
  });

  it('ends at once when a chat is stopped that waits for an app which is updated, and the chat says what it waits for', async () => {
    const { ToolHandler } = require('@/backend/execution/flow/handlers/ToolHandler') as typeof import('@/backend/execution/flow/handlers/ToolHandler');
    const { letAppsRest } = require('@/backend/services/mcp/restingApps') as typeof import('@/backend/services/mcp/restingApps');
    const { executionEventBus } = require('@/backend/execution/flow/engine/ExecutionEventBus') as typeof import('@/backend/execution/flow/engine/ExecutionEventBus');
    const standIn = jest.mocked(ToolHandler.processMCPNodes).getMockImplementation()!;
    jest.mocked(ToolHandler.processMCPNodes).mockRestore();
    mockServerConfigs = [{ name: 'srv', shownName: 'Notes', transport: 'stdio', command: 'node', args: [], rootPath: 'mcp-servers/srv' }];
    const letGo = letAppsRest(flujo.getWorkspaceDataDir());
    const told = jest.spyOn(executionEventBus, 'emit');
    const states = () => told.mock.calls.flatMap(([, event]) => event.type === 'model:status' && event.kind === 'app_update_wait' ? [`${event.app} ${event.state}`] : []);
    try {
      void start('app-updated', chatFlow('app-updated', 'Ask main.'));
      await waitUntil(() => states().length > 0);
      expect(states()).toEqual(['Notes waiting']);
      await flujo.cancel.POST(requestFor('app-updated', 'POST', '/cancel'), { params: Promise.resolve({ conversationId: 'app-updated' }) });
      await finished('app-updated', 'error');
      expect(states()).toEqual(['Notes waiting', 'Notes over']);
      expect(requests).toEqual([]);
    } finally {
      letGo();
      told.mockRestore();
      mockServerConfigs = [mockSavedApp];
      jest.spyOn(ToolHandler, 'processMCPNodes').mockImplementation(standIn);
    }
  });

  it.each(['running', 'restarted'])('ends when a %s chat is deleted', async (kind) => {
    const id = `deleted-${kind}`;
    const run = start(id, chatFlow(id, 'Ask main.'));
    const [open] = await matters();
    if (kind === 'restarted') await restart();
    const response = await flujo.conversation.DELETE(requestFor(id, 'DELETE'), { params: Promise.resolve({ conversationId: id }) });
    expect(response.status).toBeLessThan(300);
    if (kind === 'running') await run;
    expect(await savedChat(id)).toBeUndefined();
    expect(await openMatters()).toEqual([]);
    expect(await answer(open.id, pick('Red'))).toEqual({ input: { outcome: 'not_waiting' } });
  });

  it.each(['running', 'restarted'])('keeps two questions of a %s chat apart, next to a tool that worked', async (kind) => {
    const id = `two-${kind}`;
    script = { 'Ask main.': [[question('First?'), { name: flujo.encodeToolName('srv', 'send_it') }, question('Second?')]] };
    void start(id, chatFlow(id, 'Ask main.'));
    const open = await matters(2);
    if (kind === 'restarted') await restart();
    const idOf = (text: string) => open.find((matter) => matter.text === text)!.id;
    await answer(idOf('Second?'), pick('Red'));
    expect((await matters()).map((matter) => matter.text)).toEqual(['First?']);
    expect(requests).toHaveLength(1);
    await answer(idOf('First?'), pick('Blue'));

    const done = await finished(id);
    expect(resultOf(done, 'Askmain_0_0')).toEqual([expect.stringContaining('"First?" = "Blue"')]);
    expect(resultOf(done, 'Askmain_0_1')).toEqual([expect.stringContaining('sent')]);
    expect(resultOf(done, 'Askmain_0_2')).toEqual([expect.stringContaining('"Second?" = "Red"')]);
    expect(toolCalls('send_it')).toHaveLength(1);
  });

  it('goes on another way when the person writes a new message instead, also after a restart', async () => {
    void start('rewritten', chatFlow('rewritten', 'Ask main.'));
    await matters();
    await restart();
    const messages = [...(await savedChat('rewritten'))!.messages, { id: 'next', role: 'user', content: 'Forget it.', timestamp: Date.now() }];
    const next = await start('rewritten', mockFlows.get('rewritten') as Flow, { prompt: undefined, messages });
    expect(next.status).toBe('completed');
    expect(await openMatters()).toEqual([]);
    expect(resultOf(await finished('rewritten'), 'Askmain_0_0')).toEqual([expect.stringContaining('did not answer')]);
  });
});

describe('a message written instead of an answer', () => {
  const next = { id: 'next', content: 'Forget it.' };

  it('lets a running chat go on without the answer to its question, and is read next', async () => {
    script = { 'Ask main.': [[question('Which colour?')]] };
    const run = start('message-question', chatFlow('message-question', 'Ask main.'));
    await matters();
    expect(await send('inject', 'message-question', next)).toMatchObject({ status: 202, body: { accepted: true } });
    expect((await run).status).toBe('completed');
    const done = await finished('message-question');
    expect(resultOf(done, 'Askmain_0_0')).toEqual(['The person did not answer and wrote a new message instead.']);
    expect(JSON.stringify(requests.at(-1)!.messages)).toContain('Forget it.');
    expect(await openMatters()).toEqual([]);
  });

  it('ends the approval an AI program waits for: the tool does not run', async () => {
    let turns = 0;
    mockProgram = async (turn) => {
      turns += 1;
      if (turns === 1) await turn.callTool('send_it', {}).catch(() => undefined);
      return 'All done.';
    };
    const run = start('message-approval', chatFlow('message-approval', 'Ask main.', { step: { boundModel: 'Codex' } }), { requireApproval: true });
    await matters();
    expect((await send('inject', 'message-approval', next)).status).toBe(202);
    expect((await run).status).toBe('completed');
    expect(toolCalls('send_it')).toHaveLength(0);
    expect((await finished('message-approval')).messages.map((message) => message.content)).toContain('Forget it.');
    expect(await openMatters()).toEqual([]);
  });
});

describe('a disk that is full when the answer comes', () => {
  it('does not lose the answer to a question', async () => {
    script = { 'Ask main.': [[question('Which colour?')]] };
    void start('full-question', chatFlow('full-question', 'Ask main.'));
    const [open] = await matters();
    await restart();
    await flujo.loadConversationState('full-question');
    const makeRoom = fillDisk('full-question');
    const given = await answer(open.id, pick('Red')).finally(makeRoom);
    expect(given).toMatchObject({ input: { outcome: 'answered', answer: { value: [['Red']] } } });
    expect(resultOf(await finished('full-question'), 'Askmain_0_0')).toEqual([expect.stringContaining('"Red"')]);
  });

  it('saves a question the disk did not take as soon as there is room, so that a restart does not lose it', async () => {
    let makeRoom: (() => void) | undefined;
    script = { 'Ask main.': [() => { makeRoom = fillDisk('full-asking'); return [question('Which colour?')]; }] };
    void start('full-asking', chatFlow('full-asking', 'Ask main.'));
    await waitUntil(() => flujo.getConversationStates().get('full-asking')?.pendingInputs?.length === 1, { waitingFor: 'the question to be asked' })
      .finally(() => makeRoom?.());
    await reaches('the question to be saved', async () => (await savedChat('full-asking'))?.pendingInputs?.length === 1);
    await restart();
    const [open] = await matters();
    await answer(open.id, pick('Red'));
    expect(resultOf(await finished('full-asking'), 'Askmain_0_0')).toEqual([expect.stringContaining('"Red"')]);
  });

  it('asks again when the start of an approved tool cannot be saved, and then runs it once', async () => {
    script = { 'Ask main.': [[{ name: flujo.encodeToolName('srv', 'send_it') }]] };
    void start('full-approval', chatFlow('full-approval', 'Ask main.'), { requireApproval: true });
    const [open] = await matters();
    await restart();
    await flujo.loadConversationState('full-approval');
    const makeRoom = fillDisk('full-approval');
    await expect(answer(open.id, { action: 'approve' }).finally(makeRoom)).rejects.toThrow();
    expect(toolCalls('send_it')).toHaveLength(0);
    expect((await matters()).map(({ id }) => id)).toEqual([open.id]);

    await answer(open.id, { action: 'approve' });
    expect(resultOf(await finished('full-approval'), 'Askmain_0_0')).toEqual([expect.stringContaining('sent')]);
    expect(toolCalls('send_it')).toHaveLength(1);
  });

  it('goes on with an approved tool that ran, also when its end cannot be saved', async () => {
    script = { 'Ask main.': [[{ name: flujo.encodeToolName('srv', 'send_it') }]] };
    void start('full-after', chatFlow('full-after', 'Ask main.'), { requireApproval: true });
    const [open] = await matters();
    await restart();
    let makeRoom: (() => void) | undefined;
    mockCallTool.mockImplementation(async (server: string) => {
      if (server === 'srv') makeRoom = fillDisk('full-after');
      return { success: true, data: { content: [{ type: 'text', text: 'sent' }] } };
    });
    expect(await answer(open.id, { action: 'approve' })).toMatchObject({ input: { outcome: 'answered' } });
    await waitUntil(() => flujo.getConversationStates().get('full-after')!.messages.some(({ role }) => role === 'tool'), { waitingFor: 'the result of the tool' })
      .finally(() => makeRoom?.());
    expect(resultOf(await finished('full-after'), 'Askmain_0_0')).toEqual([expect.stringContaining('sent')]);
    expect(toolCalls('send_it')).toHaveLength(1);
  });
});

it('takes an approval at once, however long its tool runs, and shows that the chat works', async () => {
  script = { 'Ask main.': [[{ name: flujo.encodeToolName('srv', 'send_it') }]] };
  void start('slow-tool', chatFlow('slow-tool', 'Ask main.'), { requireApproval: true });
  const [open] = await matters();
  await restart();
  const finish = slowTool();
  expect(await answer(open.id, { action: 'approve' })).toMatchObject({ input: { outcome: 'answered', answer: { action: 'approve' } } });
  await waitUntil(() => toolCalls('send_it').length === 1);
  expect(await openMatters()).toEqual([]);
  const { status } = await (await flujo.conversation.GET(requestFor('slow-tool', 'GET'), { params: Promise.resolve({ conversationId: 'slow-tool' }) })).json();
  expect(status).toBe('running');
  finish();
  expect(resultOf(await finished('slow-tool'), 'Askmain_0_0')).toEqual([expect.stringContaining('sent')]);
});

it('holds other work back from the approved tool to the end of a Super-Exclusive run', async () => {
  script = { 'Ask main.': [[{ name: flujo.encodeToolName('srv', 'send_it') }]] };
  void start('alone', chatFlow('alone', 'Ask main.'), { requireApproval: true, superExclusive: true });
  const [open] = await matters();
  await restart();
  const finish = slowTool();
  await answer(open.id, { action: 'approve' });
  const other = flujo.withWorkspaceRunAdmission({}, async () => flujo.getConversationStates().get('alone')!.status);
  finish();
  expect(await other).toBe('completed');
  expect(resultOf(await finished('alone'), 'Askmain_0_0')).toEqual([expect.stringContaining('sent')]);
});

it('shows why an answered chat cannot go on, instead of waiting for nothing', async () => {
  script = { 'Ask main.': [[question('Which colour?')]] };
  void start('cannot-go-on', chatFlow('cannot-go-on', 'Ask main.'));
  const [open] = await matters();
  const admission = '@/backend/execution/flow/runAdmission';
  jest.doMock(admission, () => ({
    ...jest.requireActual(admission), withFlowRunAdmission: async () => { throw new Error('This computer has no room for another run.'); },
  }));
  await restart();
  jest.dontMock(admission);
  await answer(open.id, pick('Red'));
  expect((await finished('cannot-go-on', 'error')).lastError?.message).toContain('no room for another run');
  await restart();
});

describe('a helper that asks', () => {
  const helperFlow = () => chatFlow('helper', 'Ask helper.');
  beforeEach(() => {
    script = {
      'Ask helper.': [[question('Which colour?')], 'The helper took red.'],
      'Ask main.': [[{ name: 'call_subflow_helper_step', args: { task: 'Ask the person.' } }], 'Main is done.'],
    };
  });

  it.each([
    ['running', {}], ['restarted', {}], ['restarted', { saveConversation: false }],
  ])('called as a tool: the %s chat waits as long as its helper and gets its result (%j)', async (kind, properties) => {
    helperFlow();
    const id = `tool-helper-${kind}-${Object.keys(properties).length}`;
    void start(id, chatFlow(id, 'Ask main.', {
      nodes: [node('helper_step', 'subflow', { subflowId: 'helper', name: 'helper_step', ...properties })], edges: [edge('work', 'helper_step')],
    }));
    const [open] = await matters();
    expect(open).toMatchObject({ kind: 'question', chat: id, text: 'Which colour?', helper: expect.any(String) });
    if (kind === 'restarted') await restart();
    expect((await matters())[0]).toMatchObject({ id: open.id, chat: id, helper: open.helper });
    expect(flujo.openCardsOf(id, (await flujo.loadConversationState(id))?.pendingInputs).questions).toEqual([expect.objectContaining({ questionId: open.id.split('~')[1] })]);

    await answer(open.id, pick('Red'));
    const done = await finished(id);
    expect(resultOf(done, 'Askmain_0_0')).toEqual([expect.stringContaining('The helper took red.')]);
    expect(resultOf((await savedChat(open.helper!))!, 'Askhelper_0_0')).toEqual([expect.stringContaining('"Red"')]);
    expect(requests.map(({ step }) => step)).toEqual(['Ask main.', 'Ask helper.', 'Ask helper.', 'Ask main.']);
  });

  it.each([
    ['running', {}], ['restarted', {}], ['restarted', { saveConversation: false }],
  ])('as a step of the flow: the %s chat goes on with the helper\'s answer (%j)', async (kind, settings) => {
    helperFlow();
    const id = `step-helper-${kind}-${Object.keys(settings)}`;
    const flow = {
      id, name: id,
      nodes: [node('start', 'start'), node('delegate', 'subflow', { subflowId: 'helper', ...settings }), node('end', 'finish')],
      edges: [edge('start', 'delegate'), edge('delegate', 'end')],
    } as unknown as Flow;
    mockFlows.set(id, flow);
    void start(id, flow);
    const [open] = await matters();
    if (kind === 'restarted') await restart();
    await answer(open.id, pick('Red'));
    expect((await finished(id)).messages.map((message) => String(message.content)).join('\n')).toContain('The helper took red.');
    expect(requests.map(({ step }) => step)).toEqual(['Ask helper.', 'Ask helper.']);
  });

  describe('and got its answer, but FLUJO was killed before its chat was told', () => {
    const MAIN_AND_HELPER = ['Ask main.', 'Ask helper.', 'Ask helper.', 'Ask main.'];
    const chatWithAnsweredHelper = async (id: string) => {
      helperFlow();
      void start(id, chatFlow(id, 'Ask main.', {
        nodes: [node('helper_step', 'subflow', { subflowId: 'helper', name: 'helper_step' })], edges: [edge('work', 'helper_step')],
      }));
      const [open] = await matters();
      await restart();
      const helper = (await savedChat(open.helper!))!;
      flujo.settlePendingInput(helper, open.id.split('~')[1], { action: 'answer', toolResult: 'The person says "Red"' });
      await flujo.saveChats([helper]);
      return helper;
    };
    const goOn = () => flujo.goOnAfterRestart({ full: false });
    const isDoneOnce = async (id: string, helperId: string) => {
      const done = await finished(id);
      expect(resultOf(done, 'Askmain_0_0')).toEqual([expect.stringContaining('The helper took red.')]);
      expect(resultOf((await savedChat(helperId))!, 'Askhelper_0_0')).toEqual([expect.stringContaining('"Red"')]);
      expect(requests.map(({ step }) => step)).toEqual(MAIN_AND_HELPER);
      expect(await matters(0)).toEqual([]);
    };
    beforeEach(() => { globals.__flujoRunOwner = goneProcess(1); });

    it('goes on with its chat after the restart, once', async () => {
      const helper = await chatWithAnsweredHelper('untold');
      globals.__flujoRunOwner = goneProcess(2);
      await flujo.goOnAfterRestart({ full: true });
      await isDoneOnce('untold', helper.conversationId!);
    });

    it('does its work only in the FLUJO that has its chat', async () => {
      const other = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
      try {
        const helper = await chatWithAnsweredHelper('in-the-other');
        const chat = (await savedChat('in-the-other'))!;
        Object.assign(chat, { status: 'running', pendingInputs: undefined });
        Object.assign(chat.recovery!, { ownerId: 'the-other', owner: { ...goneProcess(3), pid: other.pid! }, updatedAt: Date.now() });
        await flujo.saveChats([chat]);
        flujo.getConversationStates().clear();
        globals.__flujoRunOwner = goneProcess(2);
        await flujo.goOnAfterRestart({ full: true });
        await goOn();
        await allSaved();
        expect(requests).toHaveLength(2);
        expect((await savedChat(helper.conversationId!))!.recovery!.ownerId).toBe(helper.recovery!.ownerId);
        const ended = once(other, 'exit');
        other.kill();
        await ended;
        await goOn();
        await isDoneOnce('in-the-other', helper.conversationId!);
      } finally {
        other.kill();
      }
    });
  });

  it('ends when the person takes its part out of the chat', async () => {
    helperFlow();
    const id = 'tool-helper-taken-out';
    void start(id, chatFlow(id, 'Ask main.', {
      nodes: [node('helper_step', 'subflow', { subflowId: 'helper', name: 'helper_step' })], edges: [edge('work', 'helper_step')],
    }));
    const [open] = await matters();
    await restart();
    const said = (await savedChat(id))!.messages.find((message) => message.role === 'user')!;
    expect((await send('truncate', id, { messageId: said.id })).status).toBe(200);
    expect(await matters(0)).toEqual([]);
    expect(await savedChat(id)).toMatchObject({ status: 'completed', messages: [] });
    await finished(open.helper!, 'error');
    expect((await savedChat(id))!.pendingInputAnswers).toBeUndefined();
  });

  it.each(['question', 'task'])('in a parallel step next to a Human step: the chat goes on with both answers, the %s first', async (first) => {
    helperFlow();
    mockFlows.set('review', {
      id: 'review', name: 'review',
      nodes: [node('start', 'start'), node('ask', 'human', { mode: 'approval', prompt: 'Send it?' }), node('done', 'static', { outputTemplate: 'The review is over.' }), node('end', 'finish')],
      edges: [edge('start', 'ask'), edge('ask', 'done'), edge('done', 'end')],
    });
    const id = `parallel-${first}`;
    const flow = {
      id, name: id,
      nodes: [node('start', 'start'), node('delegate', 'subflow', { parallelSubflowIds: ['helper', 'review'] }), node('end', 'finish')],
      edges: [edge('start', 'delegate'), edge('delegate', 'end')],
    } as unknown as Flow;
    mockFlows.set(id, flow);
    void start(id, flow);
    const open = await matters(2);
    await restart();
    const answerOf = (kind: string) => {
      const matter = open.find((candidate) => candidate.kind === kind)!;
      return answer(matter.id, kind === 'question' ? pick('Red') : { action: 'approve', digest: (matter.options as { digest: string }).digest });
    };
    await answerOf(first);
    await matters(1);
    await answerOf(first === 'question' ? 'task' : 'question');
    const said = (await finished(id)).messages.map((message) => String(message.content)).join('\n');
    expect(said).toContain('The helper took red.');
    expect(said).toContain('The review is over.');
    expect(requests.map(({ step }) => step)).toEqual(['Ask helper.', 'Ask helper.']);
  });
});

describe('an approval', () => {
  beforeEach(() => { script = { 'Ask main.': [[{ name: flujo.encodeToolName('srv', 'send_it') }]] }; });

  it('of a chat waits for good, and the approved tool runs exactly once after a restart', async () => {
    void start('approval', chatFlow('approval', 'Ask main.'), { requireApproval: true });
    const [open] = await matters();
    expect(open).toMatchObject({ kind: 'approval', chat: 'approval', actions: ['approve', 'always', 'reject'] });
    await restart();
    const given = await Promise.all([answer(open.id, { action: 'approve' }), answer(open.id, { action: 'approve' })]) as Array<{ input: { repeat?: true } }>;
    const [first, second] = given.sort((one, other) => Number(one.input.repeat ?? false) - Number(other.input.repeat ?? false));
    expect(second).toEqual({ input: { ...first.input, repeat: true } });
    expect(resultOf(await finished('approval'), 'Askmain_0_0')).toEqual([expect.stringContaining('sent')]);
    expect(toolCalls('send_it')).toHaveLength(1);
  });

  it('lets a tool of FLUJO itself run, which no app has', async () => {
    script = {
      'Ask helper.': ['The helper is done.'],
      'Ask main.': [[{ name: 'call_subflow_helper_step', args: { task: 'Look.' } }], 'Main is done.'],
    };
    chatFlow('own-helper', 'Ask helper.');
    void start('own-tool', chatFlow('own-tool', 'Ask main.', {
      nodes: [node('helper_step', 'subflow', { subflowId: 'own-helper', name: 'helper_step' })], edges: [edge('work', 'helper_step')],
    }), { requireApproval: true });
    const [open] = await matters();
    await answer(open.id, { action: 'approve' });
    expect(resultOf(await finished('own-tool'), 'Askmain_0_0')).toEqual([expect.stringContaining('The helper is done.')]);
  });

  it.each(['the list', 'the card in the chat'])('is there after the answer to a question, and its tool runs once from %s', async (from) => {
    script = { 'Ask main.': [[question('Which colour?')], [{ name: flujo.encodeToolName('srv', 'send_it') }]] };
    const id = from === 'the list' ? 'question-then-approval' : 'question-then-card';
    void start(id, chatFlow(id, 'Ask main.', { step: { requireApprovalFor: ['send_it'] } }));
    const [asked] = await matters();
    await answer(asked.id, pick('Red'));
    await waitUntil(async () => (await openMatters())[0]?.kind === 'approval', { waitingFor: 'the approval to be listed' });
    const [open] = await openMatters();
    if (from === 'the list') await answer(open.id, { action: 'approve' });
    else expect((await send('respond', id, { action: 'approve', toolCallId: open.id.split('~')[1] })).status).toBe(200);
    expect(resultOf(await finished(id), 'Askmain_1_0')).toEqual([expect.stringContaining('sent')]);
    expect(toolCalls('send_it')).toHaveLength(1);
  });

  it.each(['approve', 'reject'])('of a helper is asked in its chat: %s after a restart', async (action) => {
    script = {
      'Ask helper.': [[{ name: flujo.encodeToolName('srv', 'send_it') }], 'The helper is done.'],
      'Ask main.': [[{ name: 'call_subflow_helper_step', args: { task: 'Send it.' } }], 'Main is done.'],
    };
    chatFlow('helper', 'Ask helper.', { step: { requireApprovalFor: ['send_it'] } });
    const id = `helper-${action}`;
    void start(id, chatFlow(id, 'Ask main.', {
      nodes: [node('helper_step', 'subflow', { subflowId: 'helper', name: 'helper_step' })], edges: [edge('work', 'helper_step')],
    }));
    const [open] = await matterOfHelper();
    expect(open).toMatchObject({ kind: 'approval', chat: id });
    await restart();
    await answer(open.id, { action });
    expect(resultOf(await finished(id), 'Askmain_0_0')).toEqual([expect.stringContaining('The helper is done.')]);
    expect(toolCalls('send_it')).toHaveLength(action === 'approve' ? 1 : 0);
  });
});

describe.each(['waiting-model', 'Codex', 'Claude', 'Antigravity'])('the level of the chat with %s', (ai) => {
  /** What the AI does one after the other, and what it is told about each call. */
  let told: string;
  const does = (...tools: string[]) => {
    told = '';
    script = { 'Ask main.': [...tools.map((name) => [{ name: flujo.encodeToolName('srv', name) }]), 'All done.'] };
    mockProgram = async ({ callTool }) => {
      for (const name of tools) told += JSON.stringify(await callTool(name, {}).catch((error: Error) => error.message));
      return 'All done.';
    };
  };
  const heard = () => told + JSON.stringify(requests.at(-1)?.messages ?? '');
  const begin = (what: string, level: unknown, input: Record<string, unknown> = {}) =>
    ({ id: `${what}-${ai}`, run: start(`${what}-${ai}`, chatFlow(`${what}-${ai}`, 'Ask main.', { step: { boundModel: ai } }), { requireApproval: level, ...input }) });
  beforeEach(() => { mockServerConfigs = [mockSavedApp]; });
  afterEach(async () => {
    mockServerConfigs = [mockSavedApp];
    await flujo.setAtLeast('never');
  });

  it('"when it matters": what only reads runs, the rest says why it asks, and the word with a no reaches the AI', async () => {
    does('read_it', 'send_it');
    const { id } = begin('matters', 'matters');
    const [open] = await matters();
    expect(open).toMatchObject({
      kind: 'approval', chat: id, text: 'send_it', actions: ['approve', 'always', 'reject'], takesReason: true,
      options: { tool: 'send_it', app: 'srv', asks: { reason: 'appSend' } },
    });
    expect([toolCalls('read_it').length, toolCalls('send_it').length]).toEqual([1, 0]);
    await answer(open.id, { action: 'reject', reason: 'Ask Anna first.' });
    await finished(id);
    expect(heard()).toMatch(/the user said:(\\n|\n)Ask Anna first\./);
    expect(toolCalls('send_it')).toHaveLength(0);
  });

  it('"always allow here" asks once for the kind of call and never again in this chat', async () => {
    does('send_it', 'send_it');
    const { id } = begin('always', 'matters');
    const [open] = await matters();
    await answer(open.id, { action: 'always' });
    await finished(id);
    expect(toolCalls('send_it')).toHaveLength(2);
    expect((await flujo.permissionsView()).permissions).toEqual(expect.arrayContaining([
      expect.objectContaining({ app: 'srv', tool: 'send_it', reason: 'appSend', place: expect.objectContaining({ chat: id }) }),
    ]));
  });

  it('"always allow here" counts also when FLUJO started again before the answer, and not after another answer', async () => {
    does('send_it', 'send_it');
    const { id } = begin('always-later', 'matters');
    const [open] = await matters();
    await restart();
    does('send_it', 'send_it');
    await answer(open.id, { action: 'always' });
    await answer(open.id, { action: 'reject' });
    await finished(id);
    expect(toolCalls('send_it').length).toBeGreaterThanOrEqual(2);
    expect(await openMatters()).toEqual([]);

    does('send_it');
    const { id: refused } = begin('refused-first', 'matters');
    const [next] = await matters();
    await answer(next.id, { action: 'reject' });
    await answer(next.id, { action: 'always' });
    await finished(refused);
    expect((await flujo.permissionsView()).permissions.filter(({ place }) => 'chat' in place && place.chat === refused)).toEqual([]);
  });

  it.each([
    ['today\'s chat page', 'conversation', '', { requireApproval: 'ask' }],
    ['the next one', 'setup', '/setup', { level: 'ask' }],
  ] as const)('follows the level the person sets on %s while the AI works', async (_page, route, path, change) => {
    does('read_it', 'read_it');
    const { id } = begin(`changed-${route}`, 'never');
    let changed: number | undefined;
    mockCallTool.mockImplementationOnce(async () => {
      const response = await flujo[route].PATCH(requestFor(id, 'PATCH', path, change), { params: Promise.resolve({ conversationId: id }) });
      changed = response.status;
      return { success: true, data: { content: [{ type: 'text', text: 'read' }] } };
    });
    await waitUntil(() => changed !== undefined, { waitingFor: 'the level to be changed' });
    expect(changed).toBe(200);
    const [open] = await matters();
    expect(open).toMatchObject({ options: { tool: 'read_it', asks: { reason: 'every' } } });
    expect(toolCalls('read_it')).toHaveLength(1);
    await answer(open.id, { action: 'approve' });
    await finished(id);
    expect(toolCalls('read_it')).toHaveLength(2);
  });

  it('asks what this computer demands also in a chat that never asks, and nobody can allow that for good', async () => {
    does('read_it', 'send_it');
    await flujo.setAtLeast('matters');
    const { id } = begin('demanded', false);
    const [open] = await matters();
    expect(open).toMatchObject({ actions: ['approve', 'reject'], options: { tool: 'send_it' } });
    await answer(open.id, { action: 'approve' });
    await finished(id);
    expect(toolCalls('send_it')).toHaveLength(1);
  });

  it('is not made freer by a program that sends another one with its request', async () => {
    does('read_it');
    const { id, run } = begin('outside', true);
    const [first] = await matters();
    await answer(first.id, { action: 'reject' });
    await run;
    await finished(id);
    for (const level of [false, 'never', 'matters']) {
      does('read_it', 'read_it', 'read_it', 'read_it');
      const messages = [{ id: `next-${level}`, role: 'user', content: 'Ask main. again', timestamp: Date.now() }];
      requests = [];
      const again = flujo.runForCallerOf(new Request('http://localhost/v1/chat/completions'), true, () =>
        start(id, mockFlows.get(id) as Flow, { requireApproval: level, prompt: undefined, messages }));
      const [open] = await matters();
      expect(open).toMatchObject({ options: { tool: 'read_it', asks: { reason: 'every' } } });
      await flujo.cancel.POST(requestFor(id, 'POST', '/cancel'), { params: Promise.resolve({ conversationId: id }) });
      await again;
    }
    expect(toolCalls('read_it')).toHaveLength(0);
  });
});

it('a helper asks at the level of its chat, in its chat', async () => {
  script = {
    'Ask helper.': [[{ name: flujo.encodeToolName('srv', 'read_it') }], [{ name: flujo.encodeToolName('srv', 'send_it') }], 'The helper is done.'],
    'Ask main.': [[{ name: 'call_subflow_helper_step', args: { task: 'Send it.' } }], 'Main is done.'],
  };
  chatFlow('helper', 'Ask helper.');
  void start('helper-level', chatFlow('helper-level', 'Ask main.', {
    nodes: [node('helper_step', 'subflow', { subflowId: 'helper', name: 'helper_step' })], edges: [edge('work', 'helper_step')],
  }), { requireApproval: 'matters' });
  const [open] = await matterOfHelper();
  expect(open).toMatchObject({ kind: 'approval', chat: 'helper-level', options: { tool: 'send_it', asks: { reason: 'appSend' } } });
  await allSaved();
  expect(await openMatters()).toEqual([open]);
  expect(toolCalls('read_it')).toHaveLength(1);
  await answer(open.id, { action: 'approve' });
  expect(resultOf(await finished('helper-level'), 'Askmain_0_0')).toEqual([expect.stringContaining('The helper is done.')]);
  expect(toolCalls('send_it')).toHaveLength(1);
});

describe('an agent asked for a second opinion', () => {
  it('waits for the approval of its tool, and its answer then comes into the chat', async () => {
    script = { 'Ask main.': ['Which way?'], 'You are the guest.': [[{ name: flujo.encodeToolName('srv', 'send_it') }], 'Take the short way.'] };
    await start('opinion', chatFlow('opinion', 'Ask main.'));
    chatFlow('opinion-guest', 'You are the guest.', { step: { requireApprovalForWrites: true } });
    const consult = await flujo.meetingEngine.createConsult({ conversationId: 'opinion', participants: [{ name: 'Guest', flowId: 'opinion-guest' }], autoStart: true });
    const own = consult.participants[0].conversationId;
    chats.add(own);
    const [open] = await matters();
    expect(open).toMatchObject({ kind: 'approval', chat: 'opinion', helper: own, options: { asks: { reason: 'appSend' } } });
    expect(toolCalls('send_it')).toHaveLength(0);
    await answer(open.id, { action: 'approve' });
    await waitUntil(async () => JSON.stringify((await savedChat('opinion'))?.messages).includes('Take the short way.'), { waitingFor: 'the second opinion' });
    expect(toolCalls('send_it')).toHaveLength(1);
  });

  it.each([undefined, 'never', 'matters', 'ask'] as const)('asks in the chat before it does more than look, also when that chat says "%s"', async (level) => {
    const chat = `opinion-level-${level}`;
    script = { 'Ask main.': ['Which way?'], 'You are the guest.': [[{ name: flujo.encodeToolName('srv', 'send_it') }], 'Take the short way.'] };
    await start(chat, chatFlow(chat, 'Ask main.'), level ? { requireApproval: level } : {});
    chatFlow(`${chat}-guest`, 'You are the guest.');
    const { participants } = await flujo.meetingEngine.createConsult({ conversationId: chat, participants: [{ name: 'Guest', flowId: `${chat}-guest` }] });
    chats.add(participants[0].conversationId);
    const [open] = await matters();
    expect(open).toMatchObject({ kind: 'approval', chat, helper: participants[0].conversationId });
    expect(toolCalls('send_it')).toHaveLength(0);
    await answer(open.id, { action: 'reject' });
    await waitUntil(async () => JSON.stringify((await savedChat(chat))?.messages).includes('Take the short way.'), { waitingFor: 'the second opinion' });
    expect(toolCalls('send_it')).toHaveLength(0);
  });

  /** A killed FLUJO would hear that its meeting is no longer its own, and end the turn it is in. */
  const holdMeetingsWithoutLooking = () => Object.assign(flujo.meetingEngine, { startIntentHeartbeatMs: 3_600_000 });
  beforeEach(holdMeetingsWithoutLooking);

  const GUEST = 'You are the guest.';
  async function askGuest(chat: string) {
    script = { 'Ask main.': ['Which way?'], [GUEST]: [[{ name: flujo.encodeToolName('srv', 'send_it') }], 'Take the short way.'] };
    await start(chat, chatFlow(chat, 'Ask main.'));
    chatFlow(`${chat}-guest`, GUEST, { step: { requireApprovalForWrites: true } });
    const { id, participants } = await flujo.meetingEngine.createConsult({ conversationId: chat, participants: [{ name: 'Guest', flowId: `${chat}-guest` }] });
    chats.add(participants[0].conversationId);
    return { id, own: participants[0].conversationId, open: (await matters())[0] };
  }
  /** FLUJO is gone for so long that nobody takes its meetings for running any more. */
  async function restartWithMeeting(id: string): Promise<void> {
    await restart();
    holdMeetingsWithoutLooking();
    const meeting = (await flujo.getMeeting(id))!;
    Object.assign(meeting.personaReservationIntent!, { createdAt: 1, updatedAt: 1, expiresAt: 2 });
    await flujo.saveMeeting(meeting);
  }
  const answers = async (chat: string) => (await savedChat(chat))!.messages.filter((message) => message.agentMessage?.kind === 'opinion').map((message) => String(message.content));
  const askedGuest = () => requests.filter(({ step }) => step === GUEST);

  it.each([
    ['yes', 'after', { action: 'approve' }, 1, 'sent'], ['yes', 'before', { action: 'approve' }, 1, 'sent'], ['no', 'after', { action: 'reject' }, 0, 'tool denied'],
  ] as const)('goes on by itself with a %s after a restart, given %s FLUJO took the meeting up again', async (word, when, given, times, told) => {
    const chat = `opinion-${word}-${when}`;
    const { id, open } = await askGuest(chat);
    await restartWithMeeting(id);
    if (when === 'before') expect(await answer(open.id, given)).toMatchObject({ input: {} });
    await flujo.meetingEngine.healMeetings();
    if (when === 'after') {
      expect(await matters()).toEqual([expect.objectContaining({ id: open.id, chat })]);
      expect(await flujo.getMeeting(id)).toMatchObject({ status: 'running' });
      expect(await answer(open.id, given)).toMatchObject({ input: {} });
    }
    await reaches('the second opinion', async () => (await answers(chat)).length > 0);
    expect(await answers(chat)).toEqual([expect.stringContaining('Take the short way.')]);
    expect(toolCalls('send_it')).toHaveLength(times);
    expect(askedGuest()).toHaveLength(2);
    expect(JSON.stringify(askedGuest()[1].messages)).toContain(told);
    await reaches('the end of the second opinion', async () => (await flujo.getMeeting(id))?.status === 'completed');
    expect(await openMatters()).toEqual([]);
  });

  async function closedWhileItsToolRan({ id, open }: Awaited<ReturnType<typeof askGuest>>): Promise<void> {
    slowTool();
    void answer(open.id, { action: 'approve' });
    await reaches('the tool to run', async () => toolCalls('send_it').length === 1);
    await restartWithMeeting(id);
    await flujo.meetingEngine.healMeetings();
  }

  it('waits for "Ask again" when its allowed tool ran as FLUJO ended', async () => {
    const guest = await askGuest('opinion-started');
    await closedWhileItsToolRan(guest);
    await reaches('the end of the second opinion', async () => (await flujo.getMeeting(guest.id))?.status === 'error');
    expect((await flujo.getMeeting(guest.id))!.participants[0]).toMatchObject({ errorCode: 'answer-cut-off' });
    expect(toolCalls('send_it')).toHaveLength(1);
    expect(askedGuest()).toHaveLength(1);
  });

  it('asks in the chat whether the tool happened that was allowed after a restart, and goes on with the answer', async () => {
    const chat = 'opinion-started-later';
    const guest = await askGuest(chat);
    await restartWithMeeting(guest.id);
    await flujo.meetingEngine.healMeetings();
    await closedWhileItsToolRan(guest);
    const [open] = await matters();
    expect(open).toMatchObject({ chat, kind: 'decision', actions: ['happened', 'again', 'stop'] });
    await answer(open.id, { action: 'happened' });
    await reaches('the end of the second opinion', async () => (await flujo.getMeeting(guest.id))?.status === 'completed');
    expect(await answers(chat)).toEqual([expect.stringContaining('Take the short way.')]);
    expect(toolCalls('send_it')).toHaveLength(1);
  });

  it('asks nothing any more when it is stopped after a restart', async () => {
    const { id, own } = await askGuest('opinion-stopped');
    await restartWithMeeting(id);
    await flujo.meetingEngine.healMeetings();
    await matters();
    await flujo.meetingEngine.cancel(id);
    await reaches('nothing to be open', async () => (await openMatters()).length === 0);
    expect(await savedChat(own)).toMatchObject({ status: 'error' });
    expect(toolCalls('send_it')).toHaveLength(0);
  });

  it('in a meeting goes on by itself too, and what the others said is not lost', async () => {
    script = { 'You are Ann.': [[{ name: flujo.encodeToolName('srv', 'send_it') }], 'Ann says yes.'], 'You are Ben.': ['Ben says no.'] };
    chatFlow('ann', 'You are Ann.', { step: { requireApprovalForWrites: true } });
    chatFlow('ben', 'You are Ben.');
    const { id, participants } = await flujo.meetingEngine.create({
      title: 'Way', openingPrompt: 'Which way?', participants: [{ name: 'Ann', flowId: 'ann' }, { name: 'Ben', flowId: 'ben' }], policy: { moderatorMode: 'none', maxRounds: 1 },
    });
    for (const chat of [id, ...participants.map(({ conversationId }) => conversationId)]) chats.add(chat);
    void flujo.meetingEngine.start(id);
    const [open] = await matters();
    await finished(participants[1].conversationId);
    await restartWithMeeting(id);
    await flujo.meetingEngine.healMeetings();
    await answer(open.id, { action: 'approve' });
    const said = async () => (await flujo.readMeetingEvents(id)).flatMap((event) => (event.type === 'participant:spoke' ? [event.content] : []));
    await reaches('both to be heard', async () => (await said()).length === 2);
    expect((await said()).sort()).toEqual(['Ann says yes.', 'Ben says no.']);
    expect(toolCalls('send_it')).toHaveLength(1);
    expect(requests.filter(({ step }) => step === 'You are Ben.')).toHaveLength(1);
  });
});

describe('an automation', () => {
  it('ends its run while it waits, so its next start does not have to, and goes on with the answer', async () => {
    script = { 'Ask main.': [[question('Which colour?')]] };
    const run = await start('automation-question', chatFlow('automation-question', 'Ask main.'), { source: 'schedule' });
    expect(run.status).toBe('awaiting_tool_approval');
    const [open] = await matters();
    expect(open).toMatchObject({ kind: 'question', source: 'automation', chat: 'automation-question' });
    await answer(open.id, pick('Red'));
    expect(resultOf(await finished('automation-question'), 'Askmain_0_0')).toEqual([expect.stringContaining('"Red"')]);
  });

  it('of an AI program shows its approval in the inbox, and the tool runs once from there', async () => {
    let turns = 0;
    mockProgram = async (turn) => {
      turns += 1;
      if (turns === 1) await turn.callTool('send_it', {}).catch(() => undefined);
      return 'All done.';
    };
    const id = 'automation-approval';
    const run = await start(id, chatFlow(id, 'Ask main.', { step: { boundModel: 'Claude' } }), { source: 'schedule', requireApproval: true, onApprovalRequired: 'pause' });
    expect(run.status).toBe('awaiting_tool_approval');
    await flujo.putPendingApproval({
      approvalId: id, conversationId: id, plannedExecutionId: 'every-hour', flowId: id, runId: 'run-1', triggerSummary: 'Every hour', createdAt: new Date().toISOString(),
      pendingToolCalls: run.pendingToolCalls!.map((call) => ({ id: call.id, name: 'send_it' })),
    });
    const { NextRequest } = require('next/server') as typeof import('next/server');
    const listed = await (await flujo.approvals.GET(new NextRequest('http://localhost/api/approvals'))).json();
    const { approvalId } = listed.approvals.find((approval: { conversationId: string }) => approval.conversationId === id);

    const decided = await flujo.approval.POST(new NextRequest(`http://localhost/api/approvals/${approvalId}`, {
      method: 'POST', headers: { host: 'localhost', 'content-type': 'application/json' }, body: JSON.stringify({ action: 'approve' }),
    }), { params: Promise.resolve({ id: approvalId }) });
    expect(decided.status).toBe(200);
    expect((await finished(id)).messages.filter((message) => message.role === 'tool').map((message) => String(message.content))).toEqual([expect.stringContaining('sent')]);
    expect(toolCalls('send_it')).toHaveLength(1);
    await waitUntil(async () => (await flujo.listPendingApprovals()).length === 0, { waitingFor: 'the inbox to be empty' });
  });
});

describe.each(['running', 'restarted', 'automation'])('a permission in a chat that is %s', (kind) => {
  const input = kind === 'automation' ? { source: 'schedule' } : {};
  /** The model calls the tool, and once more when it hears that it may. */
  const asks = async (id: string, work: (signal: AbortSignal | undefined) => Promise<unknown>) => {
    script = { 'Ask main.': [[{ name: flujo.encodeToolName('srv', 'read_it') }], [{ name: flujo.encodeToolName('srv', 'read_it') }]] };
    mockCallTool.mockImplementation(async (serverName: string, ...[, , , , , signal]: unknown[]) => serverName !== 'srv' ? { success: true }
      : { success: true, data: { content: [{ type: 'text', text: String(await work(signal as AbortSignal | undefined)) }] } });
    const run = start(id, chatFlow(id, 'Ask main.'), input);
    const [open] = await matters();
    if (kind === 'automation') expect((await run).status).toBe('awaiting_tool_approval');
    if (kind === 'restarted') await restart();
    expect(await matters()).toEqual([open]);
    return open;
  };
  const results = async (id: string) => {
    const done = await finished(id);
    return ['Askmain_0_0', 'Askmain_1_0'].flatMap((call) => resultOf(done, call));
  };

  it.each([['for this agent', 'Allow for this agent', true], ['not now', 'Not now', false]])('to use the browser waits for its answer: %s', async (_name, option, allowed) => {
    const id = `browser-${kind}-${allowed}`;
    await flujo.setAgentPermission('browser', { everyone: false, agents: [] });
    const open = await asks(id, async (signal) => await flujo.permissionRefusal('browser', id, signal) ?? 'A page');
    expect(open).toMatchObject({ kind: 'question', chat: id, options: [expect.objectContaining({ permission: 'browser' })] });
    await answer(open.id, pick(option));
    const [first, second] = await results(id);
    if (kind === 'running') expect(first).toContain(allowed ? 'A page' : 'Not now');
    else expect(first).toContain(allowed ? 'Make the same call again' : 'did not allow');
    expect(second).toContain(allowed ? 'A page' : 'Not now');
    expect((await flujo.agentPermissionsView()).browser).toMatchObject({ everyone: false, agents: allowed ? [{ id, name: id }] : [] });
  });

  it('to read a skill waits for its answer, and nobody is asked twice', async () => {
    const id = `skill-${kind}`;
    const open = await asks(id, async (signal) => {
      const { data, error } = await flujo.executeMcpSkillTool({ server: 'srv', uri: mockSkill.uri }, {
        conversationId: id, mcpNodes: [{ id: 'tools', properties: { boundServer: 'srv' } }] as never, signal, toolCallId: 'Askmain_0_0', unattended: kind === 'automation',
      });
      return data ?? error;
    });
    expect(open).toMatchObject({ kind: 'question', chat: id, options: [expect.objectContaining({ skill: expect.objectContaining({ name: 'srv:refunds' }) })] });
    await answer(open.id, pick('Allow'));
    const [first, second] = await results(id);
    expect(first).toContain(kind === 'running' ? 'Step 1' : 'Make the same call again');
    expect(second).toContain('Step 1');
  });
});

it('turns on the browser app an agent asked for, also when FLUJO was restarted before the answer', async () => {
  const { createShippedServerConfig, SHIPPED_MCP_SERVERS } = require('@/backend/services/mcp/shippedServers') as typeof import('@/backend/services/mcp/shippedServers');
  const browser = { ...createShippedServerConfig(SHIPPED_MCP_SERVERS.find((server) => server.defaultName === 'browser')!, { FLUJO_APP_ROOT: process.cwd() }), disabled: true };
  mockServerConfigs = [mockSavedApp, browser];
  try {
    const id = 'browser-turned-off';
    script = { 'Ask main.': [[{ name: flujo.encodeToolName('srv', 'read_it') }]] };
    mockCallTool.mockImplementation(async (serverName: string, ...[, , , , , signal]: unknown[]) => serverName !== 'srv' ? { success: true }
      : { success: true, data: { content: [{ type: 'text', text: await flujo.offerBrowser(browser, id, signal as AbortSignal) }] } });
    void start(id, chatFlow(id, 'Ask main.'));
    const [open] = await matters();
    await restart();
    await answer(open.id, pick('Always allow'));
    await finished(id);
    expect(mockUpdateServerConfig).toHaveBeenCalledWith('browser', { disabled: false });
  } finally { mockServerConfigs = [mockSavedApp]; }
});

describe('an app that was deleted after its chat began, once FLUJO was restarted', () => {
  afterEach(() => { mockServerConfigs = [mockSavedApp]; });
  const beginAndDelete = async (id: string, deleteApp: () => Promise<unknown>) => {
    script = { 'Ask main.': [[question('Which colour?')], [{ name: flujo.encodeToolName('srv', 'send_it') }], 'All done.'] };
    void start(id, chatFlow(id, 'Ask main.')).catch(() => undefined);
    const [open] = await matters();
    await deleteApp();
    mockServerConfigs = [];
    await restart();
    await answer(open.id, pick('Red'));
  };

  it('is there from the trash until the chat is done', async () => {
    let settings: unknown;
    mockCallTool.mockImplementation(async (server: string) => {
      if (server === 'srv') settings = flujo.retiringServerConfig(server);
      return { success: true, data: { content: [{ type: 'text', text: 'sent' }] } };
    });
    await beginAndDelete('deleted-meanwhile', () => flujo.putInTrash({ kind: 'mcp-server', itemId: 'srv', label: 'srv', payload: mockSavedApp }));
    const chat = await finished('deleted-meanwhile');
    expect(toolCalls('send_it')).toHaveLength(1);
    expect(settings).toMatchObject(mockSavedApp);
    expect(chat.messages.some(({ missingApps }) => missingApps)).toBe(false);
    await waitUntil(() => mockDisconnectServer.mock.calls.length > 0, { waitingFor: 'the app to be closed' });
    expect(mockDisconnectServer).toHaveBeenCalledWith('srv', expect.anything());
  });
});

describe('a form of an app', () => {
  it.each([
    ['running', ['{"content":[{"type":"text","text":"Hello Ada"}]}']],
    ['restarted', [expect.stringMatching(/This tool did not finish.*"name":"Ada"/)]],
  ])('waits past the time limit of its tool, and the answer reaches the call of the %s chat', async (kind, result) => {
    script = { 'Ask main.': [[{ name: flujo.encodeToolName('srv', 'read_it') }]] };
    mockCallTool.mockImplementation(async (serverName: string, toolName: string) => serverName !== 'srv' ? { success: true } : flujo.withToolCallInFlight(serverName, { toolName, timeout: 0.2 }, async () => {
      const given = await flujo.createElicitationHandler({ name: serverName } as MCPServerConfig)({
        params: { message: 'What is your name?', requestedSchema: { type: 'object', properties: { name: { type: 'string' } } } },
      });
      return { success: true, data: { content: [{ type: 'text', text: `Hello ${given.content?.name}` }] } };
    }));
    const id = `form-${kind}`;
    void start(id, chatFlow(id, 'Ask main.'));
    const [open] = await matters();
    expect(open).toMatchObject({ kind: 'form', chat: id, text: 'What is your name?', actions: ['submit', 'decline', 'cancel'] });
    if (kind === 'restarted') await restart();
    // eslint-disable-next-line flujo/no-fixed-sleep-in-tests -- the tool's own time limit has to pass; that it does not count is what is tested
    else await new Promise((resolve) => setTimeout(resolve, 400));
    expect(await matters()).toEqual([open]);

    await answer(open.id, { action: 'submit', content: { name: 'Ada' } });
    expect(resultOf(await finished(id), 'Askmain_0_0')).toEqual(result);
  });
});

it.each([
  ['its form was answered', { action: 'submit', content: {} }, /answered the form/, () => flujo.createElicitationHandler({ name: 'srv' } as MCPServerConfig)(
    { params: { message: 'Go on?', requestedSchema: { type: 'object', properties: {} } } })],
  ['a call inside it was not allowed', { action: 'reject' }, /did not allow send_it/, (id: string) => flujo.waitForLiveToolDecision(
    id, { id: 'inside', type: 'function', function: { name: 'send_it', arguments: '{}' } }, { forToolCallId: 'Askmain_0_0' })],
])('tells the AI that a tool did not finish when FLUJO ends after %s', async (what, given, told, ask: (id: string) => Promise<unknown>) => {
  const id = `gone-after-${what.replaceAll(' ', '-')}`;
  script = { 'Ask main.': [[{ name: flujo.encodeToolName('srv', 'read_it') }]] };
  let answered = false;
  mockCallTool.mockImplementation(async (serverName: string, toolName: string) => serverName !== 'srv' ? { success: true } : flujo.withToolCallInFlight(serverName, { toolName }, async () => {
    await ask(id);
    answered = true;
    return new Promise(() => undefined);
  }));
  void start(id, chatFlow(id, 'Ask main.'));
  const [open] = await matters();
  await answer(open.id, given);
  await waitUntil(() => answered, { waitingFor: 'the tool to go on' });
  await restart();
  const [result] = resultOf((await flujo.loadConversationState(id))!, 'Askmain_0_0');
  expect(result).toMatch(/interrupted/);
  expect(result).toMatch(told);
});

describe.each(Object.keys(mockPrograms))('%s, which runs its own tool loop', (program) => {
  let told: string[];
  /** Asks in its first turn; every later turn says it is done. */
  const callsFirst = (name: string, args: Record<string, unknown>, signal?: AbortSignal) => {
    told = [];
    mockProgram = async (turn) => {
      told.push(turn.told);
      if (told.length > 1) return 'All done.';
      await turn.callTool(name, args, signal).catch(() => undefined);
      return 'I got no answer.';
    };
  };
  const flowOf = (id: string) => chatFlow(id, 'Ask main.', { step: { boundModel: program } });
  /** The one call the program made, and what it got. */
  const callOf = (state: SharedState) => {
    const calls = state.messages.flatMap((message) => message.role === 'assistant' ? message.tool_calls ?? [] : []);
    expect(calls).toHaveLength(1);
    return resultOf(state, calls[0].id);
  };

  it.each(['lets go of the call', 'is gone after a restart'])('gets the answer to its question in a new turn when it %s', async (how) => {
    const letGo = new AbortController();
    callsFirst('question', question('Which colour?').args, letGo.signal);
    const id = `${program}-${how}`.replace(/\W/g, '-');
    const run = start(id, flowOf(id));
    const [open] = await matters();
    if (how === 'lets go of the call') {
      letGo.abort(new Error('The tool call took too long.'));
      expect((await run).status).toBe('awaiting_tool_approval');
    } else await restart();
    expect(await matters()).toEqual([open]);

    await answer(open.id, pick('Red'));
    const done = await finished(id);
    expect(callOf(done)).toEqual([expect.stringContaining('"Which colour?" = "Red"')]);
    expect(told).toEqual([expect.anything(), expect.stringContaining('Which colour?')]);
    expect(told[1]).toContain('Red');
    expect(done.messages.filter((message) => message.role === 'assistant' && message.content).map((message) => message.content)).toEqual(['All done.']);
  });

  it.each(['happened', 'again'])('is asked for the word of the person about a call that was cut off, and nothing else happens twice: %s', async (action) => {
    told = [];
    mockProgram = async (turn) => {
      told.push(turn.told);
      if (told.length > 1) return 'All done.';
      await turn.callTool('read_it', { file: 'letter' });
      await turn.callTool('send_it', { to: 'Ada' });
      return 'Never said.';
    };
    let isKilled = false;
    mockCallTool.mockImplementation(async (_server: string, tool: string) => tool === 'send_it' && !isKilled
      ? new Promise(() => undefined) : { success: true, data: { content: [{ type: 'text', text: `${tool} worked` }] } });
    const id = `${program}-cut-off-${action}`;
    globals.__flujoRunOwner = goneProcess(1);
    void start(id, flowOf(id));
    await waitUntil(() => toolCalls('send_it').length === 1, { waitingFor: 'the call to begin' });
    isKilled = true;
    startFlujo();
    await askWhenItMatters(id);
    globals.__flujoRunOwner = goneProcess(2);
    await flujo.goOnAfterRestart({ full: true });

    const [open] = await matters();
    expect(open).toMatchObject({ kind: 'decision', actions: ['happened', 'again', 'stop'], options: { arguments: expect.stringContaining('Ada') } });
    await answer(open.id, { action });
    await finished(id);
    expect(toolCalls('read_it')).toHaveLength(1);
    expect(toolCalls('send_it')).toHaveLength(action === 'again' ? 2 : 1);
    expect(told).toHaveLength(2);
    expect(told[1]).toContain('read_it worked');
    expect(told[1]).toContain(action === 'again' ? 'send_it worked' : 'The person says that it happened');
  });

  it('runs an approved tool exactly once after a restart, and then gets its result', async () => {
    callsFirst('send_it', {});
    const id = `${program}-approval`;
    void start(id, flowOf(id), { requireApproval: true });
    const [open] = await matters();
    expect(flujo.getConversationStates().get(id)?.pendingInputs?.[0].text).toBe('send_it');
    expect(open).toMatchObject({ kind: 'approval', actions: ['approve', 'always', 'reject'] });
    await restart();
    expect(toolCalls('send_it')).toHaveLength(0);

    await answer(open.id, { action: 'approve' });
    expect(callOf(await finished(id))).toEqual([expect.stringContaining('sent')]);
    expect(toolCalls('send_it')).toHaveLength(1);
    expect(told[1]).toContain('sent');
  });
});

describe('tools that FLUJO was closed over', () => {
  /** The writing tool never ends by itself; the reading one ends at once. */
  const cutOffWhileSending = async (
    id: string, isSoFar: () => Promise<boolean>, sends: () => Promise<unknown> = () => new Promise(() => undefined), flow = () => chatFlow(id, 'Ask main.'),
    asks = true,
  ) => {
    mockCallTool.mockImplementation(async (server: string, tool: string) => {
      if (server === 'srv' && tool === 'send_it') return sends();
      return { success: true, data: { content: [{ type: 'text', text: `${tool} worked` }] } };
    });
    globals.__flujoRunOwner = goneProcess(1);
    void start(id, flow());
    await waitUntil(() => toolCalls('send_it').length === 1, { waitingFor: 'the call to begin' });
    await waitUntil(async () => await isSoFar() && flujo.getConversationPublicationDiagnostics().owners === 0, { waitingFor: 'what FLUJO has written down' });
    startFlujo();
    if (asks) await askWhenItMatters(id);
    mockCallTool.mockResolvedValue({ success: true, data: { content: [{ type: 'text', text: 'sent' }] } });
    globals.__flujoRunOwner = goneProcess(2);
    await flujo.goOnAfterRestart({ full: true });
  };
  const srv = (name: string) => ({ name: flujo.encodeToolName('srv', name) });
  const isWrittenDown = (id: string) => async () => Boolean((await savedChat(id))?.recovery?.startedTools?.length);

  const never = () => new Promise(() => undefined);
  const LOOK_FIRST = 'nobody knows whether it finished';
  /** A step without an AI makes the call, and an AI works after it. */
  const fixedFirst = (id: string, entry: Record<string, unknown> = {}) => {
    const flow = chatFlow(id, 'Ask main.', {
      nodes: [node('fixed', 'static', { entries: [{ kind: 'toolCall', executionMode: 'real', serverName: 'srv', toolName: 'send_it', argumentsJson: '{}', result: '', ...entry }] })],
      edges: [edge('fixed', 'work'), edge('fixed', 'tools', 'mcp')],
    });
    flow.edges[0].target = 'fixed';
    return flow;
  };

  it.each(['its AI', 'a step without an AI'])('lets a chat that never asks go on, and the AI looks what became of a call of %s', async (who) => {
    const id = `looks-${who.replaceAll(' ', '-')}`;
    script = { 'Ask main.': [who === 'its AI' ? [srv('send_it')] : '', 'I looked: it is sent.'] };
    await cutOffWhileSending(id, isWrittenDown(id), never, () => who === 'its AI' ? chatFlow(id, 'Ask main.') : fixedFirst(id), false);
    const done = await finished(id);
    expect(done.messages.at(-1)).toMatchObject({ content: 'I looked: it is sent.' });
    expect(done.messages.filter(({ role }) => role === 'tool')).toEqual([expect.objectContaining({ content: expect.stringContaining(LOOK_FIRST), toolFailed: true })]);
    expect(JSON.stringify(requests.at(-1)!.messages)).toContain(LOOK_FIRST);
    expect(JSON.stringify(requests.at(-1)!.messages)).toContain('whether what it started still runs');
    expect(toolCalls('send_it')).toHaveLength(1);
    expect(await openMatters()).toEqual([]);
  });

  it('ends a step without an AI that shall end when its call does not work', async () => {
    script = { 'Ask main.': [] };
    await cutOffWhileSending('fails', isWrittenDown('fails'), never, () => fixedFirst('fails', { onError: 'fail' }), false);
    expect((await finished('fails', 'error')).lastError?.message).toContain(LOOK_FIRST);
    expect(toolCalls('send_it')).toHaveLength(1);
  });

  it('tells the AI in a message when the call had answered "still running" before', async () => {
    const id = 'looks-later';
    flujo._setHandBackAfterForTests(async () => undefined);
    script = { 'Ask main.': [[srv('send_it')], [question('Which colour?')]] };
    await cutOffWhileSending(id, async () => (await savedChat(id))?.pendingInputs?.length === 1, never, undefined, false);
    const [open] = await matters();
    await answer(open.id, pick('Red'));
    const done = await finished(id);
    expect(resultOf(done, 'Askmain_0_0')).toEqual([expect.stringContaining('"running":true')]);
    expect(done.messages.filter(({ flujoNotice }) => flujoNotice === 'late_result').map(({ content }) => content)).toEqual([expect.stringContaining(LOOK_FIRST)]);
    expect(toolCalls('send_it')).toHaveLength(1);
  });

  it.each(['its AI', 'a step without an AI'])('does nothing more when the person says Stop about a call of %s', async (who) => {
    const id = `stopped-${who.replaceAll(' ', '-')}`;
    script = { 'Ask main.': [[srv('send_it')]] };
    await cutOffWhileSending(id, isWrittenDown(id), undefined, () => who === 'its AI' ? chatFlow(id, 'Ask main.') : fixedFirst(id));
    const [open] = await matters();
    requests = [];
    await answer(open.id, { action: 'stop' });
    expect(await finished(id, 'error')).toMatchObject({ isCancelled: true });
    expect(await openMatters()).toEqual([]);
    expect(toolCalls('send_it')).toHaveLength(1);
    expect(requests).toEqual([]);
  });

  it('are not run again by the version before, which offers them for an ordinary approval', async () => {
    const id = 'version-before';
    script = { 'Ask main.': [[srv('send_it')]] };
    await cutOffWhileSending(id, isWrittenDown(id));
    const [open] = await matters();
    const chat = (await savedChat(id))!;
    expect(chat.pendingToolCalls).toMatchObject([{ id: 'Askmain_0_0' }]);
    await flujo.applyApprovalDecision({ ...chat, ephemeral: true }, 'Askmain_0_0', 'approve');
    expect(toolCalls('send_it')).toHaveLength(1);
    await answer(open.id, { action: 'again' });
    expect(resultOf(await finished(id), 'Askmain_0_0')).toEqual([expect.stringContaining('sent')]);
    expect(toolCalls('send_it')).toHaveLength(2);
  });

  it('takes nothing for a result that comes while FLUJO closes', async () => {
    const id = 'closing';
    script = { 'Ask main.': [[srv('send_it')]] };
    let end!: (error: Error) => void;
    const ended = new Promise((_, reject) => { end = reject; });
    await cutOffWhileSending(id, async () => {
      if (!await isWrittenDown(id)()) return false;
      globals.__flujo_shutdown_promise = Promise.resolve();
      end(new Error('Connection closed'));
      for (let turn = 0; turn < 50; turn += 1) await new Promise((resolve) => setImmediate(resolve));
      return true;
    }, () => ended);
    const [open] = await matters();
    expect(open).toMatchObject({ kind: 'decision', options: { tool: 'send_it' } });
    await answer(open.id, { action: 'happened' });
    const done = await finished(id);
    expect(resultOf(done, 'Askmain_0_0')).toEqual([expect.stringContaining('it happened')]);
    expect(JSON.stringify(done.messages)).not.toContain('Connection closed');
  });

  it('keeps the results of the tools beside it that had ended', async () => {
    const id = 'beside';
    script = { 'Ask main.': [[srv('send_it'), srv('read_it')]] };
    await cutOffWhileSending(id, async () => (await fs.readFile(flujo.conversationLogFile(id), 'utf8')).includes('"tool_call_id":"Askmain_0_1"'));
    const [open] = await matters();
    expect(open).toMatchObject({ kind: 'decision', options: { tool: 'send_it' } });
    await answer(open.id, { action: 'happened' });
    const done = await finished(id);
    expect(resultOf(done, 'Askmain_0_1')).toEqual([expect.stringContaining('read_it worked')]);
    expect(done.messages.flatMap((message) => message.role === 'tool' ? [message.tool_call_id] : [])).toEqual(['Askmain_0_0', 'Askmain_0_1']);
    expect(toolCalls('read_it')).toHaveLength(1);
    expect(toolCalls('send_it')).toHaveLength(1);
  });

  it('tells the AI that nobody knows whether it happened when the person writes instead of saying it', async () => {
    const id = 'writes-instead';
    script = { 'Ask main.': [[srv('send_it')]] };
    await cutOffWhileSending(id, isWrittenDown(id));
    await matters();
    const messages = [...(await savedChat(id))!.messages, { id: 'next', role: 'user', content: 'What about it?', timestamp: Date.now() }];
    const next = await start(id, mockFlows.get(id) as Flow, { prompt: undefined, messages });
    expect(next.status).toBe('completed');
    expect(await openMatters()).toEqual([]);
    expect(resultOf(await finished(id), 'Askmain_0_0')).toEqual([expect.stringMatching(/cut off while it ran.*Nobody knows whether it happened.*ask them before you do it again/)]);
    expect(toolCalls('send_it')).toHaveLength(1);
  });

  it.each(['happened', 'again'])('asks about one that had answered "still running", and tells the AI what the person said: %s', async (action) => {
    const id = `still-running-${action}`;
    flujo._setHandBackAfterForTests(async () => undefined);
    script = { 'Ask main.': [[srv('send_it')], [question('Which colour?')], ...(action === 'again' ? [[srv('send_it')]] : [])] };
    await cutOffWhileSending(id, async () => (await savedChat(id))?.pendingInputs?.length === 1);
    const open = await matters(2);
    const decision = open.find(({ kind }) => kind === 'decision')!;
    await answer(open.find(({ kind }) => kind === 'question')!.id, pick('Red'));
    await answer(decision.id, { action });
    const done = await finished(id);
    expect(resultOf(done, 'Askmain_0_0')).toEqual([expect.stringContaining('"running":true')]);
    expect(done.messages.filter(({ flujoNotice }) => flujoNotice === 'late_result').map(({ content }) => content))
      .toEqual([expect.stringMatching(action === 'happened' ? /Askmain_0_0.*it happened/ : /Askmain_0_0.*wants it done again/)]);
    expect(toolCalls('send_it')).toHaveLength(action === 'again' ? 2 : 1);
  });

  it('gives the AI the answer to what one asked that had answered "still running" before', async () => {
    const id = 'form-later';
    let handBack!: () => void;
    const handedBack = new Promise<void>((resolve) => { handBack = resolve; });
    flujo._setHandBackAfterForTests(async () => handBack());
    script = { 'Ask main.': [[srv('send_it')], [question('Which colour?')]] };
    await cutOffWhileSending(id, async () => (await savedChat(id))?.pendingInputs?.length === 2, () => flujo.withToolCallInFlight('srv', { toolName: 'send_it' }, async () => {
      await handedBack;
      const data = await flujo.createElicitationHandler({ name: 'srv' } as MCPServerConfig)({
        params: { message: 'What is your name?', requestedSchema: { type: 'object', properties: { name: { type: 'string' } } } },
      });
      return { success: true, data };
    }));
    const open = await matters(2);
    await answer(open.find(({ kind }) => kind === 'question')!.id, pick('Red'));
    await answer(open.find(({ kind }) => kind === 'form')!.id, { action: 'submit', content: { name: 'Ada' } });
    await finished(id);
    expect(JSON.stringify(requests.at(-1)!.messages)).toMatch(/This is about your call Askmain_0_0.*Ada/);
    expect(toolCalls('send_it')).toHaveLength(1);
  });
});

/** The messages of a step and the line that says how far it is reach the log in one write. */
it('goes on from every write after which FLUJO can be killed', async () => {
  const callsBeforeTheAi = ['', ''];
  script = { 'Ask main.': [...callsBeforeTheAi, [question('Which colour?')], 'All done.'] };
  const flow = chatFlow('fixed-first', 'Ask main. Found ${var:found}.', {
    nodes: [node('fixed', 'static', { entries: [
      { kind: 'message', role: 'assistant', content: 'First note.' },
      { kind: 'toolCall', executionMode: 'mock', toolName: 'look', argumentsJson: '{}', result: 'a letter', captureVariable: 'found' },
      { kind: 'toolCall', executionMode: 'real', serverName: 'srv', toolName: 'send_it', argumentsJson: '{}', result: '' },
      { kind: 'message', role: 'assistant', content: 'Second note.' },
    ] })],
    edges: [edge('fixed', 'work'), edge('fixed', 'tools', 'mcp')],
  });
  flow.edges[0].target = 'fixed';
  const chat = (line: number) => `line-${String(line).padStart(3, '0')}`;
  const [origin, send] = [chat(0), slowTool()];
  globals.__flujoRunOwner = goneProcess(1);
  void start(origin, flow);
  await waitUntil(() => toolCalls('send_it').length === 1, { waitingFor: 'the call to begin' });
  const saved = await fs.readFile(flujo.conversationStateFile(origin), 'utf8');
  send();
  const [asked] = await matters();
  await answer(asked.id, pick('Red'));
  await finished(origin);
  await allSaved();
  const lines = (await fs.readFile(flujo.conversationLogFile(origin), 'utf8')).split(/(?<=\n)/);
  const { offset } = JSON.parse(saved).coveredLogPosition;
  const begun = lines.findIndex((_, index) => lines.slice(0, index).join('').length >= offset);
  const cutOff = lines.flatMap((line, index) => index < begun - 1 || /^\{"type":"(message|usage)"/.test(line) ? [] : [index + 1]);
  for (const line of cutOff) {
    chats.add(chat(line));
    await fs.cp(flujo.conversationMessageFiles(origin), flujo.conversationMessageFiles(chat(line)), { recursive: true });
    await fs.writeFile(flujo.conversationLogFile(chat(line)), lines.slice(0, line).join('').replaceAll(origin, chat(line)));
    await fs.writeFile(flujo.conversationStateFile(chat(line)), saved.replaceAll(origin, chat(line)));
  }
  startFlujo();
  requests = [];
  globals.__flujoRunOwner = goneProcess(2);
  await flujo.goOnAfterRestart({ full: true });
  const answered = new Set<string>();
  const isDone = async (line: number) => (await savedChat(chat(line)))?.status === 'completed';
  await waitUntil(async () => {
    for (const { id } of await openMatters()) {
      if (answered.has(id)) continue;
      answered.add(id);
      await answer(id, pick('Red'));
    }
    return (await Promise.all(cutOff.map(isDone))).every(Boolean);
  }, { waitingFor: 'every chat to end' });

  for (const line of cutOff) {
    const { messages } = (await savedChat(chat(line)))!;
    const said = messages.flatMap(({ role, content }) => role === 'assistant' && content ? [content] : []);
    expect([line, ...said]).toEqual([line, 'First note.', 'Second note.', 'All done.']);
    const calls = messages.flatMap((message) => message.role === 'assistant' ? message.tool_calls?.map(({ id }) => id) ?? [] : []);
    expect([line, ...messages.flatMap((message) => message.role === 'tool' ? [message.tool_call_id] : [])]).toEqual([line, ...calls]);
  }
  expect(toolCalls('send_it')).toHaveLength(1);
  expect(requests.filter(({ messages }) => !JSON.stringify(messages).includes('Found a letter.'))).toEqual([]);
});

it('says what comes before a question of a step only once when FLUJO is closed before the question is saved', async () => {
  const id = 'closed-before-asking';
  script = { 'Ask main.': [] };
  const flow = chatFlow(id, 'Ask main.', {
    nodes: [node('fixed', 'static', { entries: [{ kind: 'message', role: 'assistant', content: 'First note.' }, { kind: 'humanGate', text: 'Shall it go on?' }] })],
    edges: [edge('fixed', 'work')],
  });
  flow.edges[0].target = 'fixed';
  const rename = fs.rename.bind(fs);
  let isClosed = false;
  const saves = jest.spyOn(fs, 'rename').mockImplementation(async (from, to) => {
    if (!String(to).includes(id) || !(await fs.readFile(from, 'utf8')).includes('"staticHold"')) return rename(from, to);
    isClosed = true;
    return new Promise(() => undefined);
  });
  globals.__flujoRunOwner = goneProcess(1);
  void start(id, flow);
  await waitUntil(() => isClosed, { waitingFor: 'the question to be saved' });
  while (!await isAtRest()) await nextTurn();
  saves.mockRestore();
  startFlujo();
  globals.__flujoRunOwner = goneProcess(2);
  await flujo.goOnAfterRestart({ full: true });
  const [open] = await matters();
  await answer(open.id, { action: 'approve' });
  const { messages } = await finished(id);
  expect(messages.flatMap(({ role, content }) => role === 'assistant' && content ? [content] : [])).toEqual(['First note.', 'Ask main. is done']);
});

describe('a chat that worked when FLUJO was closed', () => {
  const closed = async (id: string) => {
    script = { 'Ask main.': [] };
    thinksAbout = 'Ask main.';
    globals.__flujoRunOwner = goneProcess(1);
    void start(id, chatFlow(id, 'Ask main.'));
    await waitUntil(() => requests.length === 1, { waitingFor: 'the AI to think' });
    await restart();
    globals.__flujoRunOwner = goneProcess(2);
    thinksAbout = undefined;
  };
  const row = async (id: string) => (await flujo.readChatSnapshot(id, { limit: 50 }, true)).row;

  it('goes on by itself and says so in one line', async () => {
    await closed('goes-on');
    await flujo.goOnAfterRestart({ full: true });
    const done = await finished('goes-on');
    expect(done.messages.map(({ role, flujoNotice }) => flujoNotice ?? role)).toEqual(['user', 'assistant']);
    expect((await flujo.readChatSnapshot('goes-on', { limit: 50 }, true)).messages.map(({ role, flujoNotice }) => flujoNotice ?? role)).toEqual(['user', 'restarted', 'assistant']);
    expect(requests).toHaveLength(2);
  });

  it('says that it stopped when the person does not want work to go on', async () => {
    await closed('stays');
    await flujo.saveItem('speech_settings' as StorageKey, { goOnAfterRestart: false });
    try {
      await flujo.goOnAfterRestart({ full: true });
      await finished('stays', 'error');
      expect(await row('stays')).toMatchObject({ status: 'error', recovery: { classification: 'interrupted' } });
      expect(requests).toHaveLength(1);
    } finally {
      await flujo.saveItem('speech_settings' as StorageKey, {});
    }
  });

  it('goes on with the answer that had come before', async () => {
    script = { 'Ask main.': [[question('Which colour?')]] };
    globals.__flujoRunOwner = goneProcess(1);
    void start('answered', chatFlow('answered', 'Ask main.'));
    const [open] = await matters();
    await restart();
    const chat = (await savedChat('answered'))!;
    await flujo.saveChats([{
      ...chat, status: 'awaiting_tool_approval', pendingInputs: [],
      pendingInputAnswers: [{ inputId: open.id, kind: 'question', toolCallId: 'Askmain_0_0', action: 'answer', toolResult: 'Take red.', answeredAt: Date.now() }],
      messages: [...chat.messages, { role: 'tool', tool_call_id: 'Askmain_0_0', content: 'Take red.', id: 'red', timestamp: Date.now() }],
    }]);
    await restart();
    globals.__flujoRunOwner = goneProcess(2);
    await flujo.goOnAfterRestart({ full: true });
    expect((await finished('answered')).lastResponse).toBe('Ask main. is done');
    expect(JSON.stringify(requests.at(-1)!.messages)).toContain('Take red.');
  });
});

it('goes on when FLUJO is killed again right while it takes a chat over', async () => {
  const id = 'killed-twice';
  script = { 'Ask main.': [] };
  thinksAbout = 'Ask main.';
  globals.__flujoRunOwner = goneProcess(1);
  void start(id, chatFlow(id, 'Ask main.'));
  await waitUntil(() => requests.length === 1, { waitingFor: 'the AI to think' });
  await restart();
  const { recovery } = (await savedChat(id))!;
  const last = JSON.parse((await fs.readFile(flujo.conversationLogFile(id), 'utf8')).trimEnd().split('\n').at(-1)!);
  await fs.appendFile(flujo.conversationLogFile(id), `${JSON.stringify({
    type: 'recovery:transition', conversationId: id, seq: last.seq + 1, timestamp: Date.now(), recovery: { ...recovery, owner: undefined, ownerId: 'killed-too', updatedAt: Date.now() },
  })}\n`);
  thinksAbout = undefined;
  globals.__flujoRunOwner = goneProcess(3);
  await flujo.goOnAfterRestart({ full: true });
  expect((await finished(id)).lastResponse).toBe('Ask main. is done');
});

const HOUR = 60 * 60_000;
const emptyPlan = { status: 429, message: 'You have reached your usage limit.', retryAfter: 3 * 60 * 60 };
const now = Date.now;
const later = (ms: number) => { Date.now = () => now() + ms; };
afterEach(() => { Date.now = now; });

describe('an AI that takes no more work', () => {
  const goOn = () => flujo.goOnAfterRestart({ full: false });
  const rowOf = async (id: string) => (await flujo.readChatSnapshot(id, { limit: 50 }, true)).row;
  const said = (state: SharedState) => state.messages.flatMap(({ role, content }) => role === 'assistant' && content ? [content] : []);
  const helperStep = (settings: Record<string, unknown> = {}) => ({
    nodes: [node('helper_step', 'subflow', { subflowId: 'helper', name: 'helper_step', ...settings })], edges: [edge('work', 'helper_step')],
  });

  const restartAsOther = async () => {
    await restart();
    globals.__flujoRunOwner = goneProcess(2);
    await flujo.goOnAfterRestart({ full: true });
  };
  beforeEach(() => { globals.__flujoRunOwner = goneProcess(1); });
  beforeEach(() => pausesAreOverAtOnce());
  beforeEach(() => { script = { 'Ask main.': [[{ name: flujo.encodeToolName('srv', 'send_it') }]], 'Ask other.': [] }; });

  /** The tool of the first turn has run when the AI refuses. */
  const paused = (id: string, input?: Record<string, unknown>) => {
    script['Ask main.'].unshift([{ name: flujo.encodeToolName('srv', 'read_it') }]);
    refusals = { 2: emptyPlan };
    return start(id, chatFlow(id, 'Ask main.'), input);
  };

  it.each(['running', 'restarted'])('lets the %s chat stand still until then, and nothing is done twice', async (kind) => {
    const id = `paused-${kind}`;
    expect((await paused(id)).status).toBe('awaiting_tool_approval');
    if (kind === 'restarted') await restartAsOther();

    const row = await rowOf(id);
    expect(row).toMatchObject({ status: 'running', resumesAt: expect.any(Number) });
    expect(row).not.toHaveProperty('waitingFor');
    expect(Math.abs(row.resumesAt! - now() - 3 * HOUR)).toBeLessThan(60_000);
    expect(await openMatters()).toEqual([]);

    later(2 * HOUR);
    await goOn();
    expect(await savedChat(id)).toMatchObject({ status: 'awaiting_tool_approval' });
    expect(requests).toHaveLength(2);

    later(3 * HOUR + 60_000);
    await goOn();
    const done = await finished(id);
    expect(said(done)).toEqual(['Ask main. is done']);
    expect(done.messages.filter(({ flujoNotice }) => flujoNotice)).toEqual([]);
    expect([toolCalls('read_it').length, toolCalls('send_it').length]).toEqual([1, 1]);
    expect(await rowOf(id)).not.toHaveProperty('resumesAt');
  });

  it('is left alone by a second FLUJO as long as the one that paused it runs', async () => {
    const first = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
    try {
      globals.__flujoRunOwner = { ...goneProcess(1), pid: first.pid! };
      await paused('two-lives');
      await restartAsOther();
      later(4 * HOUR);
      await goOn();
      expect(requests).toHaveLength(2);
      expect((await savedChat('two-lives'))!.pendingInputs).toHaveLength(1);
      const ended = once(first, 'exit');
      first.kill();
      await ended;
      await goOn();
      expect(said(await finished('two-lives')).at(-1)).toBe('Ask main. is done');
    } finally {
      first.kill();
    }
  });

  it('goes on although the time of another chat came first and that one is held up', async () => {
    refusals = { 1: emptyPlan, 2: emptyPlan };
    for (const id of ['held-up', 'free']) await start(id, chatFlow(id, 'Ask main.'));
    let letGo = () => {};
    const held = flujo.withConversationExecutionLock('held-up', () => new Promise<void>((resolve) => { letGo = resolve; }));
    later(3 * HOUR + 60_000);
    await Promise.race([goOn(), goOn()]);
    expect(said(await finished('free'))).toEqual(['Ask main. is done']);
    letGo();
    await held;
    expect(said(await finished('held-up'))).toEqual(['Ask main. is done']);
  });

  it('waits longer each time the AI still says no', async () => {
    refusals = { 1: { status: 429, message: 'You have reached your usage limit. Try again in 3 hours.' }, 2: { status: 429, message: 'You have reached your usage limit.' } };
    await start('still-empty', chatFlow('still-empty', 'Ask main.'));
    const first = (await rowOf('still-empty')).resumesAt!;
    expect(Math.abs(first - now() - 3 * HOUR)).toBeLessThan(60_000);
    later(3 * HOUR + 60_000);
    await goOn();
    await waitUntil(async () => requests.length === 2 && ((await savedChat('still-empty'))?.pendingInputs?.length ?? 0) === 1, { waitingFor: 'the second refusal' });
    const { resumesAt } = await rowOf('still-empty');
    expect(resumesAt! - Date.now()).toBeGreaterThan(5_000);
    expect(resumesAt! - Date.now()).toBeLessThan(60_000);
    later(3 * HOUR + 10 * 60_000);
    await waitUntil(async () => {
      await goOn();
      return (await savedChat('still-empty'))?.status === 'completed';
    }, { waitingFor: 'the chat to end' });
    expect((await finished('still-empty')).unanswered).toBeUndefined();
  });

  it.each(['stands still', 'still waits a moment'])('goes on with another agent at once when the person says so while the chat %s', async (how) => {
    const id = `other-${how.replaceAll(' ', '-')}`;
    chatFlow('other', 'Ask other.');
    if (how === 'stands still') await paused(id);
    else {
      refusals = { 1: { status: 503, message: 'The model is overloaded.', retryAfter: 200 } };
      void start(id, chatFlow(id, 'Ask main.'));
      await waitUntil(() => requests.length === 1);
    }
    await flujo.changeSetupOfChat(id, (setup) => ({ ...setup, answerer: { kind: 'agent', id: 'other', name: 'other' } }));
    const done = await finished(id);
    expect(said(done).at(-1)).toBe('Ask other. is done');
    expect(done).toMatchObject({ flowId: 'other' });
    expect(done).not.toHaveProperty('nextSetup');
    expect(requests.at(-1)!.step).toBe('Ask other.');
    expect(JSON.stringify(requests.at(-1)!.messages)).toContain('Please work.');
  });

  it.each(['running', 'restarted'])('pauses the %s chat whose helper has no plan left, and goes on with that helper', async (kind) => {
    script = { 'Ask helper.': [[{ name: flujo.encodeToolName('srv', 'send_it') }], 'The helper is done.'], 'Ask main.': [[{ name: 'call_subflow_helper_step', args: { task: 'Help.' } }], 'Main is done.'] };
    chatFlow('helper', 'Ask helper.');
    const id = `helper-paused-${kind}`;
    refusals = { 3: emptyPlan };
    expect((await start(id, chatFlow(id, 'Ask main.', helperStep()))).status).toBe('awaiting_tool_approval');
    if (kind === 'restarted') await restartAsOther();
    expect(await rowOf(id)).toMatchObject({ status: 'running', resumesAt: expect.any(Number), helpers: { working: 1, waiting: 0 } });
    later(4 * HOUR);
    await goOn();
    expect(said(await finished(id))).toEqual(['Main is done.']);
    expect(toolCalls('send_it')).toHaveLength(1);
    expect(requests.map(({ step }) => step)).toEqual(['Ask main.', 'Ask helper.', 'Ask helper.', 'Ask helper.', 'Ask main.']);
  });

  it('gives the work of a paused helper to the other agent as well', async () => {
    script = { 'Ask helper.': [], 'Ask main.': [[{ name: 'call_subflow_helper_step', args: { task: 'Help.' } }]], 'Ask other.': [] };
    chatFlow('helper', 'Ask helper.');
    chatFlow('other', 'Ask other.');
    refusals = { 2: emptyPlan };
    await start('helper-given', chatFlow('helper-given', 'Ask main.', helperStep()));
    await flujo.changeSetupOfChat('helper-given', (setup) => ({ ...setup, answerer: { kind: 'agent', id: 'other', name: 'other' } }));
    const done = await finished('helper-given');
    expect(said(done).at(-1)).toBe('Ask other. is done');
    expect(resultOf(done, 'Askmain_0_0')).toEqual([expect.stringMatching(/ended without a result/)]);
    later(4 * HOUR);
    await goOn();
    expect(requests.map(({ step }) => step)).toEqual(['Ask main.', 'Ask helper.', 'Ask other.']);
  });

  it('ends with Stop, and does not go on later', async () => {
    await paused('paused-stopped');
    await flujo.cancel.POST(requestFor('paused-stopped', 'POST', '/cancel'), { params: Promise.resolve({ conversationId: 'paused-stopped' }) });
    await finished('paused-stopped', 'error');
    expect(await rowOf('paused-stopped')).not.toHaveProperty('resumesAt');
    later(4 * HOUR);
    await goOn();
    expect(requests).toHaveLength(2);
  });

  it.each(['running', 'restarted'])('is one run for the automation that started it (%s), until its work is done', async (kind) => {
    const id = `automation-${kind}`;
    const run = await flujo.runForAutomationStarter('ada', () => paused(id, { source: 'schedule' }));
    if (kind === 'restarted') await restartAsOther();
    let isOver = false;
    const result = (kind === 'restarted' ? flujo.resultAtRest(id) : flujo.whenAtRest(run)).finally(() => { isOver = true; });
    later(2 * HOUR);
    await goOn();
    expect(isOver).toBe(false);
    later(4 * HOUR);
    await goOn();
    expect(await result).toMatchObject({ status: 'completed', conversationId: id, outputText: 'Ask main. is done' });
    expect(await savedChat(id)).toMatchObject({ source: 'schedule', unattended: true, startedBy: 'ada' });
  });

  it('is asked again at once when the person writes something new', async () => {
    await paused('paused-written');
    await start('paused-written', mockFlows.get('paused-written') as Flow, { prompt: 'Try it now.' });
    const done = await finished('paused-written');
    expect(said(done)).toEqual(['Ask main. is done']);
    expect(done.pendingInputs).toBeUndefined();
  });

  it.each([
    ['somebody has to pay first', {}, { status: 429, message: 'You exceeded your current quota, please check your plan and billing details.', code: 'insufficient_quota' }],
    ['another program leads the work', { source: 'api', flujo: false }, { status: 429, message: 'You have reached your usage limit.' }],
  ])('is told at once when %s', async (what, input, refusal) => {
    const id = `told-${what.replaceAll(' ', '-')}`;
    refusals = { 1: refusal };
    expect((await start(id, chatFlow(id, 'Ask main.'), input)).status).toBe('error');
    expect(requests).toHaveLength(1);
  });

  it.each(Object.keys(mockPrograms))('goes on after an answer of %s that broke off, and does not do again what is done', async (program) => {
    const told: string[] = [];
    mockProgram = async (turn) => {
      told.push(turn.told);
      if (told.length > 1) return 'All done.';
      await turn.callTool('send_it', {});
      throw Object.assign(new Error('The service is overloaded.'), { status: 529, headers: { 'retry-after': '0.05' } });
    };
    const id = `broke-off-${program}`;
    expect((await start(id, chatFlow(id, 'Ask main.', { step: { boundModel: program } }))).status).toBe('completed');
    expect(said(await finished(id))).toEqual(['All done.']);
    expect(toolCalls('send_it')).toHaveLength(1);
    expect(told).toHaveLength(2);
  });
});

describe('a result that comes later', () => {
  beforeEach(async () => {
    await fs.rm(path.dirname(flujo.conversationLogFile('any')), { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    startFlujo();
    globals.__flujoRunOwner = goneProcess(1);
  });
  const restartAsOther = async () => { await restart(); globals.__flujoRunOwner = goneProcess(2); };
  const goOn = () => flujo.goOnAfterRestart({ full: true });
  const heard = (state: SharedState, text: string) => state.messages.filter(({ role, content }) => role === 'user' && String(content).includes(text));
  const lastWords = (state: SharedState) => state.messages.findLast(({ role }) => role === 'assistant')?.content;

  describe('from a helper in the background', () => {
    let id: string;
    const task = async () => (await flujo.listTasks({ conversationId: id }))[0];
    const begin = async (name: string) => {
      id = name;
      script = {
        'Ask helper.': [[{ name: flujo.encodeToolName('srv', 'send_it') }], 'The helper has sent it.'],
        'Ask main.': [[{ name: 'start_subflow_helper_step', args: { task: 'Help.' } }], (told) => told.includes('The helper has sent it.') ? 'Main is done.' : 'Main waits.'],
      };
      chatFlow('helper', 'Ask helper.');
      void start(id, chatFlow(id, 'Ask main.', {
        nodes: [node('helper_step', 'subflow', { subflowId: 'helper', name: 'helper_step' })], edges: [edge('work', 'helper_step')],
      }));
    };
    const mainWaits = () => waitUntil(async () => {
      const chat = await savedChat(id);
      return chat !== undefined && lastWords(chat) === 'Main waits.' && (await task())?.status === 'working';
    }, { waitingFor: 'the chat to wait for its helper' });

    it('arrives after a restart: the helper goes on by itself, and nothing is done twice', async () => {
      thinksAbout = 'Ask helper.';
      await begin('helper-goes-on');
      await mainWaits();
      await waitUntil(() => requests.some(({ step }) => step === 'Ask helper.'));
      await restartAsOther();
      thinksAbout = undefined;
      await goOn();
      const done = await finished(id);
      expect(lastWords(done)).toBe('Main is done.');
      expect(heard(done, 'The helper has sent it.')).toHaveLength(1);
      expect(toolCalls('send_it')).toHaveLength(1);
      expect(await task()).toMatchObject({ status: 'completed', outputText: 'The helper has sent it.' });
    });

    it('waits for the word of the person when the helper was cut off in the middle of something', async () => {
      slowTool();
      await begin('helper-asks');
      await mainWaits();
      await waitUntil(() => toolCalls('send_it').length === 1);
      const { childConversationId } = await task();
      chats.add(childConversationId);
      await restartAsOther();
      await askWhenItMatters(id, childConversationId);
      await goOn();
      const [open] = await matters();
      expect(open).toMatchObject({ kind: 'decision', chat: 'helper-asks' });
      expect(await task()).toMatchObject({ status: 'working' });
      await answer(open.id, { action: 'happened' });
      expect(lastWords(await finished(id))).toBe('Main is done.');
      expect(toolCalls('send_it')).toHaveLength(1);
    });

    it('is not needed any more once the helper is stopped', async () => {
      thinksAbout = 'Ask helper.';
      await begin('helper-stopped');
      await mainWaits();
      await restartAsOther();
      await goOn();
      const { taskId, childConversationId } = await task();
      await flujo.cancelDetachedTask(taskId);
      await finished(childConversationId, 'error');
      expect(heard(await finished(id), `Task ${taskId} cancelled.`)).toHaveLength(1);
    });
  });

  describe('from an agent the AI ran as a tool', () => {
    const review = {
      id: 'review', name: 'review',
      nodes: [node('start', 'start'), node('ask', 'human', { mode: 'approval', prompt: 'Send it?' }), node('done', 'static', { outputTemplate: 'The review is over.' }), node('end', 'finish')],
      edges: [edge('start', 'ask'), edge('ask', 'done'), edge('done', 'end')],
    };
    /** The tool of the app runs an agent in this FLUJO, as FLUJO's own app does. */
    const callsAgent = (flow: string, by: (ownerScope: string) => Promise<unknown>) => {
      script = { 'Ask main.': [[{ name: flujo.encodeToolName('srv', 'send_it'), args: { flow } }], (told) => told.includes('The review is over.') ? 'Main is done.' : 'Main waits.'], 'Ask review.': ['The review is over.'] };
      mockCallTool.mockImplementation(async (...args: unknown[]) => {
        const ownerScope = args.find((value) => /^run:/.test(String(value)));
        return { success: true, data: args[0] === 'srv' ? await by(String(ownerScope)) : { content: [] } };
      });
    };
    const throughFlujosApp = (flow: string) => async (ownerScope: string) => flujo.internalCallTool({} as never, 'execute_flow', { flow, input: 'Look.' }, 'host', ownerScope);
    const throughAgentsAsTools = (flow: string) => async (ownerScope: string) => flujo.flowToolsCallTool(flow, { input: 'Look.' }, { ownerScope });
    const theMatter = async () => {
      await waitUntil(async () => (await flujo.listOpenMatters({ personas: true, machines: false })).matters.some(({ text }) => text.includes('Send it?')), { waitingFor: 'the step to ask' });
      return (await flujo.listOpenMatters({ personas: true, machines: false })).matters.find(({ text }) => text.includes('Send it?'))!;
    };

    it.each([
      ['FLUJO\'s app', 'running', throughFlujosApp], ['FLUJO\'s app', 'restarted', throughFlujosApp],
      ['agents as tools', 'running', throughAgentsAsTools], ['agents as tools', 'restarted', throughAgentsAsTools],
    ])('arrives once a person has answered its step (%s, %s)', async (_through, kind, by) => {
      const id = `later-${by.name}-${kind}`;
      mockFlows.set('review', review);
      callsAgent('review', by('review'));
      expect(await start(id, chatFlow(id, 'Ask main.'))).toMatchObject({ status: 'completed', outputText: 'Main waits.' });
      expect(resultOf((await savedChat(id))!, 'Askmain_0_0')).toEqual([expect.stringMatching(/waiting for a person.*comes to this chat by itself/)]);
      const open = await theMatter();
      chats.add(open.chat);
      if (kind === 'restarted') await restartAsOther();
      await answer(open.id, { action: 'approve', digest: (open.options as { digest: string }).digest });
      await waitUntil(async () => lastWords((await savedChat(id))!) === 'Main is done.', { waitingFor: 'the AI to go on with the result' });
      expect(heard((await savedChat(id))!, 'The review is over.')).toHaveLength(1);
      await goOn();
      expect(heard((await savedChat(id))!, 'The review is over.')).toHaveLength(1);
      expect(await savedChat(open.chat)).not.toHaveProperty('resultFor');
    });

    it.each([['FLUJO\'s app', throughFlujosApp], ['agents as tools', throughAgentsAsTools]])('arrives once the plan of its AI is full again (%s)', async (_through, by) => {
      const id = `later-paused-${by.name}`;
      chatFlow('reviewer', 'Ask review.');
      callsAgent('reviewer', by('reviewer'));
      refusals = { 2: emptyPlan };
      expect(await start(id, chatFlow(id, 'Ask main.'))).toMatchObject({ status: 'completed', outputText: 'Main waits.' });
      expect(resultOf((await savedChat(id))!, 'Askmain_0_0')).toEqual([expect.stringMatching(/takes no more work until 20.*comes to this chat by itself/)]);
      later(4 * HOUR);
      await flujo.goOnAfterRestart({ full: false });
      await waitUntil(async () => lastWords((await savedChat(id))!) === 'Main is done.', { waitingFor: 'the AI to go on with the result' });
      expect(heard((await savedChat(id))!, 'The review is over.')).toHaveLength(1);
      expect(requests.map(({ step }) => step)).toEqual(['Ask main.', 'Ask review.', 'Ask main.', 'Ask review.', 'Ask main.']);
    });

    it('arrives also when FLUJO was closed at the moment that agent ended', async () => {
      mockFlows.set('review', review);
      callsAgent('review', throughFlujosApp('review'));
      await start('later-closed', chatFlow('later-closed', 'Ask main.'));
      const open = await theMatter();
      chats.add(open.chat);
      const { resultFor } = (await savedChat(open.chat))!;
      await flujo.answerMatter(open.id, { action: 'reject', digest: (open.options as { digest: string }).digest }, true);
      await waitUntil(async () => !(await savedChat(open.chat))?.resultFor, { waitingFor: 'the result to go out' });
      await flujo.saveChats([{ ...(await savedChat(open.chat))!, resultFor: [{ ...resultFor![0], messageId: 'again' }] }]);
      await restartAsOther();
      await goOn();
      await waitUntil(async () => {
        const { messages, status } = (await savedChat('later-closed'))!;
        return status === 'completed' && messages.some(({ id }) => id === 'again') && messages.at(-1)?.role === 'assistant';
      }, { waitingFor: 'the AI to go on with the result' });
    });
  });
});

describe('memory', () => {
  it('parks the chat that waits longest when no place is free; its answer brings it back', async () => {
    script = { 'Ask main.': [[question('Which colour?')]] };
    const flow = chatFlow('parked', 'Ask main.');
    process.env.FLUJO_RUN_ADMISSION_MAX_PROCESS_RUNS = '2';
    try {
      const first = start('parked-first', flow);
      await matters(1);
      void start('parked-second', flow);
      await matters(2);
      void start('parked-third', flow);
      expect((await first).status).toBe('awaiting_tool_approval');
      const open = await matters(3);
      expect(flujo.getConversationStates().get('parked-second')?.status).toBe('running');
      for (const matter of open) await answer(matter.id, pick('Red'));
      for (const id of ['parked-first', 'parked-second', 'parked-third']) {
        expect(resultOf(await finished(id), 'Askmain_0_0')).toEqual([expect.stringContaining('"Red"')]);
      }
      expect(requests).toHaveLength(6);
    } finally {
      delete process.env.FLUJO_RUN_ADMISSION_MAX_PROCESS_RUNS;
    }
  });
});
