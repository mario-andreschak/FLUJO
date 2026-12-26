import { stepLineOf, wholeStepLineOf, type StepSentence } from '@/shared/utils/stepLineOf';
import { isOtherDay } from './days';
import type { StepGap, TalkStep, TalkTurn } from './types';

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
  'chat.step.askedYou', 'chat.step.askedHelper', 'chat.step.askedNamedHelper', 'chat.step.wentOn', 'chat.step.wentOnNext',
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
  /** Where messages are missing between its steps, counted from its first step. */
  gaps: readonly StepGap[];
}

const none: ReadonlySet<string> = new Set();

/**
 * Steps that did the same kind of thing one after the other. What failed or still goes on stands for itself, and so do
 * the steps that stay `apart`. Messages that are missing do not cut a group when a whole page beside them is in it:
 * reading on would show nothing more than its one line.
 */
export function groupSteps(
  steps: readonly TalkStep[], gaps: readonly StepGap[] = [], apart: ReadonlySet<string> = none,
): StepGroup[] {
  const kindsOfSteps = steps.map(step => apart.has(idToOpen('step', step)) ? undefined : groupOf(step));
  const kindOfMessage = new Map<string | undefined, string | undefined>();
  steps.forEach(({ messageId }, index) => {
    const isMixed = kindOfMessage.has(messageId) && kindOfMessage.get(messageId) !== kindsOfSteps[index];
    kindOfMessage.set(messageId, isMixed ? undefined : kindsOfSteps[index]);
  });
  const groups: Array<{ at: number; steps: TalkStep[]; gaps: StepGap[] }> = [];
  steps.forEach((step, index) => {
    const kind = kindsOfSteps[index];
    const missing = gaps.filter(({ at }) => at === index);
    const goesOn = index > 0 && kind !== undefined && kind === kindsOfSteps[index - 1]
      && missing.every(({ beside }) => beside.some(page => page.every(message => kindOfMessage.get(message) === kind)))
      && !isOtherDay(steps[index - 1].startedAt, step.startedAt);
    if (!goesOn) {
      groups.push({ at: index, steps: [step], gaps: [] });
      return;
    }
    const group = groups.at(-1)!;
    group.gaps.push(...missing.map(gap => ({ ...gap, at: group.steps.length })));
    group.steps.push(step);
  });
  return groups;
}

/** The first step, and the first one behind each place where messages are missing. */
export const beginsIn = (steps: readonly TalkStep[], isMissingBefore: (index: number) => boolean): TalkStep[] =>
  steps.filter((_, index) => index === 0 || isMissingBefore(index));

/**
 * An open group is known by some of its steps. Before messages are let go it gets another one for every part of it
 * that stays, and the ones that go are forgotten: what the person closes later stays closed when they are read again.
 */
export function openWithout(
  far: ReadonlySet<string>, turns: readonly TalkTurn[], unfolded: ReadonlySet<string>,
): { opens: string[]; forgets: string[] } {
  const opens: string[] = [];
  const forgets: string[] = [];
  const goes = ({ messageId }: TalkStep) => messageId !== undefined && far.has(messageId);
  const groups = turns.flatMap(turn => turn.parts.flatMap(part => part.kind === 'steps' ? groupSteps(part.steps, part.gaps) : []));
  for (const { steps, gaps } of groups) {
    const known = steps.filter(step => unfolded.has(idToOpen('group', step)));
    if (!known.length || !steps.some(goes) || steps.every(goes)) continue;
    const begins = beginsIn(steps, index => goes(steps[index - 1]) || gaps.some(({ at }) => at === index));
    opens.push(...begins.filter(step => !goes(step) && !known.includes(step)).map(step => idToOpen('group', step)));
    forgets.push(...known.filter(goes).map(step => idToOpen('group', step)));
  }
  return { opens, forgets };
}

export type GroupSentence =
  | { key: `chat.step.many.${Kind}`; count: number; app?: string }
  /** The same thing again and again. */
  | { again: StepSentence; count: number };

/** One sentence for steps that belong together. Files are counted by their whole path: two can have the same name. */
export function groupSentence(steps: readonly TalkStep[], folder?: string): GroupSentence {
  const all = steps.map(step => wholeStepLineOf(step, folder));
  const again = (sentence: StepSentence) => ({ again: sentence, count: steps.length });
  const [first] = all;
  const kind = kinds[first.key];
  if (!kind || (first.values && new Set(all.map(wholeSentence)).size === 1)) return again(stepLineOf(steps[0], folder));
  const count = { key: `chat.step.many.${kind}` as const, count: steps.length, app: first.values?.app };
  if (kind === 'ran' || kind === 'searched' || kind === 'searchedWeb' || kind === 'usedInApp') return count;
  const unnamed = all.find(({ values }) => !values);
  if (unnamed) return again(unnamed);
  const things = new Set(all.map(({ values }) => values!.target));
  if (things.size > 1) return { ...count, count: things.size };
  return again({ ...stepLineOf(steps[0], folder), key: 'chat.step.changed' });
}
