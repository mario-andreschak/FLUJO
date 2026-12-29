import isEmpty from 'lodash/isEmpty';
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
    const chat = run.conversationId && chats.get(run.conversationId);
    const liveWaits = work ? pick(work, 'retryAt', 'there', 'waitsFor', 'app', 'automation') : undefined;
    const waits = liveWaits && !isEmpty(liveWaits)
      ? liveWaits
      : chat && chat.resumesAt !== undefined
        ? { retryAt: chat.resumesAt }
        : undefined;
    return {
      ...run,
      ...(chat ? { hasChat: true as const } : {}),
      ...(waits ? { waits } : {}),
    };
  }).toSorted((a, b) => b.since.localeCompare(a.since));
}
