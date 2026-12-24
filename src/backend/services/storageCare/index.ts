import type { TidyResult } from '@/shared/types/storageUsage';
import { workspaceCacheKey } from '@/utils/workspace';
import { deleteChatRecords } from './chatRecords';
import { missingDiskSpace } from './diskSpace';
import { findLeftovers, isChat, type Leftover } from './leftovers';

export { storageUsage } from './usage';

/** Looking for leftovers reads all chats, so a full disk with nothing to remove is not searched again every hour. */
const SEARCH_AGAIN_MS = 24 * 60 * 60 * 1_000;
const searchedInVain = new Map<string, number>();
const running = new Map<string, Promise<TidyResult>>();

/** Removes the oldest leftovers together, as many as should free the bytes that are missing, and then looks again. */
async function removeLeftovers(missing: () => Promise<number>): Promise<TidyResult> {
  const result: TidyResult = { removed: 0, freedBytes: 0 };
  const leftovers = await findLeftovers();
  while (leftovers.length) {
    let wanted = await missing();
    if (wanted <= 0) break;
    const batch = new Map<string, Leftover>();
    while (wanted > 0 && leftovers.length) {
      const oldest = leftovers.shift()!;
      if (await isChat(oldest.conversationId)) continue;
      batch.set(oldest.conversationId, oldest);
      wanted -= oldest.bytes;
    }
    const unfinished = await deleteChatRecords(new Set(batch.keys()));
    for (const [conversationId, { bytes }] of batch) {
      if (unfinished.has(conversationId)) continue;
      result.removed += 1;
      result.freedBytes += bytes;
    }
    if (unfinished.size && !result.removed) throw new Error('Nothing of the deleted chats could be removed.');
  }
  return result;
}

function tidy(missing: () => Promise<number>): Promise<TidyResult> {
  const key = workspaceCacheKey('storage-care', 'tidy');
  let current = running.get(key);
  if (!current) {
    current = removeLeftovers(missing).finally(() => running.delete(key));
    running.set(key, current);
  }
  return current;
}

/** What is left of deleted chats and mentioned nowhere goes now. Nothing a chat, agent, automation or team still has is touched. */
export function tidyUp(): Promise<TidyResult> {
  return tidy(async () => Infinity);
}

/** The same by itself, oldest first and only until the disk has room again. */
export async function tidyUpWhenDiskIsShort(now = Date.now()): Promise<TidyResult> {
  const key = workspaceCacheKey('storage-care', 'searched');
  if (await missingDiskSpace() === 0 || now - (searchedInVain.get(key) ?? 0) < SEARCH_AGAIN_MS) return { removed: 0, freedBytes: 0 };
  const result = await tidy(missingDiskSpace);
  if (!result.removed) searchedInVain.set(key, now);
  return result;
}
