import { chatService } from '@/frontend/services/chat';
import type { PlannedExecutionListEntry } from '@/frontend/services/plannedExecutions';
import type { I18nContextValue } from '@/frontend/contexts/I18nContext';

export interface StillWorking {
  /** "A run still works: Weekly report." */
  text: string;
  label: string;
  stop: () => Promise<unknown>;
}

/** The runs that go on although their automations were switched off, paused or deleted. One that asks works on nothing. */
export function stillWorking(entries: readonly PlannedExecutionListEntry[], { tp, formatList }: Pick<I18nContextValue, 'tp' | 'formatList'>): StillWorking | undefined {
  const working = entries.map(({ execution, now = [] }) => ({ name: execution.name, runs: now.filter(({ asks, waits }) => !asks && waits?.retryAt === undefined) }))
    .filter(({ runs }) => runs.length);
  if (!working.length) return undefined;
  const chats = working.flatMap(({ runs }) => runs.flatMap(({ conversationId }) => conversationId ?? []));
  const count = working.reduce((sum, { runs }) => sum + runs.length, 0);
  return {
    text: tp('automations.page.stillWorks', count, { names: formatList(working.map(({ name }) => name)) }),
    label: tp('automations.page.stopThem', count),
    stop: () => Promise.all(chats.map(id => chatService.cancel(id))),
  };
}
