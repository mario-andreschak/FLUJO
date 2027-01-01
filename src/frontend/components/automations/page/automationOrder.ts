import type { Lens } from '@/frontend/components/shared/list/lens';
import type { Translator } from '@/frontend/i18n/core';
import type { PlannedExecutionListEntry } from '@/frontend/services/plannedExecutions';
import type { TriggerType } from '@/shared/types/plannedExecution';

export const STATE_GROUPS = ['problem', 'working', 'on', 'off'] as const;
export type StateGroup = typeof STATE_GROUPS[number];

const STARTS: readonly TriggerType[] = ['schedule', 'webhook', 'file-watch', 'mcp-poll', 'mcp-event', 'url-watch', 'flow-event'];

/** When it last began, also while that run still goes on. */
const lastBegan = ({ lastRun, now = [] }: PlannedExecutionListEntry) => Math.max(time(lastRun?.firedAt), ...now.map(({ since }) => time(since)));

export const folderOf = ({ execution }: PlannedExecutionListEntry): string => execution.folder?.trim() ?? '';

export function stateGroupOf({ execution, status, lastRun, missing, appProblem, now = [] }: PlannedExecutionListEntry): StateGroup {
  if (status.running) return 'working';
  if (now.some(({ asks }) => asks) && execution.enabled) return 'problem';
  if (missing && !missing.goesOnWith) return 'problem';
  if (!execution.enabled) return 'off';
  return appProblem || status.lastTriggerError || lastRun?.status === 'error' || lastRun?.status === 'needs_approval' ? 'problem' : 'on';
}

const time = (at: string | undefined) => Date.parse(at ?? '') || 0;

/** How the list of automations can be searched, filtered, sorted and put together. */
export function automationLens(t: Translator, { whenOf, whomOf }: {
  whenOf: (entry: PlannedExecutionListEntry) => string;
  /** The agent or AI it starts. */
  whomOf: (entry: PlannedExecutionListEntry) => string | undefined;
}): Lens<PlannedExecutionListEntry> {
  const stateOf = (entry: PlannedExecutionListEntry) => ({ key: stateGroupOf(entry), label: t(`automations.page.group.${stateGroupOf(entry)}`) });
  const startOf = ({ execution: { trigger } }: PlannedExecutionListEntry) => ({ key: trigger.type, label: t(`automations.page.start.${trigger.type}`) });
  const agentOf = (entry: PlannedExecutionListEntry) => ({ key: whomOf(entry) ?? '', label: whomOf(entry) ?? t('automations.page.filter.nobody') });
  return {
    idOf: ({ execution }) => execution.id,
    nameOf: ({ execution }) => execution.name,
    textsOf: entry => [whenOf(entry), whomOf(entry), entry.execution.prompt],
    folderOf,
    isStarred: ({ execution }) => execution.favorite === true,
    facets: [
      { key: 'state', label: t('ui.list.filter.state'), valuesOf: entry => [stateOf(entry)], order: STATE_GROUPS, quick: ['problem', 'working', 'off'] },
      { key: 'start', label: t('automations.page.filter.start'), valuesOf: entry => [startOf(entry)], order: STARTS },
      { key: 'agent', label: t('automations.page.filter.agent'), valuesOf: entry => [agentOf(entry)] },
    ],
    sorts: [
      { key: 'used', label: t('automations.page.sort.ran'), compare: (a, b) => lastBegan(b) - lastBegan(a) },
      { key: 'next', label: t('automations.page.sort.next'), compare: (a, b) => (time(a.status.nextRun ?? undefined) || Infinity) - (time(b.status.nextRun ?? undefined) || Infinity) || 0 },
      { key: 'newest', label: t('ui.list.sort.newest'), compare: (a, b) => time(b.execution.createdAt) - time(a.execution.createdAt) },
    ],
    groups: [
      { key: 'state', label: t('ui.list.filter.state'), of: stateOf, order: STATE_GROUPS },
      { key: 'start', label: t('automations.page.filter.start'), of: startOf, order: STARTS },
      { key: 'agent', label: t('automations.page.filter.agent'), of: agentOf },
    ],
  };
}
