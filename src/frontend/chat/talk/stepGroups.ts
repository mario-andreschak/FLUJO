import { stepLineOf, type StepSentence } from '@/shared/utils/stepLineOf';
import { isOtherDay } from './days';
import type { StepGap, TalkStep } from './types';

type Kind = 'read' | 'changed' | 'deleted' | 'ran' | 'searched' | 'looked' | 'searchedWeb' | 'opened' | 'usedInApp';

/** Steps with these sentences belong together also when they did it with something else each time. */
const kinds: { [Key in StepSentence['key']]?: Kind } = {
  'chat.step.read': 'read', 'chat.step.readFiles': 'read',
  'chat.step.wrote': 'changed', 'chat.step.changed': 'changed', 'chat.step.changedFiles': 'changed',
  'chat.step.deleted': 'deleted', 'chat.step.deletedFiles': 'deleted',
  'chat.step.ran': 'ran', 'chat.step.ranCommand': 'ran',
  'chat.step.searched': 'searched', 'chat.step.searchedFiles': 'searched',
  'chat.step.looked': 'looked', 'chat.step.lookedAround': 'looked',
  'chat.step.searchedWebFor': 'searchedWeb', 'chat.step.searchedWeb': 'searchedWeb',
  'chat.step.opened': 'opened', 'chat.step.openedPage': 'opened',
  'chat.step.usedInApp': 'usedInApp',
};

/** Each of these is something of its own to look at, however many there are. */
const alone = new Set<StepSentence['key']>([
  'chat.step.askedYou', 'chat.step.askedHelper', 'chat.step.askedNamedHelper', 'chat.step.wentOn',
  'chat.step.startedTeam', 'chat.step.ranWorkflow',
]);

const sentences = new WeakMap<TalkStep, StepSentence>();

function sentenceOf(step: TalkStep): StepSentence {
  const sentence = sentences.get(step) ?? stepLineOf(step);
  sentences.set(step, sentence);
  return sentence;
}

const wholeSentence = ({ key, values }: StepSentence) => JSON.stringify([key, values]);

function groupOf(step: TalkStep): string | undefined {
  const sentence = sentenceOf(step);
  if (step.state !== 'done' || step.helpers.length || alone.has(sentence.key)) return undefined;
  const kind = kinds[sentence.key];
  return kind ? [kind, sentence.values?.app].join(' ') : wholeSentence(sentence);
}

/** By this the talk remembers what is open. Two helpers can have a step with the same id. */
export const idToOpen = (what: 'step' | 'group', { chat, id }: TalkStep): string => [what, chat, id].filter(Boolean).join(':');

export interface StepGroup {
  /** Where its first step stands. */
  at: number;
  steps: readonly TalkStep[];
}

/** Steps that did the same kind of thing one after the other. What failed or still goes on stands for itself. */
export function groupSteps(steps: readonly TalkStep[], gaps: readonly StepGap[] = []): StepGroup[] {
  const groups: Array<StepGroup & { steps: TalkStep[] }> = [];
  let last: string | undefined;
  steps.forEach((step, index) => {
    const group = groupOf(step);
    const goesOn = group !== undefined && group === last && !isOtherDay(steps[index - 1].startedAt, step.startedAt)
      && !gaps.some(({ at }) => at === index);
    if (goesOn) groups.at(-1)!.steps.push(step);
    else groups.push({ at: index, steps: [step] });
    last = group;
  });
  return groups;
}

export type GroupSentence =
  | { key: `chat.step.many.${Kind}`; count: number; app?: string }
  /** The same thing again and again. */
  | { again: StepSentence; count: number };

/** One sentence for steps that belong together. */
export function groupSentence(steps: readonly TalkStep[]): GroupSentence {
  const all = steps.map(sentenceOf);
  const [first] = all;
  const kind = kinds[first.key];
  if (!kind || (first.values && new Set(all.map(wholeSentence)).size === 1)) return { again: first, count: steps.length };
  const countsThings = kind === 'read' || kind === 'changed' || kind === 'deleted' || kind === 'looked' || kind === 'opened';
  const things = new Set(all.map(({ values }, index) => values?.target ?? index));
  return { key: `chat.step.many.${kind}`, count: countsThings ? things.size : steps.length, app: first.values?.app };
}
