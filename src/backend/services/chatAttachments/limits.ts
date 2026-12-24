import { constants } from 'node:buffer';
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
import type { ExtractLimits } from './officeText';

const log = createLogger('backend/services/chatAttachments/limits');

export function machineAttachmentDefaults(): { maxInlineBytes: number } {
  return { maxInlineBytes: inlineBytesForRunInputLimit(getRunInputLimitBytes()) };
}

/** Largest file opened whole in memory now: a quarter of what the computer has free. */
export function readableFileBytes(): number {
  return Math.floor(os.freemem() / 4);
}

/** How much text a document can give now: a quarter of what the program has free, and never more than one text can hold. */
export function readableText(): ExtractLimits {
  const { heap_size_limit: limit, used_heap_size: used } = v8.getHeapStatistics();
  const characters = Math.min(constants.MAX_STRING_LENGTH, Math.floor((limit - used) / 4));
  return { maxTextCharacters: characters, maxPartBytes: characters };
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
