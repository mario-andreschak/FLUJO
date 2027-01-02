import { STATISTICS_WITHOUT_AGENT, type StatisticsDimension, type StatisticsFilters } from '@/shared/types/statistics';
import { helperFlowId, isHelperFlowId } from '@/utils/shared/helperFlowId';
import { isQuickChatFlowId, quickChatFlowId } from '@/utils/shared/quickChat';
import type { Cell, RunPart } from './dayRecords';

type FilterKey = keyof StatisticsFilters;
export type CallKind = Cell['kind'];
export type CallField = Exclude<keyof Cell, 'kind' | 'slot' | 'n' | 's'>;
/** What a call was to, without when and how often. */
export type Call = Pick<Cell, 'kind' | CallField>;
export type Place = [StatisticsDimension, string];

/** A chat with an AI alone and a helper for one task each run an agent nobody saved: together they are one row. */
const agentOf = ({ head: { flow } }: RunPart): string | undefined =>
  isQuickChatFlowId(flow) || isHelperFlowId(flow) ? STATISTICS_WITHOUT_AGENT : flow;

/** What stands in the saved line of each run that this value of a filter can find. */
export const writtenAs = (value: string): string[] => value === STATISTICS_WITHOUT_AGENT
  ? [quickChatFlowId(''), helperFlowId('')].map(start => `"${start}`)
  : [JSON.stringify(value)];

/** What a run itself is filtered by. */
export const RUN_FILTERS = {
  personaIds: run => run.head.persona?.personaId,
  activityIds: run => run.head.persona?.activityId,
  behaviorRevisionIds: run => run.head.persona?.behaviorRevisionId,
  flowIds: agentOf,
  plannedExecutionIds: run => run.head.plannedExecution,
  sources: run => run.head.source,
  revisionIds: run => run.head.revision,
  parentRunIds: run => run.head.parentRunId,
  conversationIds: run => run.head.chat,
  personIds: run => run.head.person,
  statuses: run => run.finished?.outcome ?? (run.paused ? 'paused' : undefined),
} satisfies Partial<Record<FilterKey, (run: RunPart) => string | undefined>>;
export type RunFilter = keyof typeof RUN_FILTERS;

/**
 * What calls are filtered by. A call matches when every filter named here lists
 * one of its fields; no field means that such a filter leaves the call out.
 * Filters that are not named do not concern the call.
 */
export const CALL_FILTERS: Record<CallKind, Partial<Record<FilterKey, readonly CallField[]>>> = {
  model: {
    nodeIds: ['node'], modelIds: ['model'], providerIds: ['provider'], credentialIds: ['credential'],
    machineIds: ['machine'], cacheOutcomes: ['cache'],
  },
  step: { nodeIds: ['node'] },
  tool: {
    nodeIds: ['node'], toolIds: ['tool'], appIds: ['app'], machineIds: ['machine'], cacheOutcomes: ['cache'],
    contentCategories: ['request', 'response'],
  },
  helper: { nodeIds: ['node'], subflowIds: ['helper'], subflowModes: ['mode'] },
  nudge: {
    nodeIds: ['node'], modelIds: ['model'],
    providerIds: [], credentialIds: [], toolIds: [], subflowIds: [], appIds: [], machineIds: [],
  },
};
export const CALL_KINDS = Object.keys(CALL_FILTERS) as CallKind[];
/** What each kind of call names, beside the step that called. */
export const CALL_FIELDS = Object.fromEntries(CALL_KINDS.map(kind =>
  [kind, Object.values(CALL_FILTERS[kind]).flat().filter(field => field !== 'node')])) as Record<CallKind, CallField[]>;

/** A run belongs to the selection when it made a matching call of these kinds for each group of filters in use. */
const NEEDED_CALLS: ReadonlyArray<{ filters: readonly FilterKey[]; kinds: readonly CallKind[] }> = [
  { filters: ['modelIds', 'providerIds', 'credentialIds'], kinds: ['model'] },
  { filters: ['toolIds', 'appIds', 'contentCategories'], kinds: ['tool'] },
  { filters: ['subflowIds', 'subflowModes'], kinds: ['helper'] },
  { filters: ['cacheOutcomes', 'machineIds'], kinds: ['model', 'tool'] },
  { filters: ['nodeIds'], kinds: ['model', 'step', 'tool', 'helper'] },
];

/** The rows a run and everything it did count for. */
const RUN_DIMENSIONS = {
  flows: 'flowIds',
  plannedExecutions: 'plannedExecutionIds',
  revisions: 'revisionIds',
  chats: 'conversationIds',
  people: 'personIds',
  personas: 'personaIds',
} satisfies Partial<Record<StatisticsDimension, RunFilter>>;

/** The rows a call counts for, beside those of its run. */
const CALL_DIMENSIONS = {
  models: 'model',
  providers: 'provider',
  credentials: 'credential',
  nodes: 'node',
  tools: 'tool',
  apps: 'app',
  machines: 'machine',
  subflows: 'helper',
} satisfies Partial<Record<StatisticsDimension, CallField>>;

export const RUN_PLACES = Object.entries(RUN_DIMENSIONS) as Array<[StatisticsDimension, RunFilter]>;
export const CALL_PLACES = Object.entries(CALL_DIMENSIONS) as Array<[StatisticsDimension, CallField]>;

export function runDimensions(run: RunPart): Place[] {
  return RUN_PLACES.flatMap(([dimension, filter]): Place[] => {
    const id = RUN_FILTERS[filter](run);
    return id === undefined ? [] : [[dimension, id]];
  });
}

export function callDimensions(call: Call): Place[] {
  return CALL_PLACES.flatMap(([dimension, field]): Place[] => {
    const id = call[field];
    return id === undefined ? [] : [[dimension, id]];
  });
}

export const isFiltered = (filters: StatisticsFilters): boolean => Object.keys(filters).length > 0;

export const filtersInUse = (filters: StatisticsFilters) =>
  Object.entries(filters) as Array<[FilterKey, readonly string[]]>;

export const isRunFilter = (key: FilterKey): key is RunFilter => key in RUN_FILTERS;

/** For each group of filters in use the kinds of calls of which a run needs one. */
export const neededCalls = (filters: StatisticsFilters): Array<readonly CallKind[]> =>
  NEEDED_CALLS.filter(group => group.filters.some(key => filters[key])).map(group => group.kinds);

const lists = (values: readonly string[], value: string | undefined): boolean =>
  value !== undefined && values.includes(value);

export function callMatcher(filters: StatisticsFilters): (call: Call) => boolean {
  const inUse = filtersInUse(filters);
  return call => inUse.every(([key, values]) =>
    CALL_FILTERS[call.kind][key]?.some(field => lists(values, call[field])) ?? true);
}

export function matchingCells(run: RunPart, filters: StatisticsFilters): Cell[] {
  return isFiltered(filters) ? run.cells.filter(callMatcher(filters)) : run.cells;
}

export function runMatches(run: RunPart, filters: StatisticsFilters): boolean {
  const matches = callMatcher(filters);
  return filtersInUse(filters).every(([key, values]) => !isRunFilter(key) || lists(values, RUN_FILTERS[key](run)))
    && neededCalls(filters).every(kinds => run.cells.some(cell => kinds.includes(cell.kind) && matches(cell)));
}

/** Skipped starts of automations count unless something is asked that only a run can have. */
export function skipMatches(plannedExecution: string, filters: StatisticsFilters): boolean {
  return filtersInUse(filters).every(([key, values]) =>
    (key === 'plannedExecutionIds' && values.includes(plannedExecution))
    || (key === 'sources' && values.includes('schedule'))
    || (key === 'statuses' && values.includes('skipped')));
}
