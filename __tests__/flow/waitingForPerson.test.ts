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
import { promises as fs } from 'node:fs';
import { createServer, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Flow, FlowNode } from '@/shared/types/flow';
import type { SharedState } from '@/backend/execution/flow/types';
import type { MatterAnswer } from '@/shared/types/chatPage';
import type { MCPServerConfig } from '@/shared/types/mcp';
import type { StorageKey } from '@/shared/types/storage';
import type { OpenAntigravitySessionOptions } from '@/backend/services/model/adapters/antigravityAcpPool';
import type { BridgeTool } from '@/backend/services/model/adapters/codexToolBridge';
import { endTurn, fakeAntigravityLease } from '../model/fixtures/antigravityFakeLease';
import { nextTurn, waitUntil } from '../helpers/waitFor';

jest.mock('@/utils/encryption/lockGate', () => ({ assertUnlocked: async () => undefined }));
jest.mock('@/utils/http/localRequest', () => ({ ...jest.requireActual('@/utils/http/localRequest'), assertLocalRequest: () => null }));
const mockCallTool = jest.fn();
const mockSkill = {
  uri: 'skill://refunds/SKILL.md', frontmatter: { name: 'refunds', description: 'Refunds by the rules' },
  resources: [{ uri: 'skill://refunds/SKILL.md', digest: `sha256:${'a'.repeat(64)}`, size: 10 }],
};
const mockUpdateServerConfig = jest.fn();
let mockServerConfigs: unknown[] = [];
/** The app `srv`: one tool that only reads, one that says nothing about itself. */
const mockListedTools = () => ['read_it', 'send_it'].map((name) => ({
  name, description: name, inputSchema: { type: 'object' as const, properties: {} }, annotations: { readOnlyHint: name === 'read_it' },
}));
jest.mock('@/backend/services/mcp', () => {
  const known: Record<string, unknown> = {
    callTool: (...args: unknown[]) => mockCallTool(...args),
    loadServerConfigs: async () => mockServerConfigs,
    updateServerConfig: (...args: unknown[]) => mockUpdateServerConfig(...args),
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
    ...require('@/backend/execution/flow/cancellationCoordinator') as typeof import('@/backend/execution/flow/cancellationCoordinator'),
    ...require('@/backend/execution/flow/conversationExecutionLock') as typeof import('@/backend/execution/flow/conversationExecutionLock'),
    ...require('@/backend/execution/flow/loadConversationState') as typeof import('@/backend/execution/flow/loadConversationState'),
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
function startFlujo(): void {
  for (const key of Reflect.ownKeys(globals)) if (!beforeFlujo.has(key) && /flujo/i.test(String(key))) delete globals[key];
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
/** Kills FLUJO: what is on disk is all that remains. */
async function restart(): Promise<void> {
  await allSaved();
  startFlujo();
}

const question = (prompt: string) => ({ name: 'question', args: { questions: [{ prompt, options: ['Blue', 'Red'] }] } });
interface Call { name: string; args?: unknown }
/** What the model does turn by turn, by the prompt of the step that calls it: tool calls, or its answer in words. */
let script: Record<string, Array<Call[] | string>>;
type WireMessage = { role: string; content?: unknown; tool_call_id?: string; tool_calls?: Array<{ id: string }> };
let requests: Array<{ step: string; messages: WireMessage[] }>;

function reply(response: ServerResponse, body: { stream?: boolean; messages: WireMessage[] }): void {
  const text = JSON.stringify(body.messages);
  const step = Object.keys(script).find((prompt) => text.includes(prompt))!;
  requests.push({ step, messages: body.messages });
  const turn = body.messages.filter((message) => message.role === 'assistant' && message.tool_calls?.length).length;
  const now = script[step][turn] ?? `${step} is done`;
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
    request.on('end', () => reply(response, JSON.parse(Buffer.concat(chunks).toString('utf8'))));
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
      mockServerConfigs = [];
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
    expect(await send('inject', 'message-question', next)).toMatchObject({ status: 200, body: { status: 'queued' } });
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
    expect((await send('inject', 'message-approval', next)).status).toBe(200);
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
    expect(open).toMatchObject({ kind: 'approval', chat: 'approval', actions: ['approve', 'reject'] });
    await restart();
    const [first, second] = await Promise.all([answer(open.id, { action: 'approve' }), answer(open.id, { action: 'approve' })]);
    expect(second).toEqual({ input: { ...(first as { input: object }).input, repeat: true } });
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
  beforeEach(() => { mockServerConfigs = [{ name: 'srv', transport: 'stdio', command: 'node', args: ['srv.mjs'], env: {}, disabled: false }]; });
  afterEach(async () => {
    mockServerConfigs = [];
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
    expect(heard()).toContain('Ask Anna first.');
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
    expect(open).toMatchObject({ kind: 'approval', chat: 'opinion', helper: own, options: { asks: { reason: 'step' } } });
    expect(toolCalls('send_it')).toHaveLength(0);
    await answer(open.id, { action: 'approve' });
    await waitUntil(async () => JSON.stringify((await savedChat('opinion'))?.messages).includes('Take the short way.'), { waitingFor: 'the second opinion' });
    expect(toolCalls('send_it')).toHaveLength(1);
  });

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
    const meeting = (await flujo.getMeeting(id))!;
    Object.assign(meeting.personaReservationIntent!, { createdAt: 1, updatedAt: 1, expiresAt: 2 });
    await flujo.saveMeeting(meeting);
  }
  const answers = async (chat: string) => (await savedChat(chat))!.messages.filter((message) => message.agentMessage).map((message) => String(message.content));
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

  it.each(['before', 'after'])('asks the person when its tool had started before FLUJO ended, with a yes %s an earlier restart', async (when) => {
    const chat = `opinion-started-${when}`;
    const { id, open } = await askGuest(chat);
    const isRunning = () => reaches('the tool to run', async () => toolCalls('send_it').length === 1);
    if (when === 'after') {
      await restartWithMeeting(id);
      await flujo.meetingEngine.healMeetings();
    }
    slowTool();
    void answer(open.id, { action: 'approve' });
    await isRunning();
    await restartWithMeeting(id);
    await flujo.meetingEngine.healMeetings();
    await reaches('the end of the second opinion', async () => (await flujo.getMeeting(id))?.status === 'error');
    expect((await flujo.getMeeting(id))!.participants[0]).toMatchObject({ errorCode: 'answer-cut-off' });
    expect(toolCalls('send_it')).toHaveLength(1);
    expect(askedGuest()).toHaveLength(1);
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
  mockServerConfigs = [browser];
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
  } finally { mockServerConfigs = []; }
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

  it('runs an approved tool exactly once after a restart, and then gets its result', async () => {
    callsFirst('send_it', {});
    const id = `${program}-approval`;
    void start(id, flowOf(id), { requireApproval: true });
    const [open] = await matters();
    expect(flujo.getConversationStates().get(id)?.pendingInputs?.[0].text).toBe('send_it');
    expect(open).toMatchObject({ kind: 'approval', actions: ['approve', 'reject'] });
    await restart();
    expect(toolCalls('send_it')).toHaveLength(0);

    await answer(open.id, { action: 'approve' });
    expect(callOf(await finished(id))).toEqual([expect.stringContaining('sent')]);
    expect(toolCalls('send_it')).toHaveLength(1);
    expect(told[1]).toContain('sent');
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
