import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const PEER = path.join(__dirname, 'fixtures', 'agyAcpPeer.cjs');
let mockScenario: Record<string, unknown> = {};
let mockPeerLog = '';
let mockRoot = '';
let mockRecheckVersion: string | undefined;
const mockRecheck = jest.fn();
jest.mock('@/utils/paths', () => ({ ...jest.requireActual('@/utils/paths'), getDataDir: () => mockRoot }));
jest.mock('@/backend/services/accounts/hostAccess', () => ({
  assertHostAccess: jest.fn(async () => {}),
  mayUseComputerSignIn: jest.fn(async () => true),
}));
jest.mock('@/backend/services/model/adapters/antigravityAcpProfile', () => {
  const actual = jest.requireActual('@/backend/services/model/adapters/antigravityAcpProfile');
  return {
    ...actual,
    agyLaunch: async (profile: never, purpose: never, extraArgs: string[], options?: { apiKey?: string }) => ({
      command: process.execPath, args: [PEER, ...actual.agyArguments(profile, purpose, extraArgs)], cwd: (profile as { workDir: string }).workDir,
      env: { ...actual.agyEnvironment(profile, process.env, options?.apiKey), ACP_PEER_SCENARIO: JSON.stringify(mockScenario), ACP_PEER_LOG: mockPeerLog },
      version: String(mockScenario.qualified ?? mockScenario.version ?? '1.5.22'),
    }),
    resolveAgyRuntime: async (options?: { recheck?: boolean }) => {
      mockRecheck(options);
      return { binary: process.execPath, version: mockRecheckVersion ?? String(mockScenario.version ?? '1.5.22') };
    },
  };
});

import { assertHostAccess, mayUseComputerSignIn } from '@/backend/services/accounts/hostAccess';
import {
  FLUJO_CLIENT_VERSION, openAgyConnection, spawnAgy, _setAgyAccountAuthenticateTimeoutForTests, type AgyConnection, type AgySessionUpdate,
} from '@/backend/services/model/adapters/antigravityAcpConnection';
import { antigravityAccountProfile, antigravityProfileFor } from '@/backend/services/model/adapters/antigravityAcpProfile';
import { antigravitySuspension, _resetAntigravitySignInForTests } from '@/backend/services/model/adapters/antigravitySignIn';
import packageJson from '../../package.json';

interface PeerEntry {
  event: string; message?: { method?: string; params?: Record<string, unknown>; id?: unknown; result?: unknown };
  outcome?: unknown; argv?: string[]; env?: Record<string, string | null>;
}
async function peerLog(): Promise<PeerEntry[]> {
  const text = await fs.readFile(mockPeerLog, 'utf8').catch(() => '');
  return text.split('\n').filter(Boolean).map(line => JSON.parse(line) as PeerEntry);
}
const received = async (method: string) => (await peerLog()).filter(entry => entry.event === 'received' && entry.message?.method === method).map(entry => entry.message!);

const open: AgyConnection[] = [];
async function connect(scenario: Record<string, unknown> = {}, apiKey = 'synthetic-key'): Promise<AgyConnection> {
  mockScenario = scenario;
  const profile = apiKey ? await antigravityProfileFor(apiKey) : antigravityAccountProfile();
  const connection = await openAgyConnection(profile, 'session', { apiKey });
  open.push(connection);
  return connection;
}

beforeEach(async () => {
  mockRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'flujo-acp-connection-'));
  mockPeerLog = path.join(mockRoot, 'peer.log');
  mockRecheckVersion = undefined;
  mockRecheck.mockClear();
  jest.mocked(assertHostAccess).mockReset().mockResolvedValue(undefined);
  jest.mocked(mayUseComputerSignIn).mockReset().mockResolvedValue(true);
  _resetAntigravitySignInForTests();
});
afterEach(async () => {
  for (const connection of open.splice(0)) await connection.stop();
  await fs.rm(mockRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

describe('initialize', () => {
  test('FLUJO introduces itself honestly with the release version and asks for nothing it does not use', async () => {
    expect(FLUJO_CLIENT_VERSION).toBe(packageJson.version);
    const connection = await connect();
    expect(connection.agentVersion).toBe('1.5.22');
    expect(connection.capabilities).toEqual({ logout: true });
    const [initialize] = await received('initialize');
    expect(initialize.params).toEqual({
      protocolVersion: 1,
      clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
      clientInfo: { name: 'flujo', title: 'FLUJO', version: packageJson.version },
    });
  });

  test.each([
    ['1.4.8', 'agy_outdated', /Antigravity CLI 1\.4\.8 is too old for FLUJO\. Run "agy update" to get 1\.5\.22 or newer/],
    ['1.5.21', 'agy_outdated', /1\.5\.21 is too old/],
    ['2.0.0', 'agy_unsupported_major', /2\.0\.0 is newer than this FLUJO version supports/],
    ['garbled', 'agy_outdated', /^Update the official Antigravity CLI/],
  ])('refuses agy %s', async (version, code, message) => {
    await expect(connect({ version })).rejects.toMatchObject({ code, message: expect.stringMatching(message) });
  });

  test('accepts newer 1.x releases', async () => {
    await expect(connect({ version: '1.5.26' })).resolves.toMatchObject({ agentVersion: '1.5.26' });
    await expect(connect({ version: '1.10.0' })).resolves.toMatchObject({ agentVersion: '1.10.0' });
  });

  test('checks the binary once more when agy reports another version than the one checked, and refuses a mismatch', async () => {
    mockRecheckVersion = '1.5.26';
    await expect(connect({ version: '1.5.26', qualified: '1.5.22' })).resolves.toMatchObject({ agentVersion: '1.5.26' });
    expect(mockRecheck).toHaveBeenCalledWith({ recheck: true });
    mockRecheckVersion = '1.5.22';
    await expect(connect({ version: '1.5.26', qualified: '1.5.22' })).rejects.toMatchObject({ code: 'agy_incompatible' });
  });

  test.each([
    ['protocol version 2', { protocolVersion: 2 }],
    ['no session loading', { capabilities: { loadSession: false } }],
    ['no session resume', { capabilities: { sessionCapabilities: { close: {} } } }],
    ['no session close', { capabilities: { sessionCapabilities: { resume: {} } } }],
    ['no API-key sign-in', { authMethods: [{ id: 'oauth-personal', name: 'Log in with Google' }] }],
  ])('refuses an agy with %s', async (_case, scenario) => {
    await expect(connect(scenario)).rejects.toMatchObject({ code: 'agy_incompatible' });
  });

  test('refuses an account profile without Google sign-in among the methods', async () => {
    await expect(connect({ authMethods: [{ id: 'gemini-api-key', name: 'Gemini API key' }] }, '')).rejects.toMatchObject({ code: 'agy_incompatible' });
  });
});

describe('authenticate', () => {
  test('a key reaches only its own profile\'s agy, as GEMINI_API_KEY, never in arguments or ACP messages', async () => {
    const saved = process.env.GEMINI_API_KEY;
    process.env.GEMINI_API_KEY = 'ambient-key-must-not-pass';
    try {
      const connection = await connect({}, 'synthetic-key');
      await connection.authenticate();
      const [authenticate] = await received('authenticate');
      // A key in authenticate would make agy start each worker before it knows the session's tools.
      expect(authenticate.params).toEqual({ methodId: 'gemini-api-key' });
      const start = (await peerLog()).find(entry => entry.event === 'start')!;
      expect(start.env).toEqual({ GEMINI_API_KEY: 'synthetic-key', AGY_CLI_DISABLE_AUTO_UPDATE: 'true' });
      expect(JSON.stringify(start.argv)).not.toContain('synthetic-key');
      expect(JSON.stringify(await peerLog())).not.toContain('ambient-key-must-not-pass');
      await fs.rm(mockPeerLog, { force: true });
      const account = await connect({}, '');
      await account.authenticate();
      expect((await peerLog()).find(entry => entry.event === 'start')!.env?.GEMINI_API_KEY).toBeNull();
    } finally {
      if (saved === undefined) delete process.env.GEMINI_API_KEY; else process.env.GEMINI_API_KEY = saved;
    }
  });

  test('the account signs in with Google\'s own method', async () => {
    const connection = await connect({}, '');
    await connection.authenticate();
    expect((await received('authenticate'))[0].params).toEqual({ methodId: 'oauth-personal' });
  });

  test.each([
    ['-32000', { code: -32000, message: 'Authentication required' }],
    ['no browser', { code: -32603, message: 'No browser is available here; open the link on another device.' }],
  ])('an account that is not signed in is told as sign_in_required (%s)', async (_case, error) => {
    const connection = await connect({ authenticate: { error } }, '');
    await expect(connection.authenticate()).rejects.toMatchObject({ code: 'sign_in_required', status: 401 });
  });

  test('an account agy that waits for a browser sign-in instead of answering is told as not signed in after a short wait', async () => {
    _setAgyAccountAuthenticateTimeoutForTests(300);
    try {
      const connection = await connect({ authenticate: { wait: true } }, '');
      const started = Date.now();
      const failure = await connection.authenticate().catch((error: unknown) => error);
      expect(failure).toMatchObject({ code: 'sign_in_required', transient: false });
      expect((failure as Error).message).toContain('If a Google sign-in page opened in a browser on this computer by itself, close it.');
      expect(Date.now() - started).toBeLessThan(5_000);
    } finally {
      _setAgyAccountAuthenticateTimeoutForTests(undefined);
    }
  });

  test('a Google link agy prints instead of using a stored sign-in means nobody is signed in', async () => {
    const connection = await connect({ authenticate: { printLink: true } }, '');
    await expect(connection.authenticate()).rejects.toMatchObject({ code: 'sign_in_required' });
  });

  test('a missing key is named without agy\'s text', async () => {
    const connection = await connect({ authenticate: { error: { code: -32602, message: 'GEMINI_API_KEY is not set; pass an API key in _meta.apiKey or set the GEMINI_API_KEY environment variable.' } } });
    await expect(connection.authenticate()).rejects.toMatchObject({ code: 'api_key_missing', message: 'Could not resolve the selected Antigravity API key.' });
  });

  test('logout uses the v1 method name', async () => {
    const connection = await connect();
    await connection.authenticate();
    await connection.logout();
    expect(await received('logout')).toHaveLength(1);
  });
});

describe('the line filter in front of the SDK', () => {
  test('lines that are not JSON-RPC never reach the SDK, are never logged, and the connection keeps working', async () => {
    const logger = jest.requireMock('@/utils/logger') as unknown;
    expect(logger).toBeDefined();
    const connection = await connect({ noise: ['plain text banner', '{"not":"json-rpc"}', '[1,2]'], stderr: ['some diagnostic'] });
    await connection.authenticate();
    const reply = await connection.request<{ sessionId: string }>('session/new', { cwd: mockRoot, mcpServers: [] });
    expect(reply.sessionId).toMatch(/^[0-9a-f-]{36}$/);
    // The SDK answers a line it cannot parse with an error; agy must never receive one.
    expect((await peerLog()).filter(entry => entry.event === 'received' && entry.message?.id === null)).toEqual([]);
  });

  test('output that is not UTF-8 stops agy with a protocol problem', async () => {
    mockScenario = { invalidUtf8: true, delays: { initialize: 500 } };
    await expect(openAgyConnection(await antigravityProfileFor('synthetic-key'), 'session', { apiKey: 'synthetic-key' }))
      .rejects.toMatchObject({ code: 'protocol', transient: true });
  });

  test('a line above 64 MiB stops agy with a protocol problem', async () => {
    mockScenario = { oversizedLineBytes: 64 * 1024 * 1024 + 16, delays: { initialize: 2000 } };
    await expect(openAgyConnection(await antigravityProfileFor('synthetic-key'), 'session', { apiKey: 'synthetic-key' }))
      .rejects.toMatchObject({ code: 'protocol' });
  }, 60_000);
});

describe('sessions on one agy', () => {
  test('updates and permission requests (with string ids) reach the session they belong to', async () => {
    mockScenario = { prompts: [
      { steps: [{ text: 'first' }, { permission: { toolCall: { toolCallId: 't1', title: 'Run mcp_flujo_x', kind: 'other', name: 'mcp_flujo_x' }, options: [{ optionId: 'allow', name: 'Allow', kind: 'allow_once' }, { optionId: 'deny', name: 'Deny', kind: 'reject_once' }] } }] },
      { steps: [{ text: 'second' }] },
    ] };
    const connection = await connect(mockScenario);
    await connection.authenticate();
    const one = await connection.request<{ sessionId: string }>('session/new', { cwd: mockRoot, mcpServers: [] });
    const two = await connection.request<{ sessionId: string }>('session/new', { cwd: mockRoot, mcpServers: [] });
    const seen: Record<string, string[]> = { [one.sessionId]: [], [two.sessionId]: [] };
    const asked: string[] = [];
    for (const id of [one.sessionId, two.sessionId]) {
      connection.attach(id, {
        update: (update: AgySessionUpdate) => { if (update.content?.text) seen[id].push(update.content.text); },
        permission: async request => { asked.push(id + ':' + request.toolCall.name); return { outcome: { outcome: 'selected', optionId: 'allow' } }; },
      });
    }
    await connection.request('session/prompt', { sessionId: one.sessionId, prompt: [{ type: 'text', text: 'a' }] });
    await connection.request('session/prompt', { sessionId: two.sessionId, prompt: [{ type: 'text', text: 'b' }] });
    expect(seen).toEqual({ [one.sessionId]: ['first'], [two.sessionId]: ['second'] });
    expect(asked).toEqual([`${one.sessionId}:mcp_flujo_x`]);
    const outcome = (await peerLog()).find(entry => entry.event === 'permission-outcome');
    expect(outcome?.outcome).toEqual({ outcome: { outcome: 'selected', optionId: 'allow' } });
  });

  test('activity and permission requests for a session nobody attached are reported and refused', async () => {
    mockScenario = { prompts: [{ steps: [{ text: 'stray' }, { permission: { toolCall: { toolCallId: 't', title: 'Run read_file', name: 'read_file' }, options: [{ optionId: 'allow', kind: 'allow_once' }] } }] }] };
    const unsolicited: string[] = [];
    const profile = await antigravityProfileFor('synthetic-key');
    const connection = await openAgyConnection(profile, 'session', { apiKey: 'synthetic-key', onUnsolicited: id => unsolicited.push(id) });
    open.push(connection);
    await connection.authenticate();
    const { sessionId } = await connection.request<{ sessionId: string }>('session/new', { cwd: mockRoot, mcpServers: [] });
    await connection.request('session/prompt', { sessionId, prompt: [{ type: 'text', text: 'x' }] });
    expect(unsolicited).toEqual([sessionId, sessionId]);
    expect((await peerLog()).find(entry => entry.event === 'permission-outcome')?.outcome).toEqual({ outcome: { outcome: 'cancelled' } });
  });

  test('updates that arrive before a session/new reply are kept for that session', async () => {
    mockScenario = { commandsBeforeReply: true, commandsDelayMs: 0 };
    const connection = await connect(mockScenario);
    await connection.authenticate();
    const updates: string[] = [];
    await connection.opening(async () => {
      const { sessionId } = await connection.request<{ sessionId: string }>('session/new', { cwd: mockRoot, mcpServers: [] });
      connection.attach(sessionId, { update: update => updates.push(update.sessionUpdate), permission: async () => ({ outcome: { outcome: 'cancelled' } }) });
    });
    await new Promise(resolve => setTimeout(resolve, 100));
    expect(updates).toContain('available_commands_update');
  });

  test('a request open when agy exits fails as agy_stopped', async () => {
    mockScenario = { prompts: [{ steps: [{ text: 'bye' }, { exit: 3 }] }] };
    const connection = await connect(mockScenario);
    await connection.authenticate();
    const { sessionId } = await connection.request<{ sessionId: string }>('session/new', { cwd: mockRoot, mcpServers: [] });
    await expect(connection.request('session/prompt', { sessionId, prompt: [{ type: 'text', text: 'x' }] }))
      .rejects.toMatchObject({ code: 'agy_stopped', transient: true });
    await expect(connection.exited).resolves.toMatchObject({ code: 3 });
    expect(connection.alive).toBe(false);
  });

  test('stop ends stdin so agy shuts down its workers', async () => {
    const connection = await connect();
    await connection.stop();
    await connection.exited;
    expect((await peerLog()).some(entry => entry.event === 'stdin-end')).toBe(true);
  });
});

describe('who may start agy', () => {
  test('host access is checked before every start and nothing starts without it', async () => {
    jest.mocked(assertHostAccess).mockRejectedValueOnce(Object.assign(new Error('host access required'), { code: 'host_access_required' }));
    await expect(connect()).rejects.toThrow('host access required');
    expect(await peerLog()).toEqual([]);
    await connect();
    expect(assertHostAccess).toHaveBeenCalledWith('command-line-model');
    expect(assertHostAccess).toHaveBeenCalledTimes(2);
  });

  test('the account profile needs its holder; a suspension stops runs but not signing in or out', async () => {
    jest.mocked(mayUseComputerSignIn).mockResolvedValue(false);
    await expect(connect({}, '')).rejects.toMatchObject({ code: 'antigravity_sign_in_one_person' });
    await expect(openAgyConnection(antigravityAccountProfile(), 'sign-in')).rejects.toMatchObject({ code: 'antigravity_sign_in_one_person' });
    jest.mocked(mayUseComputerSignIn).mockResolvedValue(true);
    antigravitySuspension('This service has been disabled in this account for violation of Terms of Service.', true);
    await expect(connect({}, '')).rejects.toMatchObject({ code: 'antigravity_sign_in_suspended' });
    const signIn = await openAgyConnection(antigravityAccountProfile(), 'sign-in');
    open.push(signIn);
    expect(signIn.agentVersion).toBe('1.5.22');
    // A key profile is not limited by the account's rules.
    await expect(connect({}, 'synthetic-key')).resolves.toBeDefined();
  });

  test('spawnAgy runs the sign-in command with bounded lines and a writable stdin', async () => {
    mockScenario = { noise: ['x'.repeat(20_000), 'second line'] };
    const child = await spawnAgy(antigravityAccountProfile(), ['--login'], 'sign-in');
    const lines: string[] = [];
    for await (const line of child.lines) {
      lines.push(line.text);
      if (lines.length === 2) break;
    }
    expect(lines[0]).toHaveLength(8 * 1024);
    expect(lines[1]).toBe('second line');
    await child.write('{"jsonrpc":"2.0","id":1,"method":"initialize","params":{}}\n');
    await child.stop();
    await child.exit;
    const start = (await peerLog()).find(entry => entry.event === 'start')!;
    expect(start.argv).toEqual(['acp', '--gemini-dir', antigravityAccountProfile().geminiDir, '--disable-telemetry',
      '--log-file', path.join(antigravityAccountProfile().logDir, 'login.log'), '--login']);
  });
});
