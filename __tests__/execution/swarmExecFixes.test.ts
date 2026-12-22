import { randomBytes } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

let runFlowOverride:
  | ((input: import('@/backend/execution/flow/runFlow').FlowRunInput) => Promise<import('@/backend/execution/flow/runFlow').FlowRunResult>)
  | null = null;

jest.mock('@/backend/execution/flow/runFlow', () => {
  const actual = jest.requireActual<typeof import('@/backend/execution/flow/runFlow')>(
    '@/backend/execution/flow/runFlow',
  );
  return {
    ...actual,
    runFlow: (input: import('@/backend/execution/flow/runFlow').FlowRunInput) =>
      runFlowOverride ? runFlowOverride(input) : actual.runFlow(input),
  };
});

let startHelperOverride:
  | ((
      request: import('@/backend/execution/flow/helperAgents/startHelper').HelperRequest,
      hooks?: import('@/backend/execution/flow/helperAgents/startHelper').HelperHooks,
    ) => Promise<import('@/backend/execution/flow/helperAgents/startHelper').HelperResult>)
  | null = null;

jest.mock('@/backend/execution/flow/helperAgents/startHelper', () => {
  const actual = jest.requireActual<
    typeof import('@/backend/execution/flow/helperAgents/startHelper')
  >('@/backend/execution/flow/helperAgents/startHelper');
  return {
    ...actual,
    startHelper: (
      request: import('@/backend/execution/flow/helperAgents/startHelper').HelperRequest,
      hooks?: import('@/backend/execution/flow/helperAgents/startHelper').HelperHooks,
    ) => (startHelperOverride ? startHelperOverride(request, hooks) : actual.startHelper(request, hooks)),
  };
});

jest.mock('@/backend/execution/flow/ultracode/workflowDelivery', () => ({
  deliverWorkflowResult: jest.fn(async () => true),
}));

const renewLeaseMock = jest.fn();
const commitWithLeaseMock = jest.fn();
const commitPersonaMutationMock = jest.fn();

jest.mock('@/backend/services/enduringAgents/activityRuntime', () => {
  const actual = jest.requireActual<
    typeof import('@/backend/services/enduringAgents/activityRuntime')
  >('@/backend/services/enduringAgents/activityRuntime');
  return {
    ...actual,
    renewPersonaActivityLease: (...args: Parameters<typeof actual.renewPersonaActivityLease>) =>
      renewLeaseMock(...args),
    commitWithPersonaActivityLease: (
      ...args: Parameters<typeof actual.commitWithPersonaActivityLease>
    ) => commitWithLeaseMock(...args),
    commitPersonaActivityMutation: (
      ...args: Parameters<typeof actual.commitPersonaActivityMutation>
    ) => commitPersonaMutationMock(...args),
  };
});

import {
  createControllerNativeSourceAdapter,
  type ControllerNativeTransport,
} from '@/backend/execution/extensions/controllerNativeAdapter';
import {
  prepareExecutionSubflowInput,
  registerExecutionExtension,
} from '@/backend/execution/extensions';
import { FlowExecutor } from '@/backend/execution/flow/FlowExecutor';
import {
  acquireBackgroundPlace,
  backgroundPlaceDiagnostics,
  providerPlaceLimit,
} from '@/backend/execution/flow/backgroundPlaces';
import { runBackgroundChildJob } from '@/backend/execution/flow/backgroundChildJob';
import {
  acquireDeferredWorkspaceRunBarrierIfNeeded,
  acquireWorkspaceRunBarrier,
  acquireWorkspaceRunBarrierWhenAvailable,
  cancelAllRunningConversations,
  registerCancellableRun,
  registerDeferredWorkspaceRunBarrier,
  waitForWorkspaceRunAdmission,
  withAuthorizedWorkspaceBarrierRun,
} from '@/backend/execution/flow/cancellationCoordinator';
import {
  appendRawForState,
  flushConversationLog,
  warmConversationSequence,
} from '@/backend/execution/flow/conversationLog';
import { _resetConversationCacheForTests } from '@/backend/execution/flow/conversationStateCache';
import { nativeDigest } from '@/backend/execution/flow/handlers/nativeDigest';
import { persistConversationState } from '@/backend/execution/flow/persistConversationState';
import { applyApprovalDecision } from '@/backend/execution/flow/resumeAfterApproval';
import { runFlow, type FlowRunInput } from '@/backend/execution/flow/runFlow';
import {
  getSubflowRecoveryOptions,
  loadConversationState as loadRecoveryConversationState,
  syncLaneFromPersistedChild,
} from '@/backend/execution/flow/subflowRecovery';
import { SubflowOutputBudget } from '@/backend/execution/flow/subflowOutputBudget';
import type { SharedState, SubflowInvocationLane } from '@/backend/execution/flow/types';
import {
  _waitForWorkflowRun,
  continueWorkflowRun,
  getWorkflowRun,
  pauseWorkflowRun,
  startWorkflowRun,
} from '@/backend/execution/flow/ultracode/workflowEngine';
import {
  loadWorkflowRun,
  saveWorkflowRun,
} from '@/backend/execution/flow/ultracode/workflowRunLog';
import {
  MEETING_PERSONA_LEASE_TTL_MS,
  startMeetingPersonaHeartbeat,
  type MeetingPersonaReservation,
} from '@/backend/execution/meeting/personaReservations';
import { withAutomationStarter } from '@/backend/services/accounts/automationStarter';
import {
  currentAccountPrincipal,
  runWithAccountPrincipal,
} from '@/backend/services/accounts/context';
import {
  assertHostAccess,
  HostAccessRequiredError,
  mayStartHostProgram,
} from '@/backend/services/accounts/hostAccess';
import {
  mutateAccounts,
  resetAccountsStoreCache,
} from '@/backend/services/accounts/store';
import { PersonaLeaseLostError } from '@/backend/services/enduringAgents/activityRuntime';
import { PersonaDomainConflictError } from '@/backend/services/enduringAgents/domainMutation';
import { PersonaRuntimeLockLostError } from '@/backend/services/enduringAgents/runtimeLock';
import { flowService } from '@/backend/services/flow/index';
import { SchedulerService } from '@/backend/services/scheduler';
import { createTask } from '@/backend/services/subflowTasks';
import type { AccountPrincipal, AccountsFile, AccountUser } from '@/shared/types/accounts';
import type { BehaviorRevision, PersonaInstructionContext } from '@/shared/types/enduringAgent';
import type { Flow } from '@/shared/types/flow';
import type { StorageKey } from '@/shared/types/storage';
import { saveCollectionItem } from '@/utils/storage/backend';
import { passwordHash } from '../accounts/fixtures';
import { nextTurn, waitUntil } from '../helpers/waitFor';

jest.setTimeout(60_000);

function deferred<T = void>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function buildStaticAnswerFlow(id: string, name: string, answer: string): Flow {
  return {
    id,
    name,
    nodes: [
      {
        id: 'start-node',
        type: 'start',
        position: { x: 0, y: 0 },
        data: { label: 'Start', type: 'start', properties: {} },
      },
      {
        id: 'static-node',
        type: 'static',
        position: { x: 200, y: 0 },
        data: {
          label: 'Static',
          type: 'static',
          properties: {
            entries: [
              {
                id: 'entry-1',
                kind: 'message',
                role: 'assistant',
                content: answer,
              },
            ],
          },
        },
      },
      {
        id: 'finish-node',
        type: 'finish',
        position: { x: 400, y: 0 },
        data: { label: 'Finish', type: 'finish', properties: {} },
      },
    ],
    edges: [
      { id: 'e1', source: 'start-node', target: 'static-node' },
      { id: 'e2', source: 'static-node', target: 'finish-node' },
    ],
  } as unknown as Flow;
}

function buildParentSubflowFlow(id: string, name: string, childFlowId: string): Flow {
  return {
    id,
    name,
    nodes: [
      {
        id: 'start-node',
        type: 'start',
        position: { x: 0, y: 0 },
        data: { label: 'Start', type: 'start', properties: {} },
      },
      {
        id: 'subflow-node',
        type: 'subflow',
        position: { x: 200, y: 0 },
        data: {
          label: 'Child Subflow',
          type: 'subflow',
          properties: {
            subflowId: childFlowId,
            inputMapping: 'lastMessage',
          },
        },
      },
      {
        id: 'finish-node',
        type: 'finish',
        position: { x: 400, y: 0 },
        data: { label: 'Finish', type: 'finish', properties: {} },
      },
    ],
    edges: [
      { id: 'e1', source: 'start-node', target: 'subflow-node' },
      { id: 'e2', source: 'subflow-node', target: 'finish-node' },
    ],
  } as unknown as Flow;
}

describe('Execution & Scheduler Swarm Bug Fixes (#13.1-#13.6 & #16.1)', () => {
  let previousDataDir: string | undefined;
  let tempDir: string;

  beforeEach(async () => {
    runFlowOverride = null;
    startHelperOverride = null;
    renewLeaseMock.mockReset().mockResolvedValue({});
    commitWithLeaseMock.mockReset().mockImplementation(async (_fence: unknown, task: () => Promise<unknown>) => task());
    commitPersonaMutationMock.mockReset().mockImplementation(
      async (_fence: unknown, task: (ctx: unknown) => Promise<unknown>) =>
        task({
          persona: { id: 'persona_alpha' },
          activity: { id: 'activity_alpha' },
          updatePersona: async (p: unknown) => p,
        }),
    );
    previousDataDir = process.env.FLUJO_DATA_DIR;
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'flujo-swarm-exec-fixes-'));
    process.env.FLUJO_DATA_DIR = tempDir;
    resetAccountsStoreCache();
    FlowExecutor.conversationStates.clear();
    _resetConversationCacheForTests();
    acquireWorkspaceRunBarrier('test-reset', { force: true })();
  });

  afterEach(async () => {
    runFlowOverride = null;
    startHelperOverride = null;
    jest.useRealTimers();
    acquireWorkspaceRunBarrier('test-cleanup', { force: true })();
    FlowExecutor.conversationStates.clear();
    _resetConversationCacheForTests();
    resetAccountsStoreCache();
    if (previousDataDir === undefined) {
      delete process.env.FLUJO_DATA_DIR;
    } else {
      process.env.FLUJO_DATA_DIR = previousDataDir;
    }
    await fs.rm(tempDir, { recursive: true, force: true, maxRetries: 5 });
  });

  describe('#13.1: superExclusive barrier inheritance & Persona deferred barrier', () => {
    it('propagates workspace barrier authorization to child subflows/helpers without runId while blocking unrelated runs', async () => {
      const releaseBarrier = await acquireWorkspaceRunBarrierWhenAvailable('holder-parent-run');
      let unrelatedAdmitted = false;
      const unrelatedWait = registerCancellableRun({
        conversationId: 'unrelated-conversation',
      }).then((reg) => {
        unrelatedAdmitted = true;
        return reg;
      });

      await Promise.resolve();
      expect(unrelatedAdmitted).toBe(false);

      const childResult = await withAuthorizedWorkspaceBarrierRun('holder-parent-run', async () => {
        await waitForWorkspaceRunAdmission(undefined);
        const childReg = await registerCancellableRun({
          conversationId: 'child-subflow-conv',
        });
        const grandchildReg = await withAuthorizedWorkspaceBarrierRun(undefined, () =>
          registerCancellableRun({ conversationId: 'grandchild-helper-conv' }),
        );

        const cancelReport = await cancelAllRunningConversations({
          exceptRunId: 'holder-parent-run',
          reason: 'Emergency sweep preserves holder descendants',
          timeoutMs: 50,
        });
        expect(childReg.signal.aborted).toBe(false);
        expect(grandchildReg.signal.aborted).toBe(false);
        expect(cancelReport.conversationIds).not.toContain('child-subflow-conv');
        expect(cancelReport.conversationIds).not.toContain('grandchild-helper-conv');

        grandchildReg.release();
        childReg.release();
        return 'descendants-succeeded';
      });

      expect(childResult).toBe('descendants-succeeded');
      expect(unrelatedAdmitted).toBe(false);

      releaseBarrier();
      const unrelatedReg = await unrelatedWait;
      expect(unrelatedAdmitted).toBe(true);
      unrelatedReg.release();
    });

    it('completes a scheduled superExclusive parent flow that invokes a child SubflowNode without deadlocking', async () => {
      const childFlow = buildStaticAnswerFlow('child-static-flow', 'ChildStatic', 'subflow-ok');
      const parentFlow = buildParentSubflowFlow('parent-subflow-flow', 'ParentWithChild', childFlow.id);
      await flowService.saveFlow(childFlow);
      await flowService.saveFlow(parentFlow);

      const scheduler = new SchedulerService();
      const created = await scheduler.create({
        name: 'SuperExclusive With Subflow',
        enabled: true,
        flowId: parentFlow.id,
        prompt: 'Run subflow under superExclusive barrier',
        superExclusive: true,
        trigger: { type: 'schedule', cron: '0 9 * * *' },
      });
      expect(created.execution).toBeDefined();

      const record = await scheduler.fire(created.execution!, {
        kind: 'schedule',
        summary: 'Scheduled tick',
      });
      expect(record.status).toBe('completed');
      expect(record.outputText).toContain('subflow-ok');
    });

    it('defers Persona superExclusive barrier acquisition until its own execution turn so active Persona mailbox work can drain', async () => {
      const childFlow = buildStaticAnswerFlow('deferred-child', 'DeferredChild', 'persona-child-ok');
      const parentFlow = buildParentSubflowFlow('deferred-parent', 'DeferredParent', childFlow.id);
      await flowService.saveFlow(childFlow);
      await flowService.saveFlow(parentFlow);

      const cancelDeferred = registerDeferredWorkspaceRunBarrier('persona-super-run-2');

      // While dispatch #2 is still queued behind dispatch #1 in the Persona FIFO
      // mailbox, dispatch #1 and its child runFlow calls must NOT block on dispatch #2.
      const earlierMailboxChild = await runFlow({
        flowId: childFlow.id,
        prompt: 'finish earlier mailbox activity',
        mode: 'ephemeral',
        source: 'chat',
        userTurn: true,
      });
      expect(earlierMailboxChild.status).toBe('completed');

      // Once PersonaFlowDispatcher claims dispatch #2 and enters runFlow with
      // runId = 'persona-super-run-2', the deferred barrier activates for that run
      // and authorizes its own child subflows while holding back unrelated runs.
      const barrierAcquiredInsideTurn = await acquireDeferredWorkspaceRunBarrierIfNeeded(
        'persona-super-run-2',
      );
      expect(barrierAcquiredInsideTurn).toBeDefined();

      let concurrentStarted = false;
      const concurrentPromise = waitForWorkspaceRunAdmission('outside-run').then(() => {
        concurrentStarted = true;
      });
      await Promise.resolve();
      expect(concurrentStarted).toBe(false);

      const superExclusiveTurn = await runFlow({
        flowId: parentFlow.id,
        prompt: 'execute persona superExclusive turn',
        mode: 'ephemeral',
        runId: 'persona-super-run-2',
        source: 'schedule',
        userTurn: true,
      });
      expect(superExclusiveTurn.status).toBe('completed');
      expect(superExclusiveTurn.outputText).toContain('persona-child-ok');
      expect(concurrentStarted).toBe(false);

      barrierAcquiredInsideTurn?.();
      cancelDeferred();
      await concurrentPromise;
      expect(concurrentStarted).toBe(true);
    });
  });

  describe('#16.1: scheduler binds runWithAccountPrincipal for startedBy in multi-user mode', () => {
    const now = Date.now();
    const hash = passwordHash();
    const makeUser = (
      id: string,
      name: string,
      extra: Partial<AccountUser> = {},
    ): AccountUser => ({
      id,
      name,
      displayName: name,
      passwordHash: hash,
      role: 'member',
      hostAccess: false,
      disabled: false,
      generation: 1,
      createdAt: now - 5_000,
      ...extra,
    });

    it('binds startedBy principal with hostAccess: false instead of falling back to workspace owner hostAccess: true', async () => {
      const ownerId = 'u_teamowner000000000';
      const memberNoHostId = 'u_membernohost000000';
      const memberHostId = 'u_memberwithhost0000';
      const teamId = 't_engineering0000000';

      const initialAccounts: AccountsFile = {
        schemaVersion: 1,
        enabled: true,
        revision: 0,
        teams: [
          {
            id: teamId,
            name: 'Engineering',
            generation: 1,
            createdAt: now - 5_000,
            members: [
              { userId: ownerId, role: 'owner', state: 'member' },
              { userId: memberNoHostId, role: 'member', state: 'member' },
              { userId: memberHostId, role: 'member', state: 'member' },
            ],
          },
        ],
        apiTokens: [],
        users: [
          makeUser(ownerId, 'owner', { role: 'admin', hostAccess: true }),
          makeUser(memberNoHostId, 'nohost', { role: 'member', hostAccess: false }),
          makeUser(memberHostId, 'withhost', { role: 'member', hostAccess: true }),
        ],
        workspaces: {
          'default-workspace': { ownerType: 'team', ownerId: teamId, assignedAt: now },
        },
      };
      await mutateAccounts(() => initialAccounts);

      const probeFlow = buildStaticAnswerFlow('principal-probe-flow', 'PrincipalProbe', 'ran');
      await flowService.saveFlow(probeFlow);

      const observed: Array<{
        userId: string | undefined;
        mayStartHost: boolean;
        hostAccessErrorCode?: string;
      }> = [];

      runFlowOverride = async (input: FlowRunInput) => {
        const principal = currentAccountPrincipal();
        const mayStartHost = await mayStartHostProgram();
        let hostAccessErrorCode: string | undefined;
        try {
          await assertHostAccess('local-mcp-server');
        } catch (error) {
          if (error instanceof HostAccessRequiredError) {
            hostAccessErrorCode = error.code;
          } else {
            throw error;
          }
        }
        observed.push({
          userId: principal?.userId,
          mayStartHost,
          hostAccessErrorCode,
        });
        return {
          status: 'completed',
          runId: input.runId ?? 'run-probe',
          conversationId: input.conversationId ?? 'conv-probe',
          outputText: 'ok',
          messages: [],
          sharedState: {} as SharedState,
        };
      };

      try {
        const scheduler = new SchedulerService();
        const noHostSession: AccountPrincipal = {
          kind: 'session',
          userId: memberNoHostId,
          sessionId: 's_nohost_session',
          generation: 1,
        };
        const hostSession: AccountPrincipal = {
          kind: 'session',
          userId: memberHostId,
          sessionId: 's_host_session',
          generation: 1,
        };

        const noHostExecInput = runWithAccountPrincipal(noHostSession, () =>
          withAutomationStarter({
            name: 'No-Host Member Schedule',
            enabled: true,
            flowId: probeFlow.id,
            prompt: 'Check principal',
            trigger: { type: 'schedule' as const, cron: '0 9 * * *' },
          }),
        );
        const hostExecInput = runWithAccountPrincipal(hostSession, () =>
          withAutomationStarter({
            name: 'Host Member Schedule',
            enabled: true,
            flowId: probeFlow.id,
            prompt: 'Check principal',
            trigger: { type: 'schedule' as const, cron: '0 9 * * *' },
          }),
        );

        const { execution: noHostExec } = await scheduler.create(noHostExecInput);
        const { execution: hostExec } = await scheduler.create(hostExecInput);
        expect(noHostExec?.startedBy).toBe(memberNoHostId);
        expect(hostExec?.startedBy).toBe(memberHostId);

        // Even if fired while an admin principal is ambient (e.g. via a flow-event),
        // automatic execution binds to `startedBy` (`u_membernohost000000`).
        const adminPrincipal: AccountPrincipal = {
          kind: 'session',
          userId: ownerId,
          sessionId: 's_admin_session',
          generation: 1,
        };
        const noHostRecord = await runWithAccountPrincipal(adminPrincipal, () =>
          scheduler.fire(noHostExec!, { kind: 'schedule', summary: 'Scheduled' }),
        );
        expect(noHostRecord.status).toBe('completed');
        expect(observed[0]).toEqual({
          userId: memberNoHostId,
          mayStartHost: false,
          hostAccessErrorCode: 'HOST_ACCESS_REQUIRED',
        });

        const hostRecord = await scheduler.fire(hostExec!, {
          kind: 'schedule',
          summary: 'Scheduled',
        });
        expect(hostRecord.status).toBe('completed');
        expect(observed[1]).toEqual({
          userId: memberHostId,
          mayStartHost: true,
          hostAccessErrorCode: undefined,
        });

        // Disable `memberNoHostId`: scheduled execution must be refused/skipped.
        await mutateAccounts((current) => ({
          ...current!,
          users: current!.users.map((u) =>
            u.id === memberNoHostId ? { ...u, disabled: true } : u,
          ),
        }));
        const skipped = await scheduler.fire(noHostExec!, {
          kind: 'schedule',
          summary: 'Scheduled after disable',
        });
        expect(skipped.status).toBe('skipped');
        expect(skipped.error).toMatch(/^Paused: the person who set this up/);
        expect(observed).toHaveLength(2);
      } finally {
        runFlowOverride = null;
      }
    });
  });

  describe('#13.2: applyApprovalDecision preserves paused logicalRunId and run-scoped state across resume', () => {
    it('retains logicalRunId, subflowSessions, toolRepeatGuard, temperatureOverrideOnce, and staticInjected when runFlow resumes after applyApprovalDecision', async () => {
      const gateFlow: Flow = {
        id: 'static-gate-resume-flow',
        name: 'StaticGateResume',
        nodes: [
          {
            id: 'start-node',
            type: 'start',
            position: { x: 0, y: 0 },
            data: { label: 'Start', type: 'start', properties: {} },
          },
          {
            id: 'once-before-node',
            type: 'static',
            position: { x: 100, y: 0 },
            data: {
              label: 'OnceBefore',
              type: 'static',
              properties: {
                injectOnce: true,
                entries: [
                  {
                    id: 'once-entry',
                    kind: 'message',
                    role: 'assistant',
                    content: 'injected-once',
                  },
                ],
              },
            },
          },
          {
            id: 'static-gate-node',
            type: 'static',
            position: { x: 250, y: 0 },
            data: {
              label: 'StaticGate',
              type: 'static',
              properties: {
                entries: [
                  {
                    id: 'gate-entry',
                    kind: 'humanGate',
                    text: 'Proceed with deploy?',
                  },
                  {
                    id: 'after-gate-entry',
                    kind: 'message',
                    role: 'assistant',
                    content: 'approved-and-finished',
                  },
                ],
              },
            },
          },
          {
            id: 'finish-node',
            type: 'finish',
            position: { x: 400, y: 0 },
            data: { label: 'Finish', type: 'finish', properties: {} },
          },
        ],
        edges: [
          { id: 'e1', source: 'start-node', target: 'once-before-node' },
          { id: 'e2', source: 'once-before-node', target: 'static-gate-node' },
          { id: 'e3', source: 'static-gate-node', target: 'finish-node' },
        ],
      } as unknown as Flow;
      await flowService.saveFlow(gateFlow);

      const initialRun = await runFlow({
        flowId: gateFlow.id,
        conversationId: 'approval-resume-conv',
        prompt: 'Start gated flow',
        mode: 'conversation',
        source: 'chat',
        requireApproval: true,
        userTurn: true,
      });

      expect(initialRun.status).toBe('awaiting_tool_approval');
      const pausedState = initialRun.sharedState;
      const originalLogicalRunId = pausedState.logicalRunId;
      expect(originalLogicalRunId).toBeTruthy();

      pausedState.subflowSessions = {
        worker_1: {
          version: 1,
          conversationId: 'child-session-1',
          nodeId: 'sub-node-1',
          sessionKey: 'worker_1',
          visits: 1,
          lastUsedAt: Date.now(),
          status: 'idle',
        },
      };
      pausedState.toolRepeatGuard = {
        logicalRunId: originalLogicalRunId!,
        entries: [{ key: 'tool:key', count: 2, lastOutcome: 'ok' }] as unknown as NonNullable<SharedState['toolRepeatGuard']>['entries'],
      };
      pausedState.temperatureOverrideOnce = 0.7;

      const gateCallId = pausedState.pendingToolCalls?.[0]?.id;
      expect(gateCallId).toBeTruthy();

      const decision = await applyApprovalDecision(pausedState, gateCallId!, 'approve');
      expect(decision.outcome).toBe('ready');
      expect(pausedState.status).toBe('running');
      expect(pausedState.approvalResumePending).toBe(true);

      await persistConversationState(
        'conversations/approval-resume-conv' as StorageKey,
        pausedState,
      );

      const resumed = await runFlow({
        flowId: gateFlow.id,
        conversationId: 'approval-resume-conv',
        mode: 'conversation',
        source: 'chat',
        requireApproval: true,
        userTurn: false,
      });

      expect(resumed.status).toBe('completed');
      expect(resumed.sharedState.logicalRunId).toBe(originalLogicalRunId);
      expect(resumed.sharedState.approvalResumePending).toBe(false);
      expect(resumed.sharedState.subflowSessions?.worker_1?.conversationId).toBe('child-session-1');
      expect(resumed.sharedState.toolRepeatGuard?.logicalRunId).toBe(originalLogicalRunId);
      expect(resumed.sharedState.toolRepeatGuard?.entries).toHaveLength(1);
      expect(resumed.sharedState.temperatureOverrideOnce).toBe(0.7);
      expect(resumed.sharedState.staticInjected?.['once-before-node']).toBe(originalLogicalRunId);
      const injectedCount = resumed.messages.filter(
        (m) => m.role === 'assistant' && m.content === 'injected-once',
      ).length;
      expect(injectedCount).toBe(1);

      // A subsequent brand-new user turn MUST mint a fresh logicalRunId and drop run-scoped sessions.
      const nextTurn = await runFlow({
        flowId: gateFlow.id,
        conversationId: 'approval-resume-conv',
        prompt: 'Fresh user turn',
        mode: 'conversation',
        source: 'chat',
        requireApproval: false,
        userTurn: true,
      });
      expect(nextTurn.sharedState.logicalRunId).not.toBe(originalLogicalRunId);
      expect(nextTurn.sharedState.subflowSessions).toBeUndefined();
    });
  });

  describe('#13.3: startMeetingPersonaHeartbeat distinguishes authority loss from task domain/transient errors', () => {
    function makeReservation(): MeetingPersonaReservation {
      const fence = {
        workspaceId: 'default-workspace',
        personaId: 'persona_alpha',
        activityId: 'activity_alpha',
        leaseId: 'lease_alpha',
        holderId: 'meeting_holder',
        fencingToken: 1,
      };
      return {
        meetingId: 'meeting_1',
        attemptId: 'attempt_1',
        participantId: 'participant_alpha',
        personaId: 'persona_alpha',
        mailboxItemId: 'mailbox_alpha',
        claim: {
          persona: { id: 'persona_alpha' },
          mailboxItem: { id: 'mailbox_alpha' },
          activity: { id: 'activity_alpha' },
          lease: { id: 'lease_alpha', fencingToken: 1 },
        } as unknown as MeetingPersonaReservation['claim'],
        fence,
        revision: { id: 'rev_alpha' } as BehaviorRevision,
        instructionContext: {} as PersonaInstructionContext,
      };
    }

    it('keeps meeting authority alive across domain validation errors and transient I/O errors, and aborts on real lease/lock loss', async () => {
      jest.useFakeTimers();
      let heartbeat: ReturnType<typeof startMeetingPersonaHeartbeat> | undefined;
      try {
        const abortController = new AbortController();
        heartbeat = startMeetingPersonaHeartbeat([makeReservation()], abortController);
        const authority = heartbeat.authorityFor('participant_alpha')!;

        // 1. Transient filesystem EBUSY thrown inside commitWhileCurrent task()
        const ebusy = Object.assign(new Error('EBUSY: resource busy or locked'), { code: 'EBUSY' });
        await expect(
          authority.commitWhileCurrent!(async () => {
            throw ebusy;
          }),
        ).rejects.toThrow('EBUSY');
        expect(heartbeat.lost()).toBe(false);
        expect(abortController.signal.aborted).toBe(false);

        // Retry immediately succeeds because authority was NOT poisoned!
        await expect(authority.commitWhileCurrent!(async () => 'persisted-ok')).resolves.toBe(
          'persisted-ok',
        );

        // 2. Domain conflict / validation error inside commitPersonaMutation task()
        await expect(
          authority.commitPersonaMutation!(async () => {
            throw new PersonaDomainConflictError('Work item transition invalid from completed');
          }),
        ).rejects.toThrow(PersonaDomainConflictError);
        expect(heartbeat.lost()).toBe(false);
        expect(abortController.signal.aborted).toBe(false);

        // 3. Genuine runtime lock loss inside commitPersonaMutation -> aborts meeting & stops timer
        commitPersonaMutationMock.mockRejectedValueOnce(
          new PersonaRuntimeLockLostError('Lock ownership was superseded'),
        );
        await expect(
          authority.commitPersonaMutation!(async () => 'unreachable'),
        ).rejects.toThrow(PersonaRuntimeLockLostError);
        expect(heartbeat.lost()).toBe(true);
        expect(abortController.signal.aborted).toBe(true);

        const renewalsBeforeAdvance = renewLeaseMock.mock.calls.length;
        await jest.advanceTimersByTimeAsync(MEETING_PERSONA_LEASE_TTL_MS * 2);
        expect(renewLeaseMock.mock.calls.length).toBe(renewalsBeforeAdvance);
      } finally {
        await heartbeat?.stop();
        jest.useRealTimers();
      }
    });

    it('marks leaseLost and aborts when commitWhileCurrent encounters PersonaLeaseLostError', async () => {
      commitWithLeaseMock.mockRejectedValueOnce(
        new PersonaLeaseLostError('persona_alpha', 'Fencing token superseded'),
      );
      const abortController = new AbortController();
      const heartbeat = startMeetingPersonaHeartbeat([makeReservation()], abortController);
      try {
        await expect(
          heartbeat.authorityFor('participant_alpha')!.commitWhileCurrent!(async () => 'nope'),
        ).rejects.toThrow(PersonaLeaseLostError);
        expect(heartbeat.lost()).toBe(true);
        expect(abortController.signal.aborted).toBe(true);
      } finally {
        await heartbeat.stop();
      }
    });
  });

  describe('#13.4: subflowRecovery canonical log-replaying state load & unfenced Persona family guard', () => {
    it('replays .jsonl log events and repairs dangling tool_calls when loading state via subflowRecovery', async () => {
      const convId = 'subflow-log-replay-child';
      const staleSnapshot = {
        conversationId: convId,
        flowId: 'flow-child',
        status: 'completed',
        source: 'subflow',
        title: 'Child',
        createdAt: 100,
        updatedAt: 100,
        lastResponse: '',
        messages: [
          { id: 'u1', role: 'user', content: 'Run child task', timestamp: 100 },
        ],
      } as unknown as SharedState;
      await saveCollectionItem('conversations', convId, staleSnapshot);

      // Append the initial user turn plus a dangling assistant tool_call AND a final
      // assistant text to the .jsonl log that were not yet folded into the stale .json snapshot.
      await warmConversationSequence(convId);
      await appendRawForState(staleSnapshot, [
        {
          type: 'message',
          message: {
            id: 'u1',
            role: 'user',
            content: 'Run child task',
            timestamp: 100,
          },
        },
        {
          type: 'message',
          message: {
            id: 'a-tool',
            role: 'assistant',
            content: '',
            tool_calls: [
              {
                id: 'dangling-call-1',
                type: 'function',
                function: { name: 'lookup_data', arguments: '{}' },
              },
            ],
            timestamp: 101,
          },
        },
        {
          type: 'message',
          message: {
            id: 'a-final',
            role: 'assistant',
            content: 'Recovered final answer from JSONL log',
            timestamp: 102,
          },
        },
      ]);
      await flushConversationLog(convId);

      FlowExecutor.conversationStates.clear();
      _resetConversationCacheForTests();

      const lane: SubflowInvocationLane = {
        id: 'lane-1',
        index: 0,
        count: 1,
        subflowId: 'flow-child',
        conversationId: convId,
        status: 'running',
        attempt: 1,
        updatedAt: 100,
      };
      const budget = new SubflowOutputBudget();
      try {
        const synced = await syncLaneFromPersistedChild(lane, budget);
        expect(synced).toBe(true);
        expect(lane.outputText).toBe('Recovered final answer from JSONL log');
      } finally {
        budget.release();
      }

      const cached = await loadRecoveryConversationState(convId);
      expect(cached).toBeDefined();
      expect(
        cached!.messages.some(
          (m) => m.role === 'tool' && m.tool_call_id === 'dangling-call-1',
        ),
      ).toBe(true);
    });

    it('does not throw FlowExecutionAuthorityError when scanning an interrupted Persona-attributed conversation without live authority', async () => {
      const personaConvId = 'crashed-persona-conv';
      const crashedPersonaSnapshot = {
        conversationId: personaConvId,
        logicalRunId: 'crashed-run-1',
        flowId: 'persona-behavior-flow',
        status: 'running',
        source: 'chat',
        title: 'Persona Run',
        createdAt: 100,
        updatedAt: 100,
        messages: [],
        personaAttribution: {
          personaId: 'persona_1',
          activityId: 'activity_1',
          behaviorRevisionId: 'revision_1',
        },
        recovery: {
          version: 1,
          logicalRunId: 'crashed-run-1',
          ownerId: 'dead-prior-process-owner',
          classification: 'running',
          manualActionRequired: false,
          updatedAt: 100,
        },
      } as unknown as SharedState;
      await saveCollectionItem('conversations', personaConvId, crashedPersonaSnapshot);

      FlowExecutor.conversationStates.clear();
      _resetConversationCacheForTests();

      await expect(getSubflowRecoveryOptions(personaConvId)).resolves.toMatchObject({
        conversationId: personaConvId,
        hasRecoverableFamily: false,
        canRetryBranch: false,
        canRetrySiblings: false,
        canRetryDeepest: false,
      });
    });
  });

  describe('#13.5: Ultracode workflowEngine atomic goAheadAt reservation & pause gate', () => {
    it('atomically enforces goAheadAt across concurrent parallel() calls without overshooting', async () => {
      let startHelperCalls = 0;
      startHelperOverride = async (req) => {
        startHelperCalls += 1;
        return {
          status: 'completed',
          text: `done:${req.prompt}`,
          childConversationId: `child-${req.prompt}`,
          usage: { inputTokens: 1, outputTokens: 1 },
        };
      };

      try {
        FlowExecutor.conversationStates.set('wf-chat', {
          conversationId: 'wf-chat',
          status: 'completed',
          messages: [],
          flowId: 'f',
        } as unknown as SharedState);

        // Seed an interrupted/stopped workflow at 998 helpers started (2 remaining before goAheadAt = 1000).
        const initial = await startWorkflowRun({
          conversationId: 'wf-chat',
          script: `export const meta = { name: 'Seed' };\nreturn 'seed';`,
        });
        if (!initial.ok) throw new Error(initial.error);
        await _waitForWorkflowRun(initial.run.runId);

        const record = (await loadWorkflowRun(initial.run.runId))!;
        record.script = `export const meta = { name: 'BatchCap' };
return await parallel([
  () => agent('b1'),
  () => agent('b2'),
  () => agent('b3'),
  () => agent('b4'),
  () => agent('b5'),
  () => agent('b6'),
]);`;
        record.status = 'stopped';
        record.calls = [];
        record.helpersStarted = 998;
        record.goAheadAt = 1_000;
        await saveWorkflowRun(record);
        startHelperCalls = 0;

        const resumed = await continueWorkflowRun(record.runId, { conversationId: 'wf-chat' });
        expect(resumed.ok).toBe(true);

        await waitUntil(async () => {
          const view = await getWorkflowRun(record.runId);
          return view?.status === 'waiting_for_go_ahead';
        });

        // Strict atomic budget check: exactly 2 helpers started (reaching 1,000), zero overshoot!
        const gatedView = (await getWorkflowRun(record.runId))!;
        expect(gatedView.helperCount).toBe(1_000);
        expect(startHelperCalls).toBe(2);

        // Grant go-ahead: remaining 4 helpers in the parallel() batch now execute and finish.
        await continueWorkflowRun(record.runId, { conversationId: 'wf-chat' });
        await _waitForWorkflowRun(record.runId);

        const finalView = (await getWorkflowRun(record.runId))!;
        expect(finalView.status).toBe('completed');
        expect(finalView.helperCount).toBe(1_004);
        expect(startHelperCalls).toBe(6);
        expect(finalView.result).toEqual([
          'done:b1',
          'done:b2',
          'done:b3',
          'done:b4',
          'done:b5',
          'done:b6',
        ]);
      } finally {
        startHelperOverride = null;
      }
    });

    it('prevents queued helpers from launching while paused and releases global BackgroundPlace slots while waiting', async () => {
      const localCap = providerPlaceLimit('local:test');
      let workflowPaused = false;
      let parkedOnPause = 0;
      const resumeGate = deferred<void>();
      const firstWaveGate = deferred<void>();
      const launchedOrder: number[] = [];
      const totalJobs = localCap + 2;

      const launchJob = async (index: number) => {
        const task = await createTask({
          status: 'working',
          originConversationId: 'wf-pause-parent',
          childConversationId: `wf-pause-child-${index}`,
          flowId: `helper-${index}`,
          flowName: `Helper ${index}`,
          input: { prompt: `job-${index}` },
        });
        if (!task) throw new Error('Failed to create test subflow task');
        const controller = new AbortController();
        return runBackgroundChildJob({
          task,
          owner: 'wf-pause-parent',
          provider: 'local:test',
          controller,
          stallMs: 60_000,
          deliverToParent: false,
          beforeStart: async (signal) => {
            while (workflowPaused) {
              if (signal.aborted) return false;
              parkedOnPause += 1;
              await resumeGate.promise;
            }
            return !signal.aborted;
          },
          shouldWaitBeforeStart: () => workflowPaused,
          run: async () => {
            launchedOrder.push(index);
            if (index < localCap) {
              await firstWaveGate.promise;
            }
            return { status: 'completed', outputText: `job-${index}` };
          },
        });
      };

      const jobs = Array.from({ length: totalJobs }, (_, i) => launchJob(i));
      await waitUntil(() => launchedOrder.length === localCap);

      // Pause the workflow BEFORE the active first wave finishes.
      workflowPaused = true;
      firstWaveGate.resolve();

      // Wait until both queued jobs wake from acquireBackgroundPlace,
      // release their places, and park inside beforeStart.
      await waitUntil(() => parkedOnPause === 2);
      expect(launchedOrder).toHaveLength(localCap);
      expect(backgroundPlaceDiagnostics().running).toBe(0);

      // Verify the local:test provider slots are completely free while paused.
      const externalPlaces = await Promise.all(
        Array.from({ length: localCap }, (_, slot) =>
          acquireBackgroundPlace({ owner: `other-chat-${slot}`, provider: 'local:test' }),
        ),
      );
      for (const place of externalPlaces) place.release();

      // Unpause workflow: queued jobs now re-acquire places and complete!
      workflowPaused = false;
      resumeGate.resolve();
      const results = await Promise.all(jobs);
      expect(results.every((r) => r.status === 'completed')).toBe(true);
      expect(launchedOrder).toHaveLength(totalJobs);
    });

    it('integrates pauseWorkflowRun with queued workflow agent() helpers so none start until continueWorkflowRun', async () => {
      const localCap = providerPlaceLimit('local:workflow');
      const firstWaveGate = deferred<void>();
      const startedPrompts: string[] = [];
      startHelperOverride = async (request) => {
        const task = await createTask({
          status: 'working',
          originConversationId: request.parentConversationId,
          childConversationId: `child-${request.prompt}`,
          flowId: 'helper',
          flowName: request.prompt,
          input: { prompt: request.prompt },
        });
        if (!task) throw new Error('Failed to create test helper task');
        const controller = new AbortController();
        request.signal?.addEventListener('abort', () => controller.abort(request.signal?.reason), {
          once: true,
        });
        const record = await runBackgroundChildJob({
          task,
          owner: request.parentConversationId,
          provider: 'local:workflow',
          controller,
          stallMs: 60_000,
          deliverToParent: false,
          beforeStart: request.beforeStart,
          shouldWaitBeforeStart: request.shouldWaitBeforeStart,
          run: async () => {
            startedPrompts.push(request.prompt);
            if (startedPrompts.length <= localCap) {
              await firstWaveGate.promise;
            }
            return { status: 'completed', outputText: `ans:${request.prompt}` };
          },
        });
        return record.status === 'completed'
          ? {
              status: 'completed',
              text: record.outputText ?? '',
              childConversationId: task.childConversationId,
            }
          : { status: 'cancelled', childConversationId: task.childConversationId };
      };

      try {
        FlowExecutor.conversationStates.set('wf-real-pause', {
          conversationId: 'wf-real-pause',
          status: 'completed',
          messages: [],
          flowId: 'f',
        } as unknown as SharedState);

        const started = await startWorkflowRun({
          conversationId: 'wf-real-pause',
          script: `export const meta = { name: 'PauseQueued' };
return await parallel([
  () => agent('p1'),
  () => agent('p2'),
  () => agent('p3'),
  () => agent('p4'),
]);`,
        });
        if (!started.ok) throw new Error(started.error);

        await waitUntil(() => startedPrompts.length === localCap);
        const paused = await pauseWorkflowRun(started.run.runId, 'wf-real-pause');
        expect(paused).toMatchObject({ ok: true, run: { status: 'paused' } });

        firstWaveGate.resolve();
        await waitUntil(async () => {
          const view = await getWorkflowRun(started.run.runId);
          return (view?.helpers.filter((h) => h.state === 'completed').length ?? 0) === localCap;
        });
        await waitUntil(() => backgroundPlaceDiagnostics().running === 0);
        for (let turn = 0; turn < 10; turn++) await nextTurn();
        // Queued helpers must NOT launch while paused!
        expect(startedPrompts).toHaveLength(localCap);

        await continueWorkflowRun(started.run.runId, { conversationId: 'wf-real-pause' });
        await _waitForWorkflowRun(started.run.runId);
        expect(startedPrompts).toHaveLength(4);
        const finalView = (await getWorkflowRun(started.run.runId))!;
        expect(finalView.status).toBe('completed');
      } finally {
        startHelperOverride = null;
      }
    });
  });

  describe('#13.6: controllerNativeAdapter evicts finished conversations from active set', () => {
    it('allows more than 256 sequential worker runs (including subflow children) while still protecting active runs', async () => {
      const rootFlow = {
        id: 'native-root-flow',
        nodes: [
          {
            id: 'sub-node-1',
            data: { type: 'subflow', properties: { subflowId: 'native-child-flow' } },
          },
        ],
        edges: [],
      };
      const childFlow = { id: 'native-child-flow', nodes: [], edges: [] };
      const plan = {
        flowId: rootFlow.id,
        flowDigest: nativeDigest(rootFlow),
        modelId: 'native-model',
        modelDigest: 'a'.repeat(64),
      };
      const children = [
        {
          parentNodeId: 'sub-node-1',
          flowId: childFlow.id,
          flowDigest: nativeDigest(childFlow),
          modelId: plan.modelId,
          modelDigest: plan.modelDigest,
        },
      ];

      const transport: ControllerNativeTransport = {
        bindingId: randomBytes(32).toString('hex'),
        async admit(_auth, claim) {
          return Object.freeze({ claim });
        },
        async readPlan() {
          return { ...plan };
        },
        async readChildren() {
          return children.map((c) => ({ ...c }));
        },
        async assertPlan() {},
        async assertRun() {},
        async bindRun() {},
        async readRoot(_ctx, expected) {
          return {
            version: 1,
            workerId: 'worker-1',
            goalId: 'goal-1',
            fleetRunId: 'fleet-run-1',
            rootConversationId: expected.conversationId,
            logicalRunId: expected.runId,
            workspace: expected.workspace,
            targetDigest: 'c'.repeat(64),
            flowDigest: plan.flowDigest,
            leaseEpoch: 'epoch-1',
            modelId: plan.modelId,
            modelDigest: plan.modelDigest,
          };
        },
        async commit(_ctx, task) {
          return task();
        },
        async observe() {
          const controller = new AbortController();
          return {
            signal: controller.signal,
            async close() {
              controller.abort(new Error('closed'));
            },
          };
        },
      };

      const gateway: Parameters<typeof createControllerNativeSourceAdapter>[1] = {
        isProtectedServer: (server) => server === 'fleet',
        assertServerConfig: () => {},
        protectedServer: () => 'fleet',
        authorizeHandoffs: () => {},
        assertModelTool: async () => {},
        assertDispatch: async () => {},
        normalizeArguments: (_ctx, _tool, args) => args,
        requestMeta: async () => ({}),
        validateResult: (_ctx, _tool, result) => result,
      };

      const composed = createControllerNativeSourceAdapter(transport, gateway);
      const restore = registerExecutionExtension(composed.adapter);
      try {
        for (let i = 0; i < 265; i++) {
          const rootConvId = `native-root-conv-${i}`;
          const childConvId = `native-child-conv-${i}`;
          const claim = {
            runId: `fleet-run-${i}`,
            rootConversationId: rootConvId,
            goalId: 'goal-1',
            workspace: 'default-workspace',
          };

          await composed.withWorkerRun('Bearer worker-token', claim, async (parentCtx) => {
            // While active, external conversation access & listing must be blocked.
            await expect(
              composed.adapter.assertConversationAccess!(rootConvId),
            ).rejects.toThrow();
            await expect(
              composed.adapter.exposeConversationInList!(rootConvId),
            ).resolves.toBe(false);

            FlowExecutor.conversationStates.set(rootConvId, {
              conversationId: rootConvId,
              logicalRunId: `logical-${i}`,
              executionExtensionContext: parentCtx,
              flowSnapshot: rootFlow,
              runDepth: 0,
              isCancelled: false,
              subflowInvocations: {
                'inv-1': {
                  id: 'inv-1',
                  version: 1,
                  parentConversationId: rootConvId,
                  parentRunId: rootConvId,
                  parentNodeId: 'sub-node-1',
                  status: 'running',
                  lanes: [
                    {
                      id: 'lane-1',
                      conversationId: childConvId,
                      subflowId: childFlow.id,
                      status: 'running',
                    },
                  ],
                },
              },
            } as unknown as SharedState);

            try {
              const delegated = await prepareExecutionSubflowInput({
                source: 'subflow',
                prompt: 'child work',
                flowId: childFlow.id,
                conversationId: childConvId,
                mode: 'conversation',
                depth: 1,
                parentRunId: rootConvId,
                lane: {
                  invocationId: 'inv-1',
                  laneId: 'lane-1',
                  parentNodeId: 'sub-node-1',
                  conversationId: childConvId,
                  laneIndex: 0,
                  laneCount: 1,
                },
              });
              expect(delegated?.executionExtensionContext).toBeDefined();
              await expect(
                composed.adapter.assertConversationAccess!(childConvId),
              ).rejects.toThrow();
            } finally {
              FlowExecutor.conversationStates.delete(rootConvId);
            }
          });
        }
      } finally {
        restore();
        await composed.close();
      }
    });
  });
});
