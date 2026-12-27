// Texts that the storage could not take. They count at once, are read from memory and are written once there is room.
import { createHash } from 'node:crypto';
import type { RunResourceEntry } from '@/shared/types/runResources';
import { saveUntilStored } from '@/utils/durableSave';
import { createLogger } from '@/utils/logger';
import { getCurrentWorkspace, isWorkspaceGone, workspaceCacheKey } from '@/utils/workspace';

const log = createLogger('backend/services/runResources/heldTexts');

interface HeldText { entry: RunResourceEntry; text: string; stop: AbortController }

const host = globalThis as typeof globalThis & { __flujoHeldResourceTexts?: Map<string, Map<string, HeldText>> };
const ofChats = host.__flujoHeldResourceTexts ??= new Map();
const keyOf = (conversationId: string) => workspaceCacheKey('held-resource-texts', conversationId);

/**
 * `store` writes the text under the id of `entry`; `failure` is why that did not work the first time. Only a disk or folder
 * can clear up: after any other failure the text stays readable in memory until its chat or workspace is deleted or FLUJO ends.
 */
export function holdText(entry: RunResourceEntry, text: string, store: () => Promise<unknown>, failure: unknown): void {
  const key = keyOf(entry.conversationId);
  const held = ofChats.get(key) ?? new Map<string, HeldText>();
  const stop = new AbortController();
  const workspace = getCurrentWorkspace();
  ofChats.set(key, held.set(entry.id, { entry, text, stop }));
  const letGo = () => {
    held.delete(entry.id);
    if (held.size === 0 && ofChats.get(key) === held) ofChats.delete(key);
  };
  saveUntilStored(store, { kind: 'chat', id: entry.conversationId, signal: stop.signal, afterFailure: failure })
    .then(letGo, error => {
      if (stop.signal.aborted || isWorkspaceGone(workspace)) letGo();
      else log.error('A text stays in memory, because it cannot be stored', { uri: entry.uri, error });
    });
}

export const heldTextOf = (conversationId: string, id: string): HeldText | undefined => ofChats.get(keyOf(conversationId))?.get(id);

export const heldEntriesOf = (conversationId: string): RunResourceEntry[] =>
  [...ofChats.get(keyOf(conversationId))?.values() ?? []].map(({ entry }) => entry);

/** The folder of the chat is moved or deleted, so nothing is written into it any more. */
export function forgetHeldTexts(conversationId: string): void {
  for (const { stop } of ofChats.get(keyOf(conversationId))?.values() ?? []) stop.abort();
  ofChats.delete(keyOf(conversationId));
}

/** The same part of a text that `readPayloadProjection` reads of a stored one. */
export function partOfText(text: string, { maxChars, startChar, hash }: { maxChars: number; startChar: number; hash: boolean }): { text: string; truncated: boolean; sha256?: string } {
  return {
    text: text.slice(startChar, startChar + maxChars),
    truncated: text.length > startChar + maxChars,
    ...(hash ? { sha256: createHash('sha256').update(text).digest('hex') } : {}),
  };
}
