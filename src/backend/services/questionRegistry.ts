import { getCurrentWorkspace, workspaceCacheKey } from '@/utils/workspace';
import { executionEventBus } from '@/backend/execution/flow/engine/ExecutionEventBus';
import { calledFromAnotherComputer } from '@/backend/services/accounts/outsideCaller';
import type { EmitFn, NodeRef, QuestionPrompt } from '@/shared/types/execution/events';

/**
 * The runs that wait for an answer to a question right now. The question itself is
 * saved with its chat (pendingInputs.ts); this only brings the answer to the live call.
 */

export type QuestionSpec = QuestionPrompt;

/** How a pending question was resolved. */
export type QuestionResolution =
  | { action: 'answer'; answers: string[][] }
  /** `cancel`: the person wrote a new message instead. */
  | { action: 'decline' | 'cancel' };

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

/** Only the call that still waits may be answered. */
function settle(key: string, pending: PendingQuestion, result: QuestionResolution): boolean {
  if (registry.get(key) !== pending) return false;
  registry.delete(key);
  pending.emit?.({ type: 'run:question_resolved', questionId: pending.questionId, action: result.action });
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

/** Wait until the person answers or declines, however long that takes. Rejects when the run ends first. */
export function registerPendingQuestion(
  conversationId: string,
  questionId: string,
  questions: QuestionSpec[],
  metadata: { node?: NodeRef; signal?: AbortSignal } = {},
): Promise<QuestionResolution> {
  const key = keyOf(conversationId, questionId);
  if (registry.has(key)) {
    throw new Error('Duplicate question ID.');
  }
  if (!Array.isArray(questions) || questions.length < 1
    || questions.some(question => typeof question.prompt !== 'string' || !question.prompt.trim()
      || !Array.isArray(question.options) || question.options.length < 1
      || question.options.some(option => typeof option !== 'string' || !option.trim()))) {
    throw new Error('A question needs a prompt and at least one option.');
  }
  const workspace = getCurrentWorkspace();
  const emit = executionEventBus.emitterFor(conversationId);
  const { signal } = metadata;
  signal?.throwIfAborted();
  return new Promise<QuestionResolution>((resolve, reject) => {
    const onAbort = () => {
      if (registry.get(key) !== pending) return;
      registry.delete(key);
      reject(signal!.reason);
    };
    const pending: PendingQuestion = {
      workspace,
      conversationId,
      questionId,
      questions: cloneQuestions(questions),
      createdAt: Date.now(),
      ...(metadata.node ? { node: { ...metadata.node } } : {}),
      emit,
      resolve: (result) => {
        signal?.removeEventListener('abort', onAbort);
        resolve(result);
      },
    };
    registry.set(key, pending);
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

export function validateQuestionAnswers(questions: QuestionSpec[], answers: string[][]): void {
  if (!Array.isArray(answers) || answers.length !== questions.length
    || answers.some((selected, index) => !Array.isArray(selected) || selected.length < 1
      || (!questions[index].multiple && selected.length > 1)
      || new Set(selected).size !== selected.length
      || selected.some(answer => typeof answer !== 'string' || !answer.trim()
        || (questions[index].custom === false && !questions[index].options.includes(answer))))
    || (calledFromAnotherComputer() && questions.some(question => question.permission === 'screen'))) {
    throw new InvalidQuestionAnswerError();
  }
}

/**
 * Answer a pending question. `answers` is one array of selected labels per
 * question, aligned to the questions' order (free-text answers arrive as their
 * own labels). Returns true when a matching pending question existed.
 */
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

/** End a pending question without an answer. */
export function declinePendingQuestion(conversationId: string, questionId: string, action: 'decline' | 'cancel' = 'decline'): boolean {
  const key = keyOf(conversationId, questionId);
  const pending = registry.get(key);
  if (!pending) return false;
  return settle(key, pending, { action });
}

/** The prompt was not saved, so its live caller stops waiting without announcing an answer. */
export function withdrawPendingQuestion(conversationId: string, questionId: string): boolean {
  const key = keyOf(conversationId, questionId);
  const pending = registry.get(key);
  if (!pending) return false;
  registry.delete(key);
  pending.resolve({ action: 'decline' });
  return true;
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

/** Decline + clear every pending question for a conversation (e.g. on cancel). */
export function clearPendingQuestions(conversationId: string): void {
  const workspace = getCurrentWorkspace();
  for (const [key, p] of registry.entries()) {
    if (p.workspace === workspace && p.conversationId === conversationId) {
      settle(key, p, { action: 'decline' });
    }
  }
}
