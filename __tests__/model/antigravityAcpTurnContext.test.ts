import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

/**
 * agy calls FLUJO's tools over the session's real HTTP bridge, from outside any
 * FLUJO turn. A tool call must still run in the turn that holds the session
 * now, also when the session was opened by an earlier turn and parked.
 */
const PEER = path.join(__dirname, 'fixtures', 'agyAcpPeer.cjs');
let mockPeerLog = '';
let mockRoot = '';
jest.mock('@/utils/paths', () => ({ ...jest.requireActual('@/utils/paths'), getDataDir: () => mockRoot }));
jest.mock('@/utils/workspace', () => ({ ...jest.requireActual('@/utils/workspace'), getWorkspaceDataDir: () => path.join(mockRoot, 'workspace') }));
jest.mock('@/backend/services/accounts/hostAccess', () => ({ assertHostAccess: jest.fn(async () => {}), mayUseComputerSignIn: jest.fn(async () => true) }));
jest.mock('@/backend/services/model/adapters/antigravityAcpProfile', () => {
  const actual = jest.requireActual('@/backend/services/model/adapters/antigravityAcpProfile');
  return {
    ...actual,
    agyLaunch: async (profile: { workDir: string }, purpose: never, extraArgs: string[], options?: { apiKey?: string }) => ({
      command: process.execPath, args: [PEER, ...actual.agyArguments(profile, purpose, extraArgs)], cwd: profile.workDir,
      env: { ...actual.agyEnvironment(profile, process.env, options?.apiKey), ACP_PEER_SCENARIO: '{}', ACP_PEER_LOG: mockPeerLog },
      version: '1.5.22',
    }),
    resolveAgyRuntime: async () => ({ binary: process.execPath, version: '1.5.22' }),
  };
});

import { leaseAntigravitySession, _resetAntigravityPoolForTests, type AntigravityLease } from '@/backend/services/model/adapters/antigravityAcpPool';
import { antigravityAccountProfile, _resetAntigravityProfileSweepForTests } from '@/backend/services/model/adapters/antigravityAcpProfile';
import { antigravitySignInRunCount, withAntigravitySignInRun, _resetAntigravitySignInForTests } from '@/backend/services/model/adapters/antigravitySignIn';
import { waitUntil } from '../helpers/waitFor';

const tools = [{ name: 'srv__subflow', description: 'Runs a sub-flow.', inputSchema: { type: 'object', properties: {} } }];

/** A turn takes a session. agy lists the tools of a new one by itself, and FLUJO waits for that before it asks anything. */
async function lease(resumeId?: string): Promise<AntigravityLease> {
  const leased = leaseAntigravitySession({ profile: antigravityAccountProfile(), apiKey: '', tools, model: 'default',
    deadlineAt: Date.now() + 20_000, ...(resumeId ? { resumeId } : {}) });
  if (!resumeId) await withAgysClient(client => client.listTools());
  return leased;
}

async function sessionsOpened(): Promise<Array<{ mcpServers: Array<{ url: string }> }>> {
  const text = await fs.readFile(mockPeerLog, 'utf8').catch(() => '');
  return text.split('\n').slice(0, -1).map(line => JSON.parse(line).message).filter(message => message?.method === 'session/new').map(message => message.params);
}

/** agy's own MCP client, which reaches FLUJO's tools from outside any turn. */
async function withAgysClient<T>(ask: (client: Client) => Promise<T>): Promise<T> {
  await waitUntil(async () => (await sessionsOpened()).length > 0, { waitingFor: 'agy to be asked for a session' });
  const [{ mcpServers: [bridge] }] = await sessionsOpened();
  const client = new Client({ name: 'antigravity-client', version: '1.0.0' });
  await client.connect(new StreamableHTTPClientTransport(new URL(bridge.url)));
  try { return await ask(client); } finally { await client.close(); }
}

const agyCallsTool = () => withAgysClient(async client => {
  const result = await client.callTool({ name: 'srv__subflow', arguments: {} });
  return (result.content as Array<{ text: string }>)[0].text;
});

beforeEach(async () => {
  mockRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'flujo-acp-turn-context-'));
  mockPeerLog = path.join(mockRoot, 'peer.log');
  _resetAntigravitySignInForTests();
  await _resetAntigravityProfileSweepForTests();
});
afterEach(async () => {
  await _resetAntigravityPoolForTests();
  await fs.rm(mockRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

test('a sub-flow started by a tool call borrows the place of the turn holding the session, also on a reused session', async () => {
  // The tool starts a nested account run, as a sub-flow with an account model does, and reports the places taken.
  const nestedRun = async () => {
    let waited = false;
    const text = await withAntigravitySignInRun({ onWaiting: () => { waited = true; } }, async () => `running=${antigravitySignInRunCount().running}`);
    return { content: [{ type: 'text' as const, text: waited ? `${text} after waiting` : text }] };
  };
  const bind = (held: AntigravityLease) => held.bind({
    update: () => {}, permission: async () => ({ outcome: { outcome: 'cancelled' } }), tools: new Map([['srv__subflow', nestedRun]]),
  }, () => {});

  let sessionId = '';
  const firstTurn = await withAntigravitySignInRun({}, async () => {
    const held = await lease();
    sessionId = held.sessionId;
    bind(held);
    const seen = await agyCallsTool();
    await held.release(true);
    return seen;
  });
  expect(firstTurn).toBe('running=1');

  // Three other account turns hold their places; the next turn reuses the parked session.
  let finishOthers!: () => void;
  const othersDone = new Promise<void>(resolve => { finishOthers = resolve; });
  const others = [1, 2, 3].map(() => withAntigravitySignInRun({}, () => othersDone));
  try {
    const secondTurn = await withAntigravitySignInRun({}, async () => {
      const held = await lease(sessionId);
      expect(held.continued).toBe(true);
      bind(held);
      const seen = await agyCallsTool();
      await held.release(false);
      return seen;
    });
    expect(secondTurn).toBe('running=4');
  } finally {
    finishOthers();
    await Promise.all(others);
  }
});
