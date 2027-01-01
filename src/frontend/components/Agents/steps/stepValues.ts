import type { FlowNode } from '@/shared/types/flow';

export type StepValues = Record<string, unknown>;

/** How many helpers work side by side when nobody chose a number. */
export const DEFAULT_AT_ONCE = 4;

export const textOf = (value: unknown) => typeof value === 'string' ? value : '';
const textsOf = (value: unknown) => Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [];

export type AiInput = 'full-history' | 'latest-message' | 'isolated';
export type AiOutput = 'full-conversation' | 'latest-message';

export const inputOfAi = ({ inputMode }: StepValues): AiInput => inputMode === 'latest-message' || inputMode === 'isolated' ? inputMode : 'full-history';
export const outputOfAi = ({ outputMode }: StepValues): AiOutput => outputMode === 'latest-message' ? 'latest-message' : 'full-conversation';

/** Before there was a choice, a task alone meant that the helper gets only the task. */
export const inputOfHelper = ({ inputMode, promptTemplate }: StepValues): AiInput =>
  inputMode === 'full-history' || inputMode === 'latest-message' || inputMode === 'isolated'
    ? inputMode : textOf(promptTemplate).trim() ? 'isolated' : 'full-history';
export const shownOfHelper = ({ outputMode }: StepValues): 'steps' | 'final-only' => outputMode === 'final-only' ? 'final-only' : 'steps';

/** One job, jobs somebody wrote down, one for each entry of a list, or the same work for several agents. */
export type Jobs = 'one' | 'list' | 'each' | 'several';

export const writtenJobs = ({ spawnBriefs }: StepValues) => textsOf(spawnBriefs);
export const severalAgents = ({ parallelSubflowIds }: StepValues) => textsOf(parallelSubflowIds).filter(Boolean);

export function jobsOf(values: StepValues): Jobs {
  if (severalAgents(values).length || typeof values.parallelSubflowIdsVar === 'string' || (Array.isArray(values.parallelSubflowIds) && !values.subflowId)) return 'several';
  if (writtenJobs(values).length) return 'list';
  return values.mapOverList === true ? 'each' : 'one';
}

/** FLUJO takes only one of them at a time, so choosing one puts the others away. The agent that helps stays. */
export function withJobs(values: StepValues, jobs: Jobs): StepValues {
  const helper = textOf(values.subflowId) || severalAgents(values)[0];
  return {
    subflowId: jobs === 'several' ? undefined : helper || undefined,
    parallelSubflowIds: jobs === 'several' ? [helper].filter(Boolean) : undefined,
    parallelSubflowIdsVar: undefined,
    spawnBriefs: jobs === 'list' ? [''] : undefined,
    mapOverList: jobs === 'each' ? true : undefined,
    itemSplit: jobs === 'each' ? 'lines' : undefined,
    ...(jobs === 'one' ? { errorStrategy: undefined, joinSeparator: undefined } : {}),
  };
}

export const atOnceOf = ({ concurrencyLimit }: StepValues) =>
  typeof concurrencyLimit === 'number' && Number.isInteger(concurrencyLimit) && concurrencyLimit > 0 ? concurrencyLimit : undefined;

/** Whether the agents that should help are there. */
export function hasItsHelpers({ data }: FlowNode, agents: ReadonlyArray<{ id: string }>): boolean {
  const values = data.properties ?? {};
  const isThere = (id: unknown) => agents.some(agent => agent.id === id);
  if (jobsOf(values) !== 'several') return isThere(values.subflowId);
  const chosen = severalAgents(values);
  return chosen.every(isThere) && (chosen.length > 0 || Boolean(textOf(values.parallelSubflowIdsVar).trim()));
}
