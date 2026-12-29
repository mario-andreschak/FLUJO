// The one way a person's answer reaches a question, a form or an approval, from the chat, the
// needs-you list or the approval inbox (docs/architecture/human-input-waiting.md).
import type { ElicitResult } from '@modelcontextprotocol/sdk/types.js';
import type OpenAI from 'openai';
import { ChatWorksElsewhereError } from '@/backend/execution/flow/chatRequestError';
import { refusalOf, type Refusal } from '@/shared/refusal';
import { appendRawForState, messagesNotLogged } from '@/backend/execution/flow/conversationLog';
import { isConversationExecutionLocked, withConversationExecutionLock } from '@/backend/execution/flow/conversationExecutionLock';
import { getConversationStates } from '@/backend/execution/flow/conversationStateRegistry';
import { withRightAtRest } from '@/backend/execution/flow/executionAuthority';
import { isAllowed, questionResult } from '@/backend/execution/flow/handlers/runQuestionTool';
import { offeredToolName } from '@/backend/execution/flow/handlers/toolNamespace';
import { isInterruptedRun } from '@/backend/execution/flow/interruptedRun';
import { loadConversationState } from '@/backend/execution/flow/loadConversationState';
import {
  ancestorsOf, answerOpenCall, approvalResult, cutOffResult, hasResult, parkWaitingChat, saveAnswered, saveChats, settlePendingInput,
  type PendingInput, type PendingInputAnswer, type PendingInputResolution,
} from '@/backend/execution/flow/pendingInputs';
import { isAnsweredByPersona } from '@/backend/execution/flow/personaConversationOwnership';
import { withDecidedRun } from '@/backend/execution/flow/decidedRun';
import { applyApprovalDecision } from '@/backend/execution/flow/resumeAfterApproval';
import { isAtWorkElsewhere } from '@/backend/execution/flow/runOwner';
import { activeMeetingOf } from '@/backend/execution/flow/runStateLoading';
import { listPendingToolCalls, resolvePendingApproval } from '@/backend/execution/flow/toolApprovalRegistry';
import type { SharedState } from '@/backend/execution/flow/types';
import { takePermissionAnswer } from '@/backend/services/agentPermissions';
import { isTerminalDispatch, pumpPersonaFlowDispatches } from '@/backend/services/enduringAgents/personaDispatcher';
import { linkedMachineAtWork } from '@/backend/services/fleet/fleetCaller';
import { hasNoTimeFor } from '@/backend/services/enduringAgents/activityRuntime';
import { formResult } from '@/backend/services/mcp/elicitation';
import { allowForGood } from '@/backend/services/approvals/permissions';
import { approveMcpSkill } from '@/backend/services/mcp/skillApprovalRegistry';
import type { HeldToolCall, PermissionScope, ToolDecision } from '@/shared/types/approval';
import type { ChangedPlaces } from '@/shared/types/chatPage';
import {
  hasPendingElicitation, InvalidElicitationResponseError, resolveConversationElicitation, validateElicitationResponse,
} from '@/backend/services/mcp/elicitationRegistry';
import {
  declinePendingQuestion, hasPendingQuestion, InvalidQuestionAnswerError, resolvePendingQuestion, validateQuestionAnswers, type QuestionResolution, type QuestionSpec,
} from '@/backend/services/questionRegistry';
import { chatAdmissionWaitMs } from '@/utils/http/chatIngress';
import { createLogger } from '@/utils/logger';
import { continueAnsweredChat, loadWaitingParents, resumeWorkOfPersona, rootOf, runAnsweredChat, workOfPersona } from './continueChat';
import { openHeldApprovals } from './heldApprovals';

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
  | { outcome: 'answered'; conversationId: string; answer?: PendingInputAnswer; repeat?: boolean; changed?: ChangedPlaces }
  | { outcome: 'not_waiting' }
  | { outcome: 'refused'; status: 400 | 403 | 409 | 503 } & Refusal;

const refused = (status: 400 | 409, error: string): AnswerOutcome => ({ outcome: 'refused', status, error });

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
  if (state.staticHold?.toolCallId === call.id || state.offeredToolNames?.includes(call.function.name)) return call;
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
 * Without it no tool runs now: the AI makes the approved call again when the chat goes on, and nobody is asked twice.
 */
async function answerParkedChat(
  state: SharedState, input: PendingInput, answer: PersonAnswer, onToolStart?: (answer: PendingInputAnswer) => void,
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
  const callNow = (own: HeldToolCall) => {
    if (state.staticHold?.toolCallId === own.id) return own;
    if (!approved) return isCutOff ? undefined : own;
    return onToolStart && runnableCall(state, own);
  };
  const call = ownCall && callNow(ownCall);
  if (call) {
    state.pendingToolCalls = held.map((waiting) => waiting.id === call.id ? call : waiting);
    try {
      await applyApprovalDecision(state, call.id, action, undefined, () => onToolStart?.(receipt), answer.kind === 'approval' ? answer.said : undefined);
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
  await saveAnswered(changed);
  await appendRawForState(state, messagesNotLogged(state))
    .catch((error) => log.warn('Could not write an answer into the chat log yet', { conversationId: state.conversationId, error }));
  return receipt;
}

/** A run of one of these chats has not come to its rest in another FLUJO, which would save over what is done here. */
async function worksElsewhere(chats: SharedState[]): Promise<boolean> {
  const atWork = await Promise.all(chats.map(({ recovery }) => recovery?.classification === 'running' && isAtWorkElsewhere(recovery)));
  return atWork.some(Boolean);
}

/**
 * Another FLUJO can work on the chat at this moment, or have the work of an agent with memory or have left it on its way.
 * A person's answer waits until it is free again.
 */
async function whenWorkIsFree<Taken>(root: SharedState, throughPersona: boolean, waitMs: number, take: () => Promise<Taken | 'busy'>): Promise<Taken> {
  for (const waitsUntil = Date.now() + waitMs; ;) {
    const taken = await take();
    if (taken !== 'busy') return taken;
    const personaId = throughPersona ? workOfPersona(root).personaId : undefined;
    if (Date.now() >= waitsUntil) {
      throw personaId ? new Error('This agent with memory cannot go on with its work now.') : new ChatWorksElsewhereError();
    }
    if (personaId) void pumpPersonaFlowDispatches(personaId).catch((error) => log.warn('The work of an agent with memory could not be looked at', { personaId, error }));
    await new Promise((lookAgain) => setTimeout(lookAgain, LOOK_AGAIN_MS));
  }
}

const hasNoTime = (chat: SharedState): Promise<boolean> => {
  const { personaId, activityId } = workOfPersona(chat);
  return hasNoTimeFor(personaId, activityId!);
};

/**
 * The chat of an agent with memory whose helper is `root`, while a FLUJO takes that chat over: the helper asks already and
 * its chat does not yet. The work goes on only from that chat, so an answer waits until it is taken over.
 */
async function chatStillTakenOver(root: SharedState | undefined): Promise<SharedState | undefined> {
  const { parentRunId, rootConversationId, personaAttribution } = root ?? {};
  if (!parentRunId || !rootConversationId || !personaAttribution) return undefined;
  const chat = await loadConversationState(rootConversationId);
  return chat && chat.personaAttribution?.activityId === personaAttribution.activityId && isInterruptedRun(chat) ? chat : undefined;
}

/**
 * One matter as it is now: the chat that asked, and `root`, whose run goes on with the answer. Calls the chat holds are
 * looked up here each time, because another FLUJO can have saved the chat since and then its copy is read anew.
 */
async function findMatter(conversationId: string, inputId: string, isFromList: boolean) {
  const shown = isFromList ? await loadConversationState(conversationId, { throwOnReadError: true }) : undefined;
  if (shown) openHeldApprovals(shown, inputId);
  const state = await askingChat(conversationId, inputId);
  const parents = state ? await loadWaitingParents(state) : [];
  const known = state && rootOf(state, parents);
  const takenOver = await chatStillTakenOver(known);
  return {
    state, parents, root: takenOver ?? known, isTakenOver: takenOver !== undefined,
    input: state?.pendingInputs?.find((open) => open.id === inputId),
    earlier: state?.pendingInputAnswers?.find((given) => given.inputId === inputId),
  };
}

/**
 * Answers one matter. The first answer counts and later ones get it back. A run that still waits
 * gets the answer at once; a chat whose program is gone gets it as the result of the open call and
 * goes on in the background, and so does an approved tool. A repeated answer also lets a chat go on
 * that could not before. An agent with memory that has no time now goes on with its answer afterwards. While another FLUJO
 * works on the chat, or has the work of an agent with memory or takes it over, the answer waits; when that takes long,
 * the person answers there.
 * `isFromList`: it can also be about a call that the chat of an API model holds.
 */
export async function answerPendingInput(conversationId: string, inputId: string, answer: PersonAnswer, isFromList = false): Promise<AnswerOutcome> {
  const { state, parents, root, input, earlier } = await findMatter(conversationId, inputId, isFromList);
  const chat = state?.conversationId ?? conversationId;
  if (state?.personaArchived) return refused(409, 'An anonymized Persona archive is read-only.');
  // A team goes on asking for approvals when the chat's own run is over (#1965); nothing else does.
  if (!input && !earlier && answer.kind !== 'approval' && ['completed', 'error', 'capped'].includes(state?.status ?? '')) return { outcome: 'not_waiting' };
  const chats = [...new Set([
    chat,
    conversationId,
    ...(state?.approvalConversationId ? [state.approvalConversationId] : []),
    ...(state?.rootConversationId ? [state.rootConversationId] : []),
    ...parents.map((parent) => parent.conversationId!),
  ])];
  const throughPersona = isAnsweredByPersona(root) && !await activeMeetingOf(root);
  const persona = throughPersona || isAnsweredByPersona(root) || isAnsweredByPersona(state);

  try {
    if (earlier) {
      if (!isConversationExecutionLocked(root!.conversationId!)) continueAnsweredChat(root!);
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
        const { state, parents, root, input, earlier, isTakenOver } = await findMatter(conversationId, inputId, isFromList);
        if (earlier) return { answer: earlier, repeat: true };
        if (!state || !root || !input) return undefined;
        if (isTakenOver) return 'busy' as const;
        const waiting = [state, ...parents.slice(0, parents.indexOf(root) + 1)];
        const goesOnLater = throughPersona && await hasNoTime(root);
        if (!throughPersona && await worksElsewhere(waiting)) return 'busy' as const;
        const give = (asking: SharedState, asked: PendingInput) =>
          answerParkedChat(asking, asked, answer, goesOnLater ? undefined : (saved) => resolve({ answer: saved }));
        if (!throughPersona || goesOnLater) {
          const taken = { answer: await (goesOnLater || waiting.some(isAnsweredByPersona) ? withRightAtRest(waiting, () => give(state, input)) : give(state, input)) };
          resolve(taken);
          // Such a run holds other work back from the approved tool to its end.
          if (state.superExclusive) await runAnsweredChat(chat);
          else continueAnsweredChat(root);
          return taken;
        }
        let answered: PendingInputAnswer | undefined;
        const stands = await resumeWorkOfPersona(root, async (install) => {
          // The FLUJO that gave this work away can have saved the chats once more until now.
          const now = await findMatter(conversationId, inputId, isFromList);
          if (!now.state || !now.root || !now.input || now.isTakenOver) return undefined;
          [now.state, ...now.parents].forEach(install);
          answered = await give(now.state, now.input);
          resolve({ answer: answered });
          return now.root;
        });
        if (answered) return { answer: answered };
        return isTerminalDispatch(stands) ? undefined : 'busy' as const;
      });
      whenWorkIsFree(root, throughPersona, answer.kind === 'pause' ? 0 : chatAdmissionWaitMs(), take).then(resolve).catch((error) => {
        log.warn('An answer could not be taken or its chat could not go on', { conversationId: chat, error });
        reject(error);
      });
    });
    return receipt ? { outcome: 'answered', conversationId: chat, ...receipt } : { outcome: 'not_waiting' };
  } catch (error) {
    if (error instanceof InvalidQuestionAnswerError || error instanceof InvalidElicitationResponseError) return refused(400, error.message);
    if (error instanceof ChatWorksElsewhereError) return { outcome: 'refused', status: 409, ...refusalOf(error) };
    if (persona) {
      return refused(409, 'This agent cannot take the answer right now. Try again in a moment.');
    }
    throw error;
  }
}
