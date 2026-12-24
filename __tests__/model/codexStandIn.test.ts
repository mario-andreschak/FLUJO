/**
 * FLUJO's real Codex adapter, the real bundled Codex CLI and FLUJO's real tool
 * bridge, with the local model stand-in from scripts/codex-stand-in.mjs. No
 * login, account or real model; nothing leaves 127.0.0.1.
 *
 * Proves that cancelling while a FLUJO tool works, or while its approval is
 * open, ends the Codex turn, every process Codex started and the pending
 * approval; that Codex's own compaction gets FLUJO's standing user
 * instructions and receipts right after its summary; and that the allowance
 * bar shows the plan numbers Codex itself received (#756).
 */
import { promises as fs } from 'node:fs';
import { createServer, type AddressInfo, type Socket } from 'node:net';
import path from 'node:path';
import type { CompletionInput } from '@/backend/services/model/adapters/types';
import type { FlujoChatMessage } from '@/shared/types/chat';
import { CodexAdapter } from '@/backend/services/model/adapters/codexAdapter';
import { assertCodexOwnedProcessRegistration, startOwnedCodexAppServer } from '@/backend/services/model/adapters/codexAppServerProcess';
import { registerPendingApproval, listPendingToolCalls, clearPendingApprovals } from '@/backend/execution/flow/toolApprovalRegistry';
import { NATIVE_COMPACTION_CARRY_HEADING } from '@/backend/execution/flow/compaction/nativeCompactionCarry';
import { readAllowanceSnapshot } from '@/backend/services/model/allowance/store';
import { waitForCalls, waitUntil } from '../helpers/waitFor';
import { bundledCodex, descendantProcessIds, describeProcess, listProcesses, offeredTool, prepareStandInHome, RESET_AT, startStandInModel, STAND_IN_MODEL } from '../../scripts/codex-stand-in.mjs';

const mockRuntime: { executable?: string; home?: string; workspace?: string; env?: Record<string, string> } = {};
const mockReleaseExecutable = jest.fn(async () => {});
jest.mock('@/backend/services/model/adapters/codexRuntimeUpdate', () => ({
  acquireOrdinaryCodexExecutable: async () => ({ executable: mockRuntime.executable, release: mockReleaseExecutable }),
  readOrdinaryCodexVersion: async () => undefined,
  readCodexRuntimeCompatibility: async () => ({}),
}));
jest.mock('@openai/codex-sdk', () => jest.requireActual('../../node_modules/@openai/codex-sdk/dist/index.js'), { virtual: true });
jest.mock('@/backend/services/model/adapters/codexModelCatalog', () => ({ prepareCodexModelCatalogSnapshot: async () => undefined }));
jest.mock('@/backend/services/model/adapters/codexRuntimeHome', () => ({
  // Runs with an API key get the Codex home FLUJO really prepares: it needs no login.
  prepareCodexRuntimeEnvironment: async (useUserLogin: boolean) => useUserLogin
    ? { home: mockRuntime.home, workingDirectory: mockRuntime.workspace, env: mockRuntime.env }
    : jest.requireActual('@/backend/services/model/adapters/codexRuntimeHome').prepareCodexRuntimeEnvironment(false),
}));
jest.mock('@/backend/services/model/allowance/codex', () => ({
  ...jest.requireActual('@/backend/services/model/allowance/codex'),
  readCodexAllowanceAccountKey: async () => 'codex-stand-in-account',
}));
const mockCallTool = jest.fn();
jest.mock('@/backend/services/mcp', () => ({
  mcpService: {
    callTool: (...args: unknown[]) => mockCallTool(...args),
    getClient: () => ({}), getClientGeneration: () => 1, getToolSchemaHash: () => 'schema',
    loadServerConfigs: async () => [], listServerTools: async () => ({ tools: [] }), isMcpAppAccessEnabled: async () => false,
  },
}));
jest.mock('@/backend/services/runResources', () => ({ getRunResourceSettings: async () => ({}) }));
jest.mock('@/backend/services/runResources/boundToolResult', () => ({
  boundToolResult: async ({ content }: { content: string }) => ({ spilled: false, content }),
}));
jest.mock('@/backend/execution/flow/loadConversationState', () => ({ loadConversationState: async () => null }));

jest.setTimeout(120_000);
const TOOL = 'files__write';
let model: Awaited<ReturnType<typeof startStandInModel>>;
let place: Awaited<ReturnType<typeof prepareStandInHome>>;
let callTool = false;

async function useStandIn(options: { inputTokens?: () => number; config?: string[] } = {}) {
  model = await startStandInModel({
    inputTokens: options.inputTokens,
    // One request calls FLUJO's tool; every other one answers normally.
    reply: (body: unknown) => {
      const tool = offeredTool(body, TOOL);
      if (!callTool || !tool) return undefined;
      callTool = false;
      return { toolCall: { ...tool, arguments: { path: 'notes.txt' } } };
    },
  });
  place = await prepareStandInHome(model.port, { config: options.config });
  Object.assign(mockRuntime, { executable: bundledCodex().executable, home: place.codexHome, workspace: place.workspace, env: place.env });
}
afterEach(async () => {
  callTool = false;
  mockCallTool.mockReset();
  mockReleaseExecutable.mockClear();
  await model?.close();
  await place?.remove();
});

const input = (overrides: Partial<CompletionInput>): CompletionInput => ({
  model: { id: 'stand-in', name: STAND_IN_MODEL, provider: 'codex', adapter: 'codex-cli' },
  apiKey: '',
  messages: [{ id: 'u1', role: 'user', content: 'Write the notes file.', timestamp: 1 }],
  tools: [{ type: 'function', function: { name: 'mcp_files_write', description: 'Write a file',
    parameters: { type: 'object', properties: { path: { type: 'string' } } } } }],
  toolNameMap: { mcp_files_write: { server: 'files', tool: 'write' } },
  ...overrides,
} as unknown as CompletionInput);

/** Starts a run, waits for `ready`, notes every process the run started,
 * cancels, and returns what was still alive afterwards. */
async function cancelDuringTool(overrides: Partial<CompletionInput>, ready: () => boolean) {
  const before = await descendantProcessIds();
  const controller = new AbortController();
  const transcript: FlujoChatMessage[] = [];
  const running = new CodexAdapter().createCompletion(input({ signal: controller.signal,
    onTranscriptMessage: message => { transcript.push(message); }, ...overrides }));
  const outcome = running.then(() => 'returned', error => (error as Error).message);
  await waitUntil(ready, { waitingFor: 'the tool call to reach FLUJO' });
  const started = [...await descendantProcessIds()].filter(pid => !before.has(pid));
  controller.abort();
  const settled = await outcome;
  let alive: number[] = [];
  let leftover: number[] = [];
  // Also wait for processes Codex started after the list above was taken.
  await waitUntil(async () => {
    const table = await listProcesses();
    alive = started.filter(pid => table.has(pid));
    leftover = [...await descendantProcessIds()].filter(pid => !before.has(pid));
    return alive.length === 0 && leftover.length === 0;
  }, { timeoutMs: 20_000, waitingFor: 'every process the run started to end' }).catch(() => {});
  return { started, alive, leftover, settled, transcript };
}

it('cancelling while a FLUJO tool is working ends the turn, the tool call and every Codex process', async () => {
  await useStandIn();
  callTool = true;
  let toolSignal: AbortSignal | undefined;
  mockCallTool.mockImplementation((_server, _tool, _args, _timeout, _progress, _node, signal: AbortSignal) => {
    toolSignal = signal;
    return new Promise(resolve => signal.addEventListener('abort', () => resolve({ success: false, error: 'cancelled' }), { once: true }));
  });
  const { started, alive, leftover, settled } = await cancelDuringTool({}, () => Boolean(toolSignal));
  expect(started.length).toBeGreaterThan(0);
  expect(toolSignal!.aborted).toBe(true);
  expect(settled).not.toBe('returned');
  expect(alive).toEqual([]);
  expect(leftover).toEqual([]);
});

it('cancelling while a FLUJO tool waits for approval clears the approval, records why and ends every Codex process', async () => {
  await useStandIn();
  callTool = true;
  const conversationId = 'codex-stand-in-approval';
  let asked = false;
  try {
    const { alive, leftover, settled, transcript } = await cancelDuringTool({
      conversationId,
      requestToolApproval: call => new Promise<boolean>(resolve => {
        registerPendingApproval(conversationId, { id: call.id, type: 'function',
          function: { name: call.name, arguments: JSON.stringify(call.args) } }, resolve);
        asked = true;
      }),
    }, () => asked);
    expect(settled).not.toBe('returned');
    expect(mockCallTool).not.toHaveBeenCalled();
    expect(listPendingToolCalls(conversationId)).toEqual([]);
    expect(transcript.find(message => message.role === 'tool')?.content).toContain('ended before approval');
    expect(alive).toEqual([]);
    expect(leftover).toEqual([]);
  } finally { clearPendingApprovals(conversationId); }
});

it.each([['the ChatGPT login', ''], ['an API key', 'stand-in-key']])('a run with %s never shows the model a folder of Codex\'s own', async (_login, apiKey) => {
  await useStandIn();
  const internal = apiKey ? await flujoCodexHome() : place.home;
  await new CodexAdapter().createCompletion(input({ apiKey, model: { id: 'stand-in', name: STAND_IN_MODEL, provider: 'codex',
    adapter: 'codex-cli', ...(apiKey ? { baseUrl: `http://127.0.0.1:${model.port}/v1` } : {}) } as CompletionInput['model'] }));
  const sent = JSON.stringify(model.requests);
  expect(sent).toContain('Write the notes file.');
  expect(sent).not.toContain(JSON.stringify(internal).slice(1, -1));
});

/** The Codex home FLUJO prepares for a run without a ChatGPT login. */
const flujoCodexHome = async () => (await jest.requireActual<typeof import('@/backend/services/model/adapters/codexRuntimeHome')>(
  '@/backend/services/model/adapters/codexRuntimeHome').prepareCodexRuntimeEnvironment(false)).home;

it('the stand-in home switches off the same Codex features as the home FLUJO prepares', async () => {
  await useStandIn();
  const features = async (home: string) => /^\[features\]\n((?:\w+ = \w+\n)+)/m.exec(await fs.readFile(path.join(home, 'config.toml'), 'utf8'))?.[1];
  expect(await features(await flujoCodexHome())).toBe('plugins = false\n');
  expect(await features(place.codexHome)).toBe('plugins = false\n');
});

it('a Codex program that is missing fails the turn with the real error and gives its lease back', async () => {
  await useStandIn();
  mockRuntime.executable = path.join(place.home, 'missing-codex');
  await expect(new CodexAdapter().createCompletion(input({}))).rejects.toThrow('ENOENT');
  await waitForCalls(mockReleaseExecutable);
  expect(mockReleaseExecutable).toHaveBeenCalledTimes(1);
}, 10_000);

/** A GitHub that accepts every connection and never answers, reached by any git
 * that reads the `.gitconfig` in `home`. */
async function silentGitHub(home: string) {
  const held = new Set<Socket>();
  const server = createServer(socket => { held.add(socket); socket.on('error', () => {}); });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  await fs.writeFile(path.join(home, '.gitconfig'), `[http]\n\tproxy = http://127.0.0.1:${(server.address() as AddressInfo).port}\n`);
  return {
    calls: () => held.size,
    async close() {
      const closed = new Promise(resolve => server.close(resolve));
      for (const socket of held) socket.destroy();
      await closed;
    },
  };
}

// With an API key FLUJO runs Codex through its SDK, which stops Codex alone:
// a git Codex started would stay behind. The tool call holds the turn open for
// as long as Codex needs to start its plugin sync.
it('a run with an API key never starts Codex\'s plugin sync, so no git is left behind', async () => {
  await useStandIn();
  callTool = true;
  const github = await silentGitHub(await flujoCodexHome());
  let callsToGitHub = 0;
  mockCallTool.mockImplementation(async () => {
    await waitUntil(() => github.calls() > 0, { timeoutMs: 5_000, waitingFor: 'a call to GitHub' }).catch(() => {});
    callsToGitHub = github.calls();
    // Lets a git that did start end, so the turn finishes and the test can say what is wrong.
    await github.close();
    return { success: true, data: { content: [{ type: 'text', text: 'written' }] } };
  });
  try {
    const result = await new CodexAdapter().createCompletion(input({ apiKey: 'stand-in-key',
      model: { id: 'stand-in', name: STAND_IN_MODEL, provider: 'codex', adapter: 'codex-cli', baseUrl: `http://127.0.0.1:${model.port}/v1` } as CompletionInput['model'] }));
    expect(result.completion.choices[0].message.content).toMatch(/^Fixture reply \d+\.$/);
    expect(mockCallTool).toHaveBeenCalledTimes(1);
    expect(callsToGitHub).toBe(0);
  } finally { await github.close(); }
});

// FLUJO keeps the plugin sync off (codexRuntimeHome.ts). It is switched on here
// because it is a real helper Codex does not stop when it exits. Windows has no
// process groups; there git holds Codex's pipes and the stop waits for it.
(process.platform === 'win32' ? it.skip : it)('stopping Codex ends the git its plugin sync left running, even when GitHub never answers', async () => {
  await useStandIn();
  const github = await silentGitHub(place.home);
  const owner = {};
  const before = await descendantProcessIds();
  try {
    const child = await startOwnedCodexAppServer({ executable: mockRuntime.executable!, args: ['-c', 'features.plugins=true', 'app-server'],
      env: { ...place.env, NODE_ENV: 'production' }, cwd: place.workspace, owner, onNotification: () => {},
      register: async registration => { assertCodexOwnedProcessRegistration(registration, owner); } });
    await child.request('initialize', { clientInfo: { name: 'flujo_models', version: '1' } });
    let helpers: number[] = [];
    await waitUntil(async () => {
      helpers = [...await descendantProcessIds()].filter(pid => !before.has(pid) && pid !== child.registration.identity.pid);
      return helpers.length > 0;
    }, { timeoutMs: 20_000, waitingFor: 'Codex to start git for its plugin sync' });
    await child.stop();
    const table = await listProcesses();
    // State Z has ended; only the system's first process has not collected it yet.
    const running = helpers.filter(pid => table.has(pid) && !table.get(pid)!.state.startsWith('Z'));
    expect(running.map(pid => describeProcess(pid, table.get(pid)))).toEqual([]);
  } finally { await github.close(); }
});

it('when Codex compacts on its own, FLUJO\'s standing instructions and receipts reach the model right after the summary', async () => {
  // Large token counts and a low limit make Codex compact after the tool call.
  await useStandIn({ inputTokens: () => 5000, config: ['model_auto_compact_token_limit = 3000', 'model_context_window = 100000'] });
  callTool = true;
  mockCallTool.mockResolvedValue({ success: true, data: { content: [{ type: 'text', text: 'written' }] } });
  const result = await new CodexAdapter().createCompletion(input({
    messages: [
      { id: 'u1', role: 'user', content: 'Never delete files in this folder.', timestamp: 1 },
      { id: 'a1', role: 'assistant', content: '', timestamp: 2,
        tool_calls: [{ id: 'call-earlier', type: 'function', function: { name: 'files__read', arguments: '{"path":"a.txt"}' } }] },
      { id: 't1', role: 'tool', tool_call_id: 'call-earlier', content: 'old contents', timestamp: 3 },
      { id: 'u2', role: 'user', content: 'Write the notes file.', timestamp: 4 },
    ] as FlujoChatMessage[],
  }));
  expect(result.completion.choices[0].message.content).toMatch(/^Fixture reply \d+\.$/);
  const compactions = model.requestsContaining('CONTEXT CHECKPOINT COMPACTION');
  expect(compactions.length).toBeGreaterThan(0);
  // The answering request: Codex's summary first, then FLUJO's carry as its own user message.
  const texts = (model.requests.at(-1) as { input: { role?: string; content?: { text?: string }[] }[] }).input
    .map(item => item.role === 'user' ? (item.content ?? []).map(part => part.text ?? '').join('') : '');
  const summary = texts.findIndex(text => text.includes('Fixture summary'));
  const carry = texts.findIndex(text => text.startsWith(NATIVE_COMPACTION_CARRY_HEADING));
  expect(summary).toBeGreaterThanOrEqual(0);
  expect(carry).toBeGreaterThan(summary);
  expect(texts[carry]).toContain('1. Never delete files in this folder.');
  // Receipts: the earlier call and the one made in this turn, with their exact ids.
  expect(texts[carry]).toContain('"call_id":"call-earlier","tool":"files__read","state":"result-observed"');
  expect(texts[carry]).toMatch(/"tool":"files__write","state":"result-observed"/);
});

it('shows on the allowance bar the plan numbers Codex itself received, as its own /status shows them (#756)', async () => {
  await useStandIn();
  const result = await new CodexAdapter().createCompletion(input({ tools: undefined, toolNameMap: undefined,
    messages: [{ role: 'user', content: 'Say hello.' }] }));
  expect(result.completion.choices[0].message.content).toBeTruthy();
  await waitUntil(() => Boolean(readAllowanceSnapshot('codex-stand-in-account')), { timeoutMs: 10_000, waitingFor: 'the plan numbers to reach the allowance bar' });
  // The stand-in's plan headers: 42% of the five hours and 12% of the week used.
  expect(readAllowanceSnapshot('codex-stand-in-account')!.windows.map(window => [window.label, window.remainingPercent, window.resetAt])).toEqual([
    [expect.stringContaining('300 minutes'), 58, new Date(RESET_AT * 1000).toISOString()],
    [expect.stringContaining('10080 minutes'), 88, new Date((RESET_AT + 86400) * 1000).toISOString()],
  ]);
});
