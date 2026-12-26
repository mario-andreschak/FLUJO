// Everything that waits for a person right now, from every chat, helper, Persona, meeting and automation.
import type { ElicitResult } from '@modelcontextprotocol/sdk/types.js';
import { assertExecutionConversationAccess, assertExecutionStateAccess } from '@/backend/execution/extensions';
import { chatRunOf } from '@/backend/execution/flow/chatWork';
import { loadConversationFileMetadata } from '@/backend/execution/flow/conversationFiles';
import { openConversationIndex } from '@/backend/execution/flow/conversationIndex';
import { conversationNow } from '@/backend/execution/flow/conversationList';
import { getConversationStates } from '@/backend/execution/flow/conversationStateRegistry';
import { delegatedHumanTasks, humanTaskView } from '@/backend/execution/flow/humanTask';
import { loadConversationState } from '@/backend/execution/flow/loadConversationState';
import type { PendingApprovalInput, PendingInput, PendingPause } from '@/backend/execution/flow/pendingInputs';
import { isPersonaOwnedConversationState } from '@/backend/execution/flow/personaConversationOwnership';
import { stopConversationRun } from '@/backend/execution/flow/stopConversationRun';
import { chatAboveOf, errorOf } from '@/backend/execution/flow/summarizeConversation';
import { listLiveApprovals, listPendingToolCalls } from '@/backend/execution/flow/toolApprovalRegistry';
import type { SharedState } from '@/backend/execution/flow/types';
import { shownAppNames } from '@/backend/services/fleet/shownServerName';
import { answerHumanTask, continueAnsweredHumanTask, type HumanTaskAnswerResult } from '@/backend/services/humanTasks/answerHumanTask';
import { listAllPendingElicitations, listPendingElicitations, type PendingElicitationSnapshot } from '@/backend/services/mcp/elicitationRegistry';
import { listAllPendingQuestions, listPendingQuestions } from '@/backend/services/questionRegistry';
import { isBeginningAgain } from '@/shared/chatRun';
import { matterOfEnd, noteOfMatter, type Matter, type MatterAnswer, type MatterOptions } from '@/shared/types/chatPage';
import type { ConversationSummary } from '@/shared/types/conversationSummary';
import { createLogger } from '@/utils/logger';
import { answerEndedChat } from './endedChat';
import { answerMissing, isAboutMissing } from './missingThings';
import { answerPendingInput, type AnswerOutcome, type PersonAnswer } from './answerPendingInput';
import { loadWaitingParents, rootOf } from './continueChat';
import { decideNote, noteMatters, openWaitingNotes, waitingNotesByChat } from './waitingNotes';

const log = createLogger('backend/services/pendingInputs/openMatters');

type WaitingChat = Readonly<Omit<SharedState, 'messages'>>;
/** A pause asks nobody anything. */
type AskedInput = Exclude<PendingInput, PendingPause>;
const isAsked = (input: PendingInput): input is AskedInput => input.kind !== 'pause';
type AppNames = Awaited<ReturnType<typeof shownAppNames>>;

/** The chat that asked and the matter in it. It stays the same until the matter ends. */
const matterId = (conversationId: string, inputId: string) => `${conversationId}~${inputId}`;

/** The chat of a matter, or the linked machine it waits on. */
export const chatOfMatter = (id: string): string => id.slice(0, id.indexOf('~'));

/** The cards a chat shows: what it saved, and what a run asks that saves no chat of its own. */
export function openCardsOf(conversationId: string, saved: PendingInput[] = []) {
  const savedIds = new Set(saved.map((input) => input.id));
  const node = (input: PendingInput) => input.node ? { node: input.node } : {};
  const toolCalls = [
    ...saved.flatMap((input) => input.kind === 'approval' ? [input.toolCall] : []),
    ...listPendingToolCalls(conversationId).filter((call) => !savedIds.has(call.id)),
  ];
  return {
    questions: [
      ...saved.flatMap((input) => input.kind === 'question'
        ? [{ questionId: input.id, questions: input.questions, createdAt: input.askedAt, ...node(input) }] : []),
      ...listPendingQuestions(conversationId).filter((question) => !savedIds.has(question.questionId)),
    ],
    elicitations: [
      ...saved.flatMap((input): PendingElicitationSnapshot[] => {
        if (input.kind !== 'form') return [];
        const card = { elicitationId: input.id, message: input.text, createdAt: input.askedAt, ...(input.serverName ? { serverName: input.serverName } : {}), ...node(input) };
        return [input.mode === 'url' ? { ...card, mode: 'url', url: input.url ?? '' } : { ...card, mode: 'form', requestedSchema: input.requestedSchema ?? {} }];
      }),
      ...listPendingElicitations(conversationId).filter((form) => !savedIds.has(form.elicitationId)),
    ],
    ...(toolCalls.length > 0 ? { toolCalls } : {}),
  };
}

/** The approvals a chat that stands still waits for: the calls it holds itself and those its helpers asked for. */
export function approvalsOf(conversationId: string, state: Pick<SharedState, 'status' | 'pendingToolCalls' | 'pendingInputs'> | undefined) {
  const held = state?.status === 'awaiting_tool_approval' ? state.pendingToolCalls ?? [] : [];
  const { toolCalls = [] } = openCardsOf(conversationId, state?.pendingInputs);
  return [...held, ...toolCalls.filter((asked) => !held.some((call) => call.id === asked.id))];
}

/** Calls an API model's chat holds for a person: they wait in `pendingToolCalls` alone until one is answered here. */
function heldApprovals(state: WaitingChat, askedAt = state.updatedAt ?? 0): PendingApprovalInput[] {
  if (state.status !== 'awaiting_tool_approval') return [];
  const listed = new Set([
    state.humanTask?.toolCallId, ...delegatedHumanTasks(state).map((task) => task.toolCallId), ...(state.pendingInputs ?? []).map((input) => input.id),
  ]);
  return (state.pendingToolCalls ?? []).filter((call) => !listed.has(call.id)).map((toolCall) => ({
    kind: 'approval', id: toolCall.id, toolCallId: toolCall.id, toolCall, text: toolCall.function.name,
    askedAt, askedBy: { kind: 'model' },
  }));
}

function sourceOf(state: WaitingChat): Matter['source'] {
  if (state.meetingParticipant) return 'meeting';
  if (state.personaAttribution) return 'persona';
  return state.unattended || state.plannedExecutionId ? 'automation' : 'chat';
}

function detailsOf(input: AskedInput, state: WaitingChat | undefined, appNames: AppNames): Pick<Matter, 'kind' | 'text' | 'actions' | 'options' | 'schema' | 'takesReason'> {
  const { kind, text } = input;
  if (input.kind === 'question') return { kind, text, options: input.questions satisfies MatterOptions['question'], actions: ['answer', 'decline'] };
  if (input.kind === 'approval') {
    const { function: { name, arguments: args }, asks } = input.toolCall;
    const known = state?.toolNameMap?.[name];
    const { tool, app } = asks ?? { tool: known?.tool ?? name, app: known?.server };
    const request = { tool, app: app && (appNames.get(app) ?? app), arguments: args };
    if (input.cutOff) return {
      kind: 'decision', text, options: { ...request, ...input.cutOff } satisfies MatterOptions['decision'], actions: ['happened', 'again', 'stop'],
    };
    return {
      kind, text: tool, options: { ...request, asks } satisfies MatterOptions['approval'],
      actions: ['approve', ...(asks?.always ? ['always'] : []), 'reject'], takesReason: true,
    };
  }
  const options = { app: input.serverName, url: input.url } satisfies MatterOptions['form'];
  return input.mode === 'url'
    ? { kind, text, options, actions: ['done', 'decline', 'cancel'] }
    : { kind, text, options, schema: input.requestedSchema ?? {}, actions: ['submit', 'decline', 'cancel'] };
}

function matterOf(conversationId: string, state: WaitingChat | undefined, input: AskedInput, appNames: AppNames): Matter {
  return { ...placeOf(conversationId, state), id: matterId(conversationId, input.id), askedAt: input.askedAt, ...detailsOf(input, state, appNames) };
}

function placeOf(conversationId: string, state: WaitingChat | undefined): Pick<Matter, 'source' | 'chat' | 'title' | 'helper'> {
  const chat = (state?.source === 'subflow' && (state.rootConversationId ?? state.parentConversationId))
    || (state?.meetingParticipant && chatAboveOf(state)) || conversationId;
  return { source: state ? sourceOf(state) : 'chat', chat, title: state?.title ?? '', ...(chat !== conversationId ? { helper: conversationId } : {}) };
}

function mattersOf(conversationId: string, state: WaitingChat, { waitingFor, waitingSince }: ConversationSummary, appNames: AppNames): Matter[] {
  const matters = [...(state.pendingInputs ?? []).filter(isAsked), ...heldApprovals(state, waitingSince)].filter((input) => !input.helper).map((input) => matterOf(conversationId, state, input, appNames));
  const error = waitingFor === 'decision' ? errorOf(state) : undefined;
  if (error) {
    matters.push({
      ...placeOf(conversationId, state), id: matterOfEnd(conversationId), kind: 'decision', text: error.message, askedAt: waitingSince ?? 0,
      options: { error, recovery: state.recovery } satisfies MatterOptions['decision'], actions: ['retry', 'put-away'],
    });
  }
  const task = state.status === 'awaiting_tool_approval' && !state.humanTask?.decision ? state.humanTask : undefined;
  if (!task) return matters;
  return [...matters, {
    ...placeOf(conversationId, state), id: matterId(conversationId, task.requestId), kind: 'task', title: task.title, text: task.prompt, askedAt: Date.parse(task.createdAt),
    options: {
      ...humanTaskView(task), digest: task.digest, expiresAt: task.expiresAt, goesBack: task.goesBack, goesOnAfterNo: task.goesOnAfterNo,
    } satisfies MatterOptions['task'],
    ...(task.mode !== 'approval' ? { actions: ['submit', 'decline'] }
      : { actions: ['approve', 'reject'], ...(task.goesBack || task.goesOnAfterNo ? { takesReason: true } : {}) }),
  }];
}

/** What a run asks right now, also without a saved wait of its own: work beside a chat (an Ultracode workflow), a permission, a run that saves no chat. */
function liveInputs(conversationId: string): AskedInput[] {
  const askedBy = { kind: 'model' } as const;
  return [
    ...listPendingQuestions(conversationId).map(({ questionId, questions, createdAt }): AskedInput => ({
      kind: 'question', id: questionId, askedAt: createdAt, askedBy, text: questions.map(({ prompt }) => prompt).join('\n'), questions,
    })),
    ...listPendingElicitations(conversationId).map(({ elicitationId, message, createdAt, ...form }): AskedInput => ({
      kind: 'form', id: elicitationId, askedAt: createdAt, askedBy, text: message, ...form,
    })),
    ...listLiveApprovals().filter((wait) => wait.conversationId === conversationId).flatMap(({ toolCall: { id, name }, createdAt }): AskedInput[] => {
      const toolCall = listPendingToolCalls(conversationId).find((call) => call.id === id);
      return toolCall ? [{ kind: 'approval', id, askedAt: createdAt, askedBy, text: name, toolCall }] : [];
    }),
  ];
}

const savedStates = new WeakMap<ConversationSummary, Promise<WaitingChat | undefined>>();

/** The saved state of a chat, read once for each row the list of chats has of it: every save gives it a new one. */
function savedState(id: string, row: ConversationSummary | undefined): Promise<WaitingChat | undefined> {
  const known = row && savedStates.get(row);
  if (known) return known;
  const reading = loadConversationFileMetadata<SharedState>(id).then((state) => state && { ...state, messages: undefined });
  if (row) {
    savedStates.set(row, reading);
    reading.catch(() => savedStates.delete(row));
  }
  return reading;
}

/** What is known of a chat without its history. A chat that cannot be read does not hide the others. */
async function waitingChat(id: string, row: ConversationSummary | undefined): Promise<WaitingChat | undefined> {
  try {
    await assertExecutionConversationAccess(id);
    const state = getConversationStates().get(id) ?? await savedState(id, row);
    await assertExecutionStateAccess(state, id);
    return state;
  } catch (error) {
    log.warn('Could not read what a chat waits for', { conversationId: id, error });
    return undefined;
  }
}

/** Every chat somebody may have to answer in. */
export async function chatsThatAsk(): Promise<Set<string>> {
  const [chats] = await Promise.all([openConversationIndex(), openWaitingNotes()]);
  return new Set([
    ...[...chats.ids()].filter((id) => chats.get(id)?.waitingFor),
    ...waitingNotesByChat().keys(),
    ...[...listLiveApprovals(), ...listAllPendingQuestions(), ...listAllPendingElicitations()].map((wait) => wait.conversationId),
  ]);
}

/**
 * What is open in one chat, not in its helpers. `onlyHere`: only the person at this computer sees and answers it, as
 * all that a Persona asks. `standsFor`: the ids at the end of the matters of linked machines it asks for.
 */
export async function openMattersOf(id: string, namesOfApps: typeof shownAppNames): Promise<{ matters: Matter[]; onlyHere: boolean; standsFor?: string[] }> {
  const [chats] = await Promise.all([openConversationIndex(), openWaitingNotes()]);
  const row = chats.get(id);
  const live = liveInputs(id);
  const suggests = row !== undefined && waitingNotesByChat().has(id) && conversationNow(row).status !== 'running';
  const waits = row?.waitingFor !== undefined && !isBeginningAgain(chatRunOf(id));
  if (!waits && !suggests && live.length === 0) return { matters: [], onlyHere: false };
  const [state, appNames] = await Promise.all([waitingChat(id, row), namesOfApps()]);
  const saved = state && waits ? mattersOf(id, state, row, appNames) : [];
  const unsaved = live.map((input) => state?.pendingInputs?.filter(isAsked).find((known) => known.id === input.id) ?? input)
    .filter((input) => !input.helper && !saved.some((matter) => matter.id === matterId(id, input.id)));
  const notes = suggests && state ? await noteMatters(id, placeOf(id, state)) : [];
  const matters = [...saved, ...unsaved.map((input) => matterOf(id, state, input, appNames)), ...notes];
  return {
    matters: matters.map((matter) => {
      const { title: chatTitle, isTry } = chats.get(matter.chat) ?? {};
      return { ...matter, ...(isTry ? { isTry } : {}), ...(chatTitle && chatTitle !== matter.title ? { chatTitle } : {}) };
    }),
    onlyHere: !state || isPersonaOwnedConversationState(state),
    standsFor: state?.pendingInputs?.flatMap((input) =>
      input.kind === 'approval' && input.standsFor && !input.helper ? [matterId(input.standsFor.machineId, input.standsFor.toolCallId)] : []),
  };
}

/**
 * A person wrote a new message instead of answering: the run that waits goes on without the answer and
 * reads the message next. What work beside the chat asks stays open, and so does what was asked after `writtenAt`.
 */
export async function endWaitsForNewMessage(conversationId: string, writtenAt = Date.now()): Promise<void> {
  const saved = (await loadConversationState(conversationId))?.pendingInputs?.filter((input) => input.askedAt <= writtenAt) ?? [];
  const { questions, elicitations } = openCardsOf(conversationId, saved);
  const wasOpen = ({ createdAt }: { createdAt: number }) => createdAt <= writtenAt;
  const without: Array<[string, PersonAnswer]> = [
    ...questions.filter(wasOpen).map(({ questionId }): [string, PersonAnswer] => [questionId, { kind: 'question', resolution: { action: 'cancel' } }]),
    ...elicitations.filter(wasOpen).map(({ elicitationId }): [string, PersonAnswer] => [elicitationId, { kind: 'form', result: { action: 'cancel' } }]),
    ...saved.flatMap((input): Array<[string, PersonAnswer]> => input.kind === 'approval' ? [[input.id, { kind: 'approval', approved: false }]] : []),
  ];
  for (const [inputId, answer] of without) await answerPendingInput(conversationId, inputId, answer);
}

/** The person ends the work that was cut off, together with the chat that waits for this helper. */
async function stopInstead(state: SharedState, asked: PendingInput): Promise<AnswerOutcome> {
  const root = rootOf(state, await loadWaitingParents(state));
  const conversationId = root.conversationId!;
  if (await stopConversationRun(conversationId, root, `needs-you:${asked.id}`) === 'save_failed') {
    return { outcome: 'refused', status: 409, error: 'FLUJO could not save this right now. Try again in a moment.' };
  }
  return { outcome: 'answered', conversationId };
}

const ACCEPTS = new Set(['approve', 'submit', 'accept']);
const DECISIONS = new Set(['approve', 'always', 'reject']);

function personAnswerFor(input: AskedInput | undefined, { action, answers, content, reason }: MatterAnswer): PersonAnswer | undefined {
  const kind = input?.kind ?? (action === 'answer' ? 'question' : DECISIONS.has(action) ? 'approval' : 'form');
  if (kind === 'question') {
    if (action === 'decline') return { kind, resolution: { action } };
    return action === 'answer' && answers ? { kind, resolution: { action, answers } } : undefined;
  }
  if (kind === 'approval' && input?.kind === kind && input.cutOff) {
    if (action === 'happened') return { kind, approved: false, happened: true };
    return action === 'again' ? { kind, approved: true } : undefined;
  }
  if (kind === 'approval') {
    if (action === 'reject') return { kind, approved: false, ...(reason?.trim() ? { said: reason.trim() } : {}) };
    if (action !== 'always' || !input) return DECISIONS.has(action) ? { kind, approved: true } : undefined;
    const always = input.kind === 'approval' ? input.toolCall.asks?.always : undefined;
    return always && { kind, approved: true, always };
  }
  if (action === 'submit') return content ? { kind, result: { action: 'accept', content: content as ElicitResult['content'] } } : undefined;
  if (action === 'done') return { kind, result: { action: 'accept' } };
  return action === 'decline' || action === 'cancel' ? { kind, result: { action } } : undefined;
}

/** Answers a matter of the list by its id. `undefined`: this matter has no such action. */
export async function answerMatter(
  id: string,
  answer: MatterAnswer,
  fromThisComputer: boolean,
): Promise<{ input: AnswerOutcome } | { task: HumanTaskAnswerResult } | undefined> {
  const [conversationId, inputId] = [id.slice(0, id.indexOf('~')), id.slice(id.indexOf('~') + 1)];
  if (!conversationId || !inputId) return { input: { outcome: 'not_waiting' } };
  if (isAboutMissing(id)) {
    const input = await answerMissing(id, answer, fromThisComputer);
    return input && { input };
  }
  const state = await loadConversationState(conversationId, { throwOnReadError: true });
  const noteId = noteOfMatter(id);
  if (!fromThisComputer && (state ? isPersonaOwnedConversationState(state) : noteId !== undefined || liveInputs(conversationId).length > 0)) {
    return { input: { outcome: 'refused', status: 403, error: 'Only the person at the computer that runs FLUJO can answer this.' } };
  }
  if (noteId) {
    if (answer.action !== 'keep' && answer.action !== 'drop') return undefined;
    return { input: await decideNote(noteId, conversationId, answer) ? { outcome: 'answered', conversationId } : { outcome: 'not_waiting' } };
  }
  if (id === matterOfEnd(conversationId)) {
    const input = await answerEndedChat(conversationId, answer);
    return input && { input };
  }
  if (state?.humanTask?.requestId === inputId || state?.humanTaskLog?.some((step) => step.requestId === inputId)) {
    const task = await answerHumanTask({
      requestId: inputId, conversationId, accept: ACCEPTS.has(answer.action), answer, channel: 'api', fromThisComputer,
    });
    if (task.kind === 'saved') continueAnsweredHumanTask(task);
    return { task };
  }
  if (state) {
    const held = heldApprovals(state);
    if (held.some((input) => input.id === inputId)) state.pendingInputs = [...(state.pendingInputs ?? []), ...held];
  }
  const asked = [...(state?.pendingInputs ?? []).filter(isAsked), ...liveInputs(conversationId)].find((input) => input.id === inputId);
  if (state && asked?.kind === 'approval' && asked.cutOff && answer.action === 'stop') return { input: await stopInstead(state, asked) };
  const given = personAnswerFor(asked, answer);
  return given && { input: await answerPendingInput(conversationId, inputId, given) };
}
