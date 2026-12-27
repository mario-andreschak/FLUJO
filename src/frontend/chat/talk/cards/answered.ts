import { DECLINED_QUESTION_REPLY, LATE_QUESTION_REPLY, NEW_MESSAGE_REPLY, UNATTENDED_QUESTION_REPLY } from '@/shared/questionTool';
import { refusalIn } from '@/shared/utils/refusalText';
import { stepLineOf } from '@/shared/utils/stepLineOf';
import {
  HUMAN_STEP_APPROVED_RESULT, HUMAN_STEP_MESSAGE_RESULT, HUMAN_STEP_REJECTED_RESULT, HUMAN_STEP_TIMED_OUT_RESULT, HUMAN_STEP_TOOL_NAME, type HumanField,
} from '@/utils/shared/humanStep';
import { textOf } from '../messageContent';
import type { TalkStep } from '../types';

export interface Answered {
  /** `nobody`: the run goes on without a person, so nobody was asked. */
  kind: 'answer' | 'no-answer' | 'yes' | 'no' | 'message' | 'too-late' | 'nobody';
  /** What was asked, with what the person said to it. */
  said: Array<{ question: string; answer?: string | boolean }>;
  /** What the AI is to do instead, as the person wrote it with their no. */
  instead?: string;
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

/** A step that waited for a person keeps what they typed or changed: one text, or an answer for each field. */
function answersOfTask(result: string, question: string, fields: unknown): Answered['said'] {
  const { value } = JSON.parse(result) as { value: string | Record<string, unknown> };
  if (typeof value === 'string') return [{ question, answer: value }];
  return Object.entries(value).map(([name, given]) => ({
    question: (fields as HumanField[] | undefined)?.find(field => field.name === name)?.label ?? name,
    answer: typeof given === 'boolean' ? given : [given].flat().join(', '),
  }));
}

const withoutAnswer: ReadonlyArray<[reply: string, kind: Answered['kind']]> = [
  [DECLINED_QUESTION_REPLY, 'no-answer'], [NEW_MESSAGE_REPLY, 'no-answer'], [UNATTENDED_QUESTION_REPLY, 'nobody'], [LATE_QUESTION_REPLY, 'too-late'],
];

/** What the person decided about a step, read from the step and its result. Nothing when nobody decided anything. */
export function answeredOf(step: TalkStep): Answered | undefined {
  const result = step.result ? textOf(step.result).trim() : '';
  const questions = questionsOf(step);
  const asked = questions.map(question => ({ question }));
  if (step.toolName === HUMAN_STEP_TOOL_NAME) {
    const { title, prompt, fields } = argumentsOf(step);
    const question = [title, prompt].find(isText) ?? '';
    if (result === HUMAN_STEP_REJECTED_RESULT) return { kind: 'no', said: [{ question }] };
    if (result === HUMAN_STEP_MESSAGE_RESULT) return { kind: 'message', said: [{ question }] };
    if (result === HUMAN_STEP_TIMED_OUT_RESULT) return { kind: 'too-late', said: [{ question }] };
    if (step.state === 'failed') return undefined;
    return result === HUMAN_STEP_APPROVED_RESULT
      ? { kind: 'yes', said: [{ question }] }
      : { kind: 'answer', said: answersOfTask(result, question, fields) };
  }
  const refusal = refusalIn(result);
  if (refusal) return { kind: 'no', said: asked, instead: refusal.said };
  if (stepLineOf(step).key !== 'chat.step.askedYou') return undefined;
  const said = answersIn(result, questions);
  if (said.length) return { kind: 'answer', said };
  const kind = withoutAnswer.find(([reply]) => result.includes(reply))?.[1];
  return kind && { kind, said: asked };
}
