/**
 * What FLUJO itself writes into chats and saved tasks, in English for the AI. The pages show a person the sentence of
 * their language instead.
 */
export const OWN_TEXTS = {
  'tool-answer-unknown': 'The result of this tool call is not known, because the turn ended before FLUJO had it. The call may already have taken effect. Check that before asking for it again.',
  'task-has-no-next-step': 'Review the Activity result and decide the next safe action.',
  'old-task-not-checked': 'Review the original work before treating its goal as achieved.',
  'goal-tries-another-way': 'Repeated attempts made no verified progress. Reassess the approach, inspect prior effects, and execute a different strategy.',
  'goal-round-did-not-start': 'Inspect and recover the previous admission failure before repeating work:',
  'goal-needs-somebody': 'This goal needs information or authorization before it can continue.',
  'goal-rounds-used-up': 'The configured total round limit was reached. Increase the limit or remove it, then resume.',
  'workflow-waits-for-usage': 'An AI reached its usage limit; the run goes on after the reset.',
  'workflow-out-of-credit': 'An AI has no credits left. Add credits, then continue the run.',
  'workflow-paused-by-person': 'Paused by a person.',
} as const;

export type OwnText = keyof typeof OWN_TEXTS;

const texts = Object.entries(OWN_TEXTS) as [OwnText, string][];

/** Which of these a text is or begins with. */
export const ownTextIn = (text: string | undefined): OwnText | undefined =>
  text === undefined ? undefined : texts.find(([, english]) => text.startsWith(english))?.[0];
