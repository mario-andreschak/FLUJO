const createMock = jest.fn();
const getMock = jest.fn();
const updateMock = jest.fn();
const deleteMock = jest.fn();
const restoreMock = jest.fn();
const clearStartsMock = jest.fn();
const restoreStartsMock = jest.fn();
const runNowMock = jest.fn();
const queueRunNowMock = jest.fn();
const loadTrashItemMock = jest.fn();
const receipt = { runId: 'run_1', queuedAt: '2026-12-23T12:00:00.000Z' };
const listMock = jest.fn();
const isPausedMock = jest.fn();
const setPausedMock = jest.fn();
const loadRunRecordsMock = jest.fn();
const ensureBackendInitializedMock = jest.fn();
const assertLocalRequestMock = jest.fn();
const assertUnlockedMock = jest.fn();

const deleteForGoodMock = jest.fn();
const deletedWithMock = jest.fn(async (): Promise<unknown[]> => []);
jest.mock('@/backend/services/scheduler/missingTargets', () => ({ missingTargets: async () => new Map() }));
jest.mock('@/backend/services/trash', () => ({
  loadTrashItem: (...args: unknown[]) => loadTrashItemMock(...args),
  withTrashMembers: async (item: unknown) => [item, ...await deletedWithMock()],
  deleteTrashItemForGood: (...args: unknown[]) => deleteForGoodMock(...args),
  restoreTrashItem: async (id: string, restore: (payload: unknown, entry: unknown) => Promise<void>) => {
    const item = await loadTrashItemMock(id);
    await restore(item.payload, item);
    return { id, kind: item.kind };
  },
}));
jest.mock('@/backend/services/scheduler', () => ({
  getSchedulerService: () => ({
    getStatus: () => ({ armed: true, running: false }),
    create: (...args: unknown[]) => createMock(...args),
    get: (...args: unknown[]) => getMock(...args),
    update: (...args: unknown[]) => updateMock(...args),
    delete: (...args: unknown[]) => deleteMock(...args),
    restore: (...args: unknown[]) => restoreMock(...args),
    clearStarts: (...args: unknown[]) => clearStartsMock(...args),
    restoreStarts: (...args: unknown[]) => restoreStartsMock(...args),
    runNow: (...args: unknown[]) => runNowMock(...args),
    queueRunNow: (...args: unknown[]) => queueRunNowMock(...args),
    list: (...args: unknown[]) => listMock(...args),
    isPaused: (...args: unknown[]) => isPausedMock(...args),
    goesOnAt: () => undefined,
    setPaused: (...args: unknown[]) => setPausedMock(...args),
  }),
}));

jest.mock('@/backend/init', () => ({
  ensureBackendInitialized: (...args: unknown[]) => ensureBackendInitializedMock(...args),
  startBackendInBackground: () => ensureBackendInitializedMock(),
}));

jest.mock('@/backend/services/scheduler/runHistory', () => ({
  loadRunHistoryPage: async (...args: unknown[]) => ({ entries: await loadRunRecordsMock(...args), older: null }),
}));

jest.mock('@/utils/http/localRequest', () => ({
  assertLocalRequest: (...args: unknown[]) => assertLocalRequestMock(...args),
}));

jest.mock('@/utils/encryption/lockGate', () => ({
  assertUnlocked: (...args: unknown[]) => assertUnlockedMock(...args),
}));

jest.mock('@/utils/logger', () => ({
  createLogger: () => ({
    debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn(),
  }),
}));

const peopleOfMock = jest.fn((_startedBy?: string): object => ({}));
jest.mock('@/backend/services/accounts/automationStarter', () => ({
  peopleOfAutomations: async () => peopleOfMock,
}));

import { NextRequest } from 'next/server';
import {
  GET as listExecutions,
  PATCH as pauseExecutions,
  POST as createExecution,
} from '@/app/api/planned-executions/route';
import {
  DELETE as deleteExecution,
  GET as getExecution,
  PATCH as updateExecution,
} from '@/app/api/planned-executions/[id]/route';
import { POST as runExecution } from '@/app/api/planned-executions/[id]/run/route';
import { DELETE as clearStarts } from '@/app/api/planned-executions/[id]/starts/route';
import { POST as restoreTrash } from '@/app/api/trash/[id]/restore/route';
import { DELETE as deleteTrash } from '@/app/api/trash/[id]/route';
import { GET as listExecutionRuns } from '@/app/api/planned-executions/[id]/runs/route';

function request(path: string, body?: unknown): NextRequest {
  return new NextRequest(`http://localhost${path}`, {
    method: 'POST',
    headers: body === undefined ? undefined : { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

const context = { params: Promise.resolve({ id: 'execution_1' }) };

describe('planned execution Persona trust boundary', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    assertUnlockedMock.mockResolvedValue(null);
    assertLocalRequestMock.mockReturnValue(null);
    createMock.mockResolvedValue({
      execution: { id: 'execution_1', flowId: 'flow_legacy' },
    });
    getMock.mockResolvedValue({ id: 'execution_1', flowId: 'flow_legacy' });
    updateMock.mockResolvedValue({
      execution: { id: 'execution_1', flowId: 'flow_legacy' },
    });
    deleteMock.mockResolvedValue({ success: true, undoId: 'undo-1' });
    runNowMock.mockResolvedValue({ record: { runId: 'run_1', status: 'completed' } });
    queueRunNowMock.mockResolvedValue(receipt);
    listMock.mockResolvedValue([]);
    isPausedMock.mockResolvedValue(false);
    setPausedMock.mockResolvedValue(undefined);
    loadRunRecordsMock.mockResolvedValue([]);
    ensureBackendInitializedMock.mockResolvedValue(undefined);
  });

  it('rejects remote Persona target creation before scheduler mutation', async () => {
    assertLocalRequestMock.mockReturnValue(new Response('forbidden', { status: 403 }));
    const response = await createExecution(request('/api/planned-executions', {
      flowId: 'flow_provenance',
      personaId: 'persona_jim',
    }));

    expect(response.status).toBe(403);
    expect(createMock).not.toHaveBeenCalled();
  });

  it('takes a field out that is null, but keeps "no folder" and "no condition"', async () => {
    await updateExecution(request('/api/planned-executions/execution_1', { folder: null, workFolder: null, aiGate: null, houseRule: null }), context);
    expect(updateMock).toHaveBeenCalledWith('execution_1', { folder: undefined, workFolder: null, aiGate: null, houseRule: undefined });
  });

  it('preserves remote Flow-only creation compatibility', async () => {
    assertLocalRequestMock.mockReturnValue(new Response('forbidden', { status: 403 }));
    const body = { flowId: 'flow_legacy' };
    const response = await createExecution(request('/api/planned-executions', body));

    expect(response.status).toBe(201);
    expect(await response.json()).toMatchObject({ status: { armed: true } });
    expect(assertLocalRequestMock).not.toHaveBeenCalled();
    expect(createMock).toHaveBeenCalledWith(body);
  });

  it('guards updates to an existing Persona execution even without target fields', async () => {
    getMock.mockResolvedValue({
      id: 'execution_1',
      flowId: 'flow_provenance',
      personaId: 'persona_jim',
    });
    assertLocalRequestMock.mockReturnValue(new Response('forbidden', { status: 403 }));

    const response = await updateExecution(
      request('/api/planned-executions/execution_1', { prompt: 'changed' }),
      context,
    );

    expect(response.status).toBe(403);
    expect(updateMock).not.toHaveBeenCalled();
  });

  it('translates explicit null target fields so a local editor can switch Persona to Flow', async () => {
    getMock.mockResolvedValue({
      id: 'execution_1',
      flowId: 'flow_provenance',
      personaId: 'persona_jim',
      behaviorSlotKey: 'research',
    });

    const response = await updateExecution(
      request('/api/planned-executions/execution_1', {
        flowId: 'flow_legacy',
        personaId: null,
        behaviorSlotKey: null,
      }),
      context,
    );

    expect(response.status).toBe(200);
    expect(updateMock).toHaveBeenCalledWith('execution_1', {
      flowId: 'flow_legacy',
      personaId: undefined,
      behaviorSlotKey: undefined,
    });
  });

  it('guards Persona run-now while retaining legacy run-now behavior', async () => {
    getMock.mockResolvedValueOnce({
      id: 'execution_1',
      flowId: 'flow_provenance',
      personaId: 'persona_jim',
    });
    assertLocalRequestMock.mockReturnValue(new Response('forbidden', { status: 403 }));
    const forbidden = await runExecution(
      request('/api/planned-executions/execution_1'),
      context,
    );
    expect(forbidden.status).toBe(403);
    expect(runNowMock).not.toHaveBeenCalled();

    getMock.mockResolvedValueOnce({ id: 'execution_1', flowId: 'flow_legacy' });
    const legacy = await runExecution(
      request('/api/planned-executions/execution_1'),
      context,
    );
    expect(legacy.status).toBe(200);
    expect(runNowMock).toHaveBeenCalledWith('execution_1');
  });

  it('answers with the record, or that the start waits, or at once when asked not to wait', async () => {
    const path = '/api/planned-executions/execution_1';
    const finished = await runExecution(request(path), context);
    expect(finished.status).toBe(200);
    await expect(finished.json()).resolves.toEqual({ record: { runId: 'run_1', status: 'completed' } });

    runNowMock.mockResolvedValueOnce({ queued: receipt });
    const waits = await runExecution(request(path), context);
    expect(waits.status).toBe(202);
    await expect(waits.json()).resolves.toEqual({ queued: true, ...receipt });

    const accepted = await runExecution(request(path, { wait: false, interruptedRunId: 'run_0' }), context);
    expect(accepted.status).toBe(202);
    await expect(accepted.json()).resolves.toEqual({ queued: true, ...receipt });
    expect(queueRunNowMock).toHaveBeenCalledWith('execution_1', 'run_0');
    expect(runNowMock).toHaveBeenCalledTimes(2);
  });

  it('returns not found when the automation no longer exists', async () => {
    getMock.mockResolvedValueOnce(null);
    runNowMock.mockResolvedValueOnce({ error: 'No planned execution with id "execution_1"' });
    expect((await runExecution(request('/api/planned-executions/execution_1'), context)).status).toBe(404);
  });

  it('guards deletion of a Persona-targeted execution before mutation', async () => {
    getMock.mockResolvedValue({
      id: 'execution_1',
      flowId: 'flow_provenance',
      personaId: 'persona_jim',
    });
    assertLocalRequestMock.mockReturnValue(new Response('forbidden', { status: 403 }));

    const response = await deleteExecution(
      request('/api/planned-executions/execution_1'),
      context,
    );

    expect(response.status).toBe(403);
    expect(deleteMock).not.toHaveBeenCalled();
  });

  it('clears waiting starts, those of a Persona only from this computer, and Undo follows the same rule', async () => {
    const clear = () => clearStarts(request('/api/planned-executions/execution_1/starts'), context);
    clearStartsMock.mockResolvedValue({ cleared: 2, undoId: 'undo-1' });
    expect(await (await clear()).json()).toEqual({ cleared: 2, undoId: 'undo-1' });
    clearStartsMock.mockResolvedValue(null);
    expect((await clear()).status).toBe(404);

    const execution = { id: 'execution_1', personaId: 'persona_1' };
    getMock.mockResolvedValue(execution);
    clearStartsMock.mockClear();
    assertLocalRequestMock.mockReturnValue(new Response('forbidden', { status: 403 }));
    expect((await clear()).status).toBe(403);
    expect(clearStartsMock).not.toHaveBeenCalled();

    const undo = () => restoreTrash(request('/api/trash/undo-1/restore'), { params: Promise.resolve({ id: 'undo-1' }) });
    loadTrashItemMock.mockResolvedValue({ kind: 'automation-starts', payload: { execution, starts: [] } });
    expect((await undo()).status).toBe(403);
    assertLocalRequestMock.mockReturnValue(null);
    expect((await undo()).status).toBe(200);
    expect(restoreStartsMock).toHaveBeenCalledWith({ execution, starts: [] });
  });

  it('says for whom each automation runs, except for one that only can be read', async () => {
    const entries = [
      { execution: { id: 'old', flowId: 'flow_1' }, status: {}, lastRun: null },
      { execution: { id: 'new', flowId: 'flow_1', startedBy: 'u_anna000000000000000' }, status: {}, lastRun: null },
      { execution: { id: 'read-only', flowId: 'flow_1', personaArchived: true }, status: {}, lastRun: null },
    ];
    listMock.mockResolvedValue(entries);
    const listed = async () => (await (await listExecutions(request('/api/planned-executions'))).json()).executions;
    expect(await listed()).toEqual(entries);
    peopleOfMock.mockImplementation(startedBy => startedBy ? { runsFor: startedBy } : { needsStarter: true });
    expect(await listed()).toEqual([{ ...entries[0], needsStarter: true }, { ...entries[1], runsFor: 'u_anna000000000000000' }, entries[2]]);
  });

  it('restores or deletes the trashed automation of a Persona only from this computer', async () => {
    const trash = { params: Promise.resolve({ id: 'undo-1' }) };
    loadTrashItemMock.mockResolvedValue({ kind: 'automation', deletedAt: 5, payload: { id: 'execution_1', personaId: 'persona_1' } });
    for (const [handler, path] of [[restoreTrash, '/api/trash/undo-1/restore'], [deleteTrash, '/api/trash/undo-1']] as const) {
      assertLocalRequestMock.mockReturnValueOnce(new Response('forbidden', { status: 403 }));
      expect((await handler(request(path), trash)).status).toBe(403);
      expect(assertLocalRequestMock).toHaveBeenLastCalledWith(expect.anything(), { strictLoopback: true });
    }
    expect(restoreMock).not.toHaveBeenCalled();
    expect(deleteForGoodMock).not.toHaveBeenCalled();

    assertLocalRequestMock.mockReturnValueOnce(null);
    expect((await restoreTrash(request('/api/trash/undo-1/restore'), trash)).status).toBe(200);
    expect(restoreMock.mock.calls[0].slice(0, 2)).toEqual([{ id: 'execution_1', personaId: 'persona_1' }, 5]);

    loadTrashItemMock.mockResolvedValue(null);
    expect((await deleteTrash(request('/api/trash/undo-1'), trash)).status).toBe(404);
  });

  it('keeps the rules of what was deleted for a package and an app in the trash', async () => {
    const trash = { params: Promise.resolve({ id: 'undo-1' }) };
    const refused = async () => {
      assertLocalRequestMock.mockReset().mockReturnValue(new Response('forbidden', { status: 403 }));
      return (await deleteTrash(request('/api/trash/undo-1'), trash)).status === 403;
    };
    loadTrashItemMock.mockResolvedValue({ kind: 'flow', payload: {} });
    deleteForGoodMock.mockResolvedValue(true);
    expect(await refused()).toBe(false);
    for (const kind of ['mcp-server', 'package']) {
      loadTrashItemMock.mockResolvedValue({ kind, payload: {} });
      expect(await refused()).toBe(true);
      expect(assertLocalRequestMock).toHaveBeenCalledWith(expect.anything());
    }
    deletedWithMock.mockResolvedValueOnce([{ kind: 'automation', payload: { id: 'execution_1', personaId: 'persona_1' } }]);
    expect(await refused()).toBe(true);
    expect(assertLocalRequestMock).toHaveBeenCalledWith(expect.anything(), { strictLoopback: true });
  });

  it('filters Persona targets from remote lists without initializing or arming them', async () => {
    listMock.mockResolvedValue([
      { execution: { id: 'legacy', flowId: 'flow_legacy' }, status: {}, lastRun: null },
      {
        execution: { id: 'persona', flowId: 'flow_provenance', personaId: 'persona_jim' },
        status: {},
        lastRun: null,
      },
    ]);
    assertLocalRequestMock.mockReturnValue(new Response('forbidden', { status: 403 }));

    const response = await listExecutions(request('/api/planned-executions'));

    expect(response.status).toBe(200);
    expect((await response.json()).executions).toHaveLength(1);
    expect(ensureBackendInitializedMock).not.toHaveBeenCalled();
  });

  it('guards Persona config, history, and global scheduler mutation', async () => {
    getMock.mockResolvedValue({
      id: 'execution_1',
      flowId: 'flow_provenance',
      personaId: 'persona_jim',
    });
    listMock.mockResolvedValue([{
      execution: { id: 'execution_1', flowId: 'flow_provenance', personaId: 'persona_jim' },
      status: {},
      lastRun: null,
    }]);
    loadRunRecordsMock.mockResolvedValue([{
      runId: 'run_1',
      conversationId: 'conversation_1',
      firedAt: new Date(0).toISOString(),
      status: 'completed',
      triggerSummary: 'test',
      personaId: 'persona_jim',
      activityId: 'activity_1',
      behaviorRevisionId: 'revision_1',
    }]);
    assertLocalRequestMock.mockReturnValue(new Response('forbidden', { status: 403 }));

    expect((await getExecution(request('/api/planned-executions/execution_1'), context)).status).toBe(403);
    expect((await listExecutionRuns(request('/api/planned-executions/execution_1'), context)).status).toBe(403);
    expect((await pauseExecutions(request('/api/planned-executions', { paused: true }))).status).toBe(403);
    expect(setPausedMock).not.toHaveBeenCalled();
  });

  it.each([
    ['anonymized', { personaArchived: true, personaRetired: true }],
    ['retained tombstone', { personaId: 'persona_deleted', personaRetired: true }],
    ['corrupt empty target', { personaId: '' }],
  ])('keeps %s Persona execution evidence inside the strict control plane', async (_label, markers) => {
    const protectedExecution = {
      id: 'execution_1',
      flowId: 'legacy-flow-must-not-run',
      enabled: false,
      ...markers,
    };
    getMock.mockResolvedValue(protectedExecution);
    listMock.mockResolvedValue([{
      execution: protectedExecution,
      status: {},
      lastRun: null,
    }]);
    loadRunRecordsMock.mockResolvedValue([{
      runId: 'run_1',
      conversationId: 'conversation_1',
      firedAt: new Date(0).toISOString(),
      status: 'completed',
      triggerSummary: 'test',
      personaArchived: true,
    }]);
    assertLocalRequestMock.mockReturnValue(new Response('forbidden', { status: 403 }));

    expect((await getExecution(request('/api/planned-executions/execution_1'), context)).status).toBe(403);
    expect((await updateExecution(
      request('/api/planned-executions/execution_1', { prompt: 'changed' }),
      context,
    )).status).toBe(403);
    expect((await deleteExecution(request('/api/planned-executions/execution_1'), context)).status).toBe(403);
    expect((await runExecution(request('/api/planned-executions/execution_1'), context)).status).toBe(403);
    expect((await listExecutionRuns(request('/api/planned-executions/execution_1'), context)).status).toBe(403);
    expect((await pauseExecutions(request('/api/planned-executions', { paused: true }))).status).toBe(403);

    const listed = await listExecutions(request('/api/planned-executions'));
    expect(listed.status).toBe(200);
    expect((await listed.json()).executions).toEqual([]);
    expect(updateMock).not.toHaveBeenCalled();
    expect(deleteMock).not.toHaveBeenCalled();
    expect(runNowMock).not.toHaveBeenCalled();
    expect(setPausedMock).not.toHaveBeenCalled();
    expect(ensureBackendInitializedMock).not.toHaveBeenCalled();
  });
});
