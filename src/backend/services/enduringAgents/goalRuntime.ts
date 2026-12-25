import {
  PERSONA_WORK_ITEM_STATUSES,
  PersonaWorkItemSchema,
  type PersonaActivity,
  type PersonaGoalConfig,
  type PersonaGoalState,
  type PersonaWorkItem,
} from '@/shared/types/enduringAgent';
import { isEncryptionLocked } from '@/utils/encryption/secure';
import { createLogger } from '@/utils/logger';
import { onStoredChange } from '@/utils/storage/storedChanges';
import { getCurrentWorkspace, runWithWorkspace } from '@/utils/workspace';
import { workspaceMutationStatus } from '@/backend/services/workspace/workspaceMutationGate';
import { interruptedTasks } from '@/backend/services/originalOwner/interrupted';
import { ENDURING_AGENT_COLLECTIONS } from './collections';
import { PersonaDomainConflictError } from './domainMutation';
import { stableEnduringAgentId } from './ids';
import { appendPersonaRuntimeEvent } from './runtimeEvents';
import { personaGuidanceIsLight } from './personaGuidance';
import {
  getPersonaFlowDispatch,
  personaFlowDispatchId,
  cancelPersonaFlowDispatchById,
  pumpPersonaFlowDispatches,
  submitPersonaFlowDispatch,
} from './personaDispatcher';
import { getPersonaRuntimeClock, type PersonaRuntimeTimer } from './runtimeClock';
import { withPersonaRuntimeLock, type PersonaRuntimeLock } from './runtimeLock';
import {
  getPersona,
  getPersonaActivity,
  getPersonaDeletionTombstone,
  getPersonaWorkItem,
  listPersonasStrict,
  listPersonaWorkItems,
  savePersonaWorkItem,
} from './store';

const log = createLogger('backend/services/enduringAgents/goalRuntime');
const clock = getPersonaRuntimeClock();
const DAY_MS = 24 * 60 * 60 * 1_000;
const POLL_MS = 10_000;
const HUMAN_BLOCKERS = new Set(['information', 'approval', 'permission', 'policy']);
const TERMINAL_TASKS = new Set(['completed', 'cancelled']);
const PRIORITY = { urgent: 0, high: 1, normal: 2, low: 3 };

export function initialPersonaGoalState(config: PersonaGoalConfig, now = clock.now()): PersonaGoalState {
  return {
    ...config,
    completionPolicy: config.completionPolicy ?? 'success_criteria',
    continuationIntervalMs: config.continuationIntervalMs ?? 60_000,
    maxConsecutiveFailures: config.maxConsecutiveFailures ?? 3,
    maxRoundsPerDay: config.maxRoundsPerDay ?? 1_440,
    state: 'active',
    nextRunAt: now,
    rounds: 0,
    consecutiveFailures: 0,
    dailyWindowStartedAt: now,
    roundsInWindow: 0,
  };
}

export function clearPersonaGoalPending(goal: PersonaGoalState): PersonaGoalState {
  return {
    ...goal,
    pendingTaskId: undefined,
    pendingAttemptKey: undefined,
    pendingPrompt: undefined,
    pendingPriority: undefined,
    pendingDispatchId: undefined,
    pendingRoundCause: undefined,
    pendingRoundControlId: undefined,
  };
}

function ready(item: PersonaWorkItem, records: readonly PersonaWorkItem[]): boolean {
  return (item.status === 'open' || item.status === 'in_progress')
    && !item.goalControlState
    && (item.deferredUntil ?? 0) <= clock.now()
    && item.dependencyIds.every((id) => records.some((record) => record.id === id && record.status === 'completed'));
}

/** Durable guard for dispatcher recovery/claim paths, which cannot retain an admission closure. */
export async function assertPersonaGoalDispatchCurrent(input: {
  personaId: string;
  taskId: string;
  dispatchId: string;
  requireReady: boolean;
}): Promise<void> {
  const { personaId, taskId, dispatchId, requireReady } = input;
  const task = await getPersonaWorkItem(personaId, taskId);
  if (!task || (!task.goal && !task.parentGoalId)) return;
  const root = task.goal ? task : await getPersonaWorkItem(personaId, task.parentGoalId!);
  if (!root?.goal || root.goal.state !== 'active' || root.goal.pendingTaskId !== task.id
    || root.goal.pendingDispatchId !== dispatchId || task.revokedGoalDispatchId === dispatchId) {
    throw new PersonaDomainConflictError('The ongoing goal no longer authorizes this saved round.', 'PERSONA_GOAL_NOT_CURRENT');
  }
  if (requireReady) {
    const records = await listPersonaWorkItems(personaId);
    if (!ready(task, records)
      || !root.dependencyIds.every((id) => records.some((item) => item.id === id && item.status === 'completed'))) {
      throw new PersonaDomainConflictError('The ongoing goal Task is no longer ready for this saved round.', 'PERSONA_GOAL_NOT_CURRENT');
    }
  }
}

/** Pure terminal policy. An Activity finishing is not the same as achieving its goal. */
export function projectPersonaGoalOutcome(
  root: PersonaWorkItem,
  task: PersonaWorkItem,
  activity: PersonaActivity,
  records: readonly PersonaWorkItem[],
  now = clock.now(),
): { root: PersonaWorkItem; taskStatus: PersonaWorkItem['status']; taskDeferredUntil?: number } {
  const original = root.goal!;
  if (original.lastActivityId === activity.id || original.state !== 'active') {
    return { root, taskStatus: task.status };
  }
  const outcome = activity.outcome;
  const isRoot = root.id === task.id;
  const success = activity.status === 'completed' && outcome?.resolution === 'succeeded';
  const taskDependenciesComplete = task.dependencyIds.every((id) => records.some((item) => item.id === id && item.status === 'completed'));
  const unfinishedChildren = records.some((item) => item.parentGoalId === root.id
    && item.id !== task.id && !TERMINAL_TASKS.has(item.status));
  const achieved = original.completionPolicy !== 'until_stopped'
    && isRoot && success && outcome?.goalAchieved === true && !unfinishedChildren
    && root.dependencyIds.every((id) => records.some((item) => item.id === id && item.status === 'completed'));
  const humanBlocker = Boolean(outcome?.blockerKind && HUMAN_BLOCKERS.has(outcome.blockerKind));
  const partialProgress = activity.status === 'completed' && outcome?.resolution === 'partial'
    && Boolean(outcome.summary && outcome.summary !== original.progressSummary);
  const progress = success || partialProgress;
  const failures = progress ? 0 : original.consecutiveFailures + 1;
  const otherReadyChildren = records.some((item) => item.parentGoalId === root.id && item.id !== task.id && ready(item, records));
  const exhausted = failures >= original.maxConsecutiveFailures;
  const recovering = exhausted || humanBlocker;
  const taskRetryDelay = Math.max(original.continuationIntervalMs, outcome?.retryAfterMs ?? 0,
    progress ? 0 : Math.min(6 * 60 * 60 * 1_000, original.continuationIntervalMs * 2 ** Math.min(failures - 1, 10)));
  const delay = otherReadyChildren ? original.continuationIntervalMs
    : Math.max(original.continuationIntervalMs, outcome?.retryAfterMs ?? 0,
    recovering ? Math.min(6 * 60 * 60 * 1_000, 5 * 60_000 * 2 ** Math.min(original.recoveryCount ?? 0, 6))
      : progress ? 0 : Math.min(6 * 60 * 60 * 1_000, original.continuationIntervalMs * 2 ** Math.min(failures - 1, 10)));
  const reason = humanBlocker
    ? outcome?.nextAction ?? outcome?.summary ?? 'This goal needs information or authorization before it can continue.'
    : 'Repeated attempts made no verified progress. Reassess the approach, inspect prior effects, and execute a different strategy.';
  const taskStatus = achieved ? 'completed'
    : isRoot ? 'open'
      : success ? taskDependenciesComplete ? 'completed' : 'open'
        : humanBlocker || exhausted ? 'blocked' : 'open';
  const nextGoal: PersonaGoalState = {
    ...clearPersonaGoalPending(original),
    state: achieved ? 'completed' : 'active',
    nextRunAt: achieved ? undefined : now + delay,
    consecutiveFailures: recovering ? 0 : failures,
    recoveryCount: (original.recoveryCount ?? 0) + (recovering ? 1 : 0),
    recoveryNotes: progress ? original.recoveryNotes : [...(original.recoveryNotes ?? []),
      `${outcome?.resolution ?? activity.status}: ${outcome?.summary ?? activity.error ?? 'No structured progress reported.'} ${outcome?.nextAction ?? ''}`].slice(-KEPT_NOTES),
    ...(progress ? { lastProgressAt: now } : {}),
    progressSummary: (outcome?.decisionSource === 'engine' ? undefined : outcome?.summary) ?? original.progressSummary,
    interventionReason: humanBlocker ? reason : undefined,
    lastActivityId: activity.id,
  };
  return {
    root: PersonaWorkItemSchema.parse({
      ...root,
      ...(isRoot ? { afterInterruption: undefined } : {}),
      status: achieved ? 'completed' : 'open',
      goal: nextGoal,
      nextAction: recovering ? `${reason} Continue any independent work and periodically recheck the blocked dependency.` : outcome?.nextAction ?? root.nextAction,
      updatedAt: Math.max(now, root.updatedAt + 1),
      completedAt: achieved ? now : undefined,
    }) as PersonaWorkItem,
    taskStatus,
    ...(!isRoot && !success && !humanBlocker && !exhausted && (!progress || outcome?.retryAfterMs)
      ? { taskDeferredUntil: now + taskRetryDelay } : {}),
  };
}

/** Notes in the goal's own record, which every round loads. work_item_list with attempts_of reads all attempts there ever were. */
const KEPT_NOTES = 10;
const SHOWN_TASKS = 40;

const shortened = (text: string, chars: number) => text.length <= chars ? text
  : `${text.slice(0, chars)}… (${text.length - chars} more characters: work_item_list has the whole text)`;

/** The round limits that can stop this goal, so the Persona plans to them (#1701). */
interface RoundLimits { round: number; maxRounds?: number; today: number; perDay: number }

/**
 * A goal round's message. `light` is true only when every AI step of the
 * Persona gets Light guidance (#1701): it leaves out the generic opening and
 * the repeated "verify"; goal, criteria, completion policy, task, progress,
 * failed approaches, task list and the owner, repeat and human-input lines stay
 * word for word.
 */
function roundPrompt(root: PersonaWorkItem, task: PersonaWorkItem, listed: PersonaWorkItem[], interrupted: ReadonlySet<string>, limits: RoundLimits, light = false): string {
  return [
    light ? '' : 'Advance this ongoing Persona goal autonomously. Perform concrete useful work, verify results, and preserve the next step.',
    light
      ? 'When available, call report_activity_outcome before finishing. succeeded means this round/task succeeded, not that the entire goal is done. Set goal_achieved:true only in a goal round after completing all goal tasks. For ongoing responsibilities without a finite end, leave goal_achieved false.'
      : 'When available, call report_activity_outcome before finishing. succeeded means this round/task succeeded, not that the entire goal is done. Set goal_achieved:true only in a goal round after verifying all success criteria and completing all goal tasks. For ongoing responsibilities without a finite end, leave goal_achieved false.',
    'Use partial with the concrete progress and next_action when more work remains; use transient/external blocker_kind and retry_after_ms when waiting can resolve a problem. The runtime will continue without another user prompt.',
    'If this immutable Flow does not expose report_activity_outcome, include a legacy outcome tag in your final assistant output instead: <persona_activity_outcome>{"resolution":"partial","summary":"Describe actual verified progress","nextAction":"Describe the next concrete action","goalAchieved":false}</persona_activity_outcome>. Replace the example values with your actual outcome; use camelCase nextAction, blockerKind, retryAfterMs, and goalAchieved in this legacy JSON.'
      + (light ? '' : ' Use succeeded only for a successful round/task and goalAchieved:true only for verified completion of the entire goal.'),
    `Goal ID: ${root.id}`,
    `Goal: ${root.title}`,
    `Round ${limits.round}${limits.maxRounds !== undefined ? ` of ${limits.maxRounds}` : ''}; round ${limits.today} of ${limits.perDay} allowed today.`,
    root.description ? `Goal details: ${shortened(root.description, 10_000)}` : '',
    `Success criteria: ${root.goal!.successCriteria}`,
    root.goal!.completionPolicy === 'until_stopped'
      ? 'Completion policy: keep this responsibility active until its owner stops it. Report achieved milestones as round progress; never declare this ongoing responsibility complete.'
      : 'Completion policy: finish only when all success criteria have been verified.',
    `Current assigned Task ID: ${task.id}`,
    task.id !== root.id ? `Task: ${task.title}\n${shortened(task.description ?? '', 10_000)}` : 'This is a goal planning/execution round. Choose the most useful next action and execute it.',
    `Last progress: ${root.goal!.progressSummary ?? 'No previous progress recorded.'}`,
    ...(root.goal!.recoveryNotes?.length ? ['Previous failed approaches (inspect the evidence and choose alternatives):', ...root.goal!.recoveryNotes,
      `Older attempts and what came of them: work_item_list with attempts_of "${root.id}".`] : []),
    `Next step: ${(task.nextAction ?? root.nextAction ?? 'Inspect existing work, then choose and execute the next useful action.')}`,
    task.afterInterruption ? `The last run of this Task was interrupted, and what it had already done is not certain. ${task.afterInterruption === 'restart'
      ? 'Its owner asked to do the work again from the beginning; the interrupted run may have left something behind, so look first and replace or remove it.'
      : 'Its owner asked to go on: look at what is already there before doing anything a second time, then do the rest.'}` : '',
    `Existing goal tasks${listed.length > SHOWN_TASKS
      ? `, ${SHOWN_TASKS} of ${listed.length}, unfinished ones first (work_item_list with parent_goal_id "${root.id}" lists all)` : ''} (reuse these IDs; do not duplicate existing commitments):`,
    ...listed.toSorted((a, b) => Number(TERMINAL_TASKS.has(a.status)) - Number(TERMINAL_TASKS.has(b.status))).slice(0, SHOWN_TASKS).map((item) => (
      `- ${item.id} [${item.status}${interrupted.has(item.id) ? '; interrupted' : ''}${item.goalControlState ? `; owner ${item.goalControlState}` : ''}${item.deferredUntil ? `; retry after ${new Date(item.deferredUntil).toISOString()}` : ''}] ${item.title}; next: ${shortened(item.nextAction ?? '', 500)}`
    )),
    'When available, use work_item_list to inspect the complete backlog and any shortened task details. New tasks you create inherit this goal and will run automatically after this Activity.',
    'Respect owner-paused and owner-stopped Tasks. Do not reopen them or create replacement Tasks to bypass that choice; continue independent work instead.',
    interrupted.size > 0 ? `Interrupted: ${[...interrupted].join(', ')}. What was already done there is not certain, and its owner decides how it goes on. Do not do that work here and do not reopen or replace it.` : '',
    'Resolve ordinary blockers yourself and try alternatives. Ask for human input only when required information, authorization, or an external decision is genuinely unavailable; keep independent work moving.',
    'Before repeating an interrupted or failed operation, inspect persisted artifacts and external state to avoid duplicate side effects.',
  ].filter(Boolean).join('\n');
}

interface GoalWorkspaceRuntime {
  workspaceId: string;
  /** The Personas whose goals may have something to do; the others are not looked at. */
  personaIds: Set<string>;
  /** Added since the current pass read them, so that pass cannot take them off the list. */
  added: Set<string>;
  /** Something changed since the last pass began, so the next one does not wait. */
  hasNews?: boolean;
  timer?: PersonaRuntimeTimer;
  running?: Promise<void>;
  stopped: boolean;
}

declare global {
  var __flujo_persona_goal_runtimes_v2: Map<string, GoalWorkspaceRuntime> | undefined;
  var __flujo_persona_goal_changes: (() => void) | undefined;
}
const runtimes = global.__flujo_persona_goal_runtimes_v2 ??= new Map<string, GoalWorkspaceRuntime>();

/** Completing a goal also ends everything that waited for it. */
const UNFINISHED = PERSONA_WORK_ITEM_STATUSES.filter((status) => status !== 'completed');

function goalNeedsWork(item: PersonaWorkItem | undefined): boolean {
  return Boolean(item?.goal && (item.goal.state === 'active' || item.goal.pendingControlId));
}

function watchGoalPersona(current: GoalWorkspaceRuntime, personaId: string): void {
  current.personaIds.add(personaId);
  current.added.add(personaId);
}

global.__flujo_persona_goal_changes ??= onStoredChange(({ workspace, collection, value }) => {
  if (collection !== ENDURING_AGENT_COLLECTIONS.workItems) return;
  const item = value as PersonaWorkItem | undefined;
  const current = runtimes.get(workspace);
  if (!current || !item || !goalNeedsWork(item)) return;
  watchGoalPersona(current, item.personaId);
  if (!current.timer && !current.running) arm(current);
});

function runtime(): GoalWorkspaceRuntime {
  const workspaceId = getCurrentWorkspace();
  let current = runtimes.get(workspaceId);
  if (!current) {
    current = { workspaceId, personaIds: new Set(), added: new Set(), stopped: false };
    runtimes.set(workspaceId, current);
  }
  return current;
}

export function clearPersonaGoalPendingControl(goal: PersonaGoalState): PersonaGoalState {
  const cleared = { ...goal };
  delete cleared.pendingControlId;
  delete cleared.pendingControlAction;
  delete cleared.pendingControlFromState;
  delete cleared.pendingControlToState;
  delete cleared.pendingControlRequestedAt;
  delete cleared.pendingControlAppliedAt;
  delete cleared.pendingControlDispatchIds;
  return cleared;
}

interface PendingPersonaGoalControlPlan {
  goalId: string;
  controlId: string;
  action: 'pause' | 'retry' | 'stop';
  dispatchIds: string[];
}

async function appendPendingPersonaGoalControl(
  lock: PersonaRuntimeLock,
  root: PersonaWorkItem,
): Promise<PendingPersonaGoalControlPlan | null> {
  const goal = root.goal;
  if (!goal?.pendingControlId) return null;
  if (!goal.pendingControlAction
    || !goal.pendingControlFromState
    || !goal.pendingControlToState
    || goal.pendingControlRequestedAt === undefined
    || goal.pendingControlAppliedAt === undefined
    || !Array.isArray(goal.pendingControlDispatchIds)) {
    throw new PersonaDomainConflictError('The ongoing goal has an incomplete pending control record.');
  }
  await appendPersonaRuntimeEvent(root.personaId, {
    eventId: goal.pendingControlId,
    type: 'goal:control',
    goalId: root.id,
    controlId: goal.pendingControlId,
    action: goal.pendingControlAction,
    fromState: goal.pendingControlFromState,
    toState: goal.pendingControlToState,
    requestedAt: goal.pendingControlRequestedAt,
    appliedAt: goal.pendingControlAppliedAt,
  });
  await lock.assertOwned();
  return {
    goalId: root.id,
    controlId: goal.pendingControlId,
    action: goal.pendingControlAction,
    dispatchIds: [...goal.pendingControlDispatchIds],
  };
}

/**
 * Reconcile the durable control outbox across state, event and cancellation
 * stores. The marker is cleared only after all effects are durable; every step
 * is idempotent across process termination and ambiguous acknowledgements.
 */
export async function reconcilePendingPersonaGoalControls(
  personaId: string,
  goalId?: string,
): Promise<void> {
  const plans = await withPersonaRuntimeLock(personaId, async (lock) => {
    const records = await listPersonaWorkItems(personaId);
    const pending = records.filter(item => item.goal?.pendingControlId
      && (!goalId || item.id === goalId));
    const values: PendingPersonaGoalControlPlan[] = [];
    for (const root of pending) {
      const value = await appendPendingPersonaGoalControl(lock, root);
      if (value) values.push(value);
    }
    return values;
  });
  for (const plan of plans) {
    if (plan.action === 'retry') continue;
    for (const dispatchId of plan.dispatchIds) {
      await cancelPersonaFlowDispatchById({
        personaId,
        dispatchId,
        controlId: plan.controlId,
        reason: plan.action === 'pause'
          ? 'The ongoing goal was paused.'
          : 'The ongoing goal was stopped.',
      }, { waitForCompletion: true });
    }
  }
  await withPersonaRuntimeLock(personaId, async (lock) => {
    for (const plan of plans) {
      const current = await getPersonaWorkItem(personaId, plan.goalId);
      if (!current?.goal || current.goal.pendingControlId !== plan.controlId) continue;
      await lock.assertOwned();
      await savePersonaWorkItem(PersonaWorkItemSchema.parse({
        ...current,
        goal: clearPersonaGoalPendingControl(current.goal),
        updatedAt: Math.max(clock.now(), current.updatedAt + 1),
      }) as PersonaWorkItem);
    }
  });
}

async function appendGoalRoundReservation(root: PersonaWorkItem): Promise<void> {
  const goal = root.goal;
  if (!goal?.pendingAttemptKey || !goal.pendingTaskId || !goal.pendingDispatchId) return;
  const cause = goal.pendingRoundCause ?? 'autonomous';
  await appendPersonaRuntimeEvent(root.personaId, {
    eventId: stableEnduringAgentId('goalround-event', {
      workspaceId: getCurrentWorkspace(),
      personaId: root.personaId,
      goalId: root.id,
      attemptKey: goal.pendingAttemptKey,
    }),
    type: 'goal:round',
    goalId: root.id,
    round: goal.rounds,
    attemptKey: goal.pendingAttemptKey,
    taskId: goal.pendingTaskId,
    cause,
    ...(goal.pendingRoundControlId ? { controlId: goal.pendingRoundControlId } : {}),
    dueAt: goal.nextRunAt ?? root.updatedAt,
    reservedAt: root.updatedAt,
    dispatchId: goal.pendingDispatchId,
  });
}

async function reserveRound(personaId: string): Promise<PersonaWorkItem | null> {
  return withPersonaRuntimeLock(personaId, async (lock) => {
    const persona = await getPersona(personaId);
    if (!persona || await getPersonaDeletionTombstone(personaId)
      || persona.lifecycleState === 'disabled' || persona.lifecycleState === 'sleeping'
      || persona.provisioningState !== 'ready') return null;
    const records = await listPersonaWorkItems(personaId);
    const now = clock.now();
    const roots = records.filter((item) => item.goal?.state === 'active' && !TERMINAL_TASKS.has(item.status))
      .sort((a, b) => (a.goal!.nextRunAt ?? 0) - (b.goal!.nextRunAt ?? 0)
        || PRIORITY[a.priority] - PRIORITY[b.priority] || a.createdAt - b.createdAt);
    // Keep an admitted round serialized, but do not let an unadmitted intent
    // in backoff starve independent goals. Frozen intents retain their IDs.
    for (const pending of roots.filter((item) => item.goal!.pendingAttemptKey)) {
      const dispatch = pending.goal!.pendingDispatchId ? await getPersonaFlowDispatch(pending.goal!.pendingDispatchId!) : null;
      const admitted = dispatch && (dispatch.state === 'running' || dispatch.state === 'waiting'
        || (dispatch.state === 'queued' && dispatch.mailboxItemId));
      if (admitted || (pending.goal!.nextRunAt ?? 0) <= now) {
        await appendGoalRoundReservation(pending);
        return pending;
      }
    }
    for (const root of roots) {
      const goal = { ...root.goal! };
      if ((goal.nextRunAt ?? 0) > now) continue;
      if (!root.dependencyIds.every((id) => records.some((item) => item.id === id && item.status === 'completed'))) continue;
      if (goal.maxRounds !== undefined && goal.rounds >= goal.maxRounds) {
        await lock.assertOwned();
        await savePersonaWorkItem({ ...root, status: 'blocked', updatedAt: Math.max(now, root.updatedAt + 1),
          goal: { ...goal, state: 'needs_input', nextRunAt: undefined, interventionReason: 'The configured total round limit was reached. Increase the limit or remove it, then resume.' } });
        continue;
      }
      if (now - goal.dailyWindowStartedAt >= DAY_MS) {
        goal.dailyWindowStartedAt = now;
        goal.roundsInWindow = 0;
      }
      if (goal.roundsInWindow >= goal.maxRoundsPerDay) {
        await lock.assertOwned();
        await savePersonaWorkItem({ ...root, updatedAt: Math.max(now, root.updatedAt + 1), goal: {
          ...goal, nextRunAt: goal.dailyWindowStartedAt + DAY_MS,
        } });
        continue;
      }
      const listed = records.filter((item) => item.parentGoalId === root.id);
      const children = listed.filter((item) => ready(item, records))
        .sort((a, b) => PRIORITY[a.priority] - PRIORITY[b.priority] || a.createdAt - b.createdAt);
      const unfinished = [root, ...listed].filter((item) => !TERMINAL_TASKS.has(item.status));
      const interrupted = await interruptedTasks(personaId, unfinished.map((item) => item.id));
      const goesOnLater = unfinished.some((item) => item !== root && item.status !== 'blocked' && !item.goalControlState && !interrupted.has(item.id));
      let task: PersonaWorkItem | undefined;
      for (const candidate of [...children, ...(ready(root, records) ? [root] : [])]) {
        if (!interrupted.has(candidate.id)) { task = candidate; break; }
        if (candidate === root && goesOnLater) continue;
        await lock.assertOwned();
        await savePersonaWorkItem({ ...candidate, status: 'blocked', updatedAt: Math.max(now, candidate.updatedAt + 1),
          ...(candidate === root ? { goal: { ...goal, state: 'needs_input' as const, nextRunAt: undefined } } : {}) });
      }
      if (!task) continue;
      const round = goal.rounds + 1;
      const attemptKey = stableEnduringAgentId('goalround', { workspaceId: getCurrentWorkspace(), personaId, goalId: root.id, round });
      const roundCause = goal.pendingRoundCause ?? 'autonomous';
      const reserved = PersonaWorkItemSchema.parse({
        ...root,
        updatedAt: Math.max(now, root.updatedAt + 1),
        goal: {
          ...goal,
          rounds: round,
          roundsInWindow: goal.roundsInWindow + 1,
          pendingTaskId: task.id,
          pendingAttemptKey: attemptKey,
          pendingDispatchId: personaFlowDispatchId(personaId, attemptKey),
          pendingPrompt: roundPrompt(root, task, listed, interrupted,
            { round, maxRounds: goal.maxRounds, today: goal.roundsInWindow + 1, perDay: goal.maxRoundsPerDay },
            await personaGuidanceIsLight(personaId)),
          pendingPriority: task.priority,
          pendingRoundCause: roundCause,
          ...(goal.pendingRoundControlId
            ? { pendingRoundControlId: goal.pendingRoundControlId }
            : {}),
        },
      }) as PersonaWorkItem;
      await lock.assertOwned();
      const saved = await savePersonaWorkItem(reserved);
      await appendGoalRoundReservation(saved);
      return saved;
    }
    return null;
  });
}

async function advancePersona(personaId: string): Promise<void> {
  if (workspaceMutationStatus().blocked || runtime().stopped) return;
  await reconcilePendingPersonaGoalControls(personaId);
  const root = await reserveRound(personaId);
  if (!root?.goal?.pendingAttemptKey || !root.goal.pendingTaskId || !root.goal.pendingPrompt) return;
  try { await advanceReservedGoal(root); }
  catch (error) {
    log.warn(`Could not admit ongoing goal ${root.id}:`, error);
    await recoverGoalAdmissionFailure(personaId, error, root.id);
  }
}

async function advanceReservedGoal(root: PersonaWorkItem): Promise<void> {
  const personaId = root.personaId;
  const intent = root.goal!;
  let dispatch = intent.pendingDispatchId ? await getPersonaFlowDispatch(intent.pendingDispatchId) : null;
  const task = await getPersonaWorkItem(personaId, intent.pendingTaskId!);
  if (intent.pendingDispatchId && task?.revokedGoalDispatchId === intent.pendingDispatchId) {
    // Recover a control interrupted after saving the child's revocation but
    // before releasing its root's pending round or cancelling the dispatcher.
    await withPersonaRuntimeLock(personaId, async (lock) => {
      const current = await getPersonaWorkItem(personaId, root.id);
      if (current?.goal?.state !== 'active' || current.goal.pendingDispatchId !== intent.pendingDispatchId) return;
      await lock.assertOwned();
      await savePersonaWorkItem({ ...current, updatedAt: Math.max(clock.now(), current.updatedAt + 1),
        goal: { ...clearPersonaGoalPending(current.goal), nextRunAt: clock.now() } });
    });
    if (dispatch && !['completed', 'error', 'cancelled'].includes(dispatch.state)) {
      await cancelPersonaFlowDispatchById({ personaId, dispatchId: dispatch.id,
        reason: 'This goal Task was paused or stopped by its owner.' }, { waitForCompletion: true });
    }
    notifyPersonaGoalChanged(personaId);
    return;
  }
  if (!dispatch || (dispatch.state === 'queued' && !dispatch.mailboxItemId)) {
    const admitted = await submitPersonaFlowDispatch({
      personaId,
      idempotencyKey: intent.pendingAttemptKey!,
      kind: 'assignment',
      priority: intent.pendingPriority ?? root.priority,
      source: { kind: 'assignment', sourceId: intent.pendingTaskId },
      relationKey: `persona-task:${intent.pendingTaskId}`,
      summary: `Ongoing goal ${root.id}`,
      flowInput: { messages: [{ role: 'user', content: intent.pendingPrompt! }], mode: 'conversation',
        title: `Ongoing goal ${root.id}`, source: 'internal', userTurn: true,
        requireApproval: false, onApprovalRequired: 'fail' },
    }, {
      waitForCompletion: false,
      validateAdmission: async () => {
        const current = await getPersonaWorkItem(personaId, root.id);
        const task = await getPersonaWorkItem(personaId, intent.pendingTaskId!);
        const persona = await getPersona(personaId);
        const records = task ? await listPersonaWorkItems(personaId) : [];
        if (runtime().stopped || workspaceMutationStatus().blocked || !current || current.goal?.state !== 'active' || current.goal.pendingAttemptKey !== intent.pendingAttemptKey
          || !task || !ready(task, records)
          || !persona || ['disabled', 'sleeping'].includes(persona.lifecycleState)) {
          throw new PersonaDomainConflictError('The ongoing goal is no longer ready for this round.');
        }
      },
    });
    dispatch = admitted.dispatch;
    await withPersonaRuntimeLock(personaId, async (lock) => {
      const current = await getPersonaWorkItem(personaId, root.id);
      if (!current?.goal || current.goal.pendingAttemptKey !== intent.pendingAttemptKey) return;
      await lock.assertOwned();
      await savePersonaWorkItem({ ...current, updatedAt: Math.max(clock.now(), current.updatedAt + 1),
        goal: { ...current.goal, pendingDispatchId: dispatch!.id } });
    });
  }
  if (dispatch.state === 'queued' && dispatch.mailboxItemId && !runtime().stopped && !workspaceMutationStatus().blocked) {
    void pumpPersonaFlowDispatches(personaId).catch((error) => log.warn(`Could not resume admitted goal work for ${personaId}:`, error));
  }
  if (dispatch.activityId && ['completed', 'error', 'cancelled'].includes(dispatch.state)) {
    const activity = await getPersonaActivity(personaId, dispatch.activityId);
    if (activity) {
      const { synchronizeAssignedWorkItemFromActivity } = await import('./workItems');
      await synchronizeAssignedWorkItemFromActivity(activity);
    }
  } else if (!dispatch.activityId && ['completed', 'error', 'cancelled'].includes(dispatch.state)) {
    await recordGoalAdmissionFailure(personaId, root, dispatch.error?.message ?? 'The goal round ended before acquiring execution authority.', true);
  }
}

async function recordGoalAdmissionFailure(personaId: string, root: PersonaWorkItem, message: string, clearPending: boolean): Promise<void> {
  await withPersonaRuntimeLock(personaId, async (lock) => {
    const current = await getPersonaWorkItem(personaId, root.id);
    if (!current?.goal || current.goal.state !== 'active'
      || current.goal.pendingAttemptKey !== root.goal?.pendingAttemptKey) return;
    const failures = current.goal.consecutiveFailures + 1;
    const now = clock.now();
    await lock.assertOwned();
    await savePersonaWorkItem({ ...current, updatedAt: Math.max(now, current.updatedAt + 1),
      nextAction: `Inspect and recover the previous admission failure before repeating work: ${message.slice(0, 2_000)}`,
      goal: {
        ...(clearPending ? clearPersonaGoalPending(current.goal) : current.goal),
        consecutiveFailures: failures,
        nextRunAt: now + Math.min(6 * 60 * 60 * 1_000, current.goal.continuationIntervalMs * 2 ** Math.min(failures - 1, 10)),
        recoveryNotes: [...(current.goal.recoveryNotes ?? []), message].slice(-KEPT_NOTES),
      },
    });
  });
}

async function recoverGoalAdmissionFailure(personaId: string, error: unknown, rootId: string): Promise<void> {
  const records = await listPersonaWorkItems(personaId);
  const root = records.find((item) => item.id === rootId && item.goal?.state === 'active' && item.goal.pendingAttemptKey);
  if (!root?.goal) return;
  const task = records.find((item) => item.id === root.goal!.pendingTaskId);
  // A changed/deleted dependency invalidates this frozen admission intent. Cancel
  // it before replanning, so a later startup cannot resurrect the old delivery.
  const invalid = !task || !ready(task, records);
  if (invalid && root.goal.pendingDispatchId) {
    const dispatch = await getPersonaFlowDispatch(root.goal.pendingDispatchId);
    if (dispatch && !['completed', 'error', 'cancelled'].includes(dispatch.state)) {
      await cancelPersonaFlowDispatchById({ personaId, dispatchId: dispatch.id,
        reason: 'The saved goal task changed before its round could be admitted.' }, { waitForCompletion: true });
    }
  }
  await recordGoalAdmissionFailure(personaId, root, error instanceof Error ? error.message : 'Goal admission failed.', invalid);
}

function arm(current: GoalWorkspaceRuntime, delay = POLL_MS): void {
  if (current.stopped) return;
  current.timer?.clear();
  current.timer = clock.setTimer(() => {
    current.timer = undefined;
    void runWithWorkspace(current.workspaceId, () => reconcilePersonaGoals()).catch((error) => {
      log.warn('Ongoing goal reconciliation failed:', error);
    });
  }, delay);
  current.timer.unref();
}

/** Register a newly created/changed goal without holding the caller's mutation lock. */
export function notifyPersonaGoalChanged(personaId: string): void {
  const current = runtime();
  watchGoalPersona(current, personaId);
  if (current.stopped) return;
  current.hasNews = true;
  arm(current, 1);
}

/** Bounded per-workspace sweep. No model calls occur outside normal Persona dispatch. */
export function reconcilePersonaGoals(personaId?: string): Promise<void> {
  const current = runtime();
  if (current.stopped) return Promise.resolve();
  if (personaId) watchGoalPersona(current, personaId);
  if (current.running) return current.running;
  if (current.personaIds.size === 0) return Promise.resolve();
  current.hasNews = false;
  current.running = runWithWorkspace(current.workspaceId, async () => {
    if (await isEncryptionLocked() || workspaceMutationStatus().blocked) return;
    for (const id of current.personaIds) {
      if (current.stopped) break;
      try {
        current.added.delete(id);
        if ((await listPersonaWorkItems(id, { statuses: UNFINISHED })).some(goalNeedsWork)) await advancePersona(id);
        else if (!current.added.has(id)) current.personaIds.delete(id);
      } catch (error) {
        log.warn(`Could not advance ongoing goals for ${id}:`, error);
      }
    }
  }).finally(() => {
    current.running = undefined;
    if (current.personaIds.size > 0) arm(current, current.hasNews ? 1 : POLL_MS);
  });
  return current.running;
}

/** Called after workspace unlock and runtime recovery. Pending intents retain their attempt IDs. */
export async function startPersonaGoalRuntime(): Promise<void> {
  const current = runtime();
  current.stopped = false;
  for (const persona of await listPersonasStrict()) watchGoalPersona(current, persona.id);
  await reconcilePersonaGoals();
}

export function stopPersonaGoalRuntime(): void {
  const current = runtime();
  current.stopped = true;
  current.timer?.clear();
  current.timer = undefined;
}

export async function stopAndDrainPersonaGoalRuntime(): Promise<void> {
  stopPersonaGoalRuntime();
  // A timer callback may already be reading or writing this workspace. Drain
  // it before workspace retirement removes the namespace beneath it.
  await runtime().running;
}
