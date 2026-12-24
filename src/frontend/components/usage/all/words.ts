import type { TranslationKey } from '@/frontend/i18n/messages';
import type { StatisticsArrayFilterKey } from '@/frontend/services/statistics';
import {
  STATISTICS_CACHE_OUTCOMES, STATISTICS_CONTENT_CATEGORIES, STATISTICS_RUN_SOURCES, STATISTICS_STATUSES, STATISTICS_SUBFLOW_MODES,
} from '@/shared/types/statistics';

/** Filters with a fixed set of answers, and the word for each. */
export const CHOICES = {
  sources: STATISTICS_RUN_SOURCES.map(value => [value, `usage.source.${value}`] as const),
  statuses: STATISTICS_STATUSES.map(value => [value, `usage.status.${value}`] as const),
  subflowModes: STATISTICS_SUBFLOW_MODES.map(value => [value, `usage.helperMode.${value}`] as const),
  cacheOutcomes: STATISTICS_CACHE_OUTCOMES.map(value => [value, `usage.cache.${value}`] as const),
  contentCategories: STATISTICS_CONTENT_CATEGORIES.map(value => [value, `usage.content.${value}`] as const),
} satisfies Partial<Record<StatisticsArrayFilterKey, ReadonlyArray<readonly [string, TranslationKey]>>>;
export type ChoiceField = keyof typeof CHOICES;
export const CHOICE_FIELDS = Object.keys(CHOICES) as ChoiceField[];

/** Filters that name one thing by its ID. */
export const ID_FIELDS = [
  'flowIds', 'personaIds', 'plannedExecutionIds', 'modelIds', 'providerIds', 'credentialIds', 'appIds', 'toolIds', 'machineIds', 'nodeIds',
  'subflowIds', 'revisionIds', 'conversationIds', 'personIds', 'parentRunIds', 'activityIds', 'behaviorRevisionIds',
] as const satisfies readonly StatisticsArrayFilterKey[];

export const FILTER_FIELDS: readonly StatisticsArrayFilterKey[] = [...ID_FIELDS, ...CHOICE_FIELDS];
