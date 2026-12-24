import { getCurrentWorkspace, workspaceCacheKey } from '@/utils/workspace';
import { executionEventBus } from '@/backend/execution/flow/engine/ExecutionEventBus';
import type { EmitFn, NodeRef } from '@/shared/types/execution/events';

/** Live delivery mailboxes for saved model questions. Conversation state owns the wait. */

const MAX_PROMPT_BYTES = 32 * 1024;

/** One prompt the model asked, plus its offered options. */
export interface QuestionSpec {
  /** The question text shown to the user. */
  prompt: string;
  /** The offered options (already including any auto-appended custom option). */
  options: string[];
  /** Whether more than one option may be selected. */
  multiple?: boolean;
  /** Whether a free-text "Type your own answer" option is offered. */
  custom?: boolean;
}

/** How a pending question was resolved. */
export type QuestionResolution =
  | { action: 'answer'; answers: string[][] }
  | { action: 'decline' }
  | { action: 'park' };

interface PendingQuestion {
  workspace: string;
  conversationId: string;
  questionId: string;
  questions: QuestionSpec[];
  createdAt: number;
  node?: NodeRef;
  emit?: EmitFn;
  resolve: (result: QuestionResolution) => void;
}

export class InvalidQuestionAnswerError extends Error {
  constructor() { super('Answers must match the pending questions and their selection rules.'); }
}

/** Only the captured live mailbox may settle. */
function settle(key: string, pending: PendingQuestion, result: QuestionResolution): boolean {
  if (registry.get(key) !== pending) return false;
  registry.delete(key);
  if (result.action !== 'park') {
    pending.emit?.({ type: 'run:question_resolved', questionId: pending.questionId, action: result.action });
  }
  pending.resolve(result);
  return true;
}

function cloneQuestions(questions: QuestionSpec[]): QuestionSpec[] {
  return questions.map(question => ({ ...question, options: [...question.options] }));
}

const globalForRegistry = globalThis as typeof globalThis & {
  __flujoQuestionRegistry?: Map<string, PendingQuestion>;
};
const registry: Map<string, PendingQuestion> =
  globalForRegistry.__flujoQuestionRegistry ??
  (globalForRegistry.__flujoQuestionRegistry = new Map());

/** Composite key so a conversation can have at most one pending question per id. */
function keyOf(conversationId: string, questionId: string): string {
  return workspaceCacheKey(conversationId, questionId);
}

export function hasPendingQuestion(conversationId: string, questionId: string): boolean {
  return registry.has(keyOf(conversationId, questionId));
}

/** Register a pending question until the person answers, declines, or stops the run. */
export function registerPendingQuestion(
  conversationId: string,
  questionId: string,
  questions: QuestionSpec[],
  _timeoutMs?: number,
  metadata: { node?: NodeRef } = {},
): Promise<QuestionResolution> {
  const key = keyOf(conversationId, questionId);
  if (registry.has(key)) {
    throw new Error('duplicate question ID.');
  }
  if (!Array.isArray(questions) || questions.length < 1 || questions.length > 16
    || questions.some(question => typeof question.prompt !== 'string' || !question.prompt.trim()
      || !Array.isArray(question.options) || question.options.length < 1 || question.options.length > 32
      || question.options.some(option => typeof option !== 'string' || !option.trim()))
    || Buffer.byteLength(JSON.stringify({ questions, node: metadata.node })) > MAX_PROMPT_BYTES) {
    throw new Error('Question prompt exceeds the supported input limits.');
  }
  const workspace = getCurrentWorkspace();
  const emit = executionEventBus.emitterFor(conversationId);
  return new Promise<QuestionResolution>((resolve) => {
    const pending: PendingQuestion = {
      workspace,
      conversationId,
      questionId,
      questions: cloneQuestions(questions),
      createdAt: Date.now(),
      ...(metadata.node ? { node: { ...metadata.node } } : {}),
      emit,
      resolve,
    };
    registry.set(key, pending);
  });
}

/**
 * Answer a pending question. `answers` is one array of selected labels per
 * question, aligned to the questions' order (free-text answers arrive as their
 * own labels). Returns true when a matching pending question existed.
 */
export function validateQuestionAnswers(questions: QuestionSpec[], answers: string[][]): void {
  if (!Array.isArray(answers) || answers.length !== questions.length
    || answers.some((selected, index) => !Array.isArray(selected) || selected.length < 1
      || selected.length > (questions[index].multiple ? 32 : 1)
      || new Set(selected).size !== selected.length
      || selected.some(answer => typeof answer !== 'string' || !answer.trim() || answer.length > 8192
        || (questions[index].custom === false && !questions[index].options.includes(answer))))
    || Buffer.byteLength(JSON.stringify(answers)) > MAX_PROMPT_BYTES) {
    throw new InvalidQuestionAnswerError();
  }
}

export function resolvePendingQuestion(
  conversationId: string,
  questionId: string,
  answers: string[][],
): boolean {
  const key = keyOf(conversationId, questionId);
  const pending = registry.get(key);
  if (!pending) return false;
  validateQuestionAnswers(pending.questions, answers);
  return settle(key, pending, { action: 'answer', answers: answers.map(selected => [...selected]) });
}

/** Decline a pending question (the user chose not to answer). */
export function declinePendingQuestion(conversationId: string, questionId: string): boolean {
  const key = keyOf(conversationId, questionId);
  const pending = registry.get(key);
  if (!pending) return false;
  return settle(key, pending, { action: 'decline' });
}

/** List the pending questions for one conversation (metadata + specs). */
export function listPendingQuestions(conversationId: string): Array<{
  questionId: string;
  questions: QuestionSpec[];
  createdAt: number;
  node?: NodeRef;
}> {
  const out: Array<{ questionId: string; questions: QuestionSpec[]; createdAt: number; node?: NodeRef }> = [];
  for (const p of registry.values()) {
    if (p.workspace === getCurrentWorkspace() && p.conversationId === conversationId) {
      out.push({ questionId: p.questionId, questions: cloneQuestions(p.questions), createdAt: p.createdAt,
        ...(p.node ? { node: { ...p.node } } : {}) });
    }
  }
  return out;
}

/** List every pending question across all conversations (for the headless inbox). */
export function listAllPendingQuestions(): Array<{
  conversationId: string;
  questionId: string;
  questions: QuestionSpec[];
  createdAt: number;
}> {
  const workspace = getCurrentWorkspace();
  return Array.from(registry.values()).filter((p) => p.workspace === workspace).map((p) => ({
    conversationId: p.conversationId,
    questionId: p.questionId,
    questions: cloneQuestions(p.questions),
    createdAt: p.createdAt,
  }));
}

/** Release live promises while leaving the saved questions unanswered for restart. */
export function parkPendingQuestions(conversationId: string): number {
  const workspace = getCurrentWorkspace();
  let parked = 0;
  for (const [key, pending] of registry.entries()) {
    if (pending.workspace === workspace && pending.conversationId === conversationId
      && settle(key, pending, { action: 'park' })) {
      parked++;
    }
  }
  return parked;
}

/** Decline + clear every pending question for a conversation (e.g. on cancel). */
export function clearPendingQuestions(conversationId: string): void {
  const workspace = getCurrentWorkspace();
  for (const [key, p] of registry.entries()) {
    if (p.workspace === workspace && p.conversationId === conversationId) {
      settle(key, p, { action: 'decline' });
    }
  }
}
