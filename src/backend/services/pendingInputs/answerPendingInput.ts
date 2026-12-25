// The one way a person's answer reaches a question, a form or an approval, from the chat, the
// needs-you list or the approval inbox (docs/architecture/human-input-waiting.md).
import type { ElicitResult } from '@modelcontextprotocol/sdk/types.js';
import type OpenAI from 'openai';
import type { StorageKey } from '@/shared/types/storage';
import { appendRawForState, messagesNotLogged } from '@/backend/execution/flow/conversationLog';
import { isConversationExecutionLocked, outsideConversationExecutionLock, withConversationExecutionLock } from '@/backend/execution/flow/conversationExecutionLock';
import { getConversationStates } from '@/backend/execution/flow/conversationStateRegistry';
import { isAllowed, questionResult } from '@/backend/execution/flow/handlers/runQuestionTool';
import { offeredToolName } from '@/backend/execution/flow/handlers/toolNamespace';
import { isInterruptedRun, takeOverInterruptedRun } from '@/backend/execution/flow/interruptedRun';
import { forgetOutdatedCopy } from '@/backend/execution/flow/conversationStateCache';
import { loadConversationState } from '@/backend/execution/flow/loadConversationState';
import {
  ancestorsOf, answerOpenCall, approvalResult, cutOffResult, dropAnsweredInputs, hasAllAnswers, hasResult, isWaitingForPerson, parkWaitingChat, saveChats, settlePendingInput,
  type PendingInput, type PendingInputAnswer, type PendingInputResolution,
} from '@/backend/execution/flow/pendingInputs';
import { isAnsweredByPersona } from '@/backend/execution/flow/personaConversationOwnership';
import { withWorkspaceRunAdmission } from '@/backend/execution/flow/cancellationCoordinator';
import { withDecidedRun } from '@/backend/execution/flow/decidedRun';
import { executionEventBus } from '@/backend/execution/flow/engine/ExecutionEventBus';
import { emitErrorOnce } from '@/backend/execution/flow/normalizeError';
import { applyApprovalDecision } from '@/backend/execution/flow/resumeAfterApproval';
import { acquireFlowRunAdmissionWhenAvailable, isFlowRunPressureError, withFlowRunAdmission } from '@/backend/execution/flow/runAdmission';
import { runFlow } from '@/backend/execution/flow/runFlow';
import { markOwnRun } from '@/backend/execution/flow/runOwner';
import { endStandingPersonaRun } from '@/backend/execution/flow/stopConversationRun';
import { approvalLevelOf } from '@/backend/execution/flow/approvalSetting';
import { listPendingToolCalls, resolvePendingApproval } from '@/backend/execution/flow/toolApprovalRegistry';
import type { SharedState } from '@/backend/execution/flow/types';
import { continueWorkOf } from '@/backend/services/accounts/context';
import { takePermissionAnswer } from '@/backend/services/agentPermissions';
import {
  isTerminalDispatch, PersonaFlowDispatchStateError, pumpPersonaFlowDispatches, resumePersonaFlowDispatch,
  type PersonaFlowDispatchIdentity, type PersonaFlowDispatchState,
} from '@/backend/services/enduringAgents/personaDispatcher';
import { continueLinkedWork, linkedMachineAtWork } from '@/backend/services/fleet/fleetCaller';
import { tellWhoWaited } from '@/backend/services/humanTasks/continueHumanTask';
import { isPersonaTurnedOff } from '@/backend/services/enduringAgents/store';
import { formResult } from '@/backend/services/mcp/elicitation';
import { allowForGood } from '@/backend/services/approvals/permissions';
import { approveMcpSkill } from '@/backend/services/mcp/skillApprovalRegistry';
import type { PermissionScope, ToolDecision } from '@/shared/types/approval';
import {
  hasPendingElicitation, InvalidElicitationResponseError, resolveConversationElicitation, validateElicitationResponse,
} from '@/backend/services/mcp/elicitationRegistry';
import {
  declinePendingQuestion, hasPendingQuestion, InvalidQuestionAnswerError, resolvePendingQuestion, validateQuestionAnswers, type QuestionResolution, type QuestionSpec,
} from '@/backend/services/questionRegistry';
import { isUnattendedFlowInvocation, type FlowInvocationSource } from '@/shared/types/execution/invocation';
import { chatAdmissionWaitMs } from '@/utils/http/chatIngress';
import { createLogger } from '@/utils/logger';
import { bindToCurrentWorkspace, workspaceCacheKey } from '@/utils/workspace';

const log = createLogger('backend/services/pendingInputs/answerPendingInput');

const LOOK_AGAIN_MS = 100;

export type PersonAnswer =
  | { kind: 'question'; resolution: QuestionResolution }
  | { kind: 'form'; result: ElicitResult }
  /**
   * `always`: what the person also allows for good, as FLUJO saved it with the question.
   * `happened`: FLUJO was closed while the call ran, and the person saw that it was done.
   */
  | { kind: 'approval'; always?: PermissionScope; happened?: true } & ToolDecision
  /** Nobody said this: the time came at which the AI takes work again. */
  | { kind: 'pause' };

export type AnswerOutcome =
  /** `answer` is the one that counts: this one, or with `repeat` the one given before. It is missing for a run that saves no chat. */
  | { outcome: 'answered'; conversationId: string; answer?: PendingInputAnswer; repeat?: boolean }
  | { outcome: 'not_waiting' }
  | { outcome: 'refused'; status: 400 | 403 | 409; error: string };

const refused = (status: 400 | 409, error: string): AnswerOutcome => ({ outcome: 'refused', status, error });

/** The chats a run waits in for this one, nearest first; after a restart they are loaded for it. */
export async function loadWaitingParents(state: SharedState): Promise<SharedState[]> {
  for (let child: SharedState | undefined = state, seen = new Set<string>(); child?.parentRunId && !seen.has(child.parentRunId);) {
    seen.add(child.parentRunId);
    child = await loadConversationState(child.parentRunId);
  }
  await saveChats(dropAnsweredInputs(state));
  return ancestorsOf(state);
}

/** The chat that asked. A chat that waits for its helper shows the helper's question. */
async function askingChat(conversationId: string, inputId: string): Promise<SharedState | undefined> {
  const shown = await loadConversationState(conversationId, { throwOnReadError: true });
  const input = shown?.pendingInputs?.find((open) => open.id === inputId);
  if (input?.helper) return await loadConversationState(input.helper.askedIn) ?? shown;
  if (input || !listPendingToolCalls(conversationId).some((call) => call.id === inputId)) return shown;
  return [...getConversationStates().values()].find((state) => ancestorsOf(state).some((parent) => parent.conversationId === conversationId)
    && state.pendingInputs?.some((open) => open.id === inputId && !open.helper)) ?? shown;
}

/** What the answer means for the open call. `programIsGone`: the AI program or tool that asked ended before the answer came. */
function resolutionOf({ conversationId = '' }: SharedState, input: PendingInput, answer: PersonAnswer, programIsGone: boolean): PendingInputResolution {
  const from = linkedMachineAtWork();
  const answeredOn = from ? { answeredOn: from } : {};
  if (input.kind === 'question' && answer.kind === 'question') {
    if (answer.resolution.action === 'answer') validateQuestionAnswers(input.questions, answer.resolution.answers);
    return { ...questionResult(input.questions, answer.resolution, programIsGone), ...answeredOn };
  }
  if (input.kind === 'form' && answer.kind === 'form') {
    const checked = validateElicitationResponse(input.mode === 'url'
      ? { conversationId, message: input.text, mode: 'url', url: input.url ?? '' }
      : { conversationId, message: input.text, mode: 'form', requestedSchema: input.requestedSchema ?? {} }, answer.result);
    return { ...formResult(checked, programIsGone), ...answeredOn };
  }
  if (input.kind === 'approval' && answer.kind === 'approval') {
    const result = input.cutOff
      ? cutOffResult(answer.happened ? 'happened' : answer.approved ? 'approve' : 'reject') : approvalResult(answer, input, programIsGone);
    return { ...result, ...answeredOn };
  }
  if (input.kind === 'pause' && answer.kind === 'pause') return { action: 'answer', toolResult: '' };
  throw new InvalidQuestionAnswerError();
}

function isLive(chats: string[], inputId: string): boolean {
  return chats.some((chat) => hasPendingQuestion(chat, inputId) || hasPendingElicitation(chat, inputId)
    || listPendingToolCalls(chat).some((call) => call.id === inputId));
}

/** Hands the answer to the run that waits for it in this process. */
function answerLive(chats: string[], inputId: string, answer: PersonAnswer): boolean {
  if (answer.kind === 'approval') return chats.some((chat) => resolvePendingApproval(chat, inputId, answer));
  if (answer.kind === 'form') return chats.some((chat) => resolveConversationElicitation(chat, inputId, answer.result));
  if (answer.kind === 'pause') return false;
  const { resolution } = answer;
  return chats.some((chat) => resolution.action === 'answer'
    ? resolvePendingQuestion(chat, inputId, resolution.answers) : declinePendingQuestion(chat, inputId, resolution.action));
}

/** The approved call as FLUJO runs it itself. A tool only an AI program has cannot run without it. A Static step takes the answer to its own wait. */
function runnableCall(state: SharedState, call: OpenAI.ChatCompletionMessageFunctionToolCall): OpenAI.ChatCompletionMessageFunctionToolCall | undefined {
  if (state.staticHold?.toolCallId === call.id) return call;
  const name = offeredToolName(state.toolNameMap, call.function.name);
  return name ? { ...call, function: { ...call.function, name } } : undefined;
}

/** What is allowed for good counts from the next call of the AI on, so it is kept before the AI goes on. */
async function keepForGood(conversationId: string, answer: PersonAnswer): Promise<void> {
  if (answer.kind !== 'approval' || !answer.always) return;
  await allowForGood(answer.always).catch((error) => log.warn('A permission could not be kept; the next call asks again', { conversationId, error }));
}

/** The run that asked for a permission or a skill is gone, so its yes is kept here for the call the AI makes again. */
async function keepPermission(state: SharedState, question: QuestionSpec, resolution: QuestionResolution): Promise<void> {
  const { permission, skill } = question;
  if (permission) await takePermissionAnswer({ ...question, permission }, state, resolution);
  if (skill?.version && isAllowed(question, resolution)) await approveMcpSkill({ conversationId: state.conversationId!, ...skill.version });
}

/**
 * Gives the answer to the open call of a chat whose program is gone. An approved call runs now, once.
 * When its start cannot be saved it does not run, and the person is asked again. Every other save that
 * fails is made up by the next one of the chat. `onToolStart` gets the saved answer while the tool still runs.
 */
async function answerParkedChat(
  state: SharedState, input: PendingInput, answer: PersonAnswer, onToolStart: (answer: PendingInputAnswer) => void,
): Promise<PendingInputAnswer> {
  const resolution = resolutionOf(state, input, answer, true);
  if (input.kind === 'question' && answer.kind === 'question') await keepPermission(state, input.questions[0], answer.resolution);
  await keepForGood(state.conversationId!, answer);
  if (state.status === 'running') parkWaitingChat(state);
  if (answer.kind !== 'pause') state.unattended = false;
  const { answer: receipt, changed, takeBack } = settlePendingInput(state, input.id, resolution)!;
  const held = state.pendingToolCalls ?? [];
  const approved = answer.kind === 'approval' && answer.approved;
  const ownCall = input.kind === 'approval' && !input.helper && input.toolCall.id === input.toolCallId && !hasResult(state, input.toolCallId) ? input.toolCall : undefined;
  const isCutOff = input.kind === 'approval' && input.cutOff !== undefined;
  const action = receipt.action === 'happened' ? 'happened' : !approved ? 'reject' : isCutOff ? 'again' : 'approve';
  const call = ownCall && (approved ? runnableCall(state, ownCall) : isCutOff && state.staticHold?.toolCallId !== ownCall.id ? undefined : ownCall);
  if (call) {
    state.pendingToolCalls = held.map((waiting) => waiting.id === call.id ? call : waiting);
    try {
      await applyApprovalDecision(state, call.id, action, undefined, () => onToolStart(receipt), answer.kind === 'approval' ? answer.said : undefined);
    } catch (error) {
      if (state.pendingToolCalls?.includes(call)) {
        takeBack();
        state.pendingToolCalls = held;
        throw error;
      }
      log.warn('An approved tool ran, but its end could not be saved yet', { conversationId: state.conversationId, error });
    }
  } else {
    if (approved && input.kind === 'approval') state.allowedCalls = [...(state.allowedCalls ?? []), input.toolCall.function];
    const left = held.filter((waiting) => waiting.id !== input.id);
    state.pendingToolCalls = left.length > 0 ? left : undefined;
    // Without its helper's chat the call of this chat runs again, with a new helper.
    if (!input.helper) answerOpenCall(state, input.toolCallId);
  }
  for (const { recovery } of changed) if (recovery) markOwnRun(recovery);
  await saveChats(changed);
  await appendRawForState(state, messagesNotLogged(state))
    .catch((error) => log.warn('Could not write an answer into the chat log yet', { conversationId: state.conversationId, error }));
  return receipt;
}

/** Answered chats that wait for a free place to go on. */
const goingOn = new Set<string>();

/** Goes on with a chat that has all its answers, as soon as FLUJO has a free place. */
async function continueChat(conversationId: string): Promise<void> {
  const key = workspaceCacheKey(conversationId);
  if (goingOn.has(key)) return;
  goingOn.add(key);
  try {
    await startAnsweredRun(conversationId, () => goingOn.delete(key));
  } catch (error) {
    log.error('A chat could not go on with its answer', { conversationId, error });
    await endWithError(conversationId, error);
  } finally {
    goingOn.delete(key);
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

async function startAnsweredRun(conversationId: string, onStart: () => void): Promise<void> {
  const waiting = await loadConversationState(conversationId);
  if (!waiting || !hasAllAnswers(waiting)) return;
  await withWorkspaceRunAdmission({ runId: waiting.logicalRunId, superExclusive: waiting.superExclusive }, () => runWhenPlaceIsFree(conversationId, onStart));
  await tellWhoWaited(conversationId);
}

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
      await continueWorkOf(state, () => continueLinkedWork(state, () => runFlow({
        conversationId, mode: 'conversation', flujo: state.modelCaller !== 'outside-app', requireApproval: approvalLevelOf(state), userTurn: false, source: sourceOf(state),
      })));
    }));
  }
}

/** The top chat that waits for this one. Its run goes on with its helpers. */
export function rootOf(state: SharedState, parents: SharedState[]): SharedState {
  let root = state;
  for (const parent of parents) {
    const waits = Object.values(parent.helperCalls ?? {}).includes(root.conversationId!)
      || Object.values(parent.subflowInvocations ?? {}).some(({ lanes }) =>
        lanes.some((lane) => lane.conversationId === root.conversationId && lane.status === 'waiting'));
    if (parent.status !== 'awaiting_tool_approval' || !waits) break;
    root = parent;
  }
  return root;
}

/** The work of an agent with memory that a chat belongs to. */
export function workOfPersona({ conversationId, personaAttribution }: SharedState): PersonaFlowDispatchIdentity {
  const { personaId, activityId, behaviorRevisionId } = personaAttribution ?? {};
  if (!personaId || !activityId || !behaviorRevisionId) throw new Error('Persona conversation attribution is incomplete.');
  return { personaId, activityId, behaviorRevisionId, conversationId: conversationId! };
}

/**
 * A Persona's chat takes answers and goes on only through its dispatcher. `first` happens under its authority. Stop can
 * come before its run begins. Returns how its work stands. `first` did not happen while others have that work.
 */
async function continueThroughPersona(
  root: SharedState, first: (install: (state: SharedState) => void) => Promise<SharedState | undefined> = async () => root,
): Promise<PersonaFlowDispatchState> {
  const work = workOfPersona(root);
  const { state } = await resumePersonaFlowDispatch({
    ...work, reason: 'approval',
    flowInputPatch: { requireApproval: approvalLevelOf(root), debug: root.debugMode ?? false, continueDebug: false, userTurn: false },
    prepare: async ({ installExecutionAuthority }) => {
      installExecutionAuthority(root);
      const chat = await first(installExecutionAuthority);
      return chat && hasAllAnswers(chat) ? 'resume' : 'yield';
    },
  }).catch((error) => {
    if (error instanceof PersonaFlowDispatchStateError) return error;
    throw error;
  });
  if (state === 'cancelled') await endStandingPersonaRun(work.conversationId!, work.activityId);
  return state;
}

/**
 * Another FLUJO can have the work of an agent with memory at this moment, or have left it on its way. A person's answer
 * waits until it is free again. One that is turned off takes none.
 */
async function whenWorkIsFree<Taken>(root: SharedState, waitMs: number, take: () => Promise<Taken | 'busy'>): Promise<Taken> {
  for (const waitsUntil = Date.now() + waitMs; ;) {
    const taken = await take();
    if (taken !== 'busy') return taken;
    const { personaId } = workOfPersona(root);
    if (Date.now() >= waitsUntil || await isPersonaTurnedOff(personaId)) throw new Error('This agent with memory cannot go on with its work now.');
    void pumpPersonaFlowDispatches(personaId).catch((error) => log.warn('The work of an agent with memory could not be looked at', { personaId, error }));
    await new Promise((lookAgain) => setTimeout(lookAgain, LOOK_AGAIN_MS));
  }
}

/** An agent with memory may have other work first, so nobody waits for the end of this. */
function continuePersonaChat(conversationId: string, first?: (root: SharedState) => Promise<SharedState | undefined>): void {
  const key = workspaceCacheKey(conversationId);
  if (goingOn.has(key)) return;
  goingOn.add(key);
  void outsideConversationExecutionLock(bindToCurrentWorkspace(() =>
    withConversationExecutionLock(conversationId, async () => {
      const root = await loadConversationState(conversationId);
      if (root) await continueThroughPersona(root, first && (() => first(root)));
    })))
    .catch((error) => log.warn('The chat of an agent with memory could not go on yet; the next look tries again', { conversationId, error }))
    .finally(() => goingOn.delete(key));
}

/** Goes on with what a FLUJO that is gone left in the chat of an agent with memory. */
export function goOnWithLeftWork(conversationId: string): void {
  continuePersonaChat(conversationId, (root) => takeOverInterruptedRun(`conversations/${conversationId}` as StorageKey, root));
}

/** Lets a chat go on that has all its answers, unless another FLUJO works on it. */
export function goOn(root: SharedState): void {
  if (!hasAllAnswers(root) || isInterruptedRun(root)) return;
  if (isAnsweredByPersona(root)) continuePersonaChat(root.conversationId!);
  else void outsideConversationExecutionLock(bindToCurrentWorkspace(() => continueChat(root.conversationId!)));
}

/** One matter as it is now: the chat that asked, and `root`, whose run goes on with the answer. */
async function findMatter(conversationId: string, inputId: string) {
  await forgetOutdatedCopy(conversationId);
  const state = await askingChat(conversationId, inputId);
  const parents = state ? await loadWaitingParents(state) : [];
  return {
    state, parents, root: state && rootOf(state, parents),
    input: state?.pendingInputs?.find((open) => open.id === inputId),
    earlier: state?.pendingInputAnswers?.find((given) => given.inputId === inputId),
  };
}

/**
 * Answers one matter. The first answer counts and later ones get it back. A run that still waits
 * gets the answer at once; a chat whose program is gone gets it as the result of the open call and
 * goes on in the background, and so does an approved tool. A repeated answer also lets a chat go on
 * that could not before. While another FLUJO has the work of an agent with memory, the answer waits.
 */
export async function answerPendingInput(conversationId: string, inputId: string, answer: PersonAnswer): Promise<AnswerOutcome> {
  const { state, parents, root, input, earlier } = await findMatter(conversationId, inputId);
  const chat = state?.conversationId ?? conversationId;
  if (state?.personaArchived) return refused(409, 'An anonymized Persona archive is read-only.');
  // A team goes on asking for approvals when the chat's own run is over (#1965); nothing else does.
  if (!input && !earlier && answer.kind !== 'approval' && ['completed', 'error', 'capped'].includes(state?.status ?? '')) return { outcome: 'not_waiting' };
  const chats = [...new Set([chat, conversationId, ...parents.map((parent) => parent.conversationId!)])];
  const throughPersona = isAnsweredByPersona(root);
  const persona = throughPersona || isAnsweredByPersona(state);

  try {
    if (earlier) {
      if (!isConversationExecutionLocked(root!.conversationId!)) goOn(root!);
      return { outcome: 'answered', conversationId: chat, answer: earlier, repeat: true };
    }
    if (isLive(chats, inputId)) {
      const complete = async () => {
        const settled = input && settlePendingInput(state!, inputId, resolutionOf(state!, input, answer, false));
        if (settled?.first !== false) await keepForGood(chat, answer);
        if (settled) await saveChats(settled.changed);
        return answerLive(chats, inputId, answer) || settled ? { answer: settled?.answer, repeat: settled?.first === false } : undefined;
      };
      const agrees = answer.kind === 'question' ? answer.resolution.action === 'answer' : answer.kind === 'form' && answer.result.action === 'accept';
      if (persona && agrees) await state?.executionAuthority?.assertCurrent();
      const done = await complete();
      return done ? { outcome: 'answered', conversationId: chat, ...done } : { outcome: 'not_waiting' };
    }

    if (!state || !input || !root) return { outcome: 'not_waiting' };

    resolutionOf(state, input, answer, true);
    const receipt = await new Promise<{ answer?: PendingInputAnswer; repeat?: boolean } | undefined>((resolve, reject) => {
      const inTurn = answer.kind === 'approval' ? withDecidedRun : withConversationExecutionLock;
      const take = () => inTurn(throughPersona ? root.conversationId! : chat, async () => {
        const { state, root, input, earlier } = await findMatter(conversationId, inputId);
        if (earlier) return { answer: earlier, repeat: true };
        if (!state || !root || !input) return undefined;
        const give = () => answerParkedChat(state, input, answer, (saved) => resolve({ answer: saved }));
        if (!throughPersona) {
          const taken = { answer: await give() };
          resolve(taken);
          // Such a run holds other work back from the approved tool to its end.
          if (state.superExclusive) await continueChat(chat);
          else goOn(root);
          return taken;
        }
        let answered: PendingInputAnswer | undefined;
        const stands = await continueThroughPersona(root, async (install) => {
          install(state);
          answered = await give();
          resolve({ answer: answered });
          return root;
        });
        if (answered) return { answer: answered };
        return isTerminalDispatch(stands) ? undefined : 'busy' as const;
      });
      whenWorkIsFree(root, answer.kind === 'pause' ? 0 : chatAdmissionWaitMs(), take).then(resolve).catch((error) => {
        log.warn('An answer could not be taken or its chat could not go on', { conversationId: chat, error });
        reject(error);
      });
    });
    return receipt ? { outcome: 'answered', conversationId: chat, ...receipt } : { outcome: 'not_waiting' };
  } catch (error) {
    if (error instanceof InvalidQuestionAnswerError || error instanceof InvalidElicitationResponseError) return refused(400, error.message);
    if (persona) {
      return refused(409, 'This agent cannot take the answer right now. Try again in a moment.');
    }
    throw error;
  }
}
