import { constants } from 'node:buffer';
import os from 'node:os';
import { getRunInputLimitBytes } from '@/backend/execution/flow/runAdmission';
import {
  inlineBytesForRunInputLimit,
  resolveChatAttachmentLimits,
  type ChatAttachmentLimits,
} from '@/shared/chatAttachments/limits';
import { StorageKey, type Settings } from '@/shared/types/storage';
import { loadItem } from '@/utils/storage/backend';
import { createLogger } from '@/utils/logger';
import type { ExtractLimits } from './officeText';

const log = createLogger('backend/services/chatAttachments/limits');

export function machineAttachmentDefaults(): { maxInlineBytes: number } {
  return { maxInlineBytes: inlineBytesForRunInputLimit(getRunInputLimitBytes()) };
}

/**
 * What can be unpacked and read now. A document is opened whole in memory, so
 * the free memory decides, and the longest text the program can hold. Plain
 * text needs none of this: it stays on the disk.
 */
export function readableNow(): { fileBytes: number; extract: ExtractLimits } {
  const share = Math.floor(os.freemem() / 4);
  return {
    fileBytes: share,
    extract: {
      maxPages: Infinity,
      maxTextCharacters: Math.min(constants.MAX_STRING_LENGTH, share),
      maxPartBytes: Math.min(constants.MAX_STRING_LENGTH, share),
    },
  };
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
