// The one way a person's answer reaches a question, a form or an approval, from the chat, the
// needs-you list or the approval inbox (docs/architecture/human-input-waiting.md).
import type { ElicitResult } from '@modelcontextprotocol/sdk/types.js';
import type OpenAI from 'openai';
import { appendRawForState } from '@/backend/execution/flow/conversationLog';
import { isConversationExecutionLocked, outsideConversationExecutionLock, withConversationExecutionLock } from '@/backend/execution/flow/conversationExecutionLock';
import { getConversationStates } from '@/backend/execution/flow/conversationStateRegistry';
import { isAllowed, questionResult } from '@/backend/execution/flow/handlers/runQuestionTool';
import { loadConversationState } from '@/backend/execution/flow/loadConversationState';
import {
  ancestorsOf, answerOpenCall, approvalResult, hasAllAnswers, isWaitingForPerson, parkWaitingChat, saveChats, settlePendingInput,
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
import { activeMeetingOf } from '@/backend/execution/flow/runStateLoading';
import { approvalLevelOf } from '@/backend/execution/flow/approvalSetting';
import { listPendingToolCalls, resolvePendingApproval } from '@/backend/execution/flow/toolApprovalRegistry';
import type { SharedState } from '@/backend/execution/flow/types';
import { resumePersonaFlowDispatch } from '@/backend/services/enduringAgents/personaDispatcher';
import { continueLinkedWork, linkedMachineAtWork } from '@/backend/services/fleet/fleetCaller';
import { reconcileScheduledRun } from '@/backend/services/humanTasks/continueHumanTask';
import { takePermissionAnswer } from '@/backend/services/agentPermissions';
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
import { chatAdmissionWaitMs } from '@/utils/http/chatIngress';
import { createLogger } from '@/utils/logger';
import { bindToCurrentWorkspace, workspaceCacheKey } from '@/utils/workspace';

const log = createLogger('backend/services/pendingInputs/answerPendingInput');

export type PersonAnswer =
  | { kind: 'question'; resolution: QuestionResolution }
  | { kind: 'form'; result: ElicitResult }
  /** `always`: what the person also allows for good, as FLUJO saved it with the question. */
  | { kind: 'approval'; always?: PermissionScope } & ToolDecision;

export type AnswerOutcome =
  /** `answer` is the one that counts: this one, or with `repeat` the one given before. It is missing for a run that saves no chat. */
  | { outcome: 'answered'; conversationId: string; answer?: PendingInputAnswer; repeat?: boolean }
  | { outcome: 'not_waiting' }
  | { outcome: 'refused'; status: 400 | 403 | 409; error: string };

const refused = (status: 400 | 409, error: string): AnswerOutcome => ({ outcome: 'refused', status, error });

/** The chats a run waits in for this one, nearest first; after a restart they are loaded for it. */
async function loadWaitingParents(state: SharedState): Promise<SharedState[]> {
  for (let child: SharedState | undefined = state, seen = new Set<string>(); child?.parentRunId && !seen.has(child.parentRunId);) {
    seen.add(child.parentRunId);
    child = await loadConversationState(child.parentRunId);
  }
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
  if (input.kind === 'approval' && answer.kind === 'approval') return { ...approvalResult(answer, input, programIsGone), ...answeredOn };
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
  const { resolution } = answer;
  return chats.some((chat) => resolution.action === 'answer'
    ? resolvePendingQuestion(chat, inputId, resolution.answers) : declinePendingQuestion(chat, inputId, resolution.action));
}

/**
 * The approved call as FLUJO runs it itself. The AI programs call an MCP tool by a name of their own;
 * a tool only they have cannot run without them. A Static step takes the answer to its own wait.
 */
function runnableCall(state: SharedState, call: OpenAI.ChatCompletionMessageFunctionToolCall): OpenAI.ChatCompletionMessageFunctionToolCall | undefined {
  const tools = state.toolNameMap ?? {};
  const { name } = call.function;
  if (tools[name] || state.offeredToolNames?.includes(name) || state.staticHold?.toolCallId === call.id) return call;
  const clean = (text: string) => text.replace(/[^a-zA-Z0-9_-]/g, '_');
  const names = Object.keys(tools).filter((known) => `${clean(tools[known].server)}__${clean(tools[known].tool)}` === name);
  return names.length === 1 ? { ...call, function: { ...call.function, name: names[0] } } : undefined;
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
  const { answer: receipt, changed, takeBack } = settlePendingInput(state, input.id, resolution)!;
  const held = state.pendingToolCalls ?? [];
  const known = state.messages.length;
  const approved = answer.kind === 'approval' && answer.approved;
  const ownCall = input.kind === 'approval' && !input.helper && input.toolCall.id === input.toolCallId ? input.toolCall : undefined;
  const call = ownCall && (approved ? runnableCall(state, ownCall) : ownCall);
  if (call) {
    state.pendingToolCalls = held.map((waiting) => waiting.id === call.id ? call : waiting);
    try {
      await applyApprovalDecision(state, call.id, approved ? 'approve' : 'reject', undefined, () => onToolStart(receipt), answer.kind === 'approval' ? answer.said : undefined);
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
  await saveChats(changed);
  await appendRawForState(state, state.messages.slice(known).map((message) => ({ type: 'message', message })))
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
  if (await activeMeetingOf(waiting)) {
    executionEventBus.emit(conversationId, { type: 'run:begins', id: waiting.pendingInputAnswers?.at(-1)?.inputId ?? conversationId });
    return;
  }
  await withWorkspaceRunAdmission({ conversationId, runId: waiting.logicalRunId, superExclusive: waiting.superExclusive }, () => runWhenPlaceIsFree(conversationId, onStart));
  await reconcileScheduledRun(conversationId);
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
      await continueLinkedWork(state, () => runFlow({
        conversationId, mode: 'conversation', flujo: state.modelCaller !== 'outside-app', requireApproval: approvalLevelOf(state), userTurn: false, source: 'chat',
      }));
    }));
  }
}

/** The top chat that waits for this one. Its run goes on with its helpers. */
function rootOf(state: SharedState, parents: SharedState[]): SharedState {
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

/** A Persona's chat takes answers and goes on only through its dispatcher. */
async function continueThroughPersona(root: SharedState, give?: (install: (state: SharedState) => void) => Promise<void>): Promise<void> {
  const { personaId, activityId, behaviorRevisionId } = root.personaAttribution ?? {};
  if (!personaId || !activityId || !behaviorRevisionId) throw new Error('Persona conversation attribution is incomplete.');
  await resumePersonaFlowDispatch({
    personaId, activityId, behaviorRevisionId, conversationId: root.conversationId!, reason: 'approval',
    flowInputPatch: {
      messages: root.messages, requireApproval: approvalLevelOf(root), debug: root.debugMode ?? false, continueDebug: false, userTurn: false,
    },
    prepare: async ({ installExecutionAuthority }) => {
      installExecutionAuthority(root);
      await give?.(installExecutionAuthority);
      return hasAllAnswers(root) ? 'resume' : 'yield';
    },
  });
}

/** Lets a chat go on that has all its answers. */
async function goOn(root: SharedState): Promise<void> {
  const conversationId = root.conversationId!;
  if (!hasAllAnswers(root)) return;
  if (isAnsweredByPersona(root)) return withConversationExecutionLock(conversationId, () => continueThroughPersona(root));
  void outsideConversationExecutionLock(bindToCurrentWorkspace(() => continueChat(conversationId)));
}

/**
 * Answers one matter. The first answer counts and later ones get it back. A run that still waits
 * gets the answer at once; a chat whose program is gone gets it as the result of the open call and
 * goes on in the background, and so does an approved tool. A repeated answer also lets a chat go on
 * that could not before.
 */
export async function answerPendingInput(conversationId: string, inputId: string, answer: PersonAnswer): Promise<AnswerOutcome> {
  const state = await askingChat(conversationId, inputId);
  const chat = state?.conversationId ?? conversationId;
  if (state?.personaArchived) return refused(409, 'An anonymized Persona archive is read-only.');
  const earlier = () => state?.pendingInputAnswers?.find((given) => given.inputId === inputId);
  const input = state?.pendingInputs?.find((open) => open.id === inputId);
  // A team goes on asking for approvals when the chat's own run is over (#1965); nothing else does.
  if (!input && !earlier() && answer.kind !== 'approval' && ['completed', 'error', 'capped'].includes(state?.status ?? '')) return { outcome: 'not_waiting' };
  const parents = state ? await loadWaitingParents(state) : [];
  const chats = [...new Set([chat, conversationId, ...parents.map((parent) => parent.conversationId!)])];
  const root = state && rootOf(state, parents);
  const throughPersona = isAnsweredByPersona(root);
  const persona = throughPersona || isAnsweredByPersona(state);

  try {
    const given = earlier();
    if (given) {
      if (!isConversationExecutionLocked(root!.conversationId!)) {
        await goOn(root!).catch((error) => log.warn('An answered chat could not go on yet', { conversationId: chat, error }));
      }
      return { outcome: 'answered', conversationId: chat, answer: given, repeat: true };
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
      const give = () => answerParkedChat(state, input, answer, (saved) => resolve({ answer: saved }));
      const inTurn = answer.kind === 'approval' ? withDecidedRun : withConversationExecutionLock;
      inTurn(throughPersona ? root.conversationId! : chat, async () => {
        const first = earlier();
        if (first) return { answer: first, repeat: true };
        if (!state.pendingInputs?.includes(input)) return undefined;
        if (!throughPersona) {
          const taken = { answer: await give() };
          resolve(taken);
          // Such a run holds other work back from the approved tool to its end.
          if (state.superExclusive) await continueChat(chat);
          return taken;
        }
        let answered: PendingInputAnswer | undefined;
        await continueThroughPersona(root, async (install) => {
          install(state);
          answered = await give();
        });
        return { answer: answered };
      }).then(async (given) => {
        resolve(given);
        if (given && !throughPersona) await goOn(root);
      }).catch((error) => {
        log.warn('An answer could not be taken or its chat could not go on', { conversationId: chat, error });
        reject(error);
      });
    });
    return receipt ? { outcome: 'answered', conversationId: chat, ...receipt } : { outcome: 'not_waiting' };
  } catch (error) {
    if (error instanceof InvalidQuestionAnswerError || error instanceof InvalidElicitationResponseError) return refused(400, error.message);
    if (persona) {
      return refused(409, 'This Persona cannot take the answer right now. Try again in a moment.');
    }
    throw error;
  }
}
