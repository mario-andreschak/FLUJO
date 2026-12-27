import { createLogger } from '@/utils/logger';
import { StorageKey } from '@/shared/types/storage';
import type { FlujoChatMessage } from '@/shared/types/chat';
import type { FlowInvocationSource } from '@/shared/types/execution/invocation';
import { FlowExecutor } from '@/backend/execution/flow/FlowExecutor';
import { withConversationExecutionLock } from '@/backend/execution/flow/conversationExecutionLock';
import { loadConversationState } from '@/backend/execution/flow/loadConversationState';
import { persistConversationState } from '@/backend/execution/flow/persistConversationState';
import { appendRawForState } from '@/backend/execution/flow/conversationLog';
import { bringResult } from '@/backend/execution/flow/bringResult';
import { publishHelperThatWentOn } from '@/backend/execution/flow/subflowCommunication';
import { continueWorkOf } from '@/backend/services/accounts/context';
import { applyApprovalDecision } from '@/backend/execution/flow/resumeAfterApproval';
import {
  approvalActionFor, decideHumanTask, delegatedHumanTasks, expireHumanTask, receiptOf, type HumanDecisionResult, type HumanTaskReceipt,
} from '@/backend/execution/flow/humanTask';
import { isAnsweredByPersona } from '@/backend/execution/flow/personaConversationOwnership';
import {
  acquireFlowRunAdmission, isFlowRunPressureError, withFlowRunAdmission, type FlowRunAdmissionPermit,
} from '@/backend/execution/flow/runAdmission';
import { isHeldBack } from '@/backend/execution/flow/runBarrier';
import { waitForTurnOfChat } from '@/backend/execution/flow/runTurn';
import { runFlow } from '@/backend/execution/flow/runFlow';
import type { HumanTaskDecision, SharedState } from '@/backend/execution/flow/types';
import { getPendingApproval, putPendingApproval, removePendingApproval } from '@/backend/services/scheduler/pendingApprovals';
import { updateRunRecord } from '@/backend/services/scheduler/runHistory';
import { resumePersonaFlowDispatch } from '@/backend/services/enduringAgents/personaDispatcher';
import { isWaitingForPerson } from '@/backend/execution/flow/pendingInputs';
import { approvalLevelOf } from '@/backend/execution/flow/approvalSetting';
import { isPastDeadline, type HumanAnswer } from '@/utils/shared/humanStep';
import { syncHumanTaskEntry, updateHumanTaskEntry } from './humanTaskIndex';

const log = createLogger('backend/services/humanTasks/continueHumanTask');

type Refusal = Extract<HumanDecisionResult, { kind: 'refused' }>;

export type HumanTaskContinuation =
  /** The run went on and stopped at its next natural point. */
  | { status: 'continued'; runStatus?: string; receipt?: HumanTaskReceipt }
  /** A Persona dispatcher took the run over; it continues there. */
  | { status: 'dispatched'; dispatchState: string; receipt?: HumanTaskReceipt }
  /** Nothing to do: no saved answer, already applied, or a different step waits now. */
  | { status: 'idle' }
  /** FLUJO is busy. The answer stays saved; the sweep tries again in a minute. */
  | { status: 'busy' }
  /** The conversation cannot continue from here (for example an incomplete Persona record). */
  | { status: 'blocked'; reason: string }
  /** An answer given with `answer` did not fit; the step keeps waiting. */
  | { status: 'refused'; refusal: Refusal };

/** An answer to record and use in one go, for runs only their Persona dispatcher may change. */
export interface HumanTaskAnswerOption {
  accept: boolean;
  answer: HumanAnswer;
  channel: HumanTaskDecision['channel'];
  answeredOn?: string;
}

function outputText(state: SharedState | undefined): string | undefined {
  const last = state?.messages[state.messages.length - 1];
  return (last?.role === 'assistant' && typeof last.content === 'string' && last.content) || undefined;
}

/** Bring a scheduled run's history and approval inbox up to date after it went on. */
async function reconcileScheduledRun(conversationId: string): Promise<void> {
  const entry = await getPendingApproval(conversationId);
  if (!entry || entry.terminalPublication) return;
  const finalState = await loadConversationState(conversationId);
  if (finalState?.status === 'awaiting_tool_approval') {
    const remaining = (finalState.pendingToolCalls ?? []).map((call) => ({
      id: call.id, name: call.type === 'function' ? call.function.name : String(call.type),
    }));
    await putPendingApproval({ ...entry, pendingToolCalls: remaining });
    return;
  }
  const status: 'completed' | 'error' = finalState?.status === 'completed' ? 'completed' : 'error';
  await updateRunRecord(entry.plannedExecutionId, entry.runId, {
    status,
    finishedAt: new Date().toISOString(),
    outputText: outputText(finalState),
    usage: finalState?.usage,
    error: status === 'completed' ? undefined : `Run ended with status "${finalState?.status ?? 'unknown'}" after a Human step`,
    pendingApproval: undefined,
  });
  await removePendingApproval(conversationId);
}

/** Whoever waited for a run that stood still and went on hears what became of it. */
export async function tellWhoWaited(conversationId: string): Promise<void> {
  await reconcileScheduledRun(conversationId).catch((error) =>
    log.warn('Could not update the scheduled run of a chat that went on', { conversationId, error }));
  await publishHelperThatWentOn(conversationId).catch((error) =>
    log.warn('A helper that went on could not bring its result yet', { conversationId, error }));
  await bringResult(conversationId);
}

/** The sub-flow parent that waits for this child, if it still does. It can be at work on the answer of another child. */
async function waitingParentOf(state: SharedState | undefined, conversationId: string): Promise<SharedState | undefined> {
  const parentId = state?.parentRunId ?? state?.parentConversationId;
  if (!parentId) return undefined;
  const parent = await loadConversationState(parentId).catch(() => undefined);
  return parent && ['awaiting_tool_approval', 'running'].includes(parent.status ?? '')
    && delegatedHumanTasks(parent).some((task) => task.conversationId === conversationId) ? parent : undefined;
}

/**
 * The top run that waits, through its sub-flows, for this conversation's Human step.
 * Answering a child goes on from there, so each Subflow step joins its children once.
 */
export async function waitingRootOf(conversationId: string): Promise<string> {
  let current = conversationId;
  const visited = new Set([current]);
  for (;;) {
    const parent = await waitingParentOf(await loadConversationState(current).catch(() => undefined), current);
    if (!parent?.conversationId || visited.has(parent.conversationId)) return current;
    current = parent.conversationId;
    visited.add(current);
  }
}

/** Whether a waiting child, or one of its own children, has something to go on with. */
async function childCanGoOn(conversationId: string, visited: ReadonlySet<string> = new Set()): Promise<boolean> {
  if (visited.has(conversationId)) return false;
  const child = await loadConversationState(conversationId).catch(() => undefined);
  if (!child || child.status !== 'awaiting_tool_approval') return true;
  if (child.humanTask) return Boolean(child.humanTask.decision);
  const nested = [...new Set(delegatedHumanTasks(child).map((task) => task.conversationId))];
  if (nested.length === 0) return true;
  const path = new Set(visited).add(conversationId);
  for (const id of nested) if (await childCanGoOn(id, path)) return true;
  return false;
}

function receiptIn(state: SharedState | undefined, requestId: string): HumanTaskReceipt | undefined {
  const decision = (state?.humanTask?.requestId === requestId && state.humanTask.decision)
    || state?.humanTaskLog?.find((record) => record.requestId === requestId);
  return decision && receiptOf({ requestId }, decision);
}

/** Record a time-out that is due, then hand the saved answer to the waiting call and save. */
async function consumeSavedAnswer(
  conversationId: string,
  target: SharedState,
  options: { overdue: boolean; now: Date },
): Promise<void> {
  const storageKey = `conversations/${conversationId}` as StorageKey;
  const task = target.humanTask;
  if (!task) return;
  const waiting = target.status === 'awaiting_tool_approval'
    && !!target.pendingToolCalls?.some((call) => call.id === task.toolCallId);
  if (options.overdue && expireHumanTask(target, options.now)) {
    log.info('A Human step timed out', { conversationId, requestId: task.requestId });
    await syncHumanTaskEntry(() => updateHumanTaskEntry(task.requestId, {
      status: 'decided', outcome: 'timed_out', decisionId: target.humanTask!.decision!.decisionId, decidedAt: target.humanTask!.decision!.decidedAt,
    }), 'timed out');
    if (!waiting) {
      FlowExecutor.conversationStates.set(conversationId, target);
      await persistConversationState(storageKey, target);
    }
  }
  if (!waiting || !target.humanTask?.decision) return;
  const applied = await applyApprovalDecision(target, task.toolCallId, approvalActionFor(target.humanTask.decision));
  if (applied.outcome === 'tool_not_found' || applied.outcome === 'human_refused') {
    throw new Error('The saved answer no longer matches the waiting step.');
  }
  target.lastResponse = undefined;
  target.lastError = undefined;
  target.errorEventEmitted = false;
  FlowExecutor.conversationStates.set(conversationId, target);
  await persistConversationState(storageKey, target);
  await appendRawForState(target, applied.appendedMessages.map((message: FlujoChatMessage) => ({ type: 'message', message })));
}

/** Check an answer on a copy, so a Persona's run is only handed over with an answer that fits. */
function dryRun(state: SharedState, requestId: string, answer: HumanTaskAnswerOption): Refusal | undefined {
  if (state.humanTask?.requestId !== requestId) return undefined;
  const result = decideHumanTask({ humanTask: structuredClone(state.humanTask) }, {
    requestId, ...answer,
  });
  return result.kind === 'refused' ? result : undefined;
}

/** Record the answer for real inside the dispatcher's preparation; the dry run already passed. */
function recordAnswer(state: SharedState, requestId: string, answer: HumanTaskAnswerOption | undefined): void {
  if (!answer || state.humanTask?.requestId !== requestId) return;
  const result = decideHumanTask(state, { requestId, ...answer });
  if (result.kind === 'refused') throw new Error(result.error);
}

/** The place for a chat that goes on now, or why there is none. */
function placeFor({ messages }: SharedState, conversationId: string): FlowRunAdmissionPermit | 'held' | 'busy' {
  if (isHeldBack()) return 'held';
  try {
    return acquireFlowRunAdmission({ conversationId, messages });
  } catch (error) {
    if (!isFlowRunPressureError(error)) throw error;
    log.info('FLUJO is busy; the answer stays saved for the next try', { conversationId });
    return 'busy';
  }
}

/**
 * Goes on with a chat under its lock. While an automation works alone the chat says that it waits for it, and it waits
 * without the lock and with its answer handed over and saved, so that Stop works and a restart loses nothing.
 */
async function goOnAtItsTurn(
  conversationId: string, goOn: () => Promise<HumanTaskContinuation | { status: 'held' }>,
): Promise<HumanTaskContinuation> {
  for (;;) {
    const result = await withConversationExecutionLock(conversationId, goOn);
    if (result.status !== 'held') return result;
    await waitForTurnOfChat(conversationId, {});
  }
}

/**
 * Go on with the top run that waits for its sub-flows' Human steps (#1095). Its Subflow
 * step looks at each waiting child again: a child with an answer goes on from where it
 * stopped, a child that still waits is asked again, and the step joins once nobody
 * waits. Without `consumeChild`, nothing happens until some child can go on, so the
 * minute sweep never wakes a parent for nothing.
 */
export async function continueWaitingParent(
  rootId: string,
  options: {
    source?: FlowInvocationSource;
    /** Runs inside the same preparation, with fresh authority for a Persona's run. */
    consumeChild?: (installAuthority: (state: SharedState) => void) => Promise<void>;
  } = {},
): Promise<HumanTaskContinuation> {
  const result = await goOnAtItsTurn(rootId, async () => {
    const parent = await loadConversationState(rootId);
    if (!parent || parent.status !== 'awaiting_tool_approval' || isWaitingForPerson(parent)) return { status: 'idle' };
    const waits = delegatedHumanTasks(parent);
    if (waits.length === 0) return { status: 'idle' };
    if (parent.personaArchived) return { status: 'blocked', reason: 'An anonymized Persona archive is read-only.' };
    if (!options.consumeChild) {
      let ready = false;
      for (const id of new Set(waits.map((wait) => wait.conversationId))) {
        if (await childCanGoOn(id)) { ready = true; break; }
      }
      if (!ready) return { status: 'idle' };
    }

    if (isAnsweredByPersona(parent)) {
      const attribution = parent.personaAttribution;
      if (!attribution?.activityId || !attribution.behaviorRevisionId) {
        return { status: 'blocked', reason: 'Persona conversation attribution is incomplete.' };
      }
      const dispatch = await resumePersonaFlowDispatch({
        personaId: attribution.personaId,
        activityId: attribution.activityId,
        behaviorRevisionId: attribution.behaviorRevisionId,
        conversationId: rootId,
        reason: 'approval',
        flowInputPatch: {
          requireApproval: approvalLevelOf(parent),
          debug: parent.debugMode ?? false,
          continueDebug: false,
          userTurn: false,
        },
        prepare: async ({ installExecutionAuthority }) => {
          installExecutionAuthority(parent);
          await options.consumeChild?.(installExecutionAuthority);
          return 'resume' as const;
        },
      });
      return { status: 'dispatched', dispatchState: dispatch.state };
    }

    const place = placeFor(parent, rootId);
    if (typeof place === 'string') return { status: place };
    const run = await withFlowRunAdmission(place, async () => {
      await options.consumeChild?.(() => undefined);
      return continueWorkOf(parent, () => runFlow({
        conversationId: rootId,
        mode: 'conversation',
        flujo: true,
        requireApproval: approvalLevelOf(parent),
        superExclusive: parent.superExclusive,
        userTurn: false,
        source: options.source ?? 'chat',
      }));
    });
    return { status: 'continued', runStatus: run.status };
  });
  if (result.status === 'continued' || result.status === 'dispatched') {
    await tellWhoWaited(rootId);
  }
  return result;
}

/**
 * Continue a run whose Human step has a saved answer, or whose deadline passed.
 *
 * Shared by the answer route, which replies first and continues afterwards, and by the
 * sweep, which picks up overdue steps and answers saved before a crash. Everything
 * happens under the conversation's lock, after reading the saved state again, so two
 * callers can never apply one answer twice: the second finds nothing left to do.
 * Capacity is reserved before the answer is used, so a busy FLUJO leaves the run
 * waiting with its answer saved instead of half-continued.
 *
 * A sub-flow child does not go on alone: its answer is used there, then the top run
 * that waits for it goes on (`continueWaitingParent`). A Persona's run only changes
 * through its dispatcher; with `answer`, the answer is checked first and recorded inside
 * the dispatcher's preparation, with fresh authority.
 */
export async function continueHumanTask(
  conversationId: string,
  options: { requestId?: string; expire?: boolean; now?: Date; answer?: HumanTaskAnswerOption } = {},
): Promise<HumanTaskContinuation> {
  const root = await waitingRootOf(conversationId);
  const now = options.now ?? new Date();
  let handOff: { consumeChild?: (install: (state: SharedState) => void) => Promise<void>; source: FlowInvocationSource } | undefined;
  let requestId = options.requestId;

  const result = await goOnAtItsTurn(conversationId, async () => {
    const state = await loadConversationState(conversationId);
    const task = state?.humanTask;
    if (!state || !task || (options.requestId && task.requestId !== options.requestId)) return { status: 'idle' };
    if (state.personaArchived) return { status: 'blocked', reason: 'An anonymized Persona archive is read-only.' };
    requestId = task.requestId;
    const persona = isAnsweredByPersona(state);
    if (options.answer) {
      const refusal = dryRun(state, task.requestId, options.answer);
      if (refusal) return { status: 'refused', refusal };
      if (!persona) recordAnswer(state, task.requestId, options.answer);
    }

    const overdue = !task.decision && options.expire === true && isPastDeadline(task, now);
    if (!task.decision && !overdue && !(persona && options.answer)) return { status: 'idle' };
    const waiting = state.status === 'awaiting_tool_approval'
      && !!state.pendingToolCalls?.some((call) => call.id === task.toolCallId);
    // A run that stopped after the answer was handed over but before the step used it
    // is still 'running' on disk. Anything else has moved on and is left alone.
    if (!waiting && state.status !== 'running') return { status: 'idle' };
    const source: FlowInvocationSource = overdue || task.decision?.channel === 'expiry' ? 'internal' : 'chat';
    const consume = async (target: SharedState) => {
      recordAnswer(target, task.requestId, persona ? options.answer : undefined);
      await consumeSavedAnswer(conversationId, target, { overdue, now });
    };

    if (root !== conversationId) {
      // A sub-flow child: use the answer here, then let the waiting parent go on.
      if (persona) {
        handOff = {
          source,
          consumeChild: async (install) => {
            const child = await loadConversationState(conversationId);
            if (!child) return;
            install(child);
            await consume(child);
          },
        };
      } else {
        await consume(state);
        handOff = { source };
      }
      return { status: 'idle' };
    }

    if (persona) {
      const attribution = state.personaAttribution;
      if (!attribution?.activityId || !attribution.behaviorRevisionId) {
        return { status: 'blocked', reason: 'Persona conversation attribution is incomplete.' };
      }
      const dispatch = await resumePersonaFlowDispatch({
        personaId: attribution.personaId,
        activityId: attribution.activityId,
        behaviorRevisionId: attribution.behaviorRevisionId,
        conversationId,
        reason: 'approval',
        flowInputPatch: {
          requireApproval: approvalLevelOf(state),
          debug: state.debugMode ?? false,
          continueDebug: false,
          userTurn: false,
        },
        prepare: async ({ installExecutionAuthority }) => {
          installExecutionAuthority(state);
          await consume(state);
          return state.status === 'awaiting_tool_approval' ? 'yield' : 'resume';
        },
      });
      return { status: 'dispatched', dispatchState: dispatch.state };
    }

    const place = placeFor(state, conversationId);
    if (place === 'held') await consume(state);
    if (typeof place === 'string') {
      if (options.answer) await persistConversationState(`conversations/${conversationId}` as StorageKey, state);
      return { status: place };
    }
    const run = await withFlowRunAdmission(place, async () => {
      await consume(state);
      return continueWorkOf(state, () => runFlow({
        conversationId,
        mode: 'conversation',
        flujo: true,
        requireApproval: approvalLevelOf(state),
        superExclusive: state.superExclusive,
        userTurn: false,
        source,
      }));
    });
    await tellWhoWaited(conversationId);
    return { status: 'continued', runStatus: run.status };
  });

  const continued = handOff ? await continueWaitingParent(root, handOff) : result;
  if (!options.answer || continued.status === 'refused' || !requestId) return continued;
  const receipt = receiptIn(await loadConversationState(conversationId).catch(() => undefined), requestId);
  return continued.status === 'continued' || continued.status === 'dispatched' ? { ...continued, receipt } : continued;
}
