const ensureBackendInitializedMock = jest.fn();
const schedulerListMock = jest.fn();
const schedulerIsPausedMock = jest.fn();
const schedulerReconcileMock = jest.fn();
const loadFlowsMock = jest.fn();
const loadPackagesMock = jest.fn();

jest.mock('@/app/api/_workspace', () => ({
  withWorkspaceRoute: (handler: unknown) => handler,
}));

jest.mock('@/utils/encryption/lockGate', () => ({
  assertUnlocked: jest.fn(async () => null),
}));

jest.mock('@/backend/init', () => ({
  ensureBackendInitialized: (...args: unknown[]) => ensureBackendInitializedMock(...args),
  startBackendInBackground: () => ensureBackendInitializedMock(),
}));

jest.mock('@/backend/services/scheduler', () => ({
  getSchedulerService: () => ({
    list: (...args: unknown[]) => schedulerListMock(...args),
    isPaused: (...args: unknown[]) => schedulerIsPausedMock(...args),
    goesOnAt: () => undefined,
    reconcile: (...args: unknown[]) => schedulerReconcileMock(...args),
  }),
}));

jest.mock('@/backend/services/flow', () => ({
  flowService: {
    loadFlows: (...args: unknown[]) => loadFlowsMock(...args),
  },
}));

jest.mock('@/backend/services/waves/automationMapPackageProvenance', () => ({
  loadAutomationMapPackages: (...args: unknown[]) => loadPackagesMock(...args),
}));

import { GET as getAutomationMap } from '@/app/api/automation-map/route';
import { GET as getWaves } from '@/app/api/waves/route';
import { GET as getPlannedExecutions } from '@/app/api/planned-executions/route';
import { POST as reconcilePlannedExecutions } from '@/app/api/planned-executions/reconcile/route';

/** Exercises the real `assertLocalRequest` guard (not a mock) across the views and changes of Automations (#1807). */
const GATE = 'gate-0123456789abcdefghijklmnopqrstuvwxyz';

function throughGate(path: string, headers: Record<string, string> = {}, method = 'GET') {
  return new Request(`http://localhost:4200${path}`, {
    method,
    headers: {
      host: 'localhost:4200',
      origin: 'http://localhost:4200',
      'x-forwarded-for': '203.0.113.7',
      'x-forwarded-host': 'flujo-harness.fly.dev',
      'x-forwarded-proto': 'https',
      ...headers,
    },
  });
}

function plannedExecutionEntry(id: string, personaId?: string) {
  return {
    execution: {
      id,
      name: id,
      enabled: true,
      flowId: 'flow-1',
      prompt: '',
      trigger: { type: 'schedule' as const, cron: '0 * * * *', timezone: 'UTC' },
      createdAt: '2026-12-14T00:00:00.000Z',
      updatedAt: '2026-12-14T00:00:00.000Z',
      ...(personaId ? { personaId } : {}),
    },
    status: { armed: false, running: false, nextRun: '2026-12-14T01:00:00.000Z' },
    lastRun: null,
  };
}

const legacyEntry = plannedExecutionEntry('legacy-plan');
const personaEntry = plannedExecutionEntry('persona-plan', 'persona-1');

const savedEnv = { ...process.env };

beforeEach(() => {
  jest.clearAllMocks();
  process.env.FLUJO_OWNER_GATE_TOKEN = GATE;
  process.env.FLUJO_EXPOSURE_MODE = 'localhost';
  ensureBackendInitializedMock.mockResolvedValue(undefined);
  schedulerListMock.mockResolvedValue([legacyEntry, personaEntry]);
  schedulerIsPausedMock.mockResolvedValue(false);
  schedulerReconcileMock.mockResolvedValue(undefined);
  loadFlowsMock.mockResolvedValue([{ id: 'flow-1', name: 'Flow 1', nodes: [], edges: [] }]);
  loadPackagesMock.mockResolvedValue([]);
});

afterEach(() => {
  process.env = { ...savedEnv };
});

describe('Waves routes through the owner sign-in gate (#1807)', () => {
  test('GET /api/automation-map admits full owner data (including Persona plans) through a valid owner gate', async () => {
    const response = await getAutomationMap(throughGate('/api/automation-map', { 'x-flujo-owner-gate': GATE }));
    expect(response.status).toBe(200);
    const body = await response.json() as { executions: Array<{ executionId: string }> };
    expect(body.executions.map((item) => item.executionId).sort()).toEqual(['legacy-plan', 'persona-plan']);
    expect(ensureBackendInitializedMock).toHaveBeenCalledTimes(1);
  });

  test('GET /api/waves admits full owner data (including Persona plans) through a valid owner gate', async () => {
    const response = await getWaves(throughGate('/api/waves', { 'x-flujo-owner-gate': GATE }));
    expect(response.status).toBe(200);
    const body = await response.json() as { waves: Array<{ rootExecutionIds: string[] }> };
    expect(body.waves.flatMap((item) => item.rootExecutionIds).sort()).toEqual(['legacy-plan', 'persona-plan']);
    expect(ensureBackendInitializedMock).toHaveBeenCalledTimes(1);
  });

  test('GET /api/automation-map and GET /api/waves keep Persona plans filtered without valid owner-gate proof', async () => {
    for (const headers of [
      {} as Record<string, string>,
      { 'x-flujo-owner-gate': `${GATE.slice(0, -1)}x` },
      { 'x-flujo-owner-gate': GATE, host: 'flujo-harness.fly.dev' },
      { 'x-flujo-owner-gate': GATE, origin: 'https://evil.example' },
    ]) {
      ensureBackendInitializedMock.mockClear();
      const mapResponse = await getAutomationMap(throughGate('/api/automation-map', headers));
      expect(mapResponse.status).toBe(200);
      const mapBody = await mapResponse.json() as { executions: Array<{ executionId: string }> };
      expect(mapBody.executions.map((item) => item.executionId)).toEqual(['legacy-plan']);
      expect(ensureBackendInitializedMock).not.toHaveBeenCalled();

      const wavesResponse = await getWaves(throughGate('/api/waves', headers));
      expect(wavesResponse.status).toBe(200);
      const wavesBody = await wavesResponse.json() as { waves: Array<{ rootExecutionIds: string[] }> };
      expect(wavesBody.waves.flatMap((item) => item.rootExecutionIds)).toEqual(['legacy-plan']);
      expect(ensureBackendInitializedMock).not.toHaveBeenCalled();
    }

    process.env.FLUJO_EXPOSURE_MODE = 'public';
    const publicMap = await getAutomationMap(throughGate('/api/automation-map', { 'x-flujo-owner-gate': GATE }));
    expect(publicMap.status).toBe(200);
    const publicBody = await publicMap.json() as { executions: Array<{ executionId: string }> };
    expect(publicBody.executions.map((item) => item.executionId)).toEqual(['legacy-plan']);
    expect(ensureBackendInitializedMock).not.toHaveBeenCalled();
  });

  test('the owner has all their automations through the gate, and only FLUJO\'s own page changes something', async () => {
    const gated = { 'x-flujo-owner-gate': GATE };
    const listResponse = await getPlannedExecutions(throughGate('/api/planned-executions', gated));
    expect(listResponse.status).toBe(200);
    const listBody = await listResponse.json() as { executions: Array<{ execution: { id: string } }> };
    expect(listBody.executions.map((item) => item.execution.id)).toEqual(['legacy-plan', 'persona-plan']);

    const reconcile = (headers: Record<string, string>) =>
      reconcilePlannedExecutions(throughGate('/api/planned-executions/reconcile', { ...gated, ...headers }, 'POST'));
    expect((await reconcile({ 'sec-fetch-site': 'cross-site' })).status).toBe(403);
    expect((await reconcile({})).status).toBe(403);
    expect(schedulerReconcileMock).not.toHaveBeenCalled();
    expect((await reconcile({ 'sec-fetch-site': 'same-origin' })).status).toBe(200);
    expect(schedulerReconcileMock).toHaveBeenCalledTimes(1);
  });
});
