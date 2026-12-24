// Everything that waits for a person right now, from every chat, helper, Persona, meeting and automation.
import { listConversationSummaries } from '@/backend/execution/flow/conversationSummaryStore';
import { delegatedHumanTasks, humanTaskView } from '@/backend/execution/flow/humanTask';
import { loadConversationState, loadConversationStateReadOnly } from '@/backend/execution/flow/loadConversationState';
import type { PendingApprovalInput, PendingInput } from '@/backend/execution/flow/pendingInputs';
import { listLiveApprovals, listPendingToolCalls } from '@/backend/execution/flow/toolApprovalRegistry';
import type { SharedState } from '@/backend/execution/flow/types';
import { answerHumanTask, continueAnsweredHumanTask, type HumanTaskAnswerResult } from '@/backend/services/humanTasks/answerHumanTask';
import { listPendingElicitations, type PendingElicitationSnapshot } from '@/backend/services/mcp/elicitationRegistry';
import { listPendingQuestions } from '@/backend/services/questionRegistry';
import type { Matter } from '@/shared/types/chatPage';
import type { HumanAnswer } from '@/utils/shared/humanStep';
import { answerPendingInput, type AnswerOutcome, type PersonAnswer } from './answerPendingInput';

/** The chat that asked and the matter in it. It stays the same until the matter ends. */
const matterId = (conversationId: string, inputId: string) => `${conversationId}~${inputId}`;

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
function heldApprovals(state: Readonly<SharedState>): PendingApprovalInput[] {
  if (state.status !== 'awaiting_tool_approval' || state.pendingInputs) return [];
  const steps = new Set([state.humanTask?.toolCallId, ...delegatedHumanTasks(state).map((task) => task.toolCallId)]);
  return (state.pendingToolCalls ?? []).filter((call) => !steps.has(call.id)).map((toolCall) => ({
    kind: 'approval', id: toolCall.id, toolCallId: toolCall.id, toolCall, text: toolCall.function.name,
    askedAt: state.updatedAt ?? 0, askedBy: { kind: 'model' },
  }));
}

function sourceOf(state: Readonly<SharedState>): Matter['source'] {
  if (state.meetingParticipant) return 'meeting';
  if (state.personaAttribution) return 'persona';
  return state.unattended || state.plannedExecutionId ? 'automation' : 'chat';
}

function detailsOf(input: PendingInput): Pick<Matter, 'actions' | 'options' | 'schema'> {
  if (input.kind === 'question') return { options: input.questions, actions: ['answer', 'decline'] };
  if (input.kind === 'approval') {
    const { name, arguments: args } = input.toolCall.function;
    return { options: { tool: name, arguments: args }, actions: ['approve', 'reject'] };
  }
  return input.mode === 'url'
    ? { options: { url: input.url, app: input.serverName }, actions: ['done', 'decline', 'cancel'] }
    : { options: { app: input.serverName }, schema: input.requestedSchema ?? {}, actions: ['submit', 'decline', 'cancel'] };
}

function mattersOf(conversationId: string, state: Readonly<SharedState>): Matter[] {
  const chat = (state.source === 'subflow' && (state.rootConversationId ?? state.parentConversationId)) || conversationId;
  const common = {
    source: sourceOf(state), chat, title: state.title ?? '', ...(chat !== conversationId ? { helper: conversationId } : {}),
  };
  const matters = [...(state.pendingInputs ?? []), ...heldApprovals(state)].filter((input) => !input.helper).map((input): Matter => ({
    ...common, id: matterId(conversationId, input.id), kind: input.kind, text: input.text, askedAt: input.askedAt, ...detailsOf(input),
  }));
  const task = state.status === 'awaiting_tool_approval' && !state.humanTask?.decision ? state.humanTask : undefined;
  if (!task) return matters;
  return [...matters, {
    ...common, id: matterId(conversationId, task.requestId), kind: 'task', title: task.title, text: task.prompt, askedAt: Date.parse(task.createdAt),
    options: { ...humanTaskView(task), digest: task.digest }, actions: task.mode === 'approval' ? ['approve', 'reject'] : ['submit', 'decline'],
  }];
}

/** Work beside a chat (an Ultracode workflow) asks on the chat's card without a saved wait of its own. */
function unsavedApprovals(known: ReadonlySet<string>): Matter[] {
  return listLiveApprovals().filter((wait) => !known.has(wait.toolCall.id)).map((wait) => ({
    id: matterId(wait.conversationId, wait.toolCall.id), kind: 'approval', source: 'chat', chat: wait.conversationId, title: '',
    text: wait.toolCall.name, options: { tool: wait.toolCall.name }, actions: ['approve', 'reject'], askedAt: wait.createdAt,
  }));
}

async function savedMattersOf(id: string): Promise<Matter[]> {
  const state = await loadConversationStateReadOnly(id);
  return state ? mattersOf(id, state) : [];
}

function withUnsaved(matters: Matter[]): Matter[] {
  const known = new Set(matters.map((matter) => matter.id.slice(matter.id.indexOf('~') + 1)));
  return [...matters, ...unsavedApprovals(known)].sort((a, b) => a.askedAt - b.askedAt || a.id.localeCompare(b.id));
}

export async function listOpenMatters(): Promise<Matter[]> {
  const matters: Matter[] = [];
  for (const { id, waitingFor } of await listConversationSummaries()) {
    if (waitingFor) matters.push(...await savedMattersOf(id));
  }
  return withUnsaved(matters);
}

/** What waits in this one chat, not in its helpers. */
export async function openMattersOf(id: string): Promise<Matter[]> {
  return withUnsaved(await savedMattersOf(id)).filter((matter) => chatOfMatter(matter.id) === id);
}

export interface MatterAnswer {
  action: string;
  /** A question's chosen options, one list per question. */
  answers?: string[][];
  /** A form's fields. */
  content?: Record<string, string | number | boolean | string[]>;
  /** A Human step's answer. */
  human: HumanAnswer;
}

const ACCEPTS = new Set(['approve', 'submit', 'accept']);

function personAnswerFor(input: PendingInput | undefined, { action, answers, content }: MatterAnswer): PersonAnswer | undefined {
  const kind = input?.kind ?? (action === 'answer' ? 'question' : action === 'approve' || action === 'reject' ? 'approval' : 'form');
  if (kind === 'question') {
    if (action === 'decline') return { kind, resolution: { action } };
    return action === 'answer' && answers ? { kind, resolution: { action, answers } } : undefined;
  }
  if (kind === 'approval') return action === 'approve' || action === 'reject' ? { kind, approved: action === 'approve' } : undefined;
  if (action === 'submit') return content ? { kind, result: { action: 'accept', content } } : undefined;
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
  const state = await loadConversationState(conversationId);
  if (state?.humanTask?.requestId === inputId || state?.humanTaskLog?.some((step) => step.requestId === inputId)) {
    const task = await answerHumanTask({
      requestId: inputId, conversationId, accept: ACCEPTS.has(answer.action), answer: answer.human, channel: 'api', fromThisComputer,
    });
    if (task.kind === 'saved') continueAnsweredHumanTask(task);
    return { task };
  }
  if (state) {
    const held = heldApprovals(state);
    if (held.some((input) => input.id === inputId)) state.pendingInputs = held;
  }
  const given = personAnswerFor(state?.pendingInputs?.find((input) => input.id === inputId), answer);
  return given && { input: await answerPendingInput(conversationId, inputId, given) };
}
