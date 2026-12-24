import type { TidyResult } from '@/shared/types/storageUsage';
import { createLogger } from '@/utils/logger';
import { workspaceCacheKey } from '@/utils/workspace';
import { deleteChatRecords } from './chatRecords';
import { diskSpace } from './diskSpace';
import { findLeftovers, isChat } from './leftovers';

const log = createLogger('backend/services/storageCare');

export { storageUsage } from './usage';

/** Looking for leftovers reads all chats, so a full disk with nothing to remove is not searched again every hour. */
const SEARCH_AGAIN_MS = 24 * 60 * 60 * 1_000;
const searchedInVain = new Map<string, number>();
const running = new Map<string, Promise<TidyResult>>();

async function removeLeftovers(enough: () => Promise<boolean>): Promise<TidyResult> {
  const result: TidyResult = { removed: 0, freedBytes: 0 };
  for (const leftover of await findLeftovers()) {
    if (await enough()) break;
    if (await isChat(leftover.conversationId)) continue;
    try {
      await deleteChatRecords(new Set([leftover.conversationId]));
      result.removed += 1;
      result.freedBytes += leftover.bytes;
    } catch (error) {
      log.warn('Could not remove what is left of a deleted chat', { conversationId: leftover.conversationId, error });
    }
  }
  return result;
}

function tidy(enough: () => Promise<boolean>): Promise<TidyResult> {
  const key = workspaceCacheKey('storage-care', 'tidy');
  let current = running.get(key);
  if (!current) {
    current = removeLeftovers(enough).finally(() => running.delete(key));
    running.set(key, current);
  }
  return current;
}

/** What is left of deleted chats and mentioned nowhere goes now. Nothing a chat, agent, automation or team still has is touched. */
export function tidyUp(): Promise<TidyResult> {
  return tidy(async () => false);
}

/** The same by itself, oldest first and only until the disk has room again. */
export async function tidyUpWhenDiskIsShort(now = Date.now()): Promise<TidyResult> {
  const isEnough = async () => !(await diskSpace()).short;
  const key = workspaceCacheKey('storage-care', 'searched');
  if (await isEnough() || now - (searchedInVain.get(key) ?? 0) < SEARCH_AGAIN_MS) return { removed: 0, freedBytes: 0 };
  const result = await tidy(isEnough);
  if (!result.removed) searchedInVain.set(key, now);
  return result;
}
