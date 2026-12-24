// The one way a person's answer reaches a question, a form or an approval, from the chat, the
// needs-you list or the approval inbox (docs/architecture/human-input-waiting.md).
import type { ElicitResult } from '@modelcontextprotocol/sdk/types.js';
import type OpenAI from 'openai';
import { appendRawForState } from '@/backend/execution/flow/conversationLog';
import { outsideConversationExecutionLock, withConversationExecutionLock } from '@/backend/execution/flow/conversationExecutionLock';
import { getConversationStates } from '@/backend/execution/flow/conversationStateRegistry';
import { questionResult } from '@/backend/execution/flow/handlers/runQuestionTool';
import { loadConversationState } from '@/backend/execution/flow/loadConversationState';
import {
  ancestorsOf, answerOpenCall, approvalResult, hasAllAnswers, isWaitingForPerson, parkWaitingChat, saveChats, settlePendingInput,
  type PendingInput, type PendingInputAnswer, type PendingInputResolution,
} from '@/backend/execution/flow/pendingInputs';
import { isPersonaOwnedConversationState } from '@/backend/execution/flow/personaConversationOwnership';
import { applyApprovalDecision } from '@/backend/execution/flow/resumeAfterApproval';
import { acquireFlowRunAdmissionWhenAvailable, isFlowRunPressureError, withFlowRunAdmission } from '@/backend/execution/flow/runAdmission';
import { runFlow } from '@/backend/execution/flow/runFlow';
import { requireApprovalOf } from '@/backend/execution/flow/toolApprovalGate';
import { listPendingToolCalls, resolvePendingApproval } from '@/backend/execution/flow/toolApprovalRegistry';
import type { SharedState } from '@/backend/execution/flow/types';
import { resumePersonaFlowDispatch } from '@/backend/services/enduringAgents/personaDispatcher';
import { reconcileScheduledRun } from '@/backend/services/humanTasks/continueHumanTask';
import { formResult } from '@/backend/services/mcp/elicitation';
import {
  hasPendingElicitation, InvalidElicitationResponseError, resolveConversationElicitation, validateElicitationResponse,
} from '@/backend/services/mcp/elicitationRegistry';
import {
  declinePendingQuestion, hasPendingQuestion, InvalidQuestionAnswerError, resolvePendingQuestion, validateQuestionAnswers, type QuestionResolution,
} from '@/backend/services/questionRegistry';
import { chatAdmissionWaitMs } from '@/utils/http/chatIngress';
import { createLogger } from '@/utils/logger';
import { bindToCurrentWorkspace } from '@/utils/workspace';

const log = createLogger('backend/services/pendingInputs/answerPendingInput');

export type PersonAnswer =
  | { kind: 'question'; resolution: QuestionResolution }
  | { kind: 'form'; result: ElicitResult }
  | { kind: 'approval'; approved: boolean };

export type AnswerOutcome =
  /** `answer` is the one that counts: this one, or with `repeat` the one given before. It is missing for a run that saves no chat. */
  | { outcome: 'answered'; conversationId: string; answer?: PendingInputAnswer; repeat?: boolean }
  | { outcome: 'not_waiting' }
  | { outcome: 'refused'; status: 400 | 409; error: string };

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
  const shown = await loadConversationState(conversationId);
  const input = shown?.pendingInputs?.find((open) => open.id === inputId);
  if (input?.helper) return await loadConversationState(input.helper.askedIn) ?? shown;
  if (input || !listPendingToolCalls(conversationId).some((call) => call.id === inputId)) return shown;
  return [...getConversationStates().values()].find((state) => ancestorsOf(state).some((parent) => parent.conversationId === conversationId)
    && state.pendingInputs?.some((open) => open.id === inputId && !open.helper)) ?? shown;
}

/** What the answer means for the open call. `programIsGone`: the AI program or tool that asked ended before the answer came. */
function resolutionOf({ conversationId = '' }: SharedState, input: PendingInput, answer: PersonAnswer, programIsGone: boolean): PendingInputResolution {
  if (input.kind === 'question' && answer.kind === 'question') {
    if (answer.resolution.action === 'answer') validateQuestionAnswers(input.questions, answer.resolution.answers);
    return questionResult(input.questions, answer.resolution);
  }
  if (input.kind === 'form' && answer.kind === 'form') {
    const checked = validateElicitationResponse(input.mode === 'url'
      ? { conversationId, message: input.text, mode: 'url', url: input.url ?? '' }
      : { conversationId, message: input.text, mode: 'form', requestedSchema: input.requestedSchema ?? {} }, answer.result);
    return formResult(checked, programIsGone);
  }
  if (input.kind === 'approval' && answer.kind === 'approval') return approvalResult(answer.approved, programIsGone ? input.toolCall.function.name : undefined);
  throw new InvalidQuestionAnswerError();
}

function isLive(chats: string[], inputId: string): boolean {
  return chats.some((chat) => hasPendingQuestion(chat, inputId) || hasPendingElicitation(chat, inputId)
    || listPendingToolCalls(chat).some((call) => call.id === inputId));
}

/** Hands the answer to the run that waits for it in this process. */
function answerLive(chats: string[], inputId: string, answer: PersonAnswer): boolean {
  if (answer.kind === 'approval') return chats.some((chat) => resolvePendingApproval(chat, inputId, answer.approved));
  if (answer.kind === 'form') return chats.some((chat) => resolveConversationElicitation(chat, inputId, answer.result));
  const { resolution } = answer;
  return chats.some((chat) => resolution.action === 'answer'
    ? resolvePendingQuestion(chat, inputId, resolution.answers) : declinePendingQuestion(chat, inputId));
}

/**
 * The approved call as FLUJO runs it itself. The AI programs call an MCP tool by a name of their own;
 * a tool only they have cannot run without them. A Static step takes the answer to its own wait.
 */
function runnableCall(state: SharedState, call: OpenAI.ChatCompletionMessageFunctionToolCall): OpenAI.ChatCompletionMessageFunctionToolCall | undefined {
  const tools = state.toolNameMap ?? {};
  if (tools[call.function.name] || state.staticHold?.toolCallId === call.id) return call;
  const clean = (name: string) => name.replace(/[^a-zA-Z0-9_-]/g, '_');
  const names = Object.keys(tools).filter((name) => `${clean(tools[name].server)}__${clean(tools[name].tool)}` === call.function.name);
  return names.length === 1 ? { ...call, function: { ...call.function, name: names[0] } } : undefined;
}

/** Gives the answer to the open call of a chat whose program is gone. An approved call runs now, once. */
async function answerParkedChat(state: SharedState, input: PendingInput, answer: PersonAnswer): Promise<PendingInputAnswer> {
  const resolution = resolutionOf(state, input, answer, true);
  if (state.status === 'running') parkWaitingChat(state);
  const { answer: receipt, changed } = settlePendingInput(state, input.id, resolution)!;
  const approved = answer.kind === 'approval' && answer.approved;
  const ownCall = input.kind === 'approval' && !input.helper && input.toolCall.id === input.toolCallId ? input.toolCall : undefined;
  const call = ownCall && (approved ? runnableCall(state, ownCall) : ownCall);
  let results;
  if (call) {
    state.pendingToolCalls = (state.pendingToolCalls ?? []).map((held) => held.id === call.id ? call : held);
    const decision = await applyApprovalDecision(state, call.id, approved ? 'approve' : 'reject');
    results = decision.outcome === 'ready' || decision.outcome === 'awaiting' ? decision.appendedMessages : [];
  } else {
    if (approved && input.kind === 'approval') state.allowedCalls = [...(state.allowedCalls ?? []), input.toolCall.function];
    const held = (state.pendingToolCalls ?? []).filter((candidate) => candidate.id !== input.id);
    state.pendingToolCalls = held.length > 0 ? held : undefined;
    // Without its helper's chat the call of this chat runs again, with a new helper.
    results = input.helper ? [] : answerOpenCall(state, input.toolCallId);
  }
  await saveChats(changed);
  await appendRawForState(state, results.map((message) => ({ type: 'message', message })));
  return receipt;
}

/** Goes on with a chat that has all its answers, as soon as FLUJO has a free place. */
async function continueChat(conversationId: string): Promise<void> {
  for (;;) {
    const state = await loadConversationState(conversationId);
    if (!state || !hasAllAnswers(state)) return;
    let permit;
    try {
      permit = await acquireFlowRunAdmissionWhenAvailable(
        { conversationId, messages: state.messages }, { deadline: Date.now() + chatAdmissionWaitMs() });
    } catch (error) {
      if (isFlowRunPressureError(error) && error.code !== 'FLOW_RUN_INPUT_TOO_LARGE') continue;
      throw error;
    }
    await withFlowRunAdmission(permit, () => withConversationExecutionLock(conversationId, async () => {
      if (!hasAllAnswers(state)) return;
      await runFlow({
        conversationId, mode: 'conversation', flujo: state.modelCaller !== 'outside-app', requireApproval: requireApprovalOf(state.requireApproval), userTurn: false, source: 'chat',
      });
    }));
    await reconcileScheduledRun(conversationId);
    return;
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

async function answerThroughPersona(state: SharedState, root: SharedState, input: PendingInput, answer: PersonAnswer): Promise<AnswerOutcome> {
  const { personaId, activityId, behaviorRevisionId } = root.personaAttribution ?? {};
  if (!personaId || !activityId || !behaviorRevisionId) return refused(409, 'Persona conversation attribution is incomplete.');
  resolutionOf(state, input, answer, true);
  let receipt: PendingInputAnswer | undefined;
  await resumePersonaFlowDispatch({
    personaId, activityId, behaviorRevisionId, conversationId: root.conversationId!, reason: 'approval',
    flowInputPatch: {
      messages: root.messages, requireApproval: requireApprovalOf(root.requireApproval), debug: root.debugMode ?? false, continueDebug: false, userTurn: false,
    },
    prepare: async ({ installExecutionAuthority }) => {
      installExecutionAuthority(root);
      installExecutionAuthority(state);
      receipt = await answerParkedChat(state, input, answer);
      return hasAllAnswers(root) ? 'resume' : 'yield';
    },
  });
  return { outcome: 'answered', conversationId: state.conversationId!, answer: receipt };
}

/**
 * Answers one matter. The first answer counts and later ones get it back. A run that still waits
 * gets the answer at once; a chat whose program is gone gets it as the result of the open call and
 * goes on in the background.
 */
export async function answerPendingInput(conversationId: string, inputId: string, answer: PersonAnswer): Promise<AnswerOutcome> {
  const state = await askingChat(conversationId, inputId);
  const chat = state?.conversationId ?? conversationId;
  const given = state?.pendingInputAnswers?.find((earlier) => earlier.inputId === inputId);
  if (given) return { outcome: 'answered', conversationId: chat, answer: given, repeat: true };
  if (state?.personaArchived) return refused(409, 'An anonymized Persona archive is read-only.');
  const persona = isPersonaOwnedConversationState(state);
  const input = state?.pendingInputs?.find((open) => open.id === inputId);
  // A team goes on asking for approvals when the chat's own run is over (#1965); nothing else does.
  if (!input && answer.kind !== 'approval' && ['completed', 'error', 'capped'].includes(state?.status ?? '')) return { outcome: 'not_waiting' };
  const parents = state ? await loadWaitingParents(state) : [];
  const chats = [...new Set([chat, conversationId, ...parents.map((parent) => parent.conversationId!)])];

  try {
    if (isLive(chats, inputId)) {
      const complete = async () => {
        const settled = input && settlePendingInput(state!, inputId, resolutionOf(state!, input, answer, false));
        if (settled) await saveChats(settled.changed);
        return answerLive(chats, inputId, answer) || settled ? { answer: settled?.answer, repeat: settled?.first === false } : undefined;
      };
      const agrees = answer.kind === 'question' ? answer.resolution.action === 'answer' : answer.kind === 'form' && answer.result.action === 'accept';
      const done = persona && agrees ? await state?.executionAuthority?.commitWhileCurrent?.(complete) : await complete();
      return done ? { outcome: 'answered', conversationId: chat, ...done } : { outcome: 'not_waiting' };
    }
    if (!state || !input) return { outcome: 'not_waiting' };

    const root = rootOf(state, parents);
    if (isPersonaOwnedConversationState(root)) {
      return await withConversationExecutionLock(root.conversationId!, () => answerThroughPersona(state, root, input, answer));
    }
    const receipt = await withConversationExecutionLock(chat, async () => {
      const earlier = state.pendingInputAnswers?.find((candidate) => candidate.inputId === inputId);
      if (earlier) return { answer: earlier, repeat: true };
      return state.pendingInputs?.includes(input) ? { answer: await answerParkedChat(state, input, answer) } : undefined;
    });
    if (!receipt) return { outcome: 'not_waiting' };
    void outsideConversationExecutionLock(bindToCurrentWorkspace(() => continueChat(root.conversationId!)))
      .catch((error) => log.warn('A chat could not go on with its answer', { conversationId: root.conversationId, error }));
    return { outcome: 'answered', conversationId: chat, ...receipt };
  } catch (error) {
    if (error instanceof InvalidQuestionAnswerError || error instanceof InvalidElicitationResponseError) return refused(400, error.message);
    if (persona) {
      log.warn('A Persona chat could not take an answer', { conversationId: chat, error });
      return refused(409, 'This Persona cannot take the answer right now. Try again in a moment.');
    }
    throw error;
  }
}
