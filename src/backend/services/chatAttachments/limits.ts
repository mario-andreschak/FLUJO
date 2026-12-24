import os from 'node:os';
import v8 from 'node:v8';
import { getRunInputLimitBytes } from '@/backend/execution/flow/runAdmission';
import {
  inlineBytesForRunInputLimit,
  resolveChatAttachmentLimits,
  type ChatAttachmentLimits,
} from '@/shared/chatAttachments/limits';
import { StorageKey, type Settings } from '@/shared/types/storage';
import { loadItem } from '@/utils/storage/backend';
import { createLogger } from '@/utils/logger';

const log = createLogger('backend/services/chatAttachments/limits');

export function machineAttachmentDefaults(): { maxInlineBytes: number } {
  return { maxInlineBytes: inlineBytesForRunInputLimit(getRunInputLimitBytes()) };
}

/** The most Node.js reads from a file in one piece. */
const ONE_READ_BYTES = 2 ** 31 - 1;
/** Opened however little is free: a Mac counts memory it can hand back at once as taken. */
const ALWAYS_OPENED_BYTES = 64 * 1024 * 1024;

/** Largest file opened whole in memory now: a quarter of what the computer has free. */
export function readableFileBytes(): number {
  return Math.min(ONE_READ_BYTES, Math.max(ALWAYS_OPENED_BYTES, Math.floor(os.freemem() / 4)));
}

/** How much of a document may wait in memory before it is written down: an eighth of what the program has free, since a character can take several bytes. */
export function heldCharacters(): number {
  const { heap_size_limit: limit, used_heap_size: used } = v8.getHeapStatistics();
  return Math.floor((limit - used) / 8);
}

/** The limits in force now: saved settings, or defaults that follow this computer. */
export async function currentChatAttachmentLimits(): Promise<ChatAttachmentLimits> {
  let settings: Settings | undefined;
  try {
    settings = await loadItem<Settings | undefined>(StorageKey.SPEECH_SETTINGS, undefined);
  } catch (error) {
    log.warn('Could not read chat attachment settings; using defaults', error);
  }
  return resolveChatAttachmentLimits(settings?.chatAttachments, machineAttachmentDefaults());
}
