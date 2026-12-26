import pick from 'lodash/pick';
import { chatRunOf } from '@/backend/execution/flow/chatWork';
import { openConversationIndex } from '@/backend/execution/flow/conversationIndex';
import type { RunNow } from '@/shared/types/plannedExecution';

/** The runs that go on, the newest first, each with what its chat waits for at this moment. */
export async function runsNow(runs: readonly Pick<RunNow, 'runId' | 'since' | 'conversationId'>[]): Promise<RunNow[]> {
  if (runs.length === 0) return [];
  const chats = await openConversationIndex();
  return runs.map(run => {
    const work = run.conversationId && chatRunOf(run.conversationId);
    return {
      ...run,
      ...(run.conversationId && chats.get(run.conversationId) ? { hasChat: true as const } : {}),
      ...(work ? { waits: pick(work, 'retryAt', 'there', 'waitsFor', 'app', 'automation') } : {}),
    };
  }).toSorted((a, b) => b.since.localeCompare(a.since));
}
