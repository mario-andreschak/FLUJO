import type { PlannedExecutionListEntry } from '@/frontend/services/plannedExecutions';
import type { TriggerType } from '@/shared/types/plannedExecution';
import { groupItems } from '@/utils/shared/cardGrouping';
import { compareNames } from '@/utils/shared/compareNames';

/** One choice for what the list shows and how it is grouped. */
export const LIST_VIEWS = ['all', 'name', 'recent', 'newest', 'state', 'start'] as const;
export type ListView = typeof LIST_VIEWS[number];

export const STATE_GROUPS = ['problem', 'working', 'on', 'off'] as const;
export type StateGroup = typeof STATE_GROUPS[number];

export interface AutomationSection {
  /** Missing for the ones above all headings. */
  title?: string;
  entries: PlannedExecutionListEntry[];
}

export const folderOf = ({ execution }: PlannedExecutionListEntry): string => execution.folder?.trim() ?? '';

export function stateGroupOf({ execution, status, lastRun, missing, appProblem, now = [] }: PlannedExecutionListEntry): StateGroup {
  if (status.running) return 'working';
  if (now.some(({ asks }) => asks) && execution.enabled) return 'problem';
  if (missing && !missing.goesOnWith) return 'problem';
  if (!execution.enabled) return 'off';
  return appProblem || status.lastTriggerError || lastRun?.status === 'error' || lastRun?.status === 'needs_approval' ? 'problem' : 'on';
}

const byName = (a: PlannedExecutionListEntry, b: PlannedExecutionListEntry) => compareNames(a.execution.name, b.execution.name);
const time = (at: string | undefined) => Date.parse(at ?? '') || 0;

const groupsOf = (entries: PlannedExecutionListEntry[], keyOf: (entry: PlannedExecutionListEntry) => string) =>
  groupItems(entries, entry => ({ key: keyOf(entry), label: keyOf(entry) }));

/** Starred ones first, then the others, then the folders. */
function inFolders(entries: PlannedExecutionListEntry[]): AutomationSection[] {
  const starredFirst = [...entries.filter(({ execution }) => execution.favorite), ...entries.filter(({ execution }) => !execution.favorite)];
  const loose = starredFirst.filter(entry => !folderOf(entry));
  const folders = groupsOf(starredFirst.filter(folderOf), folderOf)
    .map(({ label, items }) => ({ title: label, entries: items }))
    .sort((a, b) => compareNames(a.title, b.title));
  return [...(loose.length ? [{ entries: loose }] : []), ...folders];
}

export function sectionsOf(
  entries: readonly PlannedExecutionListEntry[],
  view: ListView,
  { stateName, startName }: { stateName: (state: StateGroup) => string; startName: (type: TriggerType) => string },
): AutomationSection[] {
  const sorted = [...entries].sort(byName);
  const alone = (items: PlannedExecutionListEntry[]) => items.length ? [{ entries: items }] : [];
  switch (view) {
    case 'all': return inFolders(sorted);
    case 'name': return alone(sorted);
    case 'recent': return alone(sorted.sort((a, b) => time(b.lastRun?.firedAt) - time(a.lastRun?.firedAt)));
    case 'newest': return alone(sorted.sort((a, b) => time(b.execution.createdAt) - time(a.execution.createdAt)));
    case 'state': return STATE_GROUPS
      .map(state => ({ title: stateName(state), entries: sorted.filter(entry => stateGroupOf(entry) === state) }))
      .filter(({ entries: found }) => found.length);
    case 'start': return groupsOf(sorted, ({ execution }) => execution.trigger.type)
      .map(({ key, items }) => ({ title: startName(key as TriggerType), entries: items }))
      .sort((a, b) => compareNames(a.title, b.title));
  }
}
