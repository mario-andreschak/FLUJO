/**
 * The page's workspace discovery against the real readiness gate and route,
 * while the layout preparation keeps failing and being retried (#1452).
 */
jest.mock('@/backend/services/mcp', () => ({
  mcpService: { notifyAllRootsChanged: jest.fn() },
}));
jest.mock('@/backend/services/workspace/workspaceDeletion', () => ({
  deleteWorkspace: jest.fn(async () => undefined),
}));
jest.mock('@/backend/services/accounts/requestAccess', () => ({
  ...jest.requireActual('@/backend/services/accounts/requestAccess'),
  accountRequestUser: async () => null,
}));
jest.mock('@/utils/workspace', () => ({
  ...jest.requireActual('@/utils/workspace'),
  listWorkspaces: async () => [{ name: 'default-workspace', color: '#6656E8', isDefault: true }],
}));

import { getDataDir } from '@/utils/paths';
import { GET } from '@/app/api/workspaces/route';
import {
  getWorkspaceLayoutStatus,
  setWorkspaceLayoutPreparation,
} from '@/backend/services/workspace/layoutReadiness';
import { discoverWorkspaces, type DiscoveryOptions, type DiscoveryOutcome } from '@/frontend/utils/workspaceDiscovery';

let attemptMs = 5_000;
let heals = false;
const restart = jest.fn((): Promise<unknown> => {
  const willHeal = heals;
  const attempt = new Promise((resolve, reject) => {
    setTimeout(() => {
      if (willHeal) resolve('ready');
      else reject(new Error('Another FLUJO process is moving the workspace folders.'));
    }, attemptMs);
  });
  setWorkspaceLayoutPreparation(attempt, restart);
  return attempt;
});

async function advanceUntil(done: () => boolean, limitMs: number, stepMs = 100): Promise<void> {
  for (let spent = 0; !done() && spent < limitMs; spent += stepMs) await jest.advanceTimersByTimeAsync(stepMs);
}

/** Fails for long enough that the pause between attempts has reached its 60 s cap, then stops right after a failure. */
async function failForTenMinutes(): Promise<void> {
  void restart();
  await jest.advanceTimersByTimeAsync(10 * 60_000);
  await advanceUntil(() => getWorkspaceLayoutStatus() === 'preparing', 120_000);
  await advanceUntil(() => getWorkspaceLayoutStatus() === 'failed', 120_000);
}

function discover(codes: unknown[], onFolderProblem?: DiscoveryOptions['onFolderProblem']): Promise<DiscoveryOutcome> {
  return discoverWorkspaces({
    request: async () => {
      const response = await GET(new Request('http://localhost/api/workspaces'));
      codes.push(((await response.clone().json()) as { code?: unknown }).code ?? response.status);
      return response;
    },
    now: Date.now,
    onFolderProblem,
  });
}

async function settle(outcome: Promise<DiscoveryOutcome>, limitMs: number): Promise<DiscoveryOutcome | 'still waiting'> {
  let result: DiscoveryOutcome | undefined;
  void outcome.then((value) => { result = value; });
  await advanceUntil(() => result !== undefined, limitMs, 1_000);
  return result ?? 'still waiting';
}

beforeEach(() => {
  jest.useFakeTimers();
  attemptMs = 5_000;
  heals = false;
  restart.mockClear();
});
afterEach(() => {
  setWorkspaceLayoutPreparation(undefined);
  jest.useRealTimers();
});

it('says why, never that data is being migrated, while the preparation does not heal, and opens once it does', async () => {
  await failForTenMinutes();
  await jest.advanceTimersByTimeAsync(250);
  const codes: unknown[] = [];
  const problems: unknown[] = [];

  const outcome = discover(codes, problem => problems.push(problem));
  await expect(settle(outcome, 5 * 60_000)).resolves.toBe('still waiting');
  expect(problems[0]).toEqual({ kind: 'other', folder: getDataDir(), reason: 'Another FLUJO process is moving the workspace folders.' });
  expect(codes).not.toContain('WORKSPACE_LAYOUT_PREPARING');

  heals = true;
  await expect(settle(outcome, 5 * 60_000)).resolves.toMatchObject({ kind: 'ready' });
});

it('opens the workspace once a retried preparation succeeds', async () => {
  await failForTenMinutes();
  heals = true;
  await jest.advanceTimersByTimeAsync(250);
  const codes: unknown[] = [];

  const outcome = await settle(discover(codes), 5 * 60_000);
  expect(outcome).toMatchObject({ kind: 'ready' });
  expect(codes).not.toContain('WORKSPACE_LAYOUT_PREPARING');
  expect(getWorkspaceLayoutStatus()).toBe('ready');
});

it('keeps showing progress when one quick failure is followed by a long, healthy move', async () => {
  attemptMs = 200;
  void restart();
  attemptMs = 4 * 60_000;
  heals = true;
  const codes: unknown[] = [];

  const outcome = await settle(discover(codes), 10 * 60_000);
  expect(outcome).toMatchObject({ kind: 'ready' });
  expect(codes).toContain('WORKSPACE_LAYOUT_PREPARING');
  expect(codes).not.toContain('WORKSPACE_LAYOUT_UNAVAILABLE');
  expect(restart).toHaveBeenCalledTimes(2);
});
