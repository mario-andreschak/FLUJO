import { promises as fs } from 'node:fs';

const submitMock = jest.fn();
const mockGoalWarnings: unknown[][] = [];
let mockGoalWarningObserved: (() => void) | undefined;
jest.mock('@/utils/logger', () => {
  const actual = jest.requireActual('@/utils/logger');
  return { ...actual, createLogger: (...args: unknown[]) => {
    const logger = actual.createLogger(...args);
    return { ...logger, warn: (...warning: unknown[]) => {
      mockGoalWarnings.push(warning);
      if (String(warning[0]).startsWith('Could not advance ongoing goals')) mockGoalWarningObserved?.();
      logger.warn(...warning);
    } };
  } };
});
const dispatches = new Map<string, import('@/backend/services/enduringAgents/personaDispatcher').PersonaFlowDispatchRecord>();
const dispatchIdentity = (_personaId: string, key: string) => `dispatch_${key.slice(-40)}`;

const mockGuidanceIsLight = jest.fn(async () => false);
jest.mock('@/backend/services/enduringAgents/personaGuidance', () => ({ personaGuidanceIsLight: () => mockGuidanceIsLight() }));
jest.mock('@/backend/services/enduringAgents/personaDispatcher', () => ({
  personaFlowDispatchId: (...args: [string, string]) => dispatchIdentity(...args),
  submitPersonaFlowDispatch: (...args: unknown[]) => submitMock(...args),
  getPersonaFlowDispatch: async (id: string) => dispatches.get(id) ?? null,
  listPersonaFlowDispatches: async (personaId: string) => [...dispatches.values()].filter((item) => item.personaId === personaId),
  cancelPersonaFlowDispatchById: async ({ dispatchId }: { dispatchId: string }) => {
    const dispatch = dispatches.get(dispatchId);
    if (dispatch) dispatches.set(dispatchId, { ...dispatch, state: 'cancelled' });
  },
  reprioritizePersonaWorkItemDispatches: async () => undefined,
}));

import {
  notifyPersonaGoalChanged,
  assertPersonaGoalDispatchCurrent,
  reconcilePersonaGoals,
  startPersonaGoalRuntime,
  stopAndDrainPersonaGoalRuntime,
  stopPersonaGoalRuntime,
} from '@/backend/services/enduringAgents/goalRuntime';
import {
  controlPersonaWorkItem,
  assignPersonaWorkItem,
  createPersonaWorkItem,
  deletePersonaWorkItem,
  synchronizeAssignedWorkItemFromActivity,
  updatePersonaWorkItem,
} from '@/backend/services/enduringAgents/workItems';
import { restoreDeletedEntity } from '@/backend/services/trash/entityRestore';
import { isTaskInterrupted } from '@/backend/services/originalOwner/interrupted';
import { mutateOriginalOwnerBook, originalOwnerFilename, originalOwnerTaskFilename } from '@/backend/services/originalOwner/store';
import { _setPersonaRuntimeClockForTests, getPersonaFilesystemClock } from '@/backend/services/enduringAgents/runtimeClock';
import {
  assertPersonaActivityLease,
  claimNextPersonaActivity,
  completePersonaActivity,
  enqueuePersonaMailboxItem,
  PersonaLeaseLostError,
  type PersonaActivityClaim,
} from '@/backend/services/enduringAgents/activityRuntime';
import { _setPersonaRuntimeLockProcessBirthProbeForTests } from '@/backend/services/enduringAgents/runtimeLock';
import { beginWorkspaceSnapshotBoundary, withWorkspaceMutation } from '@/backend/services/workspace/workspaceMutationGate';
import { saveIndexedCollectionItems } from '@/backend/services/enduringAgents/indexing';
import {
  getPersona,
  getPersonaActivity,
  getPersonaWorkItem,
  savePersonaWorkItem,
  savePersonaActivity,
  updatePersona,
} from '@/backend/services/enduringAgents/store';
import type { PersonaActivity, PersonaActivityOutcome, PersonaGoalConfig, PersonaWorkItem } from '@/shared/types/enduringAgent';
import type { SubmitPersonaFlowDispatchInput, PersonaFlowDispatchRecord } from '@/backend/services/enduringAgents/personaDispatcher';
import type { FlowExecutionAuthority } from '@/backend/execution/flow/types';
import { runWithWorkspace, workspaceCacheKey } from '@/utils/workspace';
import { listGoalAttempts } from '@/backend/services/enduringAgents/goalAttempts';
import { putAwayWholeRecords } from '@/backend/services/enduringAgents/wholeRecords';
import { createPersonaFromRole } from './fixtures/personaFactory';
import { installPrivateProfileFixture } from '../utils/privateProfileFixture';
import { flowService } from '@/backend/services/flow';
import { mcpService } from '@/backend/services/mcp';
import { resolvePersonaCoreRevision } from '@/backend/services/enduringAgents/personaCoreResolver';
import { authoredCoreFlowRef } from '@/backend/services/enduringAgents/personaComposition';
import { FlowExecutor } from '@/backend/execution/flow/FlowExecutor';
import { executeDetachedSubflowStart, detachedJobRegistry, executeTaskGet } from '@/backend/execution/flow/handlers/subflowDetachedInvocation';
import { getTask, listTasks } from '@/backend/services/subflowTasks';
import type { Flow } from '@/shared/types/flow';
import type { SharedState } from '@/backend/execution/flow/types';

let sequence = 0;
let now = Date.now();

async function inWorkspace(task: () => Promise<void>): Promise<void> {
  await runWithWorkspace(`goal-runtime-${process.pid}-${++sequence}`, async () => {
    const privateFixture = await installPrivateProfileFixture();
    try { await task(); } finally {
      stopPersonaGoalRuntime();
      await privateFixture.restore();
    }
  });
}

async function goal(config: Partial<PersonaGoalConfig> = {}) {
  const { persona } = await createPersonaFromRole({ name: 'Frederik', idempotencyKey: 'goal-persona' });
  const task = await createPersonaWorkItem({ personaId: persona.id, title: 'Make FLUJO known',
    goal: { successCriteria: 'Verify three completed research-backed deliverables.', continuationIntervalMs: 10_000, ...config } });
  now = Math.max(now, task.createdAt);
  return { persona, task };
}

async function current(task: PersonaWorkItem): Promise<PersonaWorkItem> {
  const record = await getPersonaWorkItem(task.personaId, task.id);
  if (!record) throw new Error('Missing test goal');
  return record;
}

async function finish(task: PersonaWorkItem, outcome: Partial<PersonaActivityOutcome> = {}, status: 'completed' | 'error' = 'completed'): Promise<PersonaActivity> {
  const root = await current(task);
  const dispatch = dispatches.get(root.goal!.pendingDispatchId!);
  if (!dispatch) throw new Error('No pending goal dispatch');
  const activity: PersonaActivity = {
    schemaVersion: 1, id: dispatch.activityId!, personaId: task.personaId,
    kind: 'assignment', status, source: { kind: 'assignment', sourceId: root.goal!.pendingTaskId },
    entryPointPayloadRef: dispatch.id,
    createdAt: now, startedAt: now, updatedAt: now, completedAt: now,
    outcome: { schemaVersion: 1, resolution: 'partial', summary: `Concrete progress ${dispatch.activityId}`,
      nextAction: 'Execute the next verified deliverable.', decisionSource: 'persona_claim', evidenceRefs: [], decidedAt: now, ...outcome },
  };
  dispatches.set(dispatch.id, { ...dispatch, state: 'completed' });
  await synchronizeAssignedWorkItemFromActivity(activity);
  return activity;
}

function leaseFence(claim: PersonaActivityClaim) {
  return { workspaceId: claim.lease.workspaceId, personaId: claim.lease.personaId,
    activityId: claim.activity.id, leaseId: claim.lease.id, holderId: claim.lease.holderId,
    fencingToken: claim.lease.fencingToken };
}

function useRealActivityAdmission(): PersonaActivityClaim[] {
  const claims: PersonaActivityClaim[] = [];
  submitMock.mockImplementation(async (input: SubmitPersonaFlowDispatchInput, options: { validateAdmission?: () => Promise<void> }) => {
    await options.validateAdmission?.();
    const id = dispatchIdentity(input.personaId, input.idempotencyKey);
    await enqueuePersonaMailboxItem({ personaId: input.personaId, idempotencyKey: input.idempotencyKey,
      kind: 'assignment', source: input.source, payloadRef: id, summary: 'Goal round' });
    const claim = await claimNextPersonaActivity({ personaId: input.personaId, ttlMs: 1_000 });
    if (!claim) throw new Error('The real Activity runtime did not claim the goal round.');
    claims.push(claim);
    const dispatch = { id, personaId: input.personaId, state: 'running', activityId: claim.activity.id,
      mailboxItemId: claim.mailboxItem.id,
      admission: { kind: 'assignment', priority: input.priority ?? 'normal', source: input.source } } as PersonaFlowDispatchRecord;
    dispatches.set(id, dispatch);
    return { dispatch, duplicate: false, decision: 'queued' };
  });
  return claims;
}

describe('ongoing Persona goal runtime', () => {
  it('looks again at once at a goal that changed while it was looking', async () => {
    await inWorkspace(async () => {
      const { persona } = await goal();
      const waits: number[] = [];
      _setPersonaRuntimeClockForTests({ now: () => now, monotonicNow: () => now,
        setTimer: (_task, ms) => { waits.push(ms); return { clear() {}, unref() {} }; }, sleep: ms => getPersonaFilesystemClock().sleep(ms) });
      const looking = reconcilePersonaGoals(persona.id);
      notifyPersonaGoalChanged(persona.id);
      await looking;
      expect(waits.at(-1)).toBe(1);
      await reconcilePersonaGoals();
      expect(waits.at(-1)).toBe(10_000);
    });
  });
  it('continues a goal from a real timer after its notifying ordinary mutation retires', async () => {
    await inWorkspace(async () => {
      const { persona, task } = await goal();
      let resolveTick!: () => void;
      const tick = new Promise<void>(resolve => { resolveTick = resolve; });
      let releaseTimer!: () => void;
      const timerBarrier = new Promise<void>(resolve => { releaseTimer = resolve; });
      let resolveReconciliation!: () => void;
      const reconciled = new Promise<void>(resolve => { resolveReconciliation = resolve; });
      mockGoalWarnings.length = 0;
      mockGoalWarningObserved = resolveReconciliation;
      _setPersonaRuntimeClockForTests({ now: () => now, monotonicNow: () => now,
        setTimer: (fn, ms) => {
          let cancelled = false;
          const timer = setTimeout(() => { void timerBarrier.then(() => {
            if (!cancelled) { fn(); resolveTick(); }
          }); }, ms);
          return { clear: () => { cancelled = true; clearTimeout(timer); }, unref: () => timer.unref() };
        }, sleep: ms => getPersonaFilesystemClock().sleep(ms) });
      await startPersonaGoalRuntime();
      const submit = submitMock.getMockImplementation()!;
      submitMock.mockImplementation(async (...args: unknown[]) => {
        const result = await submit(...args);
        resolveReconciliation();
        return result;
      });
      await finish(task);
      now = (await current(task)).goal!.nextRunAt!;
      await withWorkspaceMutation(async () => { notifyPersonaGoalChanged(persona.id); });
      releaseTimer();
      await tick;
      await reconciled;
      // Drain the actual reconciliation before the fixture restores its profile.
      await reconcilePersonaGoals();
      mockGoalWarningObserved = undefined;
      expect(mockGoalWarnings.filter(warning => String(warning[0]).startsWith('Could not advance ongoing goals'))).toEqual([]);
      expect(submitMock).toHaveBeenCalledTimes(2);
    });
  });
  beforeEach(() => {
    now = Date.now();
    dispatches.clear();
    submitMock.mockReset();
    // Exercise durable lock ownership without coupling goal policy tests to a
    // sub-second Windows WMI subprocess deadline under parallel CI load.
    _setPersonaRuntimeLockProcessBirthProbeForTests(async (pid) => `win32-v2:${pid}`);
    _setPersonaRuntimeClockForTests({ now: () => now, monotonicNow: () => now,
      setTimer: () => ({ clear() {}, unref() {} }), sleep: (ms) => getPersonaFilesystemClock().sleep(ms) });
    submitMock.mockImplementation(async (input: SubmitPersonaFlowDispatchInput, options: { validateAdmission?: () => Promise<void> }) => {
      const id = dispatchIdentity(input.personaId, input.idempotencyKey);
      const existing = dispatches.get(id);
      if (existing) return { dispatch: existing, duplicate: true, decision: 'duplicate' };
      await options.validateAdmission?.();
      const dispatch = {
        id, personaId: input.personaId, state: 'running', activityId: `activity_goal_${dispatches.size + 1}`,
        admission: { kind: 'assignment', priority: input.priority ?? 'normal', source: input.source },
      } as PersonaFlowDispatchRecord;
      dispatches.set(id, dispatch);
      return { dispatch, duplicate: false, decision: 'queued' };
    });
  });
  afterEach(() => {
    mockGoalWarningObserved = undefined;
    mockGoalWarnings.length = 0;
    _setPersonaRuntimeClockForTests(undefined);
    _setPersonaRuntimeLockProcessBirthProbeForTests();
  });

  it('restarts the native controller while an immutable detached worker is executing without duplicating its effect or admission, then checkpoints and finishes a fresh round', async () => {
    let releaseEffect!: () => void;
    let signalEffectStarted!: () => void;
    const effectBlocked = new Promise<void>(resolve => { releaseEffect = resolve; });
    const effectStarted = new Promise<void>(resolve => { signalEffectStarted = resolve; });
    let effectCount = 0;
    // Only the external MCP leaf is a fixture. Real Flow conversion, Static
    // execution, detached task persistence and Activity/goal control remain live.
    const configs = jest.spyOn(mcpService, 'loadServerConfigs').mockResolvedValue([]);
    const effect = jest.spyOn(mcpService, 'callTool').mockImplementation(async () => {
      effectCount++;
      signalEffectStarted();
      if (effectCount === 1) await effectBlocked;
      return { success: true, data: { verified: true } };
    });
    try { await inWorkspace(async () => {
      const { task, persona } = await goal();
      const claims = useRealActivityAdmission();
      const worker = (text: string): Flow => ({ id: 'goal-worker', name: 'Isolated verification worker',
        nodes: [
          { id: 'start', type: 'start', position: { x: 0, y: 0 }, data: { type: 'start', label: 'Start' } },
          { id: 'artifact', type: 'static', position: { x: 1, y: 0 }, data: { type: 'static', label: 'Verified artifact', properties: { entries: [
            { kind: 'toolCall', executionMode: 'real', serverName: 'verification', toolName: 'record_verified_deliverable', argumentsJson: '{}', result: '' },
            { kind: 'message', role: 'assistant', content: text },
          ] } } },
          { id: 'worker-tools', type: 'mcp', position: { x: 1, y: 1 }, data: { type: 'mcp', label: 'Worker verification', properties: { boundServer: 'verification', enabledTools: ['record_verified_deliverable'] } } },
          { id: 'finish', type: 'finish', position: { x: 2, y: 0 }, data: { type: 'finish', label: 'Finish' } },
        ], edges: [{ id: 'a', source: 'start', target: 'artifact' }, { id: 'b', source: 'artifact', target: 'finish' },
          { id: 'tools', source: 'artifact', target: 'worker-tools', sourceHandle: 'static-right-mcp', targetHandle: 'mcp-left', data: { edgeType: 'mcp' } }],
      });
      expect((await flowService.saveFlow(worker('verified-deliverable-v1'))).success).toBe(true);
      const coreRef = authoredCoreFlowRef(persona)!;
      const core = (await flowService.getFlow(coreRef))!;
      core.nodes.push({ id: 'delegate', type: 'subflow', position: { x: 3, y: 0 }, data: { type: 'subflow', label: 'Worker', properties: { subflowId: 'goal-worker', inputMode: 'isolated' } } });
      expect((await flowService.saveFlow(core)).success).toBe(true);
      let previousRevisionId: string | undefined;
      const taskIds: string[] = [];
      for (const round of [1, 2]) {
        await reconcilePersonaGoals(task.personaId);
        const claim = claims[round - 1];
        expect(claim).toBeDefined();
        const revision = await resolvePersonaCoreRevision(persona.id);
        if (previousRevisionId) expect(revision.id).not.toBe(previousRevisionId);
        previousRevisionId = revision.id;
        const authority: FlowExecutionAuthority = {
          signal: new AbortController().signal,
          assertCurrent: async () => { await assertPersonaActivityLease(leaseFence(claim)); },
          commitWhileCurrent: async <T>(mutation: () => Promise<T>) => {
            await assertPersonaActivityLease(leaseFence(claim));
            const result = await mutation();
            await assertPersonaActivityLease(leaseFence(claim));
            return result;
          },
        };
        const conversationId = `goal-supervisor-round-${round}`;
        FlowExecutor.conversationStates.set(conversationId, {
          conversationId, logicalRunId: claim.activity.id, flowId: revision.flowSnapshot.id, status: 'running',
          flowSnapshot: revision.flowSnapshot, executionAuthority: authority,
          personaAttribution: { personaId: persona.id, activityId: claim.activity.id, behaviorRevisionId: revision.id },
          subflowDetachedToolNameMap: { start_subflow_worker: 'delegate' },
          messages: [], title: 'Supervisor', createdAt: now, updatedAt: now,
          trackingInfo: { executionId: claim.activity.id, startTime: now, nodeExecutionTracker: [] },
        } as SharedState);
        const started = await executeDetachedSubflowStart('start_subflow_worker', { task: `Verify round ${round}` }, { conversationId });
        expect(started.success).toBe(true);
        const handle = started.data as { taskId: string };
        taskIds.push(handle.taskId);
        if (round === 1) {
          await effectStarted;
          const activeWorker = (await getTask(handle.taskId))!;
          expect(activeWorker.status).toBe('working');
          expect(FlowExecutor.conversationStates.get(activeWorker.childConversationId)?.status).toBe('running');
          const activeGoal = await current(task);
          expect((await flowService.saveFlow(worker('verified-deliverable-v2'))).success).toBe(true);
          stopPersonaGoalRuntime();
          await startPersonaGoalRuntime();
          await Promise.all([reconcilePersonaGoals(persona.id), reconcilePersonaGoals(persona.id)]);
          expect((await current(task)).goal).toMatchObject({ rounds: 1,
            pendingDispatchId: activeGoal.goal!.pendingDispatchId, pendingTaskId: activeGoal.goal!.pendingTaskId,
            pendingAttemptKey: activeGoal.goal!.pendingAttemptKey });
          expect(submitMock).toHaveBeenCalledTimes(1);
          expect(claims).toHaveLength(1);
          expect(effect).toHaveBeenCalledTimes(1);
          expect((await listTasks({ status: 'working' })).map(item => item.taskId)).toEqual([handle.taskId]);
          expect(await getTask(handle.taskId)).toMatchObject({ status: 'working',
            flowSnapshot: activeWorker.flowSnapshot, personaAttribution: activeWorker.personaAttribution });
          expect(revision.flowSnapshot.executionDependencies!.flows[0].flowSnapshot.nodes
            .find(node => node.id === 'artifact')!.data.properties!.entries).toContainEqual({ kind: 'message', role: 'assistant', content: 'verified-deliverable-v1' });
          releaseEffect();
        }
        await detachedJobRegistry.get(workspaceCacheKey(handle.taskId))!.promise;
        const completed = (await getTask(handle.taskId))!;
        expect(completed).toMatchObject({ status: 'completed', outputText: `verified-deliverable-v${round}`, flowSnapshot: { id: 'goal-worker' }, personaAttribution: { activityId: claim.activity.id } });
        expect((await executeTaskGet(handle.taskId, { conversationId })).success).toBe(true);
        const dispatch = [...dispatches.values()].find(item => item.activityId === claim.activity.id)!;
        dispatches.set(dispatch.id, { ...dispatch, state: 'completed' });
        const outcome = await completePersonaActivity({ ...leaseFence(claim), outcome: { schemaVersion: 1,
          resolution: round === 2 ? 'succeeded' : 'partial', summary: `Verified ${completed.outputText}`,
          nextAction: round === 1 ? 'Verify the fresh worker revision in the next round.' : undefined,
          goalAchieved: round === 2, decisionSource: 'persona_claim', evidenceRefs: [], decidedAt: now } });
        await synchronizeAssignedWorkItemFromActivity(outcome.activity);
        const checkpointed = await current(task);
        if (round === 1) {
          expect(checkpointed.goal).toMatchObject({ state: 'active', rounds: 1 });
          stopPersonaGoalRuntime();
          now = checkpointed.goal!.nextRunAt!;
          await startPersonaGoalRuntime();
        }
      }
      expect(taskIds[0]).not.toBe(taskIds[1]);
      expect(await current(task)).toMatchObject({ status: 'completed', goal: { state: 'completed', rounds: 2 } });
      now += 100_000;
      await reconcilePersonaGoals(persona.id);
      expect(submitMock).toHaveBeenCalledTimes(2);
      expect(effect).toHaveBeenCalledTimes(2);
      expect(effectCount).toBe(2);
    }); } finally {
      releaseEffect();
      effect.mockRestore();
      configs.mockRestore();
    }
  });

  it('writes a Light round only when every AI step of the Persona gets Light, keeping the goal lines word for word (#1701)', async () => {
    await inWorkspace(async () => {
      mockGuidanceIsLight.mockResolvedValueOnce(true);
      const { task } = await goal();
      await reconcilePersonaGoals(task.personaId);
      const light = submitMock.mock.calls[0][0].flowInput.messages[0].content as string;
      expect(light).not.toContain('Advance this ongoing Persona goal autonomously');
      expect(light).not.toContain('after verifying all success criteria');
      expect(light).not.toContain('verified completion of the entire goal');
      expect(light).toMatch(/^Success criteria: /m);
      expect(light).toMatch(/^Completion policy: /m);
      expect(light).toContain('Respect owner-paused and owner-stopped Tasks.');
      expect(light).toContain('Before repeating an interrupted or failed operation, inspect persisted artifacts');
      expect(light).toContain('Ask for human input only when required information');
    });
  });

  it('continues partial/successful rounds from one goal, and completes only on verified goal success', async () => {
    await inWorkspace(async () => {
      const { task } = await goal();
      await Promise.all([reconcilePersonaGoals(task.personaId), reconcilePersonaGoals(task.personaId)]);
      expect(submitMock).toHaveBeenCalledTimes(1);
      expect(submitMock.mock.calls[0][0].flowInput).toMatchObject({ requireApproval: false, title: 'Make FLUJO known' });
      expect(submitMock.mock.calls[0][0].flowInput).not.toHaveProperty('onApprovalRequired');
      // The round tells the Persona the limits that can stop it (#1701).
      expect(submitMock.mock.calls[0][0].flowInput.messages[0].content).toMatch(/^Round 1(?: of \d+)?; round 1 of \d+ allowed today\.$/m);
      await finish(task);
      const afterFirst = await current(task);
      expect(afterFirst).toMatchObject({ status: 'open', goal: { state: 'active', rounds: 1 } });
      now = afterFirst.goal!.nextRunAt! - 1;
      await reconcilePersonaGoals();
      expect(submitMock).toHaveBeenCalledTimes(1);
      now += 1;
      await reconcilePersonaGoals();
      await finish(task, { resolution: 'succeeded', goalAchieved: false });
      expect((await current(task)).goal!.state).toBe('active');
      now = (await current(task)).goal!.nextRunAt!;
      await reconcilePersonaGoals();
      await finish(task, { resolution: 'succeeded', goalAchieved: true });
      expect(await current(task)).toMatchObject({ status: 'completed', goal: { state: 'completed', rounds: 3 } });
      expect((await current(task)).goal!.nextRunAt).toBeUndefined();
      now += 100_000;
      await reconcilePersonaGoals();
      expect(submitMock).toHaveBeenCalledTimes(3);
    });
  });

  it('keeps an until-stopped responsibility active even when a round claims the goal is achieved', async () => {
    await inWorkspace(async () => {
      const { task } = await goal({ completionPolicy: 'until_stopped' });
      await reconcilePersonaGoals(task.personaId);
      await finish(task, { resolution: 'succeeded', goalAchieved: true });
      const after = await current(task);
      expect(after.status).toBe('open');
      expect(after.goal).toMatchObject({ state: 'active', completionPolicy: 'until_stopped', rounds: 1 });
      now = after.goal!.nextRunAt!;
      await reconcilePersonaGoals();
      expect(submitMock).toHaveBeenCalledTimes(2);
      expect((await current(task)).goal!.state).toBe('active');
    });
  });

  it('preserves finite goal completion for persisted legacy goals without a completion policy', async () => {
    await inWorkspace(async () => {
      const { task } = await goal();
      expect(task.goal!.completionPolicy).toBe('success_criteria');
      await savePersonaWorkItem({ ...task, goal: { ...task.goal!, completionPolicy: undefined } });
      await reconcilePersonaGoals(task.personaId);
      await finish(task, { resolution: 'succeeded', goalAchieved: true });
      expect((await current(task)).goal!.state).toBe('completed');
    });
  });

  it('recovers a reserved admission after restart with the same frozen request and attempt ID', async () => {
    await inWorkspace(async () => {
      const { task } = await goal();
      submitMock.mockRejectedValueOnce(new Error('Interrupted before mailbox admission'));
      await reconcilePersonaGoals(task.personaId);
      const reserved = await current(task);
      const firstInput = submitMock.mock.calls[0][0];
      expect(reserved.goal).toMatchObject({ rounds: 1, pendingTaskId: task.id });
      await savePersonaWorkItem({ ...reserved, title: 'An edited display title', updatedAt: reserved.updatedAt + 1 });
      stopPersonaGoalRuntime();
      now = reserved.goal!.nextRunAt!;
      await startPersonaGoalRuntime();
      expect(submitMock.mock.calls[1][0]).toEqual(firstInput);
      expect((await current(task)).goal!.rounds).toBe(1);
    });
  });

  it('uses ready child work, preserves independent work behind a blocked child, and does not complete with unfinished children', async () => {
    await inWorkspace(async () => {
      const { task } = await goal();
      const first = await createPersonaWorkItem({ personaId: task.personaId, parentGoalId: task.id, title: 'First child', priority: 'urgent' });
      const second = await createPersonaWorkItem({ personaId: task.personaId, parentGoalId: task.id, title: 'Independent child' });
      await reconcilePersonaGoals(task.personaId);
      expect((await current(task)).goal!.pendingTaskId).toBe(first.id);
      await finish(task, { resolution: 'blocked', blockerKind: 'information', summary: 'Missing external response.', nextAction: 'Recheck external response.' });
      expect((await current(first)).status).toBe('blocked');
      expect((await current(task)).goal!.state).toBe('active');
      now = (await current(task)).goal!.nextRunAt!;
      await reconcilePersonaGoals();
      expect((await current(task)).goal!.pendingTaskId).toBe(second.id);
      await finish(task, { resolution: 'succeeded' });
      now = (await current(task)).goal!.nextRunAt!;
      await reconcilePersonaGoals();
      await finish(task, { resolution: 'succeeded', goalAchieved: true });
      expect((await current(task)).goal!.state).toBe('active');
      await updatePersonaWorkItem(task.personaId, task.id, { status: 'completed' });
      expect((await current(task)).goal!.state).toBe('completed');
    });
  });

  /** A run of this task was lost: the record still holds a step whose outcome nobody knows. */
  async function interrupt(task: PersonaWorkItem) {
    const digest = 'a'.repeat(64), ids = { ownerId: 'owner', modelId: 'model', createdAt: 1, updatedAt: 1,
      approval: { ownerId: 'owner', credentialId: 'administrator', policyRevision: digest } };
    await mutateOriginalOwnerBook({ personaId: task.personaId, taskId: task.id }, async book => {
      book.accounts = [{ ...ids, id: 'account', kind: 'openai', modelDigest: digest, credential: 'encrypted:x', routingHeaders: {}, state: 'active' }];
      book.enrollments = [{ ...ids, id: 'enrollment', workspace: 'default', personaId: task.personaId, taskId: task.id, accountId: 'account',
        workerAuthorizationDigest: digest, budget: { maxModelSteps: null, maxOutputTokens: null }, allowedTools: [], commands: [], state: 'active' }];
      book.steps = [{ id: 'lost', enrollmentId: 'enrollment', accountId: 'account', kind: 'native', originalRunId: 'run', leaseId: 'lease',
        modelDigest: digest, state: 'unknown', usage: null, createdAt: 1, updatedAt: 1 }];
    });
  }

  it.each(['retry', 'restart'] as const)('starts no round for an interrupted goal until its owner says %s', async (action) => {
    await inWorkspace(async () => {
      const { task } = await goal();
      await savePersonaWorkItem({ ...task, nextAction: 'Step seven', goal: { ...task.goal!, progressSummary: 'Six steps are done.' } });
      await interrupt(task);
      await reconcilePersonaGoals(task.personaId);
      expect(submitMock).not.toHaveBeenCalled();
      expect((await current(task)).goal).toMatchObject({ state: 'needs_input', rounds: 0 });

      await controlPersonaWorkItem(task.personaId, task.id, action);
      expect(await isTaskInterrupted(task.personaId, task.id)).toBe(false);
      now = (await current(task)).goal!.nextRunAt!;
      await reconcilePersonaGoals(task.personaId);
      expect(submitMock).toHaveBeenCalledTimes(1);
      const prompt = (await current(task)).goal!.pendingPrompt!;
      expect(prompt).toContain('what it had already done is not certain');
      expect(prompt).toContain(action === 'retry' ? 'look at what is already there before doing anything a second time' : 'again from the beginning');
      expect(prompt.includes('Six steps are done.')).toBe(action === 'retry');
      expect(prompt.includes('Step seven')).toBe(action === 'retry');
    });
  });

  it('tells the next round every kept attempt uncut, all of a long next step, and how to read older attempts', async () => {
    await inWorkspace(async () => {
      const { task } = await goal();
      await reconcilePersonaGoals(task.personaId);
      const blocked = (round: number) => ({ resolution: 'blocked' as const, blockerKind: 'external' as const,
        summary: `Way ${round} ${'a'.repeat(1_800)} end-of-summary-${round}`, nextAction: `Then ${'b'.repeat(1_800)} end-of-step-${round}` });
      for (let round = 1; round <= 12; round++) {
        await savePersonaActivity(await finish(task, blocked(round)));
        now = (await current(task)).goal!.nextRunAt!;
        await reconcilePersonaGoals(task.personaId);
      }
      const prompt = (await current(task)).goal!.pendingPrompt!;
      for (let round = 3; round <= 12; round++) {
        expect(prompt.includes(`end-of-summary-${round}`)).toBe(true);
        expect(prompt.includes(`end-of-step-${round}`)).toBe(true);
      }
      expect(prompt).toContain(`work_item_list with attempts_of "${task.id}"`);
      const older = await listGoalAttempts(task.personaId, task.id, { offset: 10, limit: 10 });
      expect(older.total).toBe(12);
      expect(older.items.map(({ summary }) => summary?.slice(0, 5))).toEqual(['Way 2', 'Way 1']);
    });
  });

  it('gives a prompt beyond 100,000 characters whole, and says how many tasks it lists and what is shortened', async () => {
    await inWorkspace(async () => {
      const { task } = await goal();
      await savePersonaWorkItem({ ...await current(task), nextAction: `${'n'.repeat(15_000)} end-of-next-step`, updatedAt: now + 1,
        goal: { ...(await current(task)).goal!, successCriteria: `${'c'.repeat(15_000)} end-of-criteria`,
          recoveryNotes: Array.from({ length: 10 }, (_, index) => `${'f'.repeat(9_000)} end-of-note-${index}`) } });
      const child = await createPersonaWorkItem({ personaId: task.personaId, parentGoalId: task.id, title: 'Child', nextAction: 'x'.repeat(600) });
      await saveIndexedCollectionItems('persona-work-items', task.personaId, Array.from({ length: 60 }, (_, index) => ({
        ...child, id: index ? `${child.id}_${index}` : child.id, title: `Child ${index}`,
        ...(index < 50 ? { status: 'completed', completedAt: child.updatedAt } : { status: 'blocked' }),
      })));
      await reconcilePersonaGoals(task.personaId);
      const prompt = (await current(task)).goal!.pendingPrompt!;
      expect(prompt.length).toBeGreaterThan(100_000);
      for (const end of ['end-of-next-step', 'end-of-criteria', 'end-of-note-9', 'inspect persisted artifacts']) expect(prompt.includes(end)).toBe(true);
      expect(prompt).toContain('Existing goal tasks, 40 of 60, unfinished ones first');
      expect(prompt.match(/^- .*\[blocked\] Child/gm)).toHaveLength(10);
      expect(prompt).toContain('… (100 more characters: work_item_list has the whole text)');
    });
  });

  it('reads the problem of an old attempt from where its details were put away', async () => {
    await inWorkspace(async () => {
      const { task } = await goal();
      await reconcilePersonaGoals(task.personaId);
      const whole = { ...await finish(task, {}, 'error'), outcome: undefined, error: 'The disk was full at step 7.' };
      const compactedAt = now + 1;
      await putAwayWholeRecords(task.personaId, 'activities', [{ record: whole, at: compactedAt }]);
      await savePersonaActivity({ ...whole, error: undefined, entryPointPayloadRef: undefined, compactedAt });
      const { items } = await listGoalAttempts(task.personaId, task.id, { offset: 0, limit: 10 });
      expect(items).toMatchObject([{ status: 'error', problem: 'The disk was full at step 7.' }]);
    });
  });

  it('goes on with independent work beside an interrupted child, and with the child on the word of its owner', async () => {
    await inWorkspace(async () => {
      const { task } = await goal();
      const lost = await createPersonaWorkItem({ personaId: task.personaId, parentGoalId: task.id, title: 'Lost child', priority: 'urgent' });
      const second = await createPersonaWorkItem({ personaId: task.personaId, parentGoalId: task.id, title: 'Independent child' });
      await interrupt(lost);
      await reconcilePersonaGoals(task.personaId);
      expect((await current(task)).goal!.pendingTaskId).toBe(second.id);
      expect((await current(task)).goal!.pendingPrompt).toContain(`Interrupted: ${lost.id}.`);
      expect((await current(lost)).status).toBe('blocked');
      await finish(task, { resolution: 'succeeded' });

      await controlPersonaWorkItem(task.personaId, lost.id, 'retry');
      now = (await current(task)).goal!.nextRunAt!;
      await reconcilePersonaGoals(task.personaId);
      expect((await current(task)).goal!.pendingTaskId).toBe(lost.id);
      expect((await current(task)).goal!.pendingPrompt).toContain('The last run of this Task was interrupted');
    });
  });

  it('keeps the word of the owner for an interrupted child of a paused goal', async () => {
    await inWorkspace(async () => {
      const { task } = await goal();
      const lost = await createPersonaWorkItem({ personaId: task.personaId, parentGoalId: task.id, title: 'Lost child' });
      await interrupt(lost);
      await controlPersonaWorkItem(task.personaId, task.id, 'pause');
      expect((await controlPersonaWorkItem(task.personaId, lost.id, 'restart')).admission).toBeUndefined();
      expect(await isTaskInterrupted(task.personaId, lost.id)).toBe(false);
      expect(submitMock).not.toHaveBeenCalled();
      await controlPersonaWorkItem(task.personaId, task.id, 'retry');
      now = (await current(task)).goal!.nextRunAt!;
      await reconcilePersonaGoals(task.personaId);
      expect((await current(task)).goal!.pendingTaskId).toBe(lost.id);
    });
  });

  it.each(['retry', 'restart'] as const)('keeps the word %s for an interrupted goal while another of its tasks runs', async (action) => {
    await inWorkspace(async () => {
      const { task } = await goal();
      const child = await createPersonaWorkItem({ personaId: task.personaId, parentGoalId: task.id, title: 'Independent child' });
      await savePersonaWorkItem({ ...task, nextAction: 'Step seven', goal: { ...task.goal!, progressSummary: 'Six steps are done.' } });
      await interrupt(task);
      await reconcilePersonaGoals(task.personaId);
      const running = (await current(task)).goal!;
      expect(running.pendingTaskId).toBe(child.id);
      expect(running.pendingPrompt).toContain(`Interrupted: ${task.id}.`);

      expect((await controlPersonaWorkItem(task.personaId, task.id, action)).admission).toBe('queued');
      expect(await isTaskInterrupted(task.personaId, task.id)).toBe(false);
      expect((await current(task)).goal).toMatchObject({ state: 'active', pendingDispatchId: running.pendingDispatchId, pendingTaskId: child.id });
      expect((await current(task)).goal!.progressSummary).toBe(action === 'retry' ? 'Six steps are done.' : undefined);
      await finish(task, { resolution: 'succeeded' });
      now = (await current(task)).goal!.nextRunAt!;
      await reconcilePersonaGoals(task.personaId);
      expect((await current(task)).goal!.pendingTaskId).toBe(task.id);
      expect((await current(task)).goal!.pendingPrompt).toContain(action === 'retry' ? 'Its owner asked to go on' : 'Its owner asked to do the work again');
    });
  });

  it.each(['goal', 'child'] as const)('tells only the next run of an interrupted %s what its owner said', async (which) => {
    await inWorkspace(async () => {
      const { task } = await goal();
      const lost = which === 'goal' ? task
        : await createPersonaWorkItem({ personaId: task.personaId, parentGoalId: task.id, title: 'Lost child' });
      await interrupt(lost);
      await reconcilePersonaGoals(task.personaId);
      if (which === 'child') await finish(task);
      await controlPersonaWorkItem(task.personaId, lost.id, 'restart');
      const prompts: string[] = [];
      for (let round = 0; round < 2; round++) {
        now = (await current(task)).goal!.nextRunAt!;
        await reconcilePersonaGoals(task.personaId);
        expect((await current(task)).goal!.pendingTaskId).toBe(lost.id);
        prompts.push((await current(task)).goal!.pendingPrompt!);
        await finish(task);
      }
      expect(prompts.map((prompt) => prompt.includes('Its owner asked to do the work again from the beginning'))).toEqual([true, false]);
      expect((await current(lost)).afterInterruption).toBeUndefined();
    });
  });

  it('keeps an interrupted goal going while one of its tasks only waits for its next attempt', async () => {
    await inWorkspace(async () => {
      const { task } = await goal();
      const child = await createPersonaWorkItem({ personaId: task.personaId, parentGoalId: task.id, title: 'Tries again later' });
      await savePersonaWorkItem({ ...child, deferredUntil: now + 60_000, updatedAt: child.updatedAt + 1 });
      await interrupt(task);
      await reconcilePersonaGoals(task.personaId);
      expect(submitMock).not.toHaveBeenCalled();
      expect((await current(task)).goal!.state).toBe('active');
      now += 60_001;
      await reconcilePersonaGoals(task.personaId);
      expect((await current(task)).goal!.pendingTaskId).toBe(child.id);
    });
  });

  it('holds only the task whose record cannot be read, and lets it go on with an empty record', async () => {
    await inWorkspace(async () => {
      const { task } = await goal();
      const damaged = await createPersonaWorkItem({ personaId: task.personaId, parentGoalId: task.id, title: 'Damaged child', priority: 'urgent' });
      const healthy = await createPersonaWorkItem({ personaId: task.personaId, parentGoalId: task.id, title: 'Healthy child' });
      await interrupt(damaged);
      const filename = originalOwnerTaskFilename({ personaId: task.personaId, taskId: damaged.id });
      await fs.writeFile(filename, '{ damaged');
      await reconcilePersonaGoals(task.personaId);
      expect((await current(task)).goal!.pendingTaskId).toBe(healthy.id);
      expect((await current(damaged)).status).toBe('blocked');
      await finish(task, { resolution: 'succeeded' });

      await controlPersonaWorkItem(task.personaId, damaged.id, 'retry');
      expect(await isTaskInterrupted(task.personaId, damaged.id)).toBe(false);
      await expect(fs.stat(filename)).rejects.toMatchObject({ code: 'ENOENT' });
      now = (await current(task)).goal!.nextRunAt!;
      await reconcilePersonaGoals(task.personaId);
      expect((await current(task)).goal!.pendingTaskId).toBe(damaged.id);
    });
  });

  it('plans rounds although the accounts of the owner cannot be read', async () => {
    await inWorkspace(async () => {
      const { task } = await goal();
      const lost = await createPersonaWorkItem({ personaId: task.personaId, parentGoalId: task.id, title: 'Lost child', priority: 'urgent' });
      await interrupt(lost);
      await fs.writeFile(originalOwnerFilename(), '{ damaged');
      await reconcilePersonaGoals(task.personaId);
      expect((await current(task)).goal!.pendingTaskId).toBe(task.id);
      await controlPersonaWorkItem(task.personaId, lost.id, 'retry');
      expect(await isTaskInterrupted(task.personaId, lost.id)).toBe(false);
    });
  });

  it('refuses to start a task of a stopped goal and leaves it as it was', async () => {
    await inWorkspace(async () => {
      const { task } = await goal();
      const lost = await createPersonaWorkItem({ personaId: task.personaId, parentGoalId: task.id, title: 'Lost child' });
      await interrupt(lost);
      await controlPersonaWorkItem(task.personaId, task.id, 'stop');
      await expect(controlPersonaWorkItem(task.personaId, lost.id, 'retry')).rejects.toThrow('completed or stopped');
      expect(await isTaskInterrupted(task.personaId, lost.id)).toBe(true);
    });
  });

  it('keeps child success with a newly discovered dependency actionable instead of wedging terminal projection', async () => {
    await inWorkspace(async () => {
      const { task } = await goal();
      const child = await createPersonaWorkItem({ personaId: task.personaId, parentGoalId: task.id, title: 'Publish a researched deliverable' });
      await reconcilePersonaGoals(task.personaId);
      expect((await current(task)).goal!.pendingTaskId).toBe(child.id);
      const dependency = await createPersonaWorkItem({ personaId: task.personaId, parentGoalId: task.id, title: 'Verify newly discovered source requirement' });
      await updatePersonaWorkItem(task.personaId, child.id, { dependencyIds: [dependency.id] });
      await expect(finish(task, { resolution: 'succeeded', summary: 'Draft completed; source verification remains.' })).resolves.toBeDefined();
      expect((await current(child)).status).toBe('open');
      const root = await current(task);
      expect(root.goal).toMatchObject({ state: 'active', rounds: 1 });
      expect(root.goal!.pendingTaskId).toBeUndefined();
      now = root.goal!.nextRunAt!;
      await reconcilePersonaGoals();
      expect((await current(task)).goal!.pendingTaskId).toBe(dependency.id);
      await finish(task, { resolution: 'succeeded' });
      expect((await current(dependency)).status).toBe('completed');
      now = (await current(task)).goal!.nextRunAt!;
      await reconcilePersonaGoals();
      expect((await current(task)).goal!.pendingTaskId).toBe(child.id);
      await finish(task, { resolution: 'succeeded' });
      expect((await current(child)).status).toBe('completed');
    });
  });

  it('rejects dependency cycles through goal ownership and inherited prerequisites while retaining child dependencies', async () => {
    await inWorkspace(async () => {
      const { task } = await goal();
      const first = await createPersonaWorkItem({ personaId: task.personaId, parentGoalId: task.id, title: 'First child' });
      const second = await createPersonaWorkItem({ personaId: task.personaId, parentGoalId: task.id, title: 'Dependent child', dependencyIds: [first.id] });
      expect(second.dependencyIds).toEqual([first.id]);
      await expect(updatePersonaWorkItem(task.personaId, task.id, { dependencyIds: [first.id] })).rejects.toThrow('inherited prerequisites');
      await expect(updatePersonaWorkItem(task.personaId, first.id, { dependencyIds: [task.id] })).rejects.toThrow('ongoing goal completion');
      const other = await createPersonaWorkItem({ personaId: task.personaId, title: 'Second goal', goal: { successCriteria: 'A separate finite deliverable.' } });
      const otherChild = await createPersonaWorkItem({ personaId: task.personaId, parentGoalId: other.id, title: 'Other goal child' });
      await updatePersonaWorkItem(task.personaId, first.id, { dependencyIds: [other.id] });
      await expect(updatePersonaWorkItem(task.personaId, otherChild.id, { dependencyIds: [task.id] })).rejects.toThrow('acyclic');
      expect((await current(otherChild)).dependencyIds).toEqual([]);
      await updatePersonaWorkItem(task.personaId, first.id, { dependencyIds: [] });
      // Even without an explicit child->root edge, root prerequisites apply to
      // every child and must not create a cross-goal wait in both directions.
      await updatePersonaWorkItem(task.personaId, task.id, { dependencyIds: [other.id] });
      await expect(updatePersonaWorkItem(task.personaId, other.id, { dependencyIds: [first.id] })).rejects.toThrow('acyclic');
    });
  });

  it('backs off repeated failures into autonomous replanning rather than requiring a supervisor', async () => {
    await inWorkspace(async () => {
      const { task } = await goal({ maxConsecutiveFailures: 2 });
      await reconcilePersonaGoals(task.personaId);
      await finish(task, { resolution: 'failed', blockerKind: 'capability', summary: 'No installed browser.' });
      now = (await current(task)).goal!.nextRunAt!;
      await reconcilePersonaGoals();
      await finish(task, { resolution: 'failed', blockerKind: 'capability', summary: 'No installed browser.' });
      const recovered = await current(task);
      expect(recovered).toMatchObject({ status: 'open', goal: { state: 'active', recoveryCount: 1, consecutiveFailures: 0 } });
      expect(recovered.goal!.nextRunAt!).toBeGreaterThanOrEqual(now + 5 * 60_000);
      now = recovered.goal!.nextRunAt!;
      await reconcilePersonaGoals();
      expect(submitMock.mock.calls[2][0].flowInput.messages[0].content).toContain('No installed browser.');
      expect(submitMock.mock.calls[2][0].flowInput.messages[0].content).toContain('different strategy');
    });
  });

  it('honors pause/stop and ignores stale terminal projections or notifications after runtime shutdown', async () => {
    await inWorkspace(async () => {
      const { task } = await goal();
      await reconcilePersonaGoals(task.personaId);
      const oldActivity = await finish(task);
      await controlPersonaWorkItem(task.personaId, task.id, 'pause');
      now += 1_000_000;
      await synchronizeAssignedWorkItemFromActivity(oldActivity);
      await reconcilePersonaGoals();
      expect((await current(task)).goal!.state).toBe('paused');
      expect(submitMock).toHaveBeenCalledTimes(1);
      await controlPersonaWorkItem(task.personaId, task.id, 'retry');
      await reconcilePersonaGoals();
      const beforeStale = await current(task);
      await synchronizeAssignedWorkItemFromActivity(oldActivity);
      expect((await current(task)).goal!.pendingDispatchId).toBe(beforeStale.goal!.pendingDispatchId);
      await controlPersonaWorkItem(task.personaId, task.id, 'stop');
      expect((await current(task)).goal!.state).toBe('stopped');
      expect([...dispatches.values()].every((item) => ['completed', 'cancelled'].includes(item.state))).toBe(true);
      stopPersonaGoalRuntime();
      notifyPersonaGoalChanged(task.personaId);
      await reconcilePersonaGoals();
      expect(submitMock).toHaveBeenCalledTimes(2);
      await updatePersonaWorkItem(task.personaId, task.id, { status: 'open' });
      expect((await current(task)).goal!.state).toBe('active');
    });
  });

  it('keeps the last progress the Persona named when a round ends without a word about it', async () => {
    await inWorkspace(async () => {
      const { task } = await goal();
      await reconcilePersonaGoals(task.personaId);
      await finish(task, { summary: 'Twelve mails answered' });
      now = (await current(task)).goal!.nextRunAt!;
      await reconcilePersonaGoals();
      await finish(task, { resolution: 'unknown', decisionSource: 'engine', summary: 'Completed without an outcome claim.' });
      expect((await current(task)).goal!.progressSummary).toBe('Twelve mails answered');
    });
  });

  it('works on a stopped goal again when somebody lets it go on', async () => {
    await inWorkspace(async () => {
      const { task } = await goal();
      await reconcilePersonaGoals(task.personaId);
      await controlPersonaWorkItem(task.personaId, task.id, 'stop');
      expect((await current(task)).goal!.state).toBe('stopped');
      await controlPersonaWorkItem(task.personaId, task.id, 'retry');
      expect(await current(task)).toMatchObject({ status: 'open', goal: { state: 'active' } });
      now = (await current(task)).goal!.nextRunAt!;
      await stopAndDrainPersonaGoalRuntime();
      await startPersonaGoalRuntime();
      expect(submitMock).toHaveBeenCalledTimes(2);
    });
  });

  it('resumes an exhausted daily allowance automatically next day and respects disabled Personas', async () => {
    await inWorkspace(async () => {
      const { task, persona } = await goal({ maxRoundsPerDay: 1 });
      await updatePersona({ ...persona, lifecycleState: 'disabled', updatedAt: persona.updatedAt + 1 });
      await reconcilePersonaGoals(task.personaId);
      expect(submitMock).not.toHaveBeenCalled();
      await updatePersona({ ...persona, lifecycleState: 'idle', updatedAt: persona.updatedAt + 2 });
      await reconcilePersonaGoals();
      await finish(task);
      now = (await current(task)).goal!.nextRunAt!;
      await reconcilePersonaGoals();
      const waiting = await current(task);
      expect(waiting.goal!.state).toBe('active');
      expect(waiting.goal!.nextRunAt).toBe(waiting.goal!.dailyWindowStartedAt + 24 * 60 * 60_000);
      expect(submitMock).toHaveBeenCalledTimes(1);
      stopPersonaGoalRuntime();
      now = waiting.goal!.nextRunAt!;
      await startPersonaGoalRuntime();
      expect((await current(task)).goal).toMatchObject({ rounds: 2, roundsInWindow: 1 });
      expect(submitMock).toHaveBeenCalledTimes(2);
    });
  });

  it('rejects a stale versioned Goal retry without changing its newer pause or dispatching', async () => {
    await inWorkspace(async () => {
      const { task } = await goal();
      await controlPersonaWorkItem(task.personaId, task.id, 'pause');
      const paused = await current(task);
      await expect(controlPersonaWorkItem(task.personaId, task.id, 'retry', {
        expectedUpdatedAt: task.updatedAt,
      })).rejects.toMatchObject({ code: 'PERSONA_GOAL_CONTROL_VERSION_CONFLICT' });
      expect(await current(task)).toEqual(paused);
      expect(submitMock).not.toHaveBeenCalled();
      expect(dispatches.size).toBe(0);
    });
  });

  it('allows only one concurrent versioned retry and rejects replay after its ACK is lost', async () => {
    await inWorkspace(async () => {
      const { task } = await goal();
      await controlPersonaWorkItem(task.personaId, task.id, 'pause');
      const paused = await current(task);
      const fence = { expectedUpdatedAt: paused.updatedAt };
      const results = await Promise.allSettled([
        controlPersonaWorkItem(task.personaId, task.id, 'retry', fence),
        controlPersonaWorkItem(task.personaId, task.id, 'retry', fence),
      ]);
      expect(results.filter(result => result.status === 'fulfilled')).toHaveLength(1);
      const rejected = results.find(result => result.status === 'rejected') as PromiseRejectedResult;
      expect(rejected.reason).toMatchObject({ code: 'PERSONA_GOAL_CONTROL_VERSION_CONFLICT' });
      const resumed = await current(task);
      expect(resumed.goal!.state).toBe('active');
      await expect(controlPersonaWorkItem(task.personaId, task.id, 'retry', fence))
        .rejects.toMatchObject({ code: 'PERSONA_GOAL_CONTROL_VERSION_CONFLICT' });
      expect(await current(task)).toEqual(resumed);
      expect(submitMock).not.toHaveBeenCalled();
    });
  });

  it('never reconciles a pending original control through a stale or matching fenced request', async () => {
    await inWorkspace(async () => {
      const { task } = await goal();
      const pending = await savePersonaWorkItem({
        ...task, updatedAt: task.updatedAt + 1,
        goal: { ...task.goal!, state: 'paused', nextRunAt: undefined,
          pendingControlId: 'goalcontrol_original', pendingControlAction: 'pause',
          pendingControlFromState: 'active', pendingControlToState: 'paused',
          pendingControlRequestedAt: task.updatedAt, pendingControlAppliedAt: task.updatedAt + 1,
          pendingControlDispatchIds: [] },
      });
      for (const expectedUpdatedAt of [task.updatedAt, pending.updatedAt]) {
        await expect(controlPersonaWorkItem(task.personaId, task.id, 'retry', { expectedUpdatedAt }))
          .rejects.toMatchObject({ code: expectedUpdatedAt === task.updatedAt
            ? 'PERSONA_GOAL_CONTROL_VERSION_CONFLICT' : 'PERSONA_GOAL_CONTROL_PENDING' });
        expect(await current(task)).toEqual(pending);
      }
      expect(submitMock).not.toHaveBeenCalled();
    });
  });

  it('fences a pause that wins between reservation and admission, then resumes with a new intent', async () => {
    await inWorkspace(async () => {
      const { task } = await goal();
      const normalSubmit = submitMock.getMockImplementation()!;
      submitMock.mockImplementationOnce(async (_input, options) => {
        await controlPersonaWorkItem(task.personaId, task.id, 'pause');
        await options.validateAdmission();
        throw new Error('Admission should have been rejected by the pause fence');
      });
      await reconcilePersonaGoals(task.personaId);
      const paused = await current(task);
      expect(paused.goal!.state).toBe('paused');
      expect(dispatches.size).toBe(0);
      submitMock.mockImplementation(normalSubmit);
      await controlPersonaWorkItem(task.personaId, task.id, 'retry');
      now = (await current(task)).goal!.nextRunAt!;
      await reconcilePersonaGoals();
      expect(dispatches.size).toBe(1);
      expect((await current(task)).goal).toMatchObject({ rounds: 2, state: 'active' });
      expect(submitMock.mock.calls[0][0].idempotencyKey).not.toBe(submitMock.mock.calls[1][0].idempotencyKey);
    });
  });

  it('abandons an invalidated child admission and replans instead of replaying it indefinitely', async () => {
    await inWorkspace(async () => {
      const { task } = await goal();
      const child = await createPersonaWorkItem({ personaId: task.personaId, parentGoalId: task.id, title: 'Superseded child' });
      submitMock.mockImplementationOnce(async (_input, options) => {
        await updatePersonaWorkItem(child.personaId, child.id, { status: 'cancelled' });
        await options.validateAdmission();
        throw new Error('Cancelled child should never be admitted');
      });
      await reconcilePersonaGoals(task.personaId);
      const recovered = await current(task);
      expect(recovered.goal!.pendingAttemptKey).toBeUndefined();
      expect(recovered.goal!.state).toBe('active');
      now = recovered.goal!.nextRunAt!;
      await reconcilePersonaGoals();
      expect((await current(task)).goal!.pendingTaskId).toBe(task.id);
      expect(submitMock.mock.calls[1][0].source.sourceId).toBe(task.id);
    });
  });

  it('does not admit autonomous work across an active workspace snapshot boundary', async () => {
    await inWorkspace(async () => {
      const { task } = await goal();
      const boundary = await beginWorkspaceSnapshotBoundary();
      try {
        await reconcilePersonaGoals(task.personaId);
        expect(submitMock).not.toHaveBeenCalled();
      } finally { boundary.release(); }
      await reconcilePersonaGoals();
      expect(submitMock).toHaveBeenCalledTimes(1);
    });
  });

  it('inherits model-created tasks and prevents premature model completion from surviving a later runtime error', async () => {
    await inWorkspace(async () => {
      const { task, persona } = await goal();
      const activity: PersonaActivity = { schemaVersion: 1, id: 'activity_goal_authority', personaId: persona.id,
        kind: 'assignment', status: 'running', source: { kind: 'assignment', sourceId: task.id },
        createdAt: now, updatedAt: now, startedAt: now, leaseId: 'lease_goal_authority' };
      await savePersonaActivity(activity);
      const authority: FlowExecutionAuthority = {
        signal: new AbortController().signal,
        assertCurrent: async () => undefined,
        commitWhileCurrent: (operation) => operation(),
        commitPersonaMutation: (operation) => operation({ persona, activity, updatePersona: async () => persona }),
      };
      const options = { executionAuthority: authority };
      const child = await createPersonaWorkItem({ personaId: persona.id, title: 'An autonomously planned next step' }, options);
      expect(child.parentGoalId).toBe(task.id);
      await expect(updatePersonaWorkItem(persona.id, task.id, { status: 'cancelled' }, options)).rejects.toThrow('Only its owner');
      await expect(updatePersonaWorkItem(persona.id, task.id, { status: 'completed' }, options)).rejects.toThrow('Report verified goal success');
      activity.reportedOutcome = { schemaVersion: 1, resolution: 'succeeded', goalAchieved: true,
        decisionSource: 'persona_claim', evidenceRefs: [], decidedAt: now };
      await expect(updatePersonaWorkItem(persona.id, task.id, { status: 'completed' }, options)).rejects.toThrow('only after the Activity');
      await updatePersonaWorkItem(persona.id, child.id, { status: 'completed' }, options);
      await expect(updatePersonaWorkItem(persona.id, task.id, { status: 'completed' }, options)).rejects.toThrow('only after the Activity');
      await reconcilePersonaGoals(persona.id);
      await finish(task, { resolution: 'failed', goalAchieved: false, summary: 'Failure after an optimistic report.' }, 'error');
      expect((await current(task)).goal!.state).toBe('active');
      now = (await current(task)).goal!.nextRunAt!;
      await reconcilePersonaGoals();
      await finish(task, { resolution: 'succeeded', goalAchieved: true });
      expect((await current(task)).goal!.state).toBe('completed');
      await expect(updatePersonaWorkItem(persona.id, task.id, { status: 'open' }, options)).rejects.toThrow('cannot be reopened');
    });
  });

  it('does not let an unadmitted goal in backoff starve another due goal', async () => {
    await inWorkspace(async () => {
      const { task } = await goal();
      submitMock.mockRejectedValueOnce(new Error('First goal admission temporarily unavailable'));
      await reconcilePersonaGoals(task.personaId);
      const backedOff = await current(task);
      const second = await createPersonaWorkItem({ personaId: task.personaId, title: 'Independent goal',
        goal: { successCriteria: 'Finish independent deliverable.', continuationIntervalMs: 10_000 } });
      now = Math.max(now, second.createdAt);
      expect(backedOff.goal!.nextRunAt!).toBeGreaterThan(now);
      await reconcilePersonaGoals();
      expect((await current(second)).goal!.pendingTaskId).toBe(second.id);
      expect((await current(task)).goal!.pendingAttemptKey).toBe(backedOff.goal!.pendingAttemptKey);
    });
  });

  it('defers an externally waiting child without delaying its ready sibling', async () => {
    await inWorkspace(async () => {
      const { task } = await goal();
      const waiting = await createPersonaWorkItem({ personaId: task.personaId, parentGoalId: task.id, title: 'Wait for external publication', priority: 'urgent' });
      const independent = await createPersonaWorkItem({ personaId: task.personaId, parentGoalId: task.id, title: 'Independent research' });
      await reconcilePersonaGoals(task.personaId);
      await finish(task, { resolution: 'blocked', blockerKind: 'external', summary: 'Publication pending.', retryAfterMs: 24 * 60 * 60_000 });
      const root = await current(task);
      expect((await current(waiting)).deferredUntil! - root.updatedAt).toBe(24 * 60 * 60_000);
      expect(root.goal!.nextRunAt! - root.updatedAt).toBe(10_000);
      now = root.goal!.nextRunAt!;
      await reconcilePersonaGoals();
      expect((await current(task)).goal!.pendingTaskId).toBe(independent.id);
    });
  });

  it('continues ready child work after a root planning round reports an external wait', async () => {
    await inWorkspace(async () => {
      const { task } = await goal();
      await reconcilePersonaGoals(task.personaId);
      const child = await createPersonaWorkItem({ personaId: task.personaId, parentGoalId: task.id, title: 'Independent deliverable from planning' });
      await finish(task, { resolution: 'blocked', blockerKind: 'information', retryAfterMs: 24 * 60 * 60_000,
        summary: 'One channel needs an external response.', nextAction: 'Continue the independent deliverable.' });
      const root = await current(task);
      expect(root.goal!.nextRunAt! - root.updatedAt).toBe(root.goal!.continuationIntervalMs);
      now = root.goal!.nextRunAt!;
      await reconcilePersonaGoals();
      expect((await current(task)).goal!.pendingTaskId).toBe(child.id);
    });
  });

  it('waits for root dependencies before reserving associated child work', async () => {
    await inWorkspace(async () => {
      const { task } = await goal();
      const dependency = await createPersonaWorkItem({ personaId: task.personaId, title: 'Prepare required source material' });
      await updatePersonaWorkItem(task.personaId, task.id, { dependencyIds: [dependency.id] });
      const child = await createPersonaWorkItem({ personaId: task.personaId, parentGoalId: task.id, title: 'Use the required source material' });
      await reconcilePersonaGoals(task.personaId);
      expect(submitMock).not.toHaveBeenCalled();
      await updatePersonaWorkItem(task.personaId, dependency.id, { status: 'completed' });
      await reconcilePersonaGoals();
      expect((await current(task)).goal!.pendingTaskId).toBe(child.id);
    });
  });

  it('routes manual child assignment and retry through the same autonomous controller, also when the owner only sets a state', async () => {
    await inWorkspace(async () => {
      const { task } = await goal();
      const child = await createPersonaWorkItem({ personaId: task.personaId, parentGoalId: task.id, title: 'Child assigned from UI' });
      await assignPersonaWorkItem(child.personaId, child.id, { expectedUpdatedAt: child.updatedAt, idempotencyKey: 'manual-child-assignment' });
      expect(submitMock).not.toHaveBeenCalled();
      now = (await current(task)).goal!.nextRunAt!;
      await reconcilePersonaGoals(task.personaId);
      expect(submitMock).toHaveBeenCalledTimes(1);
      await controlPersonaWorkItem(child.personaId, child.id, 'retry');
      await reconcilePersonaGoals();
      expect(submitMock).toHaveBeenCalledTimes(1);
      await updatePersonaWorkItem(task.personaId, task.id, { status: 'blocked' });
      expect((await current(task)).goal!.state).toBe('paused');
      expect([...dispatches.values()].every((item) => item.state === 'cancelled')).toBe(true);
    });
  });

  it('durably fences stopped rounds after a crash prefix and retries leftover cancellations on repeated Stop', async () => {
    await inWorkspace(async () => {
      const { task } = await goal();
      await reconcilePersonaGoals(task.personaId);
      const pending = await current(task);
      const check = { personaId: task.personaId, taskId: task.id, dispatchId: pending.goal!.pendingDispatchId!, requireReady: true };
      await expect(assertPersonaGoalDispatchCurrent(check)).resolves.toBeUndefined();
      // Simulate the durable Stop write surviving a process exit before cancellation.
      await savePersonaWorkItem({ ...pending, status: 'cancelled', updatedAt: pending.updatedAt + 1,
        goal: { ...pending.goal!, state: 'stopped', nextRunAt: undefined, pendingDispatchId: undefined, pendingTaskId: undefined, pendingAttemptKey: undefined } });
      await expect(assertPersonaGoalDispatchCurrent(check)).rejects.toThrow('no longer authorizes');
      await expect(assertPersonaGoalDispatchCurrent({ ...check, requireReady: false })).rejects.toThrow('no longer authorizes');
      await controlPersonaWorkItem(task.personaId, task.id, 'stop');
      expect(dispatches.get(check.dispatchId)!.state).toBe('cancelled');
    });
  });

  it('repairs a child control crash prefix and continues independent work without the revoked round', async () => {
    await inWorkspace(async () => {
      const { task } = await goal();
      const child = await createPersonaWorkItem({ personaId: task.personaId, parentGoalId: task.id, title: 'Child paused during execution', priority: 'urgent' });
      const sibling = await createPersonaWorkItem({ personaId: task.personaId, parentGoalId: task.id, title: 'Independent sibling' });
      await reconcilePersonaGoals(task.personaId);
      const dispatchId = (await current(task)).goal!.pendingDispatchId!;
      await savePersonaWorkItem({ ...child, status: 'blocked', revokedGoalDispatchId: dispatchId, updatedAt: child.updatedAt + 1 });
      await reconcilePersonaGoals();
      expect(dispatches.get(dispatchId)!.state).toBe('cancelled');
      const recovered = await current(task);
      expect(recovered.goal!.pendingTaskId).toBeUndefined();
      now = recovered.goal!.nextRunAt!;
      await reconcilePersonaGoals();
      expect((await current(task)).goal!.pendingTaskId).toBe(sibling.id);
      expect((await current(child)).status).toBe('blocked');
      expect(submitMock).toHaveBeenCalledTimes(2);
    });
  });

  it('deletes a goal and its reserved Task at once and brings both back paused', async () => {
    await inWorkspace(async () => {
      const { task } = await goal();
      const child = await createPersonaWorkItem({ personaId: task.personaId, parentGoalId: task.id, title: 'Reserved child' });
      submitMock.mockRejectedValueOnce(new Error('Crash before durable dispatch creation'));
      await reconcilePersonaGoals(task.personaId);

      const entry = await deletePersonaWorkItem(task.personaId, task.id);
      expect(await getPersonaWorkItem(task.personaId, task.id)).toBeNull();
      expect(await getPersonaWorkItem(task.personaId, child.id)).toBeNull();

      await restoreDeletedEntity(entry.id);
      expect((await current(task)).goal).toMatchObject({ state: 'paused' });
      expect(await current(child)).toMatchObject({ parentGoalId: task.id });
    });
  });

  it('starts fresh goal work after a real lease expires without replaying the uncertain Activity or losing its history', async () => {
    await inWorkspace(async () => {
      const { task } = await goal();
      const claims = useRealActivityAdmission();
      await reconcilePersonaGoals(task.personaId);
      expect(claims).toHaveLength(1);
      const first = claims[0];
      const firstDispatchId = (await current(task)).goal!.pendingDispatchId!;
      now = first.lease.expiresAt;
      await expect(assertPersonaActivityLease(leaseFence(first))).rejects.toBeInstanceOf(PersonaLeaseLostError);
      const expired = (await getPersonaActivity(task.personaId, first.activity.id))!;
      expect(expired).toMatchObject({ status: 'error', error: 'Activity lease expired before completion; automatic replay was suppressed.' });
      expect(await getPersona(task.personaId)).toMatchObject({ lifecycleState: 'idle' });
      dispatches.set(firstDispatchId, { ...dispatches.get(firstDispatchId)!, state: 'error' });
      await synchronizeAssignedWorkItemFromActivity(expired);
      const afterExpiry = await current(task);
      expect(afterExpiry.goal).toMatchObject({ state: 'active', rounds: 1, lastActivityId: first.activity.id });
      expect(afterExpiry.goal!.pendingTaskId).toBeUndefined();
      now = afterExpiry.goal!.nextRunAt!;
      await reconcilePersonaGoals();
      expect(claims).toHaveLength(2);
      const second = claims[1];
      expect(second.activity.id).not.toBe(first.activity.id);
      expect(second.lease.fencingToken).toBeGreaterThan(first.lease.fencingToken);
      expect((await current(task)).goal).toMatchObject({ state: 'active', rounds: 2 });
      const freshPrompt = submitMock.mock.calls[1][0].flowInput.messages[0].content;
      expect(freshPrompt).toContain(expired.error);
      expect(freshPrompt).toContain('inspect persisted artifacts and external state to avoid duplicate side effects');
      await expect(completePersonaActivity(leaseFence(first))).rejects.toBeInstanceOf(PersonaLeaseLostError);
      await expect(assertPersonaActivityLease(leaseFence(second))).resolves.toMatchObject({ id: second.lease.id });
      expect(await getPersonaActivity(task.personaId, first.activity.id)).toEqual(expired);
      await completePersonaActivity({ ...leaseFence(second), status: 'cancelled' });
    });
  });

  it('does not clear an unrelated administrative or corruption error gate to continue a goal', async () => {
    await inWorkspace(async () => {
      const { task, persona } = await goal();
      const claims = useRealActivityAdmission();
      await updatePersona({ ...persona, lifecycleState: 'error', updatedAt: persona.updatedAt + 1 });
      await reconcilePersonaGoals(task.personaId);
      expect(claims).toHaveLength(0);
      expect(await getPersona(task.personaId)).toMatchObject({ lifecycleState: 'error' });
      expect((await current(task)).goal!.state).toBe('active');
    });
  });

  it('keeps execution authority for the final report after a child completes itself', async () => {
    await inWorkspace(async () => {
      const { task } = await goal();
      const child = await createPersonaWorkItem({ personaId: task.personaId, parentGoalId: task.id, title: 'Complete before reporting' });
      await reconcilePersonaGoals(task.personaId);
      const root = await current(task);
      await savePersonaWorkItem({ ...child, status: 'completed', completedAt: child.updatedAt, updatedAt: child.updatedAt });
      const check = { personaId: task.personaId, taskId: child.id, dispatchId: root.goal!.pendingDispatchId!, requireReady: false };
      await expect(assertPersonaGoalDispatchCurrent(check)).resolves.toBeUndefined();
      await expect(assertPersonaGoalDispatchCurrent({ ...check, requireReady: true })).rejects.toThrow('no longer ready');
    });
  });
});
