import { HUMAN_STEP_REJECTED_RESULT, HUMAN_STEP_TIMED_OUT_RESULT, HUMAN_STEP_TOOL_NAME } from '@/utils/shared/humanStep';
import { textOf } from '../messageContent';
import type { TalkStep } from '../types';

export interface Answered {
  kind: 'answer' | 'no-answer' | 'yes' | 'no' | 'too-late';
  /** What was asked, with what the person said to it. */
  said: Array<{ question: string; answer?: string }>;
}

function argumentsOf(step: TalkStep): Record<string, unknown> {
  try {
    const given: unknown = JSON.parse(step.arguments ?? '');
    return typeof given === 'object' && given !== null ? given as Record<string, unknown> : {};
  } catch {
    return {};
  }
}

const isText = (value: unknown): value is string => typeof value === 'string' && value !== '';

function questionsOf(step: TalkStep): string[] {
  const given = argumentsOf(step);
  const list = Array.isArray(given.questions) ? given.questions as Array<Record<string, unknown>> : [given];
  return list.flatMap(({ prompt, question }) => [prompt, question].filter(isText).slice(0, 1));
}

/** The words between `"question" = "` and the next question or the end of the sentence. */
function answersIn(result: string, questions: readonly string[]) {
  const begins = questions.map(question => {
    const at = result.indexOf(`"${question}"`);
    const equals = at < 0 ? -1 : result.indexOf('=', at + question.length + 2);
    return { question, at, from: equals < 0 ? -1 : result.indexOf('"', equals) + 1 };
  }).filter(({ from }) => from > 0);
  return begins.map(({ question, from }, index) => {
    const next = begins[index + 1]?.at ?? result.length;
    return { question, answer: result.slice(from, Math.max(from, result.lastIndexOf('"', next - 1))) };
  });
}

/** What the person decided about a step, read from the step and its result. */
export function answeredOf(step: TalkStep): Answered {
  const result = step.result ? textOf(step.result).trim() : '';
  const questions = questionsOf(step);
  const asked = questions.map(question => ({ question }));
  if (step.toolName === HUMAN_STEP_TOOL_NAME) {
    const { title, prompt } = argumentsOf(step);
    const question = [title, prompt].find(isText) ?? '';
    if (result === HUMAN_STEP_REJECTED_RESULT) return { kind: 'no', said: [{ question }] };
    if (result === HUMAN_STEP_TIMED_OUT_RESULT) return { kind: 'too-late', said: [{ question }] };
    return result === 'approved'
      ? { kind: 'yes', said: [{ question }] }
      : { kind: 'answer', said: [{ question, answer: result }] };
  }
  if (result === HUMAN_STEP_REJECTED_RESULT) return { kind: 'no', said: asked };
  const said = answersIn(result, questions);
  return said.length ? { kind: 'answer', said } : { kind: 'no-answer', said: asked };
}
