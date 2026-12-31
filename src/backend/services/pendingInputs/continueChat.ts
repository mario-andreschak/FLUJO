// How a chat that has all its answers goes on: in a run of its own, or through the dispatcher of its agent with memory
// (docs/architecture/human-input-waiting.md, docs/architecture/goes-on-by-itself.md).
import type { StorageKey } from '@/shared/types/storage';
import { approvalLevelOf } from '@/backend/execution/flow/approvalSetting';
import { withAskersTools } from '@/backend/execution/flow/askersTools';
import { isConversationExecutionLocked, outsideConversationExecutionLock, withConversationExecutionLock } from '@/backend/execution/flow/conversationExecutionLock';
import { executionEventBus } from '@/backend/execution/flow/engine/ExecutionEventBus';
import { isInterruptedRun, takeOverWaitingChat } from '@/backend/execution/flow/interruptedRun';
import { loadConversationState } from '@/backend/execution/flow/loadConversationState';
import { emitErrorOnce } from '@/backend/execution/flow/normalizeError';
import { ancestorsOf, dropAnsweredInputs, hasAllAnswers, saveChats, waitsForHelper } from '@/backend/execution/flow/pendingInputs';
import { isAnsweredByPersona } from '@/backend/execution/flow/personaConversationOwnership';
import { acquireFlowRunAdmissionWhenAvailable, isFlowRunPressureError, withFlowRunAdmission } from '@/backend/execution/flow/runAdmission';
import { aloneRunOf, withWorkspaceRunAdmission } from '@/backend/execution/flow/runTurn';
import { runFlow } from '@/backend/execution/flow/runFlow';
import { isAtWorkElsewhere, markOwnRun } from '@/backend/execution/flow/runOwner';
import { activeMeetingOf } from '@/backend/execution/flow/runStateLoading';
import { endStandingPersonaRun } from '@/backend/execution/flow/stopConversationRun';
import type { SharedState } from '@/backend/execution/flow/types';
import { continueWorkOf } from '@/backend/services/accounts/context';
import {
  PersonaFlowDispatchStateError, resumePersonaFlowDispatch, type PersonaFlowDispatchIdentity, type PersonaFlowDispatchState,
} from '@/backend/services/enduringAgents/personaDispatcher';
import { continueLinkedWork } from '@/backend/services/fleet/fleetCaller';
import { tellWhoWaited } from '@/backend/services/humanTasks/continueHumanTask';
import { isUnattendedFlowInvocation, type FlowInvocationSource } from '@/shared/types/execution/invocation';
import { chatAdmissionWaitMs } from '@/utils/http/chatIngress';
import { createLogger } from '@/utils/logger';
import { bindToCurrentWorkspace, workspaceCacheKey } from '@/utils/workspace';

const log = createLogger('backend/services/pendingInputs/continueChat');

/**
 * The chats a run waits in for this one, nearest first; after a restart they are loaded for it. Where one still asks what
 * this one has an answer to, it goes on here with it. While another FLUJO works on this one, that is not settled yet.
 */
export async function loadWaitingParents(state: SharedState): Promise<SharedState[]> {
  for (let child: SharedState | undefined = state, seen = new Set<string>(); child?.parentRunId && !seen.has(child.parentRunId);) {
    seen.add(child.parentRunId);
    child = await loadConversationState(child.parentRunId);
  }
  if (!isInterruptedRun(state) && !await isAtWorkElsewhere(state.recovery)) {
    const changed = dropAnsweredInputs(state);
    for (const chat of changed) if (chat.recovery && !isAnsweredByPersona(chat)) markOwnRun(chat.recovery);
    await saveChats(changed);
  }
  return ancestorsOf(state);
}

/** The top chat that waits for this one. Its run goes on with its helpers, also when it is under way or in another FLUJO. */
export function rootOf(state: SharedState, parents: SharedState[]): SharedState {
  let root = state;
  for (const parent of parents) {
    const isUnderWay = parent.status === 'awaiting_tool_approval' || parent.status === 'running';
    if (!isUnderWay || !waitsForHelper(parent, root.conversationId!)) break;
    root = parent;
  }
  return root;
}

/** Answered chats that wait for a free place to go on. */
const goingOn = new Set<string>();

/** A run that nobody watches stays such a run until a person answers it. */
function sourceOf({ unattended, source = 'internal' }: SharedState): FlowInvocationSource {
  if (!unattended) return 'chat';
  return isUnattendedFlowInvocation(source) ? source : 'internal';
}

async function runWhenPlaceIsFree(conversationId: string, onStart: () => void): Promise<void> {
  for (;;) {
    const state = await loadConversationState(conversationId);
    if (!state || !hasAllAnswers(state)) return;
    let permit;
    try {
      permit = await acquireFlowRunAdmissionWhenAvailable(
        { conversationId, messages: state.messages }, { deadline: Date.now() + chatAdmissionWaitMs() });
    } catch (error) {
      if (isFlowRunPressureError(error) && error.code !== 'FLOW_RUN_INPUT_INVALID') continue;
      throw error;
    }
    return withFlowRunAdmission(permit, () => withConversationExecutionLock(conversationId, async () => {
      onStart();
      if (!hasAllAnswers(state)) return;
      await continueWorkOf(state, () => continueLinkedWork(state, () => withAskersTools(state, () => runFlow({
        conversationId, mode: 'conversation', flujo: state.modelCaller !== 'outside-app', requireApproval: approvalLevelOf(state), userTurn: false, source: sourceOf(state),
      }))));
    }));
  }
}

/** The person sees why the chat did not go on and can try again. */
async function endWithError(conversationId: string, error: unknown): Promise<void> {
  const state = await loadConversationState(conversationId);
  if (!state || isConversationExecutionLocked(conversationId) || !(hasAllAnswers(state) || state.status === 'running')) return;
  state.status = 'error';
  state.pendingInputs = undefined;
  emitErrorOnce(state, executionEventBus.emitterFor(conversationId), error);
  state.lastResponse = { success: false, error: state.lastError?.message };
  await saveChats([state]);
}

/** Goes on with a chat that has all its answers, as soon as FLUJO has a free place. */
export async function runAnsweredChat(conversationId: string): Promise<void> {
  const key = workspaceCacheKey(conversationId);
  if (goingOn.has(key)) return;
  goingOn.add(key);
  try {
    await runWithAnswers(conversationId, () => goingOn.delete(key));
  } catch (error) {
    log.error('A chat could not go on with its answer', { conversationId, error });
    await endWithError(conversationId, error);
  } finally {
    goingOn.delete(key);
  }
}

async function runWithAnswers(conversationId: string, onStart: () => void): Promise<void> {
  const waiting = await loadConversationState(conversationId);
  if (!waiting || !hasAllAnswers(waiting)) return;
  const meetingId = await activeMeetingOf(waiting);
  if (meetingId) {
    executionEventBus.emit(conversationId, { type: 'run:begins', id: waiting.pendingInputAnswers?.at(-1)?.inputId ?? conversationId });
    const { meetingEngine } = await import('@/backend/execution/meeting');
    if (!meetingEngine.isRunning(meetingId)) {
      void meetingEngine.reconcileInterrupted(meetingId).catch(error => log.warn(`Meeting ${meetingId} does not go on yet; it is looked at again later`, error));
    }
    return;
  }
  if (isAnsweredByPersona(waiting)) {
    onStart();
    startWorkOfPersona(conversationId);
    return;
  }
  await withWorkspaceRunAdmission({ conversationId, ...aloneRunOf(waiting) }, () => runWhenPlaceIsFree(conversationId, onStart));
  await tellWhoWaited(conversationId);
}

/** The work of an agent with memory that a chat belongs to. */
export function workOfPersona({ conversationId, personaAttribution }: SharedState): PersonaFlowDispatchIdentity {
  const { personaId, activityId, behaviorRevisionId } = personaAttribution ?? {};
  if (!personaId || !activityId || !behaviorRevisionId) throw new Error('Persona conversation attribution is incomplete.');
  return { personaId, activityId, behaviorRevisionId, conversationId: conversationId! };
}

/**
 * A Persona's chat goes on only through its dispatcher. `first` happens under its authority. Stop can come before its run
 * begins. Returns how its work stands. `first` did not happen while others have that work.
 */
export async function resumeWorkOfPersona(
  root: SharedState, first?: (install: (state: SharedState) => void) => Promise<SharedState | undefined>,
): Promise<PersonaFlowDispatchState> {
  const work = workOfPersona(root);
  const { state } = await resumePersonaFlowDispatch({
    ...work, reason: 'approval',
    flowInputPatch: { requireApproval: approvalLevelOf(root), debug: root.debugMode ?? false, continueDebug: false, userTurn: false },
    ...(first ? {
      prepare: ({ installExecutionAuthority }) => withConversationExecutionLock(work.conversationId!, async () => {
        const chat = await first(installExecutionAuthority);
        return chat && hasAllAnswers(chat) ? 'resume' : 'yield';
      }),
    } : {}),
  }).catch((error) => {
    if (error instanceof PersonaFlowDispatchStateError) return error;
    throw error;
  });
  if (state === 'cancelled') await endStandingPersonaRun(work.conversationId!, work.activityId);
  return state;
}

/** An agent with memory may have other work first, so nobody waits for the end of this, and until then the chat stays free. */
function startWorkOfPersona(conversationId: string, first?: (root: SharedState) => Promise<SharedState | undefined>): void {
  const key = workspaceCacheKey(conversationId);
  if (goingOn.has(key)) return;
  goingOn.add(key);
  const prepare = first && (async (install: (state: SharedState) => void) => {
    const root = await loadConversationState(conversationId);
    if (!root) return undefined;
    install(root);
    return first(root);
  });
  void outsideConversationExecutionLock(bindToCurrentWorkspace(async () => {
    const root = await loadConversationState(conversationId);
    if (root) await resumeWorkOfPersona(root, prepare);
  }))
    .catch((error) => log.warn('The chat of an agent with memory could not go on yet; the next look tries again', { conversationId, error }))
    .finally(() => goingOn.delete(key));
}

/** Goes on with what a FLUJO that is gone left in the chat of an agent with memory. */
export function continueLeftWork(conversationId: string): void {
  startWorkOfPersona(conversationId, (root) => takeOverWaitingChat(`conversations/${conversationId}` as StorageKey, root));
}

/** Lets a chat go on that has all its answers, unless another FLUJO works on it. */
export function continueAnsweredChat(root: SharedState): void {
  if (!hasAllAnswers(root) || isInterruptedRun(root)) return;
  if (isAnsweredByPersona(root) && !root.meetingParticipant) startWorkOfPersona(root.conversationId!);
  else void outsideConversationExecutionLock(bindToCurrentWorkspace(() => runAnsweredChat(root.conversationId!)));
}
